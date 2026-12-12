import { validateProjectFile, type ProjectFile } from './project';

const DB_NAME = '900image';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const LEGACY_KEY = 'autosave';
const SESSION_PREFIX = 'autosave:';
const LARGE_CHECKPOINT_CHARS = 1024 * 1024;

export interface AutosaveEntry {
  key: string;
  savedAt: number;
  canvasWidth: number;
  canvasHeight: number;
  layerCount: number;
}

export type AutosaveWriteResult = 'written' | 'stale' | 'failed';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  const forgetConnection = () => {
    if (dbPromise === opening) dbPromise = null;
  };
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('The recovery database is blocked.'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        forgetConnection();
        db.close();
      };
      db.onclose = forgetConnection;
      resolve(db);
    };
  });
  dbPromise = opening;
  void opening.catch(forgetConnection);
  return opening;
}

async function transact(mode: 'readonly' | 'readwrite', start: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('The recovery transaction was aborted.'));
    tx.onerror = () => reject(tx.error ?? new Error('The recovery transaction failed.'));
    try {
      start(tx.objectStore(STORE_NAME));
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function isAutosaveKey(key: unknown): key is string {
  return typeof key === 'string' && (key === LEGACY_KEY || (key.startsWith(SESSION_PREFIX) && key.length > SESSION_PREFIX.length));
}

function savedAtOf(record: unknown): number | undefined {
  if (!record || typeof record !== 'object' || !('savedAt' in record)) return;
  if (typeof record.savedAt === 'number' && Number.isFinite(record.savedAt)) return record.savedAt;
}

export async function listAutosaves(): Promise<AutosaveEntry[]> {
  const entries: AutosaveEntry[] = [];
  await transact('readonly', (store) => {
    // The exclusive upper bound is the next character after the session-key colon.
    const request = store.openCursor(IDBKeyRange.bound(LEGACY_KEY, 'autosave;', false, true));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (isAutosaveKey(cursor.key)) {
        const raw: unknown = cursor.value;
        const savedAt = savedAtOf(raw);
        if (savedAt !== undefined) {
          try {
            // Validate one record at a time without decoding its layer images or retaining their data.
            const project = validateProjectFile(raw);
            entries.push({
              key: cursor.key, savedAt, canvasWidth: project.canvasWidth,
              canvasHeight: project.canvasHeight, layerCount: project.layers.length,
            });
          } catch {
            // Retain corrupt records for a later recovery attempt.
          }
        }
      }
      cursor.continue();
    };
  });
  return entries.sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key));
}

export async function loadAutosave(key = LEGACY_KEY, expectedSavedAt?: number): Promise<ProjectFile | null> {
  if (!isAutosaveKey(key)) return null;
  try {
    let raw: unknown;
    await transact('readonly', (store) => {
      const request = store.get(key);
      request.onsuccess = () => { raw = request.result; };
    });
    const savedAt = savedAtOf(raw);
    if (savedAt === undefined || (expectedSavedAt !== undefined && savedAt !== expectedSavedAt)) return null;
    return validateProjectFile(raw);
  } catch {
    return null;
  }
}

export async function saveAutosave(project: ProjectFile, key: string, expectedSavedAt?: number): Promise<boolean> {
  return await writeAutosave(project, key, expectedSavedAt) === 'written';
}

export async function writeAutosave(project: ProjectFile, key: string, expectedSavedAt?: number): Promise<AutosaveWriteResult> {
  if (!Number.isFinite(project.savedAt) || (expectedSavedAt !== undefined && !Number.isFinite(expectedSavedAt))) return 'failed';
  return changeAutosave(key, expectedSavedAt, (store) => {
    store.put(project, key);
    const chars = project.layers.reduce((n, layer) => n + layer.dataUrl.length + (layer.maskDataUrl?.length ?? 0), 0);
    // In a temporary Chromium profile a large value can become unreadable if the
    // writer closes immediately after commit. Queue a read before commit so a
    // failed read aborts the write. Avoid materializing another JS project.
    if (chars >= LARGE_CHECKPOINT_CHARS) store.get(key);
  });
}

export async function clearAutosave(key: string, expectedSavedAt: number): Promise<boolean> {
  if (!Number.isFinite(expectedSavedAt)) return false;
  return await changeAutosave(key, expectedSavedAt, (store) => store.delete(key)) === 'written';
}

async function changeAutosave(
  key: string, expectedSavedAt: number | undefined, change: (store: IDBObjectStore) => void,
): Promise<AutosaveWriteResult> {
  if (!isAutosaveKey(key)) return 'failed';
  try {
    let changed = false;
    await transact('readwrite', (store) => {
      const applyChange = () => {
        change(store);
        changed = true;
      };
      if (expectedSavedAt === undefined) {
        applyChange();
        return;
      }
      const request = store.get(key);
      request.onsuccess = () => {
        if (savedAtOf(request.result) !== expectedSavedAt) return;
        try {
          // Queue the write in the read callback while the same transaction is still active.
          applyChange();
        } catch {
          store.transaction.abort();
        }
      };
    });
    return changed ? 'written' : 'stale';
  } catch {
    return 'failed';
  }
}
