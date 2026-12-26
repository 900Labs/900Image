import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { paintReader, switchProbe } from './recovery-switch-profile.mjs';
import { diagnosticRead, memoryTelemetry, reportSaveProfile, reportSaveRetention, saveRetentionProbe } from './memory-telemetry.mjs';

const args = new Set(process.argv.slice(2));
const flags = ['--full', '--existing', '--memory', '--check-reads', '--chrome', '--persistent',
  '--history', '--profile-save', '--profile-switch', '--expect-bitmaps', '--paint', '--heap', '--direct', '--repeat',
  '--late-alpha', '--binary-mask', '--vary-rgb', '--wide-rgb', '--noise-rgb', '--retry-redo', '--save-retention', '--trace-retention',
  '--expect-save-worker', '--expect-page-save', '--hold-save', '--no-list-worker', '--no-restore-worker',
  '--no-save-worker', '--no-workers'];
for (const flag of args) assert(flags.includes(flag), 'Unexpected flag ' + flag);
const existing = args.has('--existing');
const history = args.has('--history');
// A 2048-square mask reaches the 16 MiB history threshold.
// The extra noise in all three channels can exceed 80 MiB at 4000 square.
const noiseRgb = args.has('--noise-rgb');
const expectSaveWorker = args.has('--expect-save-worker');
const expectPageSave = args.has('--expect-page-save');
// Exercise the large-save threshold in CI without the 16 MP stress fixture.
const size = args.has('--full') ? (noiseRgb ? 3600 : 4000) : expectSaveWorker || expectPageSave ? 3000 : history ? 2048 : 768;
const sampled = args.has('--memory');
const profileSave = args.has('--profile-save');
const profileSwitch = args.has('--profile-switch');
const expectBitmaps = args.has('--expect-bitmaps');
const paint = args.has('--paint');
const heap = args.has('--heap');
const lateAlpha = args.has('--late-alpha');
const binaryMask = args.has('--binary-mask');
const varyRgb = args.has('--vary-rgb');
const wideRgb = args.has('--wide-rgb');
const direct = args.has('--direct');
const repeat = args.has('--repeat');
const retryRedo = args.has('--retry-redo');
const saveRetention = args.has('--save-retention');
const traceRetention = args.has('--trace-retention');
assert(!traceRetention || saveRetention, 'Use --trace-retention with --save-retention');
const holdSave = args.has('--hold-save');
const noListWorker = args.has('--no-list-worker');
const noRestoreWorker = args.has('--no-restore-worker');
const noSaveWorker = args.has('--no-save-worker');
const noWorkers = args.has('--no-workers');
const largeRestore = size * size >= 8_000_000;
const restoreInWorker = largeRestore && !noRestoreWorker && !noWorkers;
assert(!expectSaveWorker || (history && !profileSave && !binaryMask), 'Use --expect-save-worker with --history and without --profile-save or --binary-mask');
assert(!expectPageSave || ((noWorkers || noSaveWorker) && !expectSaveWorker && !profileSave && !binaryMask),
  'Use --expect-page-save with --no-workers or --no-save-worker and without --expect-save-worker, --profile-save or --binary-mask');
assert(!noSaveWorker || (expectPageSave && !noWorkers), 'Use --no-save-worker with --expect-page-save and without --no-workers');
assert(!holdSave || (expectSaveWorker && !sampled && !heap && !profileSwitch),
  'Use --hold-save with --expect-save-worker and no memory or profiling flags');
assert(!saveRetention || (sampled && history && paint && !heap && !profileSave && !profileSwitch && !retryRedo),
  'Use --save-retention with --memory --history --paint and without --heap, profiles or --retry-redo');
assert(!retryRedo || (history && !binaryMask && !sampled && !heap && !profileSwitch && !profileSave),
  'Use --retry-redo with ordinary --history and no profiles');
assert(!heap || !(sampled || profileSave || profileSwitch), 'Forced collection must run separately from memory and timing measurements');
assert(!expectBitmaps || profileSwitch, 'Use --expect-bitmaps with --profile-switch');
assert(!profileSwitch || !sampled, 'Run the switch profile separately from container memory measurements');
assert(!(direct && repeat), 'Use either --direct or --repeat');
assert(!repeat || existing, 'Use --repeat with --existing');
assert(!noListWorker || existing, 'Use --no-list-worker with --existing');
assert(!binaryMask || (history && !args.has('--full')), 'Use --binary-mask with --history and without --full');
assert([varyRgb, wideRgb, noiseRgb].filter(Boolean).length <= 1, 'Choose one RGB fixture');
assert(!noRestoreWorker || largeRestore, 'Use --no-restore-worker with --full or a large Save check');
assert(!noWorkers || !(noListWorker || noRestoreWorker || expectSaveWorker || profileSave || profileSwitch),
  'Use --no-workers separately from worker-specific checks, --profile-save and --profile-switch');
