import { uuid } from './math';
import type { ProjectFile } from './project';
import { saveAutosave, type AutosaveEntry } from './storage';

interface DocumentSource {
  readonly documentVersion: number;
  readonly changeVersion: number;
  readonly isDocumentEditPending: boolean;
  recoverySnapshot(): Promise<ProjectFile | null>;
}

interface Slot {
  document: number;
  version: number;
  key: string;
  savedAt?: number;
}

// One instance per mounted editor. Never reuse a tab ID from sessionStorage,
// which browsers can copy when duplicating a tab.
export class RecoverySession {
  private slot?: Slot;
  private writing?: Promise<boolean>;

  resume(source: DocumentSource, entry: AutosaveEntry): void {
    // Older builds still own the unversioned key. Leave it intact.
    this.slot = {
      document: source.documentVersion,
      version: source.changeVersion,
      key: entry.key === 'autosave' ? 'autosave:' + uuid() : entry.key,
      savedAt: entry.key === 'autosave' ? undefined : entry.savedAt,
    };
  }

  discarded(source: DocumentSource, entry: AutosaveEntry): void {
    if (this.slot?.key !== entry.key || this.slot.document !== source.documentVersion) return;
    // Do not immediately recreate a deliberately discarded checkpoint.
    this.slot = { document: source.documentVersion, version: source.changeVersion, key: 'autosave:' + uuid() };
  }

  async checkpoint(source: DocumentSource): Promise<boolean> {
    // Visibility changes, pagehide and the periodic timer can arrive together.
    while (this.writing) await this.writing;
    if (source.isDocumentEditPending) return true;
    if (this.slot?.document !== source.documentVersion) {
      this.slot = { document: source.documentVersion, version: -1, key: 'autosave:' + uuid() };
    }
    const version = source.changeVersion;
    if (this.slot.version === version) return true;
    this.writing = this.persist(this.slot, version, source.recoverySnapshot());
    try {
      return await this.writing;
    } finally {
      this.writing = undefined;
    }
  }

  private async persist(slot: Slot, version: number, snapshot: Promise<ProjectFile | null>): Promise<boolean> {
    const project = await snapshot;
    if (!project) return true;
    if (slot.savedAt !== undefined) project.savedAt = Math.max(project.savedAt, slot.savedAt + 1);
    if (!await saveAutosave(project, slot.key, slot.savedAt)) {
      if (slot.savedAt === undefined) return false;
      // Two windows may have restored the same draft. A failed compare must
      // never turn into an unconditional overwrite of the shared copy.
      const fork = 'autosave:' + uuid();
      if (!await saveAutosave(project, fork)) return false;
      slot.key = fork;
    }
    slot.version = version;
    slot.savedAt = project.savedAt;
    return true;
  }
}
