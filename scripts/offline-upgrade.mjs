import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { InstalledApp } from './installed-app.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const browser = process.argv[2] ?? 'chromium';
const installed = process.argv[3] === '--installed';
assert(['chromium', 'chrome', 'msedge'].includes(browser) && process.argv.length <= (installed ? 4 : 3),
  'Usage: node scripts/offline-upgrade.mjs [chromium|chrome|msedge] [--installed]');

const previousDist = process.env.UPGRADE_PREVIOUS_DIST;
if (installed) assert(previousDist, 'Use UPGRADE_PREVIOUS_DIST for an installed release upgrade');
if (previousDist) assert(isAbsolute(previousDist), 'UPGRADE_PREVIOUS_DIST must be an absolute path');
const realBuilds = Boolean(previousDist);
const buildPaths = realBuilds ? { v1: resolve(previousDist), v2: resolve(root, 'dist') } : null;
const releaseScripts = {};
if (buildPaths) {
  for (const [version, directory] of Object.entries(buildPaths)) {
    const html = await readFile(join(directory, 'index.html'), 'utf8');
    const script = html.match(/<script type="module"[^>]+src="([^"?#]+)"/);
    assert(script?.[1]?.startsWith('/'), `Missing module script in ${directory}`);
    releaseScripts[version] = script[1];
  }
  assert.notEqual(releaseScripts.v1, releaseScripts.v2, 'The release scripts must differ');
}
const marker = version => realBuilds ? releaseScripts[version].slice(1) : `offline-upgrade-${version}.js`;
const markerContent = version => realBuilds
  ? readFile(join(buildPaths[version], marker(version)), 'utf8')
  : `/* Release ${version} */`;
const seedPath = '/offline-upgrade-seed.html';
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

async function buildRelease(directory, version) {
  if (realBuilds) {
    const worker = await readFile(join(buildPaths[version], 'sw.js'), 'utf8');
    assert(worker.includes(marker(version)), `Production worker did not precache ${marker(version)}`);
    return createHash('sha256').update(worker).digest('hex').slice(0, 12);
  }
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

async function download(page, target) {
  const [file] = await Promise.all([page.waitForEvent('download'), target.click()]);
  return readFile(await file.path());
}

async function saveProject(page) {
  const save = page.locator('header').getByRole('button', { name: 'Save', exact: true });
  return JSON.parse((await download(page, save)).toString());
}

async function exportedPixels(page) {
  const header = page.locator('header');
  await header.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const png = await download(page, dialog.getByRole('button', { name: 'Export', exact: true }));
  await dialog.waitFor({ state: 'hidden' });
  const bytes = await page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data];
  }, png.toString('base64'));
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

async function seedRealRecovery(page, origin) {
  await page.goto(origin);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  assert.equal(await page.locator('script[type=module]').getAttribute('src'), releaseScripts.v1);
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(64, 64);
    for (let i = 0; i < 4096; i++) image.data.set([i % 256, (i * 7) % 256, (i * 41) % 256, i % 5 ? 255 : 128], i * 4);
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('header').getByRole('button', { name: 'Open', exact: true }).click();
  await (await chooser).setFiles({ name: 'Legacy ramp.png', mimeType: 'image/png', buffer: png });
  await page.getByText('Legacy ramp', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add adjustment layer', exact: true }).click();
  await page.getByRole('button', { name: /Advanced$/ }).click();
  for (const [name, value] of [['Vibrance', 52], ['Highlights', -40], ['Shadows', 35]]) {
    await page.getByRole('slider', { name: new RegExp('^' + name) }).fill(String(value));
  }
  const pixels = await exportedPixels(page);
  let project;
  const deadline = Date.now() + 50000;
  while (Date.now() < deadline) {
    project = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('900image', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const get = db.transaction('projects').objectStore('projects').get('autosave');
        get.onsuccess = () => { db.close(); resolve(get.result); };
        get.onerror = () => { db.close(); reject(get.error); };
      };
    }));
    if (project?.layers?.some(layer => layer.isAdjustment && layer.adjustmentValues?.vibrance === 52)) break;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  assert(project, 'RC1 did not autosave the legacy project within 50 seconds');
  assert.equal(project.version, 1);
  const adjustment = project.layers.find(layer => layer.isAdjustment);
  assert.deepEqual([adjustment.adjustmentValues.vibrance, adjustment.adjustmentValues.highlights, adjustment.adjustmentValues.shadows], [52, -40, 35]);
  console.log(browser, 'actual old build autosaved a legacy adjustment', pixels);
  return { project, pixels };
}