const trace = sampled || args.has('--check-reads') || direct || repeat || noListWorker || noRestoreWorker || noWorkers;
const mode = existing ? 'existing' : 'indexed';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const memory = memoryTelemetry(mode, sampled);

// Include the full layer, mask, dimensions, and editability flags in the
// comparison. Only the final save timestamp changes across downloads.
async function projectHash(path) {
  const hash = createHash('sha256');
  let tail = '';
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    const text = tail + chunk;
    hash.update(text.slice(0, -48));
    tail = text.slice(-48);
  }
  assert.match(tail, /,"savedAt":\d+}$/);
  return hash.update(tail.replace(/,"savedAt":\d+}$/, '}')).digest('hex');
}

// Build each fixture in its own tab. The editor sees a normal Load and a
// periodic save. No test code inserts a project or an index entry into storage.
async function generate(page, number) {
  const [download, chars] = await Promise.all([page.waitForEvent('download'), page.evaluate(({ size, number, lateAlpha, binaryMask, varyRgb, wideRgb, noiseRgb }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(size, size);
    let seed = 41 + number;
    // Keep the 4000-square benchmark identical across builds and use both
    // common mask colors for the 2048-square history checks.
    const graded = size === 2048 && !binaryMask;
    const maskRgb = size === 2048 && number === 2 ? 0 : 255;
    function png(mask) {
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        pixels.data[i] = mask ? maskRgb : seed & 255;
        pixels.data[i + 1] = mask ? maskRgb : (seed >>> 8) & 255;
        // The original benchmark has constant blue. Vary it across columns
        // to cover 32 blue values while staying below the project limit.
        pixels.data[i + 2] = mask ? maskRgb : number * 53 + (varyRgb ? (i >> 2) & 31 : 0);
        pixels.data[i + 3] = mask && graded ? seed & 255 : mask && seed < 0 ? 0 : 255;
        // Unlike the ramp, the third channel here has no short repeated pattern.
        if (noiseRgb && !mask) pixels.data[i + 2] = (seed >>> 16) & 255;
        if (wideRgb && !mask) {
          // A repeating ramp compresses well, while every row covers 0–255
          // in blue and has both endpoints in the other two channels.
          const blue = (i >> 2) & 255;
          pixels.data[i + 2] = blue;
          if (blue === 0 || blue === 255) {
            pixels.data[i] = blue;
            pixels.data[i + 1] = blue;
          }
        }
      }
      // Exercise a mostly opaque photo that needs alpha only in its last strip.
      if (!mask && lateAlpha) pixels.data.set([200, 67, 37, 128], pixels.data.length - 4);
      // The first two binary masks use only alpha 0/255. The third must also
      // preserve the sole graded pixel after the last history strip is read.
      if (mask && binaryMask && number === 3) pixels.data[pixels.data.length - 1] = 128;
      ctx.putImageData(pixels, 0, 0);
      return canvas.toDataURL();
    }
    const layer = {
      id: 'layer-' + number, name: 'Texture ' + number, dataUrl: png(false),
      width: size, height: size, x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal',
      maskDataUrl: png(true), maskEnabled: true, isAdjustment: false, adjustmentValues: null,
    };
    const file = new Blob([JSON.stringify({
      version: 1, canvasWidth: size, canvasHeight: size,
      activeLayerId: layer.id, layers: [layer], savedAt: 1,
    })], { type: 'application/json' });
    if (file.size > 80 * 1024 * 1024) throw Error('Fixture exceeds the project limit');
    const link = document.createElement('a');
    link.download = 'texture-' + number + '.json';
    link.href = URL.createObjectURL(file);
    link.click();
    return layer.dataUrl.length + layer.maskDataUrl.length;
  }, { size, number, lateAlpha, binaryMask, varyRgb, wideRgb, noiseRgb })]);
  assert(chars >= 1024 * 1024);
  return { path: await download.path(), chars };
}

async function waitForSave(page, count) {
  const end = Date.now() + 60000;
  for (;;) {
    const total = await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('900image', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction('projects').objectStore('projects').count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        db.close();
      };
    }));
    if (total === count) return;
    assert(total < count && Date.now() < end, 'Unexpected checkpoint count ' + total);
    await new Promise(resolve => setTimeout(resolve, 125));
  }
}

