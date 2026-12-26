import { IDBDatabase, IDBFactory, IDBIndex, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../utils/project';
import type { RecoveryListingResult } from '../utils/recovery-db';
import { bytesToDataUrl, RASTER_FIXTURES } from './binary-fixtures';

let factory: IDBFactory;
let storage: typeof import('../utils/storage');

const png = bytesToDataUrl(RASTER_FIXTURES[0].bytes, 'image/png');

function project(savedAt: number, name = 'Layer 1'): ProjectFile {
  return {
    version: 1, savedAt, canvasWidth: 2, canvasHeight: 2, activeLayerId: 'layer-1',
    layers: [{
      id: 'layer-1', name, dataUrl: png, width: 2, height: 2,
      x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal',
    }],
  };
}

function maskedProject(savedAt: number): ProjectFile {
  const file = project(savedAt, `Layer ${savedAt}`);
  // Base64 whitespace reaches the combined listing threshold with a small, valid PNG.
  const padded = png.padEnd(512 * 1024);
  Object.assign(file.layers[0], { dataUrl: padded, maskDataUrl: padded, maskEnabled: true });
  return file;
}

function openExistingDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open('900image', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('projects'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function writeRaw(records: [string, unknown][]): Promise<void> {
  const db = await openExistingDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      for (const [key, value] of records) tx.objectStore('projects').put(value, key);
    });
  } finally {
    db.close();
  }
}

