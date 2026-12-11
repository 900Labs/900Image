import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const browser = process.argv[2] ?? 'chromium';
assert(['chromium', 'chrome'].includes(browser) && process.argv.length <= 3,
  'Usage: node scripts/offline-upgrade.mjs [chromium|chrome]');

const marker = version => `offline-upgrade-${version}.js`;
const markerContent = version => `/* Release ${version} */`;
const seedPath = '/offline-upgrade-seed.html';
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

async function buildRelease(directory, version) {
  await build({
    root,
    logLevel: 'error',
    build: { outDir: directory, emptyOutDir: true },
    plugins: [{
      name: 'offline-upgrade-fixture',
      transformIndexHtml() {
        return [{ tag: 'meta', attrs: { name: 'offline-upgrade-version', content: version }, injectTo: 'head' }];
      },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: marker(version), source: markerContent(version) });
      },
    }],
  });
  const worker = await readFile(join(directory, 'sw.js'), 'utf8');
  assert(worker.includes(marker(version)), `Production worker did not precache the ${version} marker`);
  return createHash('sha256').update(worker).digest('hex').slice(0, 12);
}

async function seedRecovery(page, origin) {
  const manifest = JSON.parse(await readFile(join(root, 'fixtures/release-fixtures.json'), 'utf8'));
  const png = manifest.fixtures.find(({ name }) => name === 'red-2x2.png');
  assert(png, 'Missing the recovery test PNG');
  const project = {
    version: 1,
    canvasWidth: 2,
    canvasHeight: 2,
    activeLayerId: 'legacy-red',
    savedAt: Date.UTC(2026, 0, 1),
    layers: [{
      id: 'legacy-red', name: 'Offline upgrade recovery', width: 2, height: 2, x: 0, y: 0,
      opacity: 1, visible: true, blendMode: 'normal', dataUrl: `data:image/png;base64,${png.base64}`,
    }],
  };
  await page.goto(origin + seedPath);
  // Create the pre-upgrade IndexedDB schema before any application code opens it.
  await page.evaluate(project => new Promise((resolve, reject) => {
    const request = indexedDB.open('900image', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects').put(project, 'autosave');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  }), project);
  return project;
}

async function checkShell(page, origin, version, offline = false) {
  const response = await page.goto(origin);
  assert.equal(response?.status(), 200);
  if (offline) assert(response.fromServiceWorker(), 'The cold navigation must come from the service worker');
  const value = await page.locator('meta[name=offline-upgrade-version]').getAttribute('content');
  assert.equal(value, version, 'Unexpected app shell version');
  const dialog = page.getByRole('dialog', { name: 'Recover Previous Session?' });
  await dialog.getByRole('button', { name: 'Restore', exact: true }).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  return dialog;
}

async function cachedMarker(page, version) {
  return page.evaluate(async path => {
    const response = await caches.match(path, { ignoreSearch: true });
    return response ? await response.text() : null;
  }, `/${marker(version)}`);
}

async function updateWorker(page) {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const previousWorker = registration.active;
    window.offlineUpgradeResult = null;
    registration.addEventListener('updatefound', () => {
      const updatingWorker = registration.installing;
      const report = () => {
        if (updatingWorker.state !== 'activated' && updatingWorker.state !== 'redundant') return;
        window.offlineUpgradeResult = {
          state: updatingWorker.state,
          previousStillActive: registration.active === previousWorker,
          newWorkerActive: registration.active === updatingWorker,
        };
      };
      updatingWorker.addEventListener('statechange', report);
      report();
    }, { once: true });
    void registration.update().catch(error => {
      window.offlineUpgradeResult = { error: error.message };
    });
  });
  await page.waitForFunction(() => window.offlineUpgradeResult !== null);
  return page.evaluate(() => window.offlineUpgradeResult);
}

const temporary = await mkdtemp(join(tmpdir(), '900image-offline-upgrade-'));
const profile = join(temporary, 'browser');
let version = 'v1';
let failInstallation = false;
let interruptedRequests = 0;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  response.setHeader('Cache-Control', 'no-store');
  if (path === seedPath) {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Legacy recovery fixture</title>');
    return;
  }
  if (failInstallation && path === `/${marker('v2')}`) {
    interruptedRequests++;
    response.writeHead(503).end('Simulated upgrade asset failure');
    return;
  }
  const directory = join(temporary, version);
  const file = resolve(directory, path === '/' ? 'index.html' : path.slice(1));
  if (!file.startsWith(directory + sep)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(file);
    response.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' }).end(data);
  } catch {
    response.writeHead(404).end();
  }
});