// Observe values already requested by the editor without causing extra reads.
// Count embedded PNG characters rather than estimating browser heap usage.
function observeReads() {
  window.reads = [];
  for (const [type, field] of [[IDBRequest, 'result'], [IDBCursorWithValue, 'value']]) {
    const descriptor = Object.getOwnPropertyDescriptor(type.prototype, field);
    Object.defineProperty(type.prototype, field, {
      ...descriptor,
      get() {
        const value = descriptor.get.call(this);
        for (const project of Array.isArray(value) ? value : [value]) {
          if (!project?.layers) continue;
          window.reads.push(project.layers.reduce((n, layer) => n + layer.dataUrl.length + (layer.maskDataUrl?.length ?? 0), 0));
        }
        return value;
      },
    });
  }
}

// Use local ordinals to compare keys without returning them to Node. Let
// application handlers receive messages and terminate workers without delays.
function observeListWorker({ disabled, size }) {
  const NativeWorker = window.Worker;
  const records = [];
  const keyOrdinals = new Map();
  let activeWorkers = 0;
  function keyOrdinal(key) {
    if (!keyOrdinals.has(key)) keyOrdinals.set(key, keyOrdinals.size);
    return keyOrdinals.get(key);
  }
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      const listing = /\/recovery-listing\.worker-[^/]+\.js$/.test(new URL(url, location.href).pathname);
      if (listing && disabled) {
        records.push({ blocked: true, replies: [], terminated: 0 });
        throw new DOMException('Recovery listing worker disabled for this test', 'NotSupportedError');
      }
      super(url, options);
      if (!listing) return;
      const record = { overlapped: activeWorkers !== 0, events: [] };
      activeWorkers++;
      records.push(record);
      const postMessage = this.postMessage;
      this.postMessage = function (keys) {
        const valid = Array.isArray(keys) && keys.length >= 1 && keys.length <= 64 &&
          keys.every(key => typeof key === 'string');
        record.events.push({ request: valid ? keys.map(keyOrdinal) : null });
        return postMessage.apply(this, arguments);
      };
      this.addEventListener('message', ({ data }) => {
        const entries = data?.entries;
        const metadataOnly = Array.isArray(entries) && entries.length <= 64 &&
          Object.keys(data).sort().join(',') === 'entries,readCount' &&
          entries.every(entry => entry && typeof entry === 'object' &&
            Object.keys(entry).sort().join(',') === 'canvasHeight,canvasWidth,key,layerCount,savedAt' &&
            typeof entry.key === 'string' && Number.isFinite(entry.savedAt) && entry.layerCount === 1 &&
            entry.canvasWidth === size && entry.canvasHeight === size);
        record.events.push({
          reply: metadataOnly ? entries.map(({ key }) => keyOrdinal(key)) : null,
          readCount: Number.isSafeInteger(data?.readCount) ? data.readCount : null,
        });
      });
      const terminate = this.terminate;
      let terminated = false;
      this.terminate = function () {
        const result = terminate.apply(this, arguments);
        if (!terminated) activeWorkers--;
        terminated = true;
        record.events.push('terminated');
        return result;
      };
    }
  };
  window.takeListWorkerRecords = () => {
    keyOrdinals.clear();
    return records.splice(0);
  };
}

function observeRestoreWorker({ disabled, size }) {
  const NativeWorker = window.Worker;
  const records = [];
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      const restore = /\/recovery-image\.worker-[^/]+\.js$/.test(new URL(url, location.href).pathname);
      if (restore && disabled) {
        records.push({ blocked: true });
        throw new DOMException('Recovery image worker disabled for this test', 'NotSupportedError');
      }
      super(url, options);
      if (!restore) return;
      const record = { requests: 0, replies: [], terminated: 0 };
      records.push(record);
      const post = this.postMessage, terminate = this.terminate;
      this.postMessage = function (message) {
        if (typeof message?.key === 'string' && Number.isFinite(message.savedAt)) record.requests++;
        return post.apply(this, arguments);
      };
      this.addEventListener('message', ({ data }) => {
        const layer = data?.layers?.[0];
        const full = value => value instanceof ImageBitmap && value.width === size && value.height === size;
        record.replies.push(layer && !('dataUrl' in layer) && !('maskDataUrl' in layer) &&
          full(layer.paint) && full(layer.mask) ? 'paint-and-mask' : 'unexpected');
      });
      this.terminate = function () {
        record.terminated++;
        return terminate.apply(this, arguments);
      };
    }
  };
  window.takeRestoreWorkerRecords = () => records.splice(0);
}