async function readRaw(key: string): Promise<unknown> {
  const db = await openExistingDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('projects').objectStore('projects').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  factory = new IDBFactory();
  vi.stubGlobal('indexedDB', factory);
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('Worker', undefined);
  vi.resetModules();
  storage = await import('../utils/storage');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('IndexedDB recovery', () => {
  it('recovers mixed rendering versions without promoting an older project or listing an invalid copy', async () => {
    const old = project(100);
    const layer = {
      ...old.layers[0], id: 'legacy', isAdjustment: true,
      adjustmentValues: {
        brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 100,
        exposure: 0, highlights: -1, shadows: -1,
      },
    };
    old.layers.push(layer);
    const mixed = project(200);
    mixed.version = 2;
    mixed.layers.push({ ...layer, adjustmentVersion: 1 }, { ...layer, id: 'updated', adjustmentVersion: 2 });
    await writeRaw([['autosave', old], ['autosave:invalid', { ...old, version: 2 }]]);
    expect(await storage.saveAutosave(mixed, 'autosave:mixed')).toBe(true);
    expect((await storage.listAutosaves()).map(entry => entry.key)).toEqual(['autosave:mixed', 'autosave']);
    await expect(storage.loadAutosave('autosave:mixed', 200)).resolves.toMatchObject(mixed);
    const original = await storage.loadAutosave('autosave', 100);
    expect(original).toMatchObject(old);
    expect(original?.layers[1]).not.toHaveProperty('adjustmentVersion');
    await expect(storage.loadAutosave('autosave:invalid')).resolves.toBeNull();
    expect(await readRaw('autosave')).toEqual(old);
  });

  it('lists separate session entries newest first and loads the requested project only', async () => {
    await expect(storage.listAutosaves()).resolves.toEqual([]);
    const first = project(100, 'First session');
    const second = project(200, 'Second session');
    await expect(Promise.all([
      storage.saveAutosave(first, 'autosave:first'),
      storage.saveAutosave(second, 'autosave:second'),
    ])).resolves.toEqual([true, true]);

    await expect(storage.listAutosaves()).resolves.toEqual([
      { key: 'autosave:second', savedAt: 200, canvasWidth: 2, canvasHeight: 2, layerCount: 1 },
      { key: 'autosave:first', savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 },
    ]);
    await expect(storage.loadAutosave('autosave:first', 100)).resolves.toMatchObject(first);
    await expect(storage.loadAutosave('autosave:second', 200)).resolves.toMatchObject(second);
    await expect(storage.loadAutosave()).resolves.toBeNull();
  });

  it('lists three large masked projects using only keys and reads just the selected project on Restore', async () => {
    const files = [maskedProject(100), maskedProject(300), maskedProject(200)];
    for (const file of files) {
      expect(await storage.saveAutosave(file, 'autosave:' + file.savedAt)).toBe(true);
      expect(file).not.toHaveProperty('recoveryListing');
    }

    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const reads = [
      get, vi.spyOn(IDBObjectStore.prototype, 'getAll'), vi.spyOn(IDBObjectStore.prototype, 'openCursor'),
      vi.spyOn(IDBIndex.prototype, 'get'), vi.spyOn(IDBIndex.prototype, 'getAll'), vi.spyOn(IDBIndex.prototype, 'openCursor'),
    ];
    await expect(storage.listAutosaves()).resolves.toEqual([300, 200, 100].map(savedAt => ({
      key: 'autosave:' + savedAt, savedAt, canvasWidth: 2, canvasHeight: 2, layerCount: 1,
    })));
    for (const read of reads) expect(read).not.toHaveBeenCalled();

    const restored = await storage.loadAutosave('autosave:200', 200);
    expect(get.mock.calls).toEqual([['autosave:200']]);
    expect(restored).toMatchObject(files[2]);
    expect(restored).not.toHaveProperty('recoveryListing');
  });

  it('keeps existing version 1 stores without an index readable and unchanged', async () => {
    const db = await openExistingDatabase();
    db.close();
    const key = 'autosave:old';
    const file = maskedProject(100);
    expect(await storage.saveAutosave(file, key)).toBe(true);
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    await expect(storage.listAutosaves()).resolves.toEqual([
      { key, savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 },
    ]);
    expect(get.mock.calls).toEqual([[key]]);
    expect(await readRaw(key)).toEqual(file);
  });

  it('combines waiting listings into one fresh scan after an intervening replacement', async () => {
    const key = 'autosave';
    const older = { key, savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 };
    const newer = { ...older, savedAt: 200 };
    await writeRaw([[key, project(older.savedAt)]]);
    const otherTab = await openExistingDatabase();
    try {
      const queued: ReturnType<typeof storage.listAutosaves>[] = [];
      const openKeyCursor = IDBObjectStore.prototype.openKeyCursor;
      vi.spyOn(IDBObjectStore.prototype, 'openKeyCursor').mockImplementationOnce(function (this: IDBObjectStore, ...args) {
        const request = openKeyCursor.apply(this, args);
        queued.push(storage.listAutosaves(), storage.listAutosaves(), storage.listAutosaves());
        otherTab.transaction('projects', 'readwrite').objectStore('projects').put(project(newer.savedAt), key);
        return request;
      });
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');

      await expect(storage.listAutosaves()).resolves.toEqual([older]);
      const results = await Promise.all(queued);
      expect(results).toEqual([[newer], [newer], [newer]]);
      expect(get.mock.calls).toEqual([[key], [key]]);
      results[0][0].savedAt = 300;
      results[0].pop();
      expect(results.slice(1)).toEqual([[newer], [newer]]);
    } finally {
      otherTab.close();
    }
  });

  it('waits for a failed scan to abort before starting the queued listing', async () => {
    const entry = { key: 'autosave', savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 };
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    let firstAborted = false;
    const transactionStarts: boolean[] = [];
    const transaction = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      transactionStarts.push(firstAborted);
      return transaction.apply(this, args);
    });
    const queued: ReturnType<typeof storage.listAutosaves>[] = [];
    const openKeyCursor = IDBObjectStore.prototype.openKeyCursor;
    vi.spyOn(IDBObjectStore.prototype, 'openKeyCursor').mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      const request = openKeyCursor.apply(this, args);
      const tx = this.transaction;
      tx.addEventListener('abort', () => { firstAborted = true; });
      queued.push(storage.listAutosaves());
      queueMicrotask(() => tx.abort());
      return request;
    });

    await expect(storage.listAutosaves()).rejects.toThrow('The recovery transaction was aborted.');
    await expect(Promise.all(queued)).resolves.toEqual([[entry]]);
    expect(transactionStarts).toEqual([false, true]);
  });

  it('observes an older tab replacing an indexed record and guards against stale changes', async () => {
    const key = 'autosave:updated';
    await storage.saveAutosave(maskedProject(100), key);
    expect(await readRaw(key)).toHaveProperty('recoveryListing');
    const newer = project(200);
    await writeRaw([[key, newer], ['autosave', project(50)]]);
    expect((await storage.listAutosaves()).map(entry => [entry.key, entry.savedAt])).toEqual([[key, 200], ['autosave', 50]]);
    expect(await storage.loadAutosave(key, 100)).toBeNull();
    expect(await storage.writeAutosave(project(300), key, 100)).toBe('stale');
    expect(await storage.clearAutosave(key, 100)).toBe(false);
    expect(await readRaw(key)).toEqual(newer);
    expect(await storage.writeAutosave(maskedProject(300), key, 200)).toBe('written');
    expect(await storage.clearAutosave(key, 300)).toBe(true);
    expect((await storage.listAutosaves()).map(entry => entry.key)).toEqual(['autosave']);
  });

  it('validates records with invalid listing data and checks actual project content on Restore', async () => {
    await storage.listAutosaves();
    const file = project(100);
    const corrupt = { ...file, version: 99 };
    await writeRaw([
      ['autosave:valid', { ...file, recoveryListing: [1, 999, 0, 2, 1] }],
      ['autosave:invalid', { ...corrupt, recoveryListing: [2] }],
      ['manual-project', { ...file, recoveryListing: [1, 100, 2, 2, 1] }],
    ]);
    await expect(storage.listAutosaves()).resolves.toEqual([
      { key: 'autosave:valid', savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 },
    ]);
    await writeRaw([['autosave:broken', { ...corrupt, recoveryListing: [1, 100, 2, 2, 1] }]]);
    expect(await storage.loadAutosave('autosave:broken', 100)).toBeNull();
    expect(await readRaw('autosave:broken')).toMatchObject(corrupt);
  });

  it('only indexes validated session writes and ignores caller-supplied listing data', async () => {
    const file = { ...maskedProject(100), recoveryListing: [1, 999, 3, 3, 3] };
    await storage.saveAutosave(file, 'autosave:good');
    await storage.saveAutosave(file, 'autosave');
    await writeRaw([['autosave:bad', { ...maskedProject(100), version: 99 }]]);
    expect(await readRaw('autosave:good')).toHaveProperty('recoveryListing', [1, 100, 2, 2, 1]);
    expect(await readRaw('autosave')).not.toHaveProperty('recoveryListing');
    expect(await readRaw('autosave:bad')).not.toHaveProperty('recoveryListing');
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    expect((await storage.listAutosaves()).map(entry => entry.key)).toEqual(['autosave', 'autosave:good']);
    expect(get.mock.calls).toEqual([['autosave'], ['autosave:bad']]);
  });

  it('keeps the legacy record and skips unrelated or corrupt records without deleting them', async () => {
    const legacy = project(100, '');
    const corrupt = project(200);
    corrupt.layers[0].dataUrl = 'https://example.com/image.png';
    const noTimestamp = { ...project(300), savedAt: undefined };
    await writeRaw([
      ['autosave', legacy], ['autosave:corrupt', corrupt], ['autosave:date', noTimestamp],
      ['autosave:', project(400)], ['autosave-other', project(500)], ['manual-project', project(600)],
    ]);

    await expect(storage.listAutosaves()).resolves.toEqual([
      { key: 'autosave', savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 },
    ]);
    await expect(storage.loadAutosave()).resolves.toMatchObject({ layers: [{ name: 'Layer' }], savedAt: 100 });
    await expect(storage.loadAutosave('autosave:corrupt')).resolves.toBeNull();
    await expect(storage.loadAutosave('autosave:date')).resolves.toBeNull();
    await expect(readRaw('autosave')).resolves.toEqual(legacy);
    await expect(readRaw('autosave:corrupt')).resolves.toEqual(corrupt);

    await expect(storage.clearAutosave('autosave', 100)).resolves.toBe(true);
    await expect(readRaw('autosave')).resolves.toBeUndefined();
    await expect(readRaw('manual-project')).resolves.toEqual(project(600));
  });

  it('discards exactly the listed version after another connection writes a newer snapshot', async () => {
    await storage.saveAutosave(project(100), 'autosave:first');
    await storage.saveAutosave(project(200), 'autosave:second');
    const newer = project(300, 'Newer');
    await writeRaw([['autosave:first', newer]]);

    await expect(storage.loadAutosave('autosave:first', 100)).resolves.toBeNull();
    await expect(storage.clearAutosave('autosave:first', 100)).resolves.toBe(false);
    await expect(readRaw('autosave:first')).resolves.toEqual(newer);
    await expect(storage.clearAutosave('autosave:first', 300)).resolves.toBe(true);
    await expect(storage.clearAutosave('autosave:first', 300)).resolves.toBe(false);
    await expect(storage.loadAutosave('autosave:second', 200)).resolves.toMatchObject(project(200));
  });

  it('conditionally saves only if the expected record is still current', async () => {
    const key = 'autosave:existing';
    await expect(storage.saveAutosave(project(200), key, 100)).resolves.toBe(false);
    await expect(storage.saveAutosave(project(100), key)).resolves.toBe(true);
    const updater = storage.writeAutosave(project(200, 'First writer'), key, 100);
    const staleWriter = storage.writeAutosave(project(300, 'Stale writer'), key, 100);
    await expect(Promise.all([updater, staleWriter])).resolves.toEqual(['written', 'stale']);
    await expect(storage.loadAutosave(key, 200)).resolves.toMatchObject({ layers: [{ name: 'First writer' }] });
  });

  it('queues a blind read after large writes in the same transaction, but skips it for small or stale writes', async () => {
    const key = 'autosave:large';
    const large = maskedProject(200);
    const operations: { op: string; key: unknown; tx: IDBTransaction }[] = [];
    const put = IDBObjectStore.prototype.put;
    const get = IDBObjectStore.prototype.get;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, k) {
      operations.push({ op: 'put', key: k, tx: this.transaction });
      return put.call(this, value, k);
    });
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, k) {
      operations.push({ op: 'get', key: k, tx: this.transaction });
      return get.call(this, k);
    });

    expect(await storage.writeAutosave(project(100), key)).toBe('written');
    expect(operations.map(({ op }) => op)).toEqual(['put']);
    operations.length = 0;
    expect(await storage.writeAutosave(large, key, 99)).toBe('stale');
    expect(operations.map(({ op }) => op)).toEqual(['get']);
    operations.length = 0;
    expect(await storage.writeAutosave(large, key, 100)).toBe('written');
    expect(operations.map(({ op, key: k }) => [op, k])).toEqual([
      ['get', key], ['put', key], ['get', key],
    ]);
    expect(operations.every(({ tx }) => tx === operations[0].tx && tx.mode === 'readwrite')).toBe(true);
    operations.length = 0;
    expect(await storage.writeAutosave({ ...large, savedAt: 300 }, 'autosave:new')).toBe('written');
    expect(operations.map(({ op, key: k }) => [op, k])).toEqual([
      ['put', 'autosave:new'], ['get', 'autosave:new'],
    ]);
    expect(operations[0].tx).toBe(operations[1].tx);
  });

  it('rolls back a large guarded write when its queued read fails, then retries', async () => {
    const key = 'autosave:read-failure';
    const previous = project(100);
    const large = project(200);
    large.layers[0].dataUrl = png.padEnd(1024 * 1024);
    await writeRaw([[key, previous]]);
    const get = IDBObjectStore.prototype.get;
    let reads = 0;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, k) {
      const request = get.call(this, k);
      if (++reads === 2) {
        // Inject an asynchronous request error into fake-indexeddb's queued operation.
        const tx = this.transaction as unknown as { _requests: { operation: () => unknown }[] };
        tx._requests[tx._requests.length - 1].operation = () => { throw new DOMException('Read failed', 'UnknownError'); };
      }
      return request;
    });
    expect(await storage.writeAutosave(large, key, 100)).toBe('failed');
    spy.mockRestore();
    expect(await readRaw(key)).toEqual(previous);
    expect(await storage.writeAutosave(large, key, 100)).toBe('written');
    expect(await readRaw(key)).toEqual(large);
  });

  it.each([
    { database: 'indexed', image: 'paint', field: 'dataUrl' },
    { database: 'indexed', image: 'mask', field: 'maskDataUrl' },
    { database: 'legacy', image: 'paint', field: 'dataUrl' },
    { database: 'legacy', image: 'mask', field: 'maskDataUrl' },
  ] as const)('rejects failed $image encoding before writing to a $database database', async ({ database, field }) => {
    if (database === 'legacy') (await openExistingDatabase()).close();
    const key = 'autosave:existing';
    const newKey = 'autosave:new';
    const previous = maskedProject(100);
    expect(await storage.saveAutosave(previous, key)).toBe(true);
    const previousRecord = await readRaw(key);
    expect(previousRecord).toEqual(database === 'indexed'
      ? { ...previous, recoveryListing: [1, 100, 2, 2, 1] }
      : previous);

    const retry = field === 'maskDataUrl' ? maskedProject(200) : project(200);
    const secondLayer = { ...project(200).layers[0], id: 'layer-2', name: 'Layer 2', maskDataUrl: png, maskEnabled: true };
    retry.layers.push(secondLayer);
    const failed = { ...retry, layers: [retry.layers[0], { ...secondLayer, [field]: 'data:,' }] };

    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    await expect(storage.writeAutosave(failed, newKey)).resolves.toBe('failed');
    await expect(storage.writeAutosave(failed, key, previous.savedAt)).resolves.toBe('failed');
    expect(put).not.toHaveBeenCalled();
    expect(await readRaw(newKey)).toBeUndefined();
    expect(await readRaw(key)).toEqual(previousRecord);
    await expect(storage.loadAutosave(key, previous.savedAt)).resolves.toMatchObject(previous);

    await expect(storage.writeAutosave(retry, key, previous.savedAt)).resolves.toBe('written');
    await expect(storage.loadAutosave(key, retry.savedAt)).resolves.toMatchObject(retry);
    await expect(storage.listAutosaves()).resolves.toEqual([
      { key, savedAt: retry.savedAt, canvasWidth: 2, canvasHeight: 2, layerCount: 2 },
    ]);
  });

  it('distinguishes invalid write metadata from a stale revision', async () => {
    const key = 'autosave:existing';
    await storage.saveAutosave(project(100), key);
    await expect(storage.writeAutosave(project(NaN), key, 100)).resolves.toBe('failed');
    await expect(storage.writeAutosave(project(200), key, NaN)).resolves.toBe('failed');
    await expect(storage.writeAutosave(project(200), 'manual-project', 100)).resolves.toBe('failed');
    await expect(storage.writeAutosave(project(200), key, 150)).resolves.toBe('stale');
    await expect(readRaw(key)).resolves.toEqual(project(100));
    await expect(readRaw('manual-project')).resolves.toBeUndefined();
  });

  it('does not fork when a checkpoint write runs out of storage and retries the original key', async () => {
    const key = 'autosave:existing';
    await storage.saveAutosave(project(100), key);
    const [entry] = await storage.listAutosaves();
    const { RecoverySession } = await import('../utils/recovery');
    const session = new RecoverySession();
    const source = {
      documentVersion: 1, changeVersion: 1, isDocumentEditPending: false,
      recoverySnapshot: async () => project(200, 'Unsaved edit'),
    };
    session.resume(source, entry);
    source.changeVersion++;

    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Storage is full.', 'QuotaExceededError');
    });
    await expect(session.checkpoint(source)).resolves.toBe(false);
    expect(put).toHaveBeenCalledOnce();
    await expect(storage.listAutosaves()).resolves.toEqual([entry]);
    await expect(readRaw(key)).resolves.toEqual(project(100));

    await expect(session.checkpoint(source)).resolves.toBe(true);
    expect(put).toHaveBeenCalledTimes(2);
    await expect(storage.listAutosaves()).resolves.toEqual([{ ...entry, savedAt: 200 }]);
    await expect(readRaw(key)).resolves.toEqual(project(200, 'Unsaved edit'));
  });

  it('surfaces a listing failure and retries an unsuccessful database open', async () => {
    const open = vi.spyOn(factory, 'open').mockImplementationOnce(() => { throw new Error('IndexedDB unavailable'); });
    await expect(storage.listAutosaves()).rejects.toThrow('IndexedDB unavailable');
    await expect(storage.saveAutosave(project(100), 'autosave:retry')).resolves.toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('settles aborted reads and writes without discarding the previous snapshot', async () => {
    const key = 'autosave:existing';
    await expect(storage.saveAutosave(project(100), key)).resolves.toBe(true);
    const transaction = IDBDatabase.prototype.transaction;
    let abortNext = false;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args) {
      const tx = transaction.apply(this, args);
      if (abortNext) {
        abortNext = false;
        queueMicrotask(() => tx.abort());
      }
      return tx;
    });

    abortNext = true;
    await expect(storage.writeAutosave(project(200), key, 100)).resolves.toBe('failed');
    abortNext = true;
    await expect(storage.clearAutosave(key, 100)).resolves.toBe(false);
    abortNext = true;
    await expect(storage.loadAutosave(key)).resolves.toBeNull();
    abortNext = true;
    await expect(storage.listAutosaves()).rejects.toBeInstanceOf(Error);
    await expect(storage.loadAutosave(key, 100)).resolves.toMatchObject(project(100));
  });
});

