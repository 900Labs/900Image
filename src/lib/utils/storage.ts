import { validateCanvasSize, validateLayerCount } from './limits';
import type { ProjectFile } from './project';
import { runRecoveryWorker } from './recovery-worker';
import {
  DB_NAME, DB_VERSION, STORE_NAME, LEGACY_KEY, LISTING_INDEX, LARGE_CHECKPOINT_CHARS, LISTING_BATCH_KEYS,
  isAutosaveKey, savedAtOf, inspectProject, readProject, projectTransaction, listUnindexed, sortEntries,
  type AutosaveEntry, type RecoveryListingResult,
} from './recovery-db';

export type { AutosaveEntry } from './recovery-db';

const LISTING_VERSION = 1;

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
  await projectTransaction(await openDB(), mode, start);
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

async function readAutosavesOnPage(db: IDBDatabase, legacyKeys?: string[]): Promise<AutosaveEntry[]> {
  const entries = new Map<string, AutosaveEntry>();
  await projectTransaction(db, 'readonly', (store) => {
    if (!store.indexNames.contains(LISTING_INDEX)) {
      if (legacyKeys) {
        // Fix membership once, so concurrent inserts cannot extend the scan.
        // Each worker reads its own batch. Restore and Discard recheck savedAt.
        const keys = store.getAllKeys(IDBKeyRange.bound(LEGACY_KEY, 'autosave;', false, true));
        keys.onsuccess = () => {
          for (const key of keys.result) if (isAutosaveKey(key)) legacyKeys.push(key);
        };
      } else {
        listUnindexed(store, entries);
      }
      return;
    }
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
  return sortEntries(entries);
}

async function readAutosaves(): Promise<AutosaveEntry[]> {
  const db = await openDB();
  const keys: string[] = [];
  const pageEntries = await readAutosavesOnPage(db, typeof Worker === 'function' ? keys : undefined);
  if (!keys.length) return pageEntries;

  const entries = new Map<string, AutosaveEntry>();
  const deadline = performance.now() + 30_000;
  for (let offset = 0; offset < keys.length;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return readAutosavesOnPage(await openDB());
    const batch = keys.slice(offset, offset + LISTING_BATCH_KEYS);
    const result = await runRecoveryWorker<RecoveryListingResult>(() =>
      new Worker(new URL('./recovery-listing.worker.ts', import.meta.url), { type: 'module' }), batch, remaining);
    if (result && typeof result === 'object' && 'error' in result) throw new Error(result.error);
    if (!result || !Number.isInteger(result.readCount) || result.readCount < 1 ||
        result.readCount > batch.length || !Array.isArray(result.entries) || result.entries.length > result.readCount ||
        result.entries.length < result.readCount - 1 ||
        batch.slice(0, result.entries.length).some((key, i) =>
          result.entries[i]?.key !== key || !Number.isFinite(result.entries[i].savedAt))) {
      // Never combine a partial scan with a newer fallback snapshot.
      return readAutosavesOnPage(await openDB());
    }
    for (const entry of result.entries) entries.set(entry.key, entry);
    offset += result.readCount;
  }
  // A concurrent insert or deletion could otherwise leave a mix of old and
  // new keys. Retry once in a single transaction rather than chasing writers.
  const currentKeys: string[] = [];
  await readAutosavesOnPage(await openDB(), currentKeys);
  if (currentKeys.length !== keys.length || currentKeys.some((key, index) => keys[index] !== key)) {
    return readAutosavesOnPage(await openDB());
  }
  return sortEntries(entries);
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
    return await readProject(await openDB(), key, expectedSavedAt);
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
    // A canvas encoder can return an empty data URL instead of throwing.
    // Validate before put even on a legacy database or a small replacement.
    const candidate = inspectProject(key, project);
    if (!candidate) throw new Error('Invalid recovery snapshot');
    const { entry, chars } = candidate;
    const large = chars >= LARGE_CHECKPOINT_CHARS;
    // Only the storage layer supplies the listing. Restore still validates
    // the selected project and its timestamp against the actual record.
    const record: ProjectFile & { recoveryListing?: number[] } = { ...project };
    delete record.recoveryListing;
    if (large && key !== LEGACY_KEY && store.indexNames.contains(LISTING_INDEX)) {
      record.recoveryListing = [LISTING_VERSION, entry.savedAt, entry.canvasWidth, entry.canvasHeight, entry.layerCount];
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