async function checkReads(page, phase, expected, checkList = false) {
  if (!trace) return;
  const { reads, workers, workerPresent } = await page.evaluate(({ checkList, noWorkers }) => ({
    reads: window.reads.splice(0),
    workers: noWorkers ? undefined : checkList ? window.takeListWorkerRecords() : window.takeRestoreWorkerRecords(),
    workerPresent: 'Worker' in window,
  }), { checkList, noWorkers });
  console.log(phase, 'projects_read=' + reads.length, 'png_chars=' + reads.reduce((a, b) => a + b, 0));
  assert.deepEqual(reads.sort(), [...expected].sort(), phase);
  if (noWorkers) {
    assert(!workerPresent, 'Worker API must be absent during ' + phase);
    console.log(phase, checkList ? 'list_worker=api-unavailable' : 'restore_worker=api-unavailable');
    return;
  }
  if (!checkList) {
    const expectedWorker = noRestoreWorker ? { blocked: true } :
      { requests: 1, replies: ['paint-and-mask'], terminated: 1 };
    assert.deepEqual(workers, largeRestore ? [expectedWorker] : [], 'Restore worker lifecycle for ' + phase);
    if (largeRestore) console.log(phase, 'restore_worker=' + (noRestoreWorker ? 'constructor-fallback' : 'bitmaps-terminated'));
    return;
  }
  let expectedWorkers = [];
  if (noListWorker) expectedWorkers = [{ blocked: true, replies: [], terminated: 0 }];
  else if (existing) {
    // Each worker reads the first remaining key in this all-large fixture.
    expectedWorkers = [[0, 1, 2], [1, 2], [2]].map(request => ({
      overlapped: false,
      events: [{ request }, { reply: [request[0]], readCount: 1 }, 'terminated'],
    }));
  }
  assert.deepEqual(workers, expectedWorkers, 'Recovery listing worker lifecycle for ' + phase);
  console.log(phase, 'list_worker=' + (noListWorker ? 'constructor-fallback' : existing ? 'metadata-terminated' : 'unused'));
  if (existing && !noListWorker) console.log(phase, 'list_worker_batches=3', 'list_worker_records_read=3');
}

// Chromium reports ArrayBuffers and external strings separately from the JS
// heap. This diagnostic intentionally changes collection timing in the reader.
async function inspectReader(session, phase) {
  if (!session) return;
  const before = await session.send('Runtime.getHeapUsage');
  await session.send('HeapProfiler.collectGarbage');
  const after = await session.send('Runtime.getHeapUsage');
  for (const { usedSize, backingStorageSize } of [before, after]) {
    assert(Number.isFinite(usedSize) && Number.isFinite(backingStorageSize), 'Missing Chromium heap counters');
  }
  console.log(mode, phase, 'heap_before=' + before.usedSize, 'heap_after=' + after.usedSize,
    'backing_before=' + before.backingStorageSize, 'backing_after=' + after.backingStorageSize);
}

// Instrument only the save worker and keep no references to transferred payloads.
// The Vite production build names it project-save.worker-<hash>.js.
function observeSaveWorker() {
  const NativeWorker = window.Worker;
  const records = [];
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      if (!/\/project-save\.worker-[^/]+\.js$/.test(new URL(url, location.href).pathname)) return;
      const record = { posts: [], blobs: 0, terminated: 0 };
      records.push(record);
      this.addEventListener('message', event => {
        if (window.holdSaveReply) {
          window.holdSaveReply = false;
          event.stopImmediatePropagation();
          window.resumeSave = () => {
            delete window.resumeSave;
            this.dispatchEvent(new MessageEvent('message', { data: event.data }));
          };
          return;
        }
        if (event.data instanceof Blob && event.data.type === 'application/json') record.blobs++;
      });
      const postMessage = this.postMessage;
      this.postMessage = function (message, transferOrOptions) {
        const transfers = Array.isArray(transferOrOptions) ? transferOrOptions : transferOrOptions?.transfer ?? [];
        const bitmapCount = transfers.filter(item => item instanceof ImageBitmap).length;
        const transferCount = transfers.length;
        const result = postMessage.apply(this, arguments);
        record.posts.push({ bitmapCount, transferCount });
        return result;
      };
      const terminate = this.terminate;
      this.terminate = function () {
        const result = terminate.apply(this, arguments);
        record.terminated++;
        return result;
      };
    }
  };
  window.takeSaveWorkerRecords = () => records.splice(0);
}

function observePageSave({ size, blockSaveWorker }) {
  let record;
  window.startPageSaveTrace = () => { record = { encodes: [], dataUrlEncodes: 0, blockedWorkers: 0 }; };
  window.takePageSaveTrace = () => {
    const finished = record;
    record = undefined;
    return finished;
  };
  const convertToBlob = OffscreenCanvas.prototype.convertToBlob;
  OffscreenCanvas.prototype.convertToBlob = function (options) {
    const attempt = record;
    if (!attempt) return convertToBlob.apply(this, arguments);
    const fullPng = this.width === size && this.height === size && options?.type === 'image/png';
    attempt.encodes.push(fullPng && navigator.userActivation?.isActive ? 'active-png-start' : 'unexpected-start');
    const encoded = convertToBlob.apply(this, arguments);
    encoded.then(
      blob => attempt.encodes.push(blob.type === 'image/png' && blob.size > 0 ? 'png-complete' : 'unexpected-blob'),
      () => attempt.encodes.push('encode-failed'),
    );
    return encoded;
  };
  const toDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function () {
    if (record && this.width === size && this.height === size) record.dataUrlEncodes++;
    return toDataURL.apply(this, arguments);
  };
  if (!blockSaveWorker) return;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      if (/\/project-save\.worker-[^/]+\.js$/.test(new URL(url, location.href).pathname)) {
        if (record) record.blockedWorkers++;
        throw new DOMException('Save worker disabled for this test', 'NotSupportedError');
      }
      super(url, options);
    }
  };
}