describe('legacy recovery listing worker', () => {
  const entry = { key: 'autosave', savedAt: 100, canvasWidth: 2, canvasHeight: 2, layerCount: 1 };

  function installWorkers() {
    const workers: ListingWorker[] = [];
    class ListingWorker {
      onmessage?: (event: { data: unknown }) => void;
      onerror?: (event: ErrorEvent) => void;
      onmessageerror?: () => void;
      postMessage = vi.fn<(keys: string[]) => void>();
      terminate = vi.fn();

      constructor() {
        workers.push(this);
      }

      reply(data: unknown) {
        this.onmessage?.({ data });
      }
    }

    vi.stubGlobal('Worker', ListingWorker);
    return workers;
  }

  it('coalesces both bursts and starts a fresh worker for calls during the first scan', async () => {
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const first = [storage.listAutosaves(), storage.listAutosaves()];
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    const queued = [storage.listAutosaves(), storage.listAutosaves(), storage.listAutosaves()];
    const newer = { ...entry, savedAt: 200 };
    await writeRaw([[entry.key, project(newer.savedAt)]]);
    expect(workers).toHaveLength(1);
    expect(workers[0].postMessage).toHaveBeenCalledExactlyOnceWith([entry.key]);
    workers[0].reply({ entries: [entry], readCount: 1 });
    await expect(Promise.all(first)).resolves.toEqual([[entry], [entry]]);

    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith([entry.key]);
    workers[1].reply({ entries: [newer], readCount: 1 });
    const results = await Promise.all(queued);
    expect(results).toEqual([[newer], [newer], [newer]]);
    results[0][0].savedAt = 300;
    expect(results.slice(1)).toEqual([[newer], [newer]]);
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
  });

  it('uses serial workers with at most 64 keys and sorts the combined results', async () => {
    const all = Array.from({ length: 66 }, (_, i) => ({
      ...entry, key: `autosave:large-${String(i).padStart(2, '0')}`, savedAt: 100 + i % 3,
    }));
    await writeRaw([...all.map(({ key, savedAt }): [string, ProjectFile] => [key, project(savedAt)]),
      ['autosave:', project(900)], ['manual-project', project(901)]]);
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const listing = storage.listAutosaves();
    const keys = all.map(({ key }) => key);

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(workers[0].postMessage).toHaveBeenCalledExactlyOnceWith(keys.slice(0, 64));
    workers[0].reply({ entries: all.slice(0, 1), readCount: 1 });
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith(keys.slice(1, 65));
    expect(workers[0].terminate.mock.invocationCallOrder[0]).toBeLessThan(workers[1].postMessage.mock.invocationCallOrder[0]);
    workers[1].reply({ entries: all.slice(1, 65), readCount: 64 });
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(workers[2].postMessage).toHaveBeenCalledExactlyOnceWith(keys.slice(65));
    expect(workers[1].terminate.mock.invocationCallOrder[0]).toBeLessThan(workers[2].postMessage.mock.invocationCallOrder[0]);
    workers[2].reply({ entries: all.slice(65), readCount: 1 });

    await expect(listing).resolves.toEqual([...all].sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key)));
    expect(workers[2].terminate).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
  });

  it('refreshes a changed key set and rechecks timestamps after another tab changes records', async () => {
    const first = { ...entry, key: 'autosave:a' };
    const changed = { ...entry, key: 'autosave:b', savedAt: 200 };
    const deleted = { ...entry, key: 'autosave:c', savedAt: 300 };
    const newest = { ...changed, savedAt: 400 };
    await writeRaw([[first.key, project(first.savedAt)], [changed.key, project(changed.savedAt)], [deleted.key, project(deleted.savedAt)]]);
    const workers = installWorkers();
    const listing = storage.listAutosaves();
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(workers[0].postMessage).toHaveBeenCalledExactlyOnceWith([first.key, changed.key, deleted.key]);

    await writeRaw([[first.key, project(150)], [changed.key, project(newest.savedAt)], ['autosave:d', project(500)]]);
    await expect(storage.clearAutosave(deleted.key, deleted.savedAt)).resolves.toBe(true);
    workers[0].reply({ entries: [first], readCount: 1 });
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith([changed.key, deleted.key]);
    workers[1].reply({ entries: [newest], readCount: 2 });

    await expect(listing).resolves.toEqual([{ ...entry, key: 'autosave:d', savedAt: 500 }, newest, { ...first, savedAt: 150 }]);
    await expect(storage.clearAutosave(first.key, first.savedAt)).resolves.toBe(false);
    await expect(storage.loadAutosave(first.key, first.savedAt)).resolves.toBeNull();
    await expect(storage.loadAutosave(first.key, 150)).resolves.toMatchObject(project(150));
    expect(workers).toHaveLength(2);
    await expect(storage.loadAutosave(changed.key, changed.savedAt)).resolves.toBeNull();
    await expect(storage.loadAutosave(changed.key, newest.savedAt)).resolves.toMatchObject(project(newest.savedAt));
    await expect(storage.loadAutosave(deleted.key, deleted.savedAt)).resolves.toBeNull();
  });

  it.each(['skipped keys', 'sparse rows'])('restarts an unchanged listing for %s', async mode => {
    const later = { ...entry, key: 'autosave:z', savedAt: 200 };
    await writeRaw([[entry.key, project(entry.savedAt)], [later.key, project(later.savedAt)]]);
    const workers = installWorkers();
    const listing = storage.listAutosaves();
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    expect(workers[0].postMessage).toHaveBeenCalledExactlyOnceWith([entry.key, later.key]);
    const entries = mode === 'skipped keys' ? [] : new Array<typeof entry>(2);
    workers[0].reply({ entries, readCount: 2 });
    await expect(listing).resolves.toEqual([later, entry]);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
  });

  it.each(['startup fails', 'zero progress', 'too much progress', 'fractional progress', 'wrong key', 'malformed row'])(
    'discards a partial worker scan and reads fresh records on the page when %s', async mode => {
      const first = { ...entry, key: 'autosave:a' };
      const second = { ...entry, key: 'autosave:b', savedAt: 200 };
      const updated = { ...first, savedAt: 300 };
      const added = { ...entry, key: 'autosave:c', savedAt: 400 };
      await writeRaw([[first.key, project(first.savedAt)], [second.key, project(second.savedAt)]]);
      const workers = installWorkers();
      const listing = storage.listAutosaves();
      await vi.waitFor(() => expect(workers).toHaveLength(1));
      await writeRaw([[updated.key, project(updated.savedAt)], [added.key, project(added.savedAt)]]);
      await expect(storage.clearAutosave(second.key, second.savedAt)).resolves.toBe(true);
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');
      workers[0].reply({ entries: [first], readCount: 1 });
      await vi.waitFor(() => expect(workers).toHaveLength(2));
      expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith([second.key]);

      if (mode === 'startup fails') workers[1].onerror?.(new ErrorEvent('error', { cancelable: true }));
      else if (mode === 'wrong key') workers[1].reply({ entries: [first], readCount: 1 });
      else if (mode === 'malformed row') workers[1].reply({ entries: [null as unknown as typeof entry], readCount: 1 });
      else workers[1].reply({ entries: [], readCount: mode === 'zero progress' ? 0 : mode === 'too much progress' ? 2 : 0.5 });

      await expect(listing).resolves.toEqual([added, updated]);
      expect(get.mock.calls).toEqual([[updated.key], [added.key]]);
      expect(workers[1].terminate.mock.invocationCallOrder[0]).toBeLessThan(get.mock.invocationCallOrder[0]);
    },
  );

  it.each(['unavailable', 'constructor fails'])('scans on the page if Worker is %s', async mode => {
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    if (mode === 'constructor fails') {
      vi.stubGlobal('Worker', class {
        constructor() { throw new Error('Worker startup denied'); }
      });
    }
    await expect(storage.listAutosaves()).resolves.toEqual([entry]);
    expect(get.mock.calls).toEqual([[entry.key]]);
  });

  it.each(['error', 'messageerror', 'no result'])('terminates before falling back on %s', async mode => {
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const listing = storage.listAutosaves();
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const [worker] = workers;

    if (mode === 'error') {
      const event = new ErrorEvent('error', { cancelable: true });
      worker.onerror?.(event);
      expect(event.defaultPrevented).toBe(true);
    } else if (mode === 'messageerror') {
      worker.onmessageerror?.();
    } else {
      worker.reply(null);
    }

    await expect(listing).resolves.toEqual([entry]);
    expect(get.mock.calls).toEqual([[entry.key]]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.terminate.mock.invocationCallOrder[0]).toBeLessThan(get.mock.invocationCallOrder[0]);
  });

  it('terminates a stalled worker, clears its timeout and falls back once', async () => {
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const listing = storage.listAutosaves();
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    await vi.advanceTimersToNextTimerAsync();

    await expect(listing).resolves.toEqual([entry]);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(get.mock.calls).toEqual([[entry.key]]);
  });

  it('clears a completed worker timeout and propagates transaction errors without a second scan', async () => {
    const later = { ...entry, key: 'autosave:later', savedAt: 200 };
    await writeRaw([[entry.key, project(entry.savedAt)], [later.key, project(later.savedAt)]]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const rejected = expect(storage.listAutosaves()).rejects.toThrow('Read transaction aborted');
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const next = storage.listAutosaves();
    workers[0].reply({ entries: [entry], readCount: 1 });
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(workers[1].postMessage).toHaveBeenCalledExactlyOnceWith([later.key]);
    workers[1].reply({ error: 'Read transaction aborted' });
    await rejected;
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].terminate).toHaveBeenCalledOnce();

    expect(workers[2].postMessage).toHaveBeenCalledExactlyOnceWith([entry.key, later.key]);
    workers[2].reply({ entries: [entry, later], readCount: 2 });
    await expect(next).resolves.toEqual([later, entry]);
    expect(workers[2].terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps indexed profiles on the page, including mixed records', async () => {
    const indexed = { ...entry, key: 'autosave:indexed', savedAt: 200 };
    expect(await storage.saveAutosave(maskedProject(indexed.savedAt), indexed.key)).toBe(true);
    await writeRaw([[entry.key, project(entry.savedAt)]]);
    const workers = installWorkers();
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');

    await expect(storage.listAutosaves()).resolves.toEqual([indexed, entry]);
    expect(workers).toHaveLength(0);
    expect(transaction.mock.calls).toEqual([['projects', 'readonly']]);
    expect(get.mock.calls).toEqual([[entry.key]]);
  });

  async function runListingWorker(keys: string[]) {
    const postMessage = vi.fn<(result: RecoveryListingResult) => void>();
    const workerClose = vi.fn();
    const done = new Promise<void>(resolve => workerClose.mockImplementation(resolve));
    const worker: { postMessage: typeof postMessage; close: typeof workerClose; onmessage?: (event: MessageEvent<string[]>) => void } = {
      postMessage, close: workerClose,
    };
    vi.stubGlobal('self', worker);

    await import('../utils/recovery-listing.worker');
    if (!worker.onmessage) throw new Error('Recovery listing worker did not register a handler');
    worker.onmessage(new MessageEvent('message', { data: keys }));
    await done;
    return { postMessage, workerClose };
  }

  it('closes before posting read-order metadata at the inclusive paint and mask byte threshold', async () => {
    const newer = { ...entry, key: 'autosave:new', savedAt: 200 };
    const laterKey = 'autosave:later';
    const first = project(entry.savedAt);
    first.layers[0].dataUrl = png.padEnd(512 * 1024);
    const second = project(newer.savedAt);
    Object.assign(second.layers[0], { dataUrl: png.padEnd(256 * 1024), maskDataUrl: png.padEnd(256 * 1024), maskEnabled: false });
    await writeRaw([[entry.key, first], [newer.key, second], [laterKey, project(300)]]);
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const close = vi.spyOn(IDBDatabase.prototype, 'close');
    const { postMessage, workerClose } = await runListingWorker([entry.key, newer.key, laterKey]);

    expect(transaction.mock.calls).toEqual([['projects', 'readonly']]);
    expect(get.mock.calls).toEqual([[entry.key], [newer.key]]);
    expect(postMessage.mock.calls).toEqual([[{ entries: [entry, newer], readCount: 2 }]]);
    expect(close).toHaveBeenCalledOnce();
    expect(workerClose).toHaveBeenCalledOnce();
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(postMessage.mock.invocationCallOrder[0]);
    expect(postMessage.mock.invocationCallOrder[0]).toBeLessThan(workerClose.mock.invocationCallOrder[0]);
  });

  it.each(['invalid', 'missing'])('counts a %s record as read and stops before the next key', async mode => {
    const badKey = 'autosave:bad';
    const later = { ...entry, key: 'autosave:later', savedAt: 200 };
    await writeRaw([[entry.key, project(entry.savedAt)], [later.key, project(later.savedAt)]]);
    if (mode === 'invalid') await writeRaw([[badKey, { ...project(300), version: 99 }]]);
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    const close = vi.spyOn(IDBDatabase.prototype, 'close');
    const { postMessage, workerClose } = await runListingWorker([later.key, badKey, entry.key]);

    expect(get.mock.calls).toEqual([[later.key], [badKey]]);
    expect(postMessage.mock.calls).toEqual([[{ entries: [later], readCount: 2 }]]);
    expect(close).toHaveBeenCalledOnce();
    expect(workerClose).toHaveBeenCalledOnce();
  });

  it.each([
    { type: 'empty', keys: [] },
    { type: 'oversized', keys: Array.from({ length: 65 }, (_, i) => `autosave:${i}`) },
    { type: 'out-of-scope', keys: [entry.key, 'manual-project'] },
  ])('rejects an $type request before opening IndexedDB', async ({ keys }) => {
    const open = vi.spyOn(factory, 'open');
    const { postMessage, workerClose } = await runListingWorker(keys);

    expect(open).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(null);
    expect(workerClose).toHaveBeenCalledOnce();
  });
});
