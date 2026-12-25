import { validateCanvasSize, validateLayerCount } from './limits';
import { validateProjectFile, type ProjectFile } from './project';

const DB_NAME = '900image';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const LEGACY_KEY = 'autosave';
const SESSION_PREFIX = 'autosave:';
const LARGE_CHECKPOINT_CHARS = 1024 * 1024;
const LISTING_INDEX = 'recoveryListing';
const LISTING_VERSION = 1;

export interface AutosaveEntry {
  key: string;
  savedAt: number;
  canvasWidth: number;
  canvasHeight: number;
  layerCount: number;
}

export type AutosaveWriteResult = 'written' | 'stale' | 'failed';

let dbPromise: Promise<IDBDatabase> | null = null;
let listingTail = Promise.resolve();
let queuedListing: Promise<AutosaveEntry[]> | null = null;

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
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        // Keep version 1 so existing installations and older tabs can still open it.
        const store = db.createObjectStore(STORE_NAME);
        store.createIndex(LISTING_INDEX, LISTING_INDEX);
      }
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

function isAutosaveKey(key: unknown): key is string {
  return typeof key === 'string' && (key === LEGACY_KEY || (key.startsWith(SESSION_PREFIX) && key.length > SESSION_PREFIX.length));
}

function savedAtOf(record: unknown): number | undefined {
  if (!record || typeof record !== 'object' || !('savedAt' in record)) return;
  if (typeof record.savedAt === 'number' && Number.isFinite(record.savedAt)) return record.savedAt;
}

function projectEntry(key: string, raw: unknown): AutosaveEntry | undefined {
  const savedAt = savedAtOf(raw);
  if (savedAt === undefined) return;
  try {
    const { canvasWidth, canvasHeight, layers } = validateProjectFile(raw);
    return { key, savedAt, canvasWidth, canvasHeight, layerCount: layers.length };
  } catch {
    // Keep invalid records in storage without offering them for recovery.
    return;
  }
}

function indexedEntry(key: IDBValidKey, fields: IDBValidKey): AutosaveEntry | undefined {
  if (!isAutosaveKey(key) || key === LEGACY_KEY || !Array.isArray(fields) || fields.length !== 5) return;
  const [version, savedAt, canvasWidth, canvasHeight, layerCount] = fields;
  if (version !== LISTING_VERSION || typeof savedAt !== 'number' || !Number.isFinite(savedAt) ||
      typeof canvasWidth !== 'number' || typeof canvasHeight !== 'number' || typeof layerCount !== 'number') return;
  try {
    validateCanvasSize(canvasWidth, canvasHeight);
    validateLayerCount(layerCount);
    return { key, savedAt, canvasWidth, canvasHeight, layerCount };
  } catch {
    return;
  }
}

function listUnindexed(store: IDBObjectStore, entries: Map<string, AutosaveEntry>): void {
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

async function readAutosaves(): Promise<AutosaveEntry[]> {
  const entries = new Map<string, AutosaveEntry>();
  await transact('readonly', (store) => {
    if (!store.indexNames.contains(LISTING_INDEX)) return listUnindexed(store, entries);
    // Both cursors see one snapshot. An older tab replacing a project without
    // listing metadata automatically removes its index entry in the same write.
    const request = store.index(LISTING_INDEX).openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return listUnindexed(store, entries);
      const entry = indexedEntry(cursor.primaryKey, cursor.key);
      if (entry) entries.set(entry.key, entry);
      cursor.continue();
    };
  });
  return [...entries.values()].sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key));
}

function listNextSnapshot(): Promise<AutosaveEntry[]> {
  if (queuedListing) return queuedListing;
  // Share only the pending scan. Calls during an active scan wait for a fresh snapshot.
  const listing = listingTail.then(() => {
    queuedListing = null;
    return readAutosaves();
  });
  queuedListing = listing;
  listingTail = listing.then(() => undefined, () => undefined);
  return listing;
}

export async function listAutosaves(): Promise<AutosaveEntry[]> {
  return (await listNextSnapshot()).map(entry => ({ ...entry }));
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
    const chars = project.layers.reduce((n, layer) => n + layer.dataUrl.length + (layer.maskDataUrl?.length ?? 0), 0);
    const large = chars >= LARGE_CHECKPOINT_CHARS;
    // Only the storage layer supplies the listing. Restore still validates
    // the selected project and its timestamp against the actual record.
    const record: ProjectFile & { recoveryListing?: number[] } = { ...project };
    delete record.recoveryListing;
    if (large && key !== LEGACY_KEY && store.indexNames.contains(LISTING_INDEX)) {
      const entry = projectEntry(key, record);
      if (entry) {
        record.recoveryListing = [LISTING_VERSION, entry.savedAt, entry.canvasWidth, entry.canvasHeight, entry.layerCount];
      }
    }
    store.put(record, key);
    // In a temporary Chromium profile a large value can become unreadable if the
    // writer closes immediately after commit. Queue a read before commit so a
    // failed read aborts the write. Avoid materializing another JS project.
    if (large) store.get(key);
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