const expectedEvents = ['png-1-start', 'png-1-end', 'png-2-start', 'png-2-end', 'download-start'];

// The legacy path encodes paint then mask on the page. A worker encodes both
// PNGs and assembles the JSON in one interval, bounded by the two messages.
function observeSave({ size, marker }) {
  const toDataURL = HTMLCanvasElement.prototype.toDataURL;
  const createObjectURL = URL.createObjectURL;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      if (!/\/project-save\.worker-[^/]+\.js$/.test(new URL(url, location.href).pathname)) return;
      console.debug(marker, 'worker-start');
      const post = this.postMessage;
      this.postMessage = function () {
        console.debug(marker, 'bitmaps-ready');
        return post.apply(this, arguments);
      };
      this.addEventListener('message', event => {
        if (event.data instanceof Blob) console.debug(marker, 'worker-result');
      });
    }
  };
  let encodes = 0;
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    if (args[0] !== 'image/png' || this.width !== size || this.height !== size) return toDataURL.apply(this, args);
    const encode = 'png-' + ++encodes;
    console.debug(marker, encode + '-start');
    try { return toDataURL.apply(this, args); }
    finally { console.debug(marker, encode + '-end'); }
  };
  URL.createObjectURL = function (...args) {
    if (args[0]?.type === 'application/json') console.debug(marker, 'download-start');
    return createObjectURL.apply(this, args);
  };
  window.stopChooserSaveProfile = () => {
    window.Worker = NativeWorker;
    HTMLCanvasElement.prototype.toDataURL = toDataURL;
    URL.createObjectURL = createObjectURL;
    delete window.stopChooserSaveProfile;
  };
}

async function profileProbe(reader, label) {
  const session = await reader.context().newCDPSession(reader);
  // Runtime.enable can replay previous console messages for the reader tab.
  const marker = '900image-chooser-save-profile-' + label;
  const events = [];
  session.on('Runtime.consoleAPICalled', ({ args, timestamp }) => {
    // CDP stamps each call in epoch milliseconds in Chromium, independently
    // of delivery to Node or the paused Playwright clock in the page.
    if (args[0]?.value === marker && events.length <= expectedEvents.length) {
      events.push({ name: args[1]?.value, timestamp });
    }
  });
  await session.send('Runtime.enable');
  await reader.evaluate(observeSave, { size, marker });
  return {
    async intervals(started, completed) {
      const { exceptionDetails } = await session.send('Runtime.evaluate', { expression: 'window.stopChooserSaveProfile()' });
      assert(!exceptionDetails, 'Save profile could not restore the browser APIs');
      const worker = events[0]?.name === 'worker-start';
      assert.deepEqual(events.map(event => event.name), worker
        ? ['worker-start', 'bitmaps-ready', 'worker-result', 'download-start'] : expectedEvents);
      // The Node completion read has millisecond resolution. Keep samples
      // outside its uncertain final millisecond, including the stop() read.
      const times = [started, ...events.map(({ timestamp }) => timestamp), completed + 1];
      assert(times.every((time, index) => Number.isFinite(time) && (index === 0 || time >= times[index - 1])),
        'Save profile timestamps must be ordered in the same clock');
      if (worker) {
        const [, start, ready, result, download] = times;
        assert(ready < result, 'Worker must spend time encoding the project');
        return [
          ['bitmap-capture', start, ready],
          ['worker-png-json', ready, result],
          ['blob-handoff', result, download],
          ['handoff-to-completion', download, Math.max(download, completed)],
        ];
      }
      const [, layerStart, layerEnd, maskStart, maskEnd, downloadStart] = times;
      assert(layerStart < layerEnd && maskStart < maskEnd, 'Save profile must observe elapsed PNG encoding time');
      return [
        ['png-layer', layerStart, layerEnd],
        ['png-mask', maskStart, maskEnd],
        // Includes the metadata and size checks between encoding and handoff.
        ['json-blob', maskEnd, downloadStart],
        ['handoff-to-completion', downloadStart, Math.max(downloadStart, completed)],
      ];
    },
    detach: () => session.detach(),
  };
}

