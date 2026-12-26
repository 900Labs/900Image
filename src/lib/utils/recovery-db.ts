import { validateProjectFile } from './project';

export const DB_NAME = '900image';
export const DB_VERSION = 1;
export const STORE_NAME = 'projects';
export const LEGACY_KEY = 'autosave';
export const LISTING_INDEX = 'recoveryListing';
const SESSION_PREFIX = 'autosave:';

export interface AutosaveEntry {
  key: string;
  savedAt: number;
  canvasWidth: number;
  canvasHeight: number;
  layerCount: number;
}

export const LISTING_BATCH_KEYS = 64;
export const LARGE_CHECKPOINT_CHARS = 1024 * 1024;
export type RecoveryListingResult = { entries: AutosaveEntry[]; readCount: number } | { error: string } | null;

export function projectTransaction(
  db: IDBDatabase, mode: 'readonly' | 'readwrite', start: (store: IDBObjectStore) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    let startError: unknown;
    tx.oncomplete = () => resolve();
    // A request can dispatch its error before the transaction has aborted.
    tx.onabort = () => reject(startError ?? tx.error ?? new Error('The recovery transaction was aborted.'));
    try {
      start(tx.objectStore(STORE_NAME));
    } catch (error) {
      startError = error;
      tx.abort();
    }
  });
}

export function isAutosaveKey(key: unknown): key is string {
  return typeof key === 'string' && (key === LEGACY_KEY || (key.startsWith(SESSION_PREFIX) && key.length > SESSION_PREFIX.length));
}

export function savedAtOf(record: unknown): number | undefined {
  if (!record || typeof record !== 'object' || !('savedAt' in record)) return;
  if (typeof record.savedAt === 'number' && Number.isFinite(record.savedAt)) return record.savedAt;
}

export function inspectProject(key: string, raw: unknown) {
  const savedAt = savedAtOf(raw);
  if (savedAt === undefined) return;
  try {
    const { canvasWidth, canvasHeight, layers } = validateProjectFile(raw);
    const entry = { key, savedAt, canvasWidth, canvasHeight, layerCount: layers.length };
    const chars = layers.reduce((size, layer) => size + layer.dataUrl.length + (layer.maskDataUrl?.length ?? 0), 0);
    return { entry, chars };
  } catch {
    // Keep invalid records in storage without offering them for recovery.
    return;
  }
}

export function projectEntry(key: string, raw: unknown): AutosaveEntry | undefined {
  return inspectProject(key, raw)?.entry;
}

export function listUnindexed(store: IDBObjectStore, entries: Map<string, AutosaveEntry>): void {
  // A key cursor avoids prefetching full project values. Only one fallback
  // read is outstanding, even on version 1 databases created without the index.
  const request = store.openKeyCursor(IDBKeyRange.bound(LEGACY_KEY, 'autosave;', false, true));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const key = cursor.key;
    if (!isAutosaveKey(key) || entries.has(key)) {
      cursor.continue();
      return;
    }
    const read = store.get(key);
    read.onsuccess = () => {
      const entry = projectEntry(key, read.result);
      if (entry) entries.set(key, entry);
      cursor.continue();
    };
  };
}

export function sortEntries(entries: Map<string, AutosaveEntry>): AutosaveEntry[] {
  return [...entries.values()].sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key));
}

export function openExistingDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    // The page owns database creation. Never recreate a deleted store here.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onblocked = () => { blocked = true; reject(new Error('The recovery database is blocked.')); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

export async function readProject(db: IDBDatabase, key: string, expectedSavedAt?: number) {
  let raw: unknown;
  await projectTransaction(db, 'readonly', (store) => {
    const request = store.get(key);
    request.onsuccess = () => { raw = request.result; };
  });
  const savedAt = savedAtOf(raw);
  if (savedAt === undefined || (expectedSavedAt !== undefined && savedAt !== expectedSavedAt)) return null;
  return validateProjectFile(raw);
}