async function checkShell(page, origin, version, offline = false) {
  const response = await page.goto(origin);
  assert.equal(response?.status(), 200);
  if (offline) assert(response.fromServiceWorker(), 'The cold navigation must come from the service worker');
  const value = realBuilds
    ? await page.locator('script[type=module]').getAttribute('src')
    : await page.locator('meta[name=offline-upgrade-version]').getAttribute('content');
  assert.equal(value, realBuilds ? releaseScripts[version] : version, 'Unexpected app shell version');
  const dialog = realBuilds && version === 'v1'
    ? page : page.getByRole('dialog', { name: 'Recover Previous Session?' });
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
  const directory = realBuilds ? buildPaths[version] : join(temporary, version);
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
  // Full browsers can leave an unused preconnection open during shutdown.
  server.closeAllConnections();
});
const launch = () => chromium.launchPersistentContext(profile, {
  channel: browser === 'chromium' ? undefined : browser,
  acceptDownloads: true,
  locale: 'en-US',
});

let context, app;
try {
  const previousWorker = await buildRelease(join(temporary, 'v1'), 'v1');
  const currentWorker = await buildRelease(join(temporary, 'v2'), 'v2');
  assert.notEqual(previousWorker, currentWorker, 'The fixture must exercise a real service worker update');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  let page;
  if (installed) {
    app = new InstalledApp(browser, temporary, origin);
    await app.install();
    context = app.context;
    page = await app.launch();
  } else {
    context = await launch();
    page = context.pages()[0] ?? await context.newPage();
  }
  const realSeed = realBuilds ? await seedRealRecovery(page, origin) : null;
  const legacy = realSeed ? realSeed.project : await seedRecovery(page, origin);
  await checkShell(page, origin, 'v1');
  assert.equal(await cachedMarker(page, 'v1'), await markerContent('v1'));
  console.log(browser, 'production app and first worker cached', previousWorker);

  version = 'v2';
  failInstallation = true;
  assert.deepEqual(await updateWorker(page), {
    state: 'redundant', previousStillActive: true, newWorkerActive: false,
  });
  assert(interruptedRequests > 0, 'The failed install must attempt the unavailable precache asset');
  assert.equal(await cachedMarker(page, 'v2'), null);
  await context.setOffline(true);
  const interruptedPage = app ? await app.launch() : await context.newPage();
  await checkShell(interruptedPage, origin, 'v1', true);
  await interruptedPage.close();
  await context.setOffline(false);
  console.log(browser, 'interrupted install preserved the first offline app shell');

  failInstallation = false;
  assert.deepEqual(await updateWorker(page), {
    state: 'activated', previousStillActive: false, newWorkerActive: true,
  });
  assert.equal(await cachedMarker(page, 'v2'), await markerContent('v2'));
  await stopServer();

  let coldPage;
  if (app) {
    coldPage = await app.restartOffline();
    await coldPage.getByRole('button', { name: 'Restore', exact: true }).waitFor();
    assert.equal(await coldPage.locator('script[type=module]').getAttribute('src'), releaseScripts.v2);
  } else {
    await context.close();
    context = await launch();
    await context.setOffline(true);
    coldPage = context.pages()[0] ?? await context.newPage();
  }
  const recovery = await checkShell(coldPage, origin, 'v2', true);
  await recovery.getByRole('button', { name: 'Restore', exact: true }).click();
  await coldPage.getByText(legacy.layers[0].name, { exact: true }).waitFor();
  const restored = await saveProject(coldPage);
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
  if (realSeed) {
    assert.equal(restored.version, 1, 'Unchanged legacy project must remain version 1');
    assert.deepEqual(restored.layers.find(layer => layer.isAdjustment)?.adjustmentValues,
      legacy.layers.find(layer => layer.isAdjustment)?.adjustmentValues);
    assert.deepEqual(await exportedPixels(coldPage), realSeed.pixels, 'Offline restored composite must match RC1');
    const reloadedFile = { name: 'resaved.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(restored)) };
    const chooser = coldPage.waitForEvent('filechooser');
    await coldPage.locator('header').getByRole('button', { name: 'Load', exact: true }).click();
    await (await chooser).setFiles(reloadedFile);
    // The just-saved document is clean, so replacement needs no confirmation.
    await coldPage.getByRole('alert').filter({ hasText: 'Project loaded successfully' }).waitFor();
    await coldPage.getByRole('button', { name: 'Update controls', exact: true }).waitFor();
    assert.deepEqual(await exportedPixels(coldPage), realSeed.pixels, 'Resaved v1 project must reopen with the same pixels');
    await coldPage.getByRole('button', { name: 'Update controls', exact: true }).click();
    const updatedPixels = await exportedPixels(coldPage);
    assert.notEqual(updatedPixels, realSeed.pixels, 'Opt-in update must change this fixture');
    const updated = await saveProject(coldPage);
    assert.equal(updated.version, 2);
    assert.equal(updated.layers.find(layer => layer.isAdjustment)?.adjustmentVersion, 2);
    console.log(browser, 'offline legacy resave/reopen and opt-in version 2 verified', realSeed.pixels, updatedPixels);
  }
  console.log(browser, 'new worker and legacy recovery verified after offline browser restart', currentWorker);
} finally {
  try {
    if (app) await app.close();
    else await context?.close();
  } finally {
    if (server.listening) await stopServer();
    await rm(temporary, { recursive: true, force: true });
  }
}