// A failed mask allocation must stop Redo before it reads the live pixels.
// A failed paint upload must also release the mask that was already rebuilt.
async function verifyRedoRetry(reader, project) {
  const alerts = reader.getByRole('alert').filter({ hasText: 'Could not restore this step.' });
  for (const stage of ['mask', 'paint', 'context loss']) {
    await reader.evaluate(({ size, stage }) => {
      const canvas = HTMLCanvasElement.prototype;
      const context = CanvasRenderingContext2D.prototype;
      const { getContext } = canvas;
      const { getImageData, putImageData } = context;
      let mask, paint, rejected = false, reads = 0, maskRows = 0;
      canvas.getContext = function (type, options) {
        if (type === '2d' && this.width === size && this.height === size) {
          if (options?.colorSpace && !options.willReadFrequently) {
            mask = this;
            if (stage === 'mask') {
              rejected = true;
              return null;
            }
          } else paint = this;
        }
        return getContext.apply(this, arguments);
      };
      context.getImageData = function (...args) {
        if (this.canvas.width === size && this.canvas.height === size) reads++;
        return getImageData.apply(this, args);
      };
      context.putImageData = function (...args) {
        if (this.canvas === paint && stage === 'paint') {
          rejected = true;
          throw new Error('Rejected history paint upload');
        }
        const result = putImageData.apply(this, args);
        if (this.canvas === mask) maskRows += args[6] ?? args[0].height;
        if (this.canvas === mask && stage === 'context loss' && maskRows === size) {
          this.isContextLost = () => { rejected = true; return true; };
        }
        return result;
      };
      window.finishHistoryFailure = () => {
        canvas.getContext = getContext;
        context.getImageData = getImageData;
        context.putImageData = putImageData;
        delete window.finishHistoryFailure;
        const released = target => target?.width === 0 && target.height === 0;
        return { rejected, reads, maskRows, maskReleased: released(mask),
          paintAllocated: !!paint, paintReleased: released(paint) };
      };
    }, { size, stage });
    const previousAlerts = await alerts.count();
    await button(reader, 'Redo').click();
    const result = await reader.evaluate(() => window.finishHistoryFailure());
    assert(result.rejected && result.maskReleased, 'Redo must release its staged mask');
    if (stage === 'mask') {
      assert(!result.paintAllocated && result.reads === 0, 'Mask failure must precede pixel reads and paint allocation');
    } else {
      assert(result.maskRows === size && result.reads > 0 && result.paintReleased,
        'Failed staging must release both canvases after mask reconstruction and outgoing reads');
    }
    await alerts.nth(previousAlerts).waitFor({ timeout: 5000 });
    assert(await button(reader, 'Undo').isEnabled());
    assert(await button(reader, 'Redo').isEnabled());
    await verifySave(reader, project, 'failed-Redo-' + stage);
    console.log(mode, 'failed Redo kept both controls and the previous download intact', { stage });
  }
}

async function checkPendingSave(reader) {
  await reader.evaluate(() => { window.holdSaveReply = true; });
  await button(reader, 'Save').click();
  await reader.waitForFunction(() => !!window.resumeSave, null, { polling: 50 });
  for (const name of ['Save', 'Undo', 'Redo']) assert(await button(reader, name).isDisabled(), name);
  for (const key of ['Control+y', 'Control+z', 'Control+s']) {
    await reader.keyboard.press(key);
    assert(await reader.getByText('Texture 2', { exact: true }).isVisible(), 'A pending Save must keep the Undo document');
  }
  await reader.evaluate(() => window.resumeSave());
  console.log(mode, 'held Save blocked concurrent Save, Undo and Redo');
}

