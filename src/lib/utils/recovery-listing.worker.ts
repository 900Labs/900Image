/// <reference lib="webworker" />

import {
  isAutosaveKey, openExistingDB, LISTING_INDEX, LARGE_CHECKPOINT_CHARS, LISTING_BATCH_KEYS,
  inspectProject, projectTransaction, type AutosaveEntry, type RecoveryListingResult,
} from './recovery-db';

const worker = self as unknown as DedicatedWorkerGlobalScope;

async function readLegacyEntries(keys: string[]): Promise<RecoveryListingResult> {
  if (!Array.isArray(keys) || !keys.length || keys.length > LISTING_BATCH_KEYS || !keys.every(isAutosaveKey)) return null;
  let db: IDBDatabase;
  try {
    db = await openExistingDB();
  } catch {
    return null;
  }
  try {
    const entries: AutosaveEntry[] = [];
    let readCount = 0;
    let chars = 0;
    await projectTransaction(db, 'readonly', store => {
      if (store.indexNames.contains(LISTING_INDEX)) return;
      function readNext() {
        const key = keys[readCount++];
        const request = store.get(key);
        request.onsuccess = () => {
          const project = inspectProject(key, request.result);
          // A deleted or invalid value still consumes a key. Its size may be
          // unknown, so release this worker before looking at another value.
          if (!project) return;
          entries.push(project.entry);
          chars += project.chars;
          if (readCount < keys.length && chars < LARGE_CHECKPOINT_CHARS) readNext();
        };
      }
      readNext();
    });
    return readCount ? { entries, readCount } : null;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    db.close();
  }
}

worker.onmessageerror = () => {
  worker.postMessage(null);
  worker.close();
};
worker.onmessage = async ({ data }: MessageEvent<string[]>) => {
  worker.postMessage(await readLegacyEntries(data));
  worker.close();
};
