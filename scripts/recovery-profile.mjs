import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { preview } from 'vite';

// Seed a recovery record before the editor can convert its PNGs to sRGB.
async function verifyProfileRecovery(context, url) {
  const timeout = 90_000;
  const pages = [];
  const page = await context.newPage();
  pages.push(page);
  try {
    await page.goto(url, { timeout });
    stage = 'profile generation and reference conversion';
    const fixture = await page.evaluate(async () => {
      const size = 2900; // 8.41 MP and comfortably under the 32 MP ceiling.
      const fields = ['id', 'name', 'width', 'height', 'x', 'y', 'opacity', 'visible',
        'blendMode', 'maskEnabled', 'isAdjustment', 'adjustmentValues'];
      const capabilities = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' });
      if (!capabilities || capabilities.getContextAttributes?.().colorSpace !== 'display-p3') {
        return { status: 'unsupported', reason: 'Display P3 canvas unavailable' };
      }
      function makePng(width, height, mask, seedValue) {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' });
        const pixels = ctx.createImageData(width, height); let seed = seedValue;
        for (let i = 0; i < pixels.data.length; i += 4) {
          seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
          const value = seed & 255;
          pixels.data[i] = value;
          pixels.data[i + 1] = mask ? value : (seed >>> 8) & 255;
          pixels.data[i + 2] = mask ? value : 53;
          pixels.data[i + 3] = (i / 4) % 113 === 0 ? 128 : 255;
        }
        ctx.putImageData(pixels, 0, 0);
        return canvas.toDataURL('image/png');
      }
      // Examine the PNG chunks, rather than assuming a browser embeds a profile.
      function hasIcc(url) {
        const prefix = 'data:image/png;base64,';
        if (!url.startsWith(prefix)) return false;
        const binary = atob(url.slice(prefix.length, prefix.length + 4096));
        const read32 = at => ((binary.charCodeAt(at) * 0x1000000) +
          (binary.charCodeAt(at + 1) << 16) + (binary.charCodeAt(at + 2) << 8) + binary.charCodeAt(at + 3)) >>> 0;
        for (let at = 8; at + 12 <= binary.length;) {
          const length = read32(at), type = binary.slice(at + 4, at + 8);
          if (type === 'iCCP') return length > 0;
          if (type === 'IDAT' || at + 12 + length > binary.length) return false;
          at += 12 + length;
        }
        return false;
      }
      async function pixelHash(dataUrl, readback) {
        const image = new Image(); image.src = dataUrl; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d', readback ? { willReadFrequently: true } : undefined);
        ctx.drawImage(image, 0, 0);
        // Match the editor's canvas PNG Save and subsequent Image decode.
        // This keeps browser-specific alpha rounding on both sides of the comparison.
        const saved = new Image(); saved.src = canvas.toDataURL('image/png'); await saved.decode();
        const decoded = document.createElement('canvas'); decoded.width = canvas.width; decoded.height = canvas.height;
        const output = decoded.getContext('2d', { colorSpace: 'srgb' }); output.drawImage(saved, 0, 0);
        const digest = await crypto.subtle.digest('SHA-256', output.getImageData(0, 0, decoded.width, decoded.height).data);
        return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
      }
      const layers = [
        { id: 'profile-base', name: 'Profile base', width: size, height: size, x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal', maskEnabled: true, isAdjustment: false, adjustmentValues: null },
        { id: 'profile-detail', name: 'Profile detail', width: 1800, height: 1800, x: 13, y: 17, opacity: 0.75, visible: true, blendMode: 'multiply', maskEnabled: true, isAdjustment: false, adjustmentValues: null },
      ];
      for (const [i, layer] of layers.entries()) {
        layer.dataUrl = makePng(layer.width, layer.height, false, 17 + i);
        layer.maskDataUrl = makePng(layer.width, layer.height, true, 51 + i);
      }
      if (!layers.every(layer => hasIcc(layer.dataUrl) && hasIcc(layer.maskDataUrl))) {
        return { status: 'unsupported', reason: 'Canvas PNG did not contain an iCCP profile in each image' };
      }
      if (layers.some(layer => Math.min(layer.dataUrl.length, layer.maskDataUrl.length) <= 4 * 1024 * 1024)) {
        throw new Error('Large profile fixture did not cross the PNG worker size threshold');
      }
      const expected = [];
      for (const layer of layers) expected.push({
        metadata: Object.fromEntries(fields.map(field => [field, layer[field]])),
        paint: await pixelHash(layer.dataUrl, layer.width * layer.height >= 4 * 1024 * 1024),
        mask: await pixelHash(layer.maskDataUrl, false),
      });
      const project = { version: 1, canvasWidth: size, canvasHeight: size,
        activeLayerId: layers[1].id, layers, savedAt: Date.now() };
      project.recoveryListing = [1, project.savedAt, size, size, layers.length];
      const projectBytes = new Blob([JSON.stringify(project)]).size;
      if (projectBytes > 80 * 1024 * 1024) throw new Error('Profile fixture exceeded project size limit');
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('900image', 1);
        open.onupgradeneeded = () => { const store = open.result.createObjectStore('projects'); store.createIndex('recoveryListing', 'recoveryListing'); };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result, tx = db.transaction('projects', 'readwrite'), store = tx.objectStore('projects');
          const count = store.count();
          count.onsuccess = () => {
            if (count.result !== 0) { tx.abort(); return; }
            store.put(project, 'autosave:profile-test');
            // Match the large-checkpoint readback guard in the app.
            store.get('autosave:profile-test');
          };
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Profile recovery requires an empty database')); };
        };
      });
      return { status: 'ready', size, projectBytes, pngChars: layers.map(l => [l.dataUrl.length, l.maskDataUrl.length]), expected };
    });
    if (fixture.status === 'unsupported') { stage = fixture.reason; return fixture; }
    stage = 'restoring the profiled layers';
    await page.close();

    const reader = await context.newPage(); pages.push(reader);
    await reader.addInitScript(() => {
      const state = window.profileRecoveryTrace = { workerApi: typeof window.Worker === 'function',
        bitmapApi: typeof window.createImageBitmap === 'function' && typeof window.ImageBitmap === 'function',
        attempts: 0, results: [], terminated: 0 };
      const NativeWorker = window.Worker;
      if (typeof NativeWorker !== 'function') return;
      window.Worker = class extends NativeWorker {
        constructor(workerUrl, workerOptions) {
          const target = String(workerUrl).includes('recovery-image.worker-');
          if (target) state.attempts++;
          super(workerUrl, workerOptions);
          if (!target) return;
          this.addEventListener('message', event => state.results.push(event.data === 'fallback' ? 'fallback' : event.data === null ? 'null' : 'bitmap'));
          this.addEventListener('error', () => state.results.push('error'));
          const terminate = this.terminate;
          this.terminate = function (...args) { state.terminated++; return terminate.apply(this, args); };
        }
      };
    });
    await reader.goto(url, { timeout });
    const dialog = reader.getByRole('dialog', { name: 'Recover Previous Session?' });
    await dialog.waitFor({ timeout });
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click({ timeout });
    await dialog.waitFor({ state: 'hidden', timeout });
    await reader.getByText('Profile detail', { exact: true }).waitFor({ timeout });
    const trace = await reader.evaluate(() => window.profileRecoveryTrace);
    stage = 'checking the recovery path';
    assert.equal(trace.workerApi, !mode);
    // WebKit can select the page path directly on a non-native alpha probe.
    if (trace.attempts || (!mode && engine === 'chromium')) {
      assert(trace.workerApi && trace.bitmapApi);
      assert.equal(trace.attempts, 1, 'Expected one selected-image recovery worker');
      assert.deepEqual(trace.results, ['fallback'], 'Profiled PNGs must use the worker profile fallback');
      assert.equal(trace.terminated, 1, 'Recovery worker must terminate');
    }
    stage = 'downloading the recovered project';
    const [download] = await Promise.all([
      reader.waitForEvent('download', { timeout }), reader.getByRole('button', { name: 'Save', exact: true }).click({ timeout }),
    ]);
    stage = 'checking metadata and decoded pixels';
    const saved = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(saved.canvasWidth, fixture.size);
    assert.equal(saved.canvasHeight, fixture.size);
    assert.equal(saved.activeLayerId, 'profile-detail');
    assert.equal(saved.layers.length, fixture.expected.length);
    const actual = [];
    for (const [i, layer] of saved.layers.entries()) {
      for (const [key, value] of Object.entries(fixture.expected[i].metadata)) assert.deepEqual(layer[key], value, `layer ${i} ${key}`);
      actual.push(await reader.evaluate(async urls => {
        async function pixelHash(url) {
          const image = new Image(); image.src = url; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d', { colorSpace: 'srgb' }); ctx.drawImage(image, 0, 0);
          const digest = await crypto.subtle.digest('SHA-256', ctx.getImageData(0, 0, canvas.width, canvas.height).data);
          return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
        }
        return { paint: await pixelHash(urls[0]), mask: await pixelHash(urls[1]) };
      }, [layer.dataUrl, layer.maskDataUrl]));
      assert.deepEqual(actual[i], { paint: fixture.expected[i].paint, mask: fixture.expected[i].mask }, `layer ${i} decoded pixels`);
    }
    await download.delete();
    return { status: 'passed', profile: 'display-p3/iCCP', size: fixture.size, projectBytes: fixture.projectBytes,
      pngChars: fixture.pngChars, layers: actual.length, worker: trace };
  } finally {
    await Promise.all(pages.map(page => page.close().catch(() => {})));
  }
}

const [engine = 'chromium', mode] = process.argv.slice(2);
let browser, server, stage = 'configuration';
try {
  assert(['chromium', 'webkit'].includes(engine) && process.argv.length <= 4);
  assert(mode === undefined || mode === '--no-workers');
  stage = 'starting the local browser';
  server = await preview({ build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  const url = server.resolvedUrls.local[0];
  const origin = new URL(url).origin;
  browser = await ({ chromium, webkit })[engine].launch();
  const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
  let blocked = 0, errors = 0;
  context.on('page', page => page.on('pageerror', () => { errors++; }));
  await context.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin === origin || ['blob:', 'data:'].includes(request.protocol)) return route.continue();
    blocked++;
    return route.abort();
  });
  if (mode) await context.addInitScript(() => { delete window.Worker; });
  const result = await verifyProfileRecovery(context, url);
  assert.equal(result.status, 'passed', result.reason);
  assert.equal(blocked + errors, 0);
  console.log(engine, 'Display P3 recovery passed', JSON.stringify(result));
} catch {
  console.error(`Display P3 recovery failed during ${stage}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
}