async function verifySave(reader, project, label, retention) {
  const probe = profileSave ? await profileProbe(reader, label) : undefined;
  const traceThirdSave = retention && label === 3;
  if (expectPageSave) await reader.evaluate(() => window.startPageSaveTrace());
  if (traceRetention) await reader.evaluate(() => { window.saveAlertSeen = false; });
  if (traceThirdSave) await retention('save-3-before-click');
  if (probe) memory.startProfile();
  // Keep the ordinary save/download-event boundary for matched runs.
  memory.phase('save-' + label);
  let waitingForDownload = false;
  try {
    const started = probe && Date.now();
    const start = performance.now();
    const event = reader.waitForEvent('download');
    const click = holdSave && label === 'Undo' ? checkPendingSave(reader) : button(reader, 'Save').click();
    const [download] = await Promise.all([event,
      traceRetention ? click.then(() => { waitingForDownload = true; }) : click]);
    waitingForDownload = false;
    const elapsed = Math.round(performance.now() - start);
    let path;
    if (probe) {
      memory.phase('download-complete-' + label);
      path = await download.path();
      const completed = Date.now();
      memory.stop();
      const samples = memory.finishProfile();
      const intervals = await probe.intervals(started, completed);
      reportSaveProfile(mode, label, intervals, samples);
    }
    memory.phase('verify-' + label);
    if (sampled) console.log(mode, 'save-' + label, 'download_event_ms=' + elapsed);
    if (traceThirdSave) {
      await retention('save-3-download-event');
      path = await download.path();
      await retention('save-3-file-complete');
    }
    assert.equal(await projectHash(path ?? await download.path()), project.hash, 'Project and mask must match after ' + label);
    await download.delete();
    const verified = retention ? await retention(traceThirdSave ? 'save-3-verified' : 'undo-save-verified') : undefined;
    if (expectSaveWorker) {
      const records = await reader.evaluate(() => window.takeSaveWorkerRecords());
      assert.deepEqual(records, [{ posts: [{ bitmapCount: 2, transferCount: 2 }], blobs: 1, terminated: 1 }],
        'Each Save must transfer two ImageBitmaps to a save worker, receive a JSON Blob and terminate it');
      console.log(mode, 'save-worker', label, 'two ImageBitmaps transferred, JSON Blob returned, worker terminated');
    }
    if (expectPageSave) {
      const record = await reader.evaluate(() => window.takePageSaveTrace());
      assert.deepEqual(record, {
        encodes: ['active-png-start', 'png-complete', 'active-png-start', 'png-complete'],
        dataUrlEncodes: 0,
        blockedWorkers: noSaveWorker ? 1 : 0,
      }, 'Expected two sequential page PNG encodes under user activation for Save ' + label);
      console.log(mode, 'page-save', label, 'png_encodes=2', 'data_url_encodes=0', 'blocked_workers=' + record.blockedWorkers);
    }
    return verified;
  } catch (error) {
    if (waitingForDownload && error.name === 'TimeoutError') {
      const seen = await diagnosticRead(reader.evaluate(() => window.saveAlertSeen));
      console.error(mode, 'save-' + label, 'download timeout', 'save_alert_seen=' + (seen ?? 'unavailable'));
    }
    throw error;
  } finally {
    if (probe) {
      memory.finishProfile();
      await probe.detach().catch(() => {});
    }
  }
}

