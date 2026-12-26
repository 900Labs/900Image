/// <reference lib="webworker" />

import {
  openExistingDB, LISTING_INDEX, listUnindexed, projectTransaction, sortEntries,
  type AutosaveEntry, type RecoveryListingResult,
} from './recovery-db';

const worker = self as unknown as DedicatedWorkerGlobalScope;

async function readLegacyEntries(): Promise<RecoveryListingResult> {
  let db: IDBDatabase;
  try {
    db = await openExistingDB();
  } catch {
    return null;
  }
  try {
    const entries = new Map<string, AutosaveEntry>();
    let legacy = false;
    await projectTransaction(db, 'readonly', store => {
      if (store.indexNames.contains(LISTING_INDEX)) return;
      legacy = true;
      listUnindexed(store, entries);
    });
    return legacy ? sortEntries(entries) : null;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    db.close();
  }
}

void readLegacyEntries().then(result => {
  worker.postMessage(result);
  worker.close();
});