const stopServer = () => new Promise((resolve, reject) => {
  server.close(error => error ? reject(error) : resolve());
});
const launch = () => chromium.launchPersistentContext(profile, {
  channel: browser === 'chrome' ? 'chrome' : undefined,
  acceptDownloads: true,
  locale: 'en-US',
});

let context;
try {
  const previousWorker = await buildRelease(join(temporary, 'v1'), 'v1');
  const currentWorker = await buildRelease(join(temporary, 'v2'), 'v2');
  assert.notEqual(previousWorker, currentWorker, 'The fixture must exercise a real service worker update');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  context = await launch();
  const page = context.pages()[0] ?? await context.newPage();
  const legacy = await seedRecovery(page, origin);
  await checkShell(page, origin, 'v1');
  assert.equal(await cachedMarker(page, 'v1'), markerContent('v1'));
  console.log(browser, 'production app and first worker cached', previousWorker);

  version = 'v2';
  failInstallation = true;
  assert.deepEqual(await updateWorker(page), {
    state: 'redundant', previousStillActive: true, newWorkerActive: false,
  });
  assert(interruptedRequests > 0, 'The failed install must attempt the unavailable precache asset');
  assert.equal(await cachedMarker(page, 'v2'), null);
  await context.setOffline(true);
  const interruptedPage = await context.newPage();
  await checkShell(interruptedPage, origin, 'v1', true);
  await interruptedPage.close();
  await context.setOffline(false);
  console.log(browser, 'interrupted install preserved the first offline app shell');

  failInstallation = false;
  assert.deepEqual(await updateWorker(page), {
    state: 'activated', previousStillActive: false, newWorkerActive: true,
  });
  assert.equal(await cachedMarker(page, 'v2'), markerContent('v2'));
  await context.close();
  context = undefined;
  await stopServer();

  context = await launch();
  await context.setOffline(true);
  const coldPage = context.pages()[0] ?? await context.newPage();
  const recovery = await checkShell(coldPage, origin, 'v2', true);
  await recovery.getByRole('button', { name: 'Restore', exact: true }).click();
  await coldPage.getByText(legacy.layers[0].name, { exact: true }).waitFor();
  const download = coldPage.waitForEvent('download');
  await coldPage.locator('header').getByRole('button', { name: 'Save', exact: true }).click();
  const restored = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.deepEqual([restored.canvasWidth, restored.canvasHeight, restored.activeLayerId],
    [legacy.canvasWidth, legacy.canvasHeight, legacy.activeLayerId]);
  assert.deepEqual(restored.layers.map(({ name }) => name), legacy.layers.map(({ name }) => name));
  const [originalPixels, restoredPixels] = await coldPage.evaluate(dataUrls =>
    Promise.all(dataUrls.map(async dataUrl => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(0, 0, image.width, image.height).data];
    })), [legacy.layers[0].dataUrl, restored.layers[0].dataUrl]);
  assert.deepEqual(restoredPixels, originalPixels);
  console.log(browser, 'new worker and legacy recovery verified after offline browser restart', currentWorker);
} finally {
  await context?.close();
  if (server.listening) await stopServer();
  await rm(temporary, { recursive: true, force: true });
}