async function run(context, url) {
  const errors = [];
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    if (noWorkers) page.on('worker', () => errors.push('Unexpected Worker in no-worker run'));
  });
  context.setDefaultTimeout(90000);
  if (noWorkers) {
    await context.addInitScript(() => {
      delete window.Worker;
      if ('Worker' in window) throw new Error('Worker API must be absent before page scripts');
    });
  }
  await context.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin !== new URL(url).origin) {
      errors.push('Unexpected external request');
      return route.abort();
    }
    if (request.pathname === '/fixture') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    return route.continue();
  });
  const start = Date.now();
  await context.clock.install({ time: new Date(start) });
  await context.clock.pauseAt(new Date(start + 2000));
  const projects = [];
  for (let number = 1; number <= 3; number++) {
    memory.phase('fixture-' + number);
    const generator = await context.newPage();
    await generator.goto(new URL('/fixture', url).href);
    if (existing && number === 1) {
      await generator.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('900image', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('projects');
        open.onsuccess = () => { open.result.close(); resolve(); };
        open.onerror = () => reject(open.error);
      }));
    }
    const { path, chars } = await generate(generator, number);
    const hash = await projectHash(path);
    await generator.close();
    memory.phase('write-' + number);
    const writer = await context.newPage();
    await writer.goto(url);
    if (number > 1) await button(writer, 'Start fresh').click();
    const [chooser] = await Promise.all([writer.waitForEvent('filechooser'), button(writer, 'Load').click()]);
    await chooser.setFiles(path);
    await writer.getByText('Texture ' + number, { exact: true }).waitFor();
    await context.clock.fastForward(31000);
    await waitForSave(writer, number);
    await writer.close();
    projects.unshift({ number, chars, hash });
  }
  console.log(mode, size, 'embedded_png_chars=' + projects.reduce((n, p) => n + p.chars, 0));
  assert.equal(new Set(projects.map(p => p.hash)).size, 3);

  const reader = await context.newPage();
  if (trace) await reader.addInitScript(observeReads);
  if (traceRetention) await reader.addInitScript(() => {
    // The error toast disappears well before the download wait expires.
    window.saveAlertSeen = false;
    new MutationObserver(() => {
      for (const alert of document.querySelectorAll('[role="alert"]')) {
        if (alert.textContent.includes('Failed to save project')) window.saveAlertSeen = true;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  if (trace && !noWorkers) {
    await reader.addInitScript(observeListWorker, { disabled: noListWorker, size });
    await reader.addInitScript(observeRestoreWorker, { disabled: noRestoreWorker, size });
  }
  if (expectSaveWorker) await reader.addInitScript(observeSaveWorker);
  if (expectPageSave) await reader.addInitScript(observePageSave, { size, blockSaveWorker: noSaveWorker });
  const session = heap || saveRetention ? await context.newCDPSession(reader) : undefined;
  const retention = saveRetention ? saveRetentionProbe(mode, memory, session, traceRetention) : undefined;
  let switchProfile;
  const dialog = reader.getByRole('dialog', { name: 'Recover Previous Session?' });
  const picker = dialog.locator('#autosave-entry');
  for (const [index, project] of projects.entries()) {
    const label = 'chooser-' + (index + 1);
    memory.phase(label);
    if (index === 0) await reader.goto(url);
    else if (direct || repeat) {
      // Dispatch all immediate clicks in the same browser task.
      await button(reader, 'Recover projects').evaluate((button, count) => {
        for (let i = 0; i < count; i++) button.click();
      }, repeat ? 5 : 1);
    } else await button(reader, 'Recover projects').click();
    await picker.waitFor();
    assert.equal(await picker.locator('option').count(), 3);
    await picker.selectOption({ index });
    await checkReads(reader, label, existing && (noWorkers || noListWorker) ? projects.map(p => p.chars) : [], true);
    await inspectReader(heap ? session : undefined, label);
    if (switchProfile) {
      await switchProfile.snapshot('third-list-ready');
      await switchProfile.watchRestore();
    }

    memory.phase('restore-' + (index + 1));
    const traceThird = traceRetention && index === 2 ? retention : undefined;
    if (traceThird) await traceThird('restore-3-before-click');
    await button(dialog, 'Restore').click();
    await dialog.waitFor({ state: 'hidden' });
    await reader.getByText('Texture ' + project.number, { exact: true }).waitFor();
    await checkReads(reader, 'restore-' + (index + 1), restoreInWorker ? [] : [project.chars]);
    if (traceThird) await traceThird('restore-3-ready');
    if (paint) await paintReader(reader, 'restore-' + (index + 1), mode, size);
    await inspectReader(heap ? session : undefined, 'restore-' + (index + 1));
    if (switchProfile) {
      await switchProfile.snapshot('third-restore-ready');
      await switchProfile.reportRestore(expectBitmaps, restoreInWorker);
      switchProfile = undefined;
    }

    await verifySave(reader, project, index + 1, traceThird);
    await inspectReader(heap ? session : undefined, 'download-' + (index + 1));
    if (profileSwitch && index === 1) {
      switchProfile = await switchProbe(reader, mode, size);
      await switchProfile.snapshot('second-save-verified');
    }
  }
  if (history) {
    const steps = [['Undo', projects[1]]];
    if (binaryMask) steps.push(['Undo', projects[0]], ['Redo', projects[1]]);
    steps.push(['Redo', projects[2]]);
    for (const [index, [action, project]] of steps.entries()) {
      const label = binaryMask ? action + '-' + (index + 1) : action;
      if (retryRedo && action === 'Redo') await verifyRedoRetry(reader, projects[1]);
      memory.phase(label);
      const traceUndo = index === 0 ? retention : undefined;
      if (traceRetention && traceUndo) await traceUndo('undo-before-click');
      await button(reader, action).click();
      await reader.getByText('Texture ' + project.number, { exact: true }).waitFor();
      if (traceRetention && traceUndo) await traceUndo('undo-ready');
      if (paint) await paintReader(reader, label, mode, size);
      const beforeSave = traceUndo ? await traceUndo('undo-draw') : undefined;
      const afterSave = await verifySave(reader, project, label, traceUndo);
      if (beforeSave) reportSaveRetention(mode, beforeSave, afterSave);
      await inspectReader(heap ? session : undefined, label);
    }
    console.log(mode, size, binaryMask ? 'binary and last-pixel masks matched across Undo and Redo' :
      'masked Undo and Redo matched both projects');
  }
  await session?.detach();
  assert.deepEqual(errors, []);
  console.log(mode, size, 'three distinct masked projects recovered');
}

const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
const launch = args.has('--chrome') ? { channel: 'chrome' } : {};
const options = { locale: 'en-US', serviceWorkers: 'block' };
let browser, context;
try {
  if (args.has('--persistent')) {
    context = await chromium.launchPersistentContext('', { ...launch, ...options });
  } else {
    browser = await chromium.launch(launch);
    context = await browser.newContext(options);
  }
  await run(context, server.resolvedUrls.local[0]);
} finally {
  memory.stop();
  await context?.close();
  await browser?.close();
  await server.close();
}
