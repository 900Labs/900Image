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
const args = process.argv.slice(2);
const browser = args.find(arg => !arg.startsWith('--')) ?? 'chromium';
const rc2 = args.includes('--rc2');
const installed = rc2 || args.includes('--installed');
assert(['chromium', 'chrome', 'msedge'].includes(browser) && new Set(args).size === args.length &&
  args.every(arg => [browser, '--installed', '--rc2'].includes(arg)),
  'Usage: node scripts/offline-upgrade.mjs [chromium|chrome|msedge] [--installed] [--rc2]');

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
    assert(script?.[1]?.startsWith('/'), `Missing module script in the ${version} release`);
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

async function releaseFixture(name) {
  const manifest = JSON.parse(await readFile(join(root, 'fixtures/release-fixtures.json'), 'utf8'));
  const fixture = manifest.fixtures.find(entry => entry.name === name);
  assert(fixture, `Missing release fixture ${name}`);
  return fixture;
}

async function seedRecovery(page, origin) {
  const png = await releaseFixture('red-2x2.png');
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

async function pickFile(page, action, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('header').getByRole('button', { name: action, exact: true }).click(),
  ]);
  await chooser.setFiles(file);
}

async function decodedPixels(page, dataUrls) {
  return page.evaluate(sources => Promise.all(sources.map(async dataUrl => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return {
      width: image.width, height: image.height,
      bytes: [...ctx.getImageData(0, 0, image.width, image.height).data],
    };
  })), dataUrls);
}

async function exportedPixels(page, flatten = true) {
  const header = page.locator('header');
  await header.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog');
  if (!flatten) await dialog.getByRole('checkbox', { name: 'Flatten all layers', exact: true }).uncheck();
  const png = await download(page, dialog.getByRole('button', { name: 'Export', exact: true }));
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const [image] = await decodedPixels(page, [`data:image/png;base64,${png.toString('base64')}`]);
  if (rc2) assert.deepEqual([image.width, image.height], flatten ? [12, 10] : [6, 5]);
  return createHash('sha256').update(Buffer.from(image.bytes)).digest('hex');
}

async function seedRc1Recovery(page, origin) {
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
  await pickFile(page, 'Open', { name: 'Legacy ramp.png', mimeType: 'image/png', buffer: png });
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

async function assertSameProject(page, actual, expected) {
  const { savedAt: _actualTime, layers: actualLayers, ...actualProject } = actual;
  const { savedAt: _expectedTime, layers: expectedLayers, ...expectedProject } = expected;
  assert.deepEqual(actualProject, expectedProject, 'Saved project version, canvas and active layer');
  assert.equal(actualLayers.length, expectedLayers.length);
  for (const [index, layer] of actualLayers.entries()) {
    const { dataUrl, maskDataUrl, ...metadata } = layer;
    const { dataUrl: originalImage, maskDataUrl: originalMask, ...originalMetadata } = expectedLayers[index];
    assert.deepEqual(metadata, originalMetadata, `Layer ${index + 1} metadata`);
    const [image, expectedImage] = await decodedPixels(page, [dataUrl, originalImage]);
    assert.deepEqual(image, expectedImage, `${layer.name} raster`);
    if (originalMask) {
      assert(maskDataUrl, `${layer.name} mask was lost`);
      const [mask, expectedMask] = await decodedPixels(page, [maskDataUrl, originalMask]);
      assert.deepEqual(mask, expectedMask, `${layer.name} mask`);
    } else {
      assert.equal(maskDataUrl, originalMask, `${layer.name} mask`);
    }
  }
}

async function recoveryCopies(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('900image');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('projects').objectStore('projects').openCursor();
      db.close();
      const copies = [];
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        const cursor = read.result;
        if (!cursor) return resolve(copies);
        copies.push({ key: cursor.key, project: cursor.value });
        cursor.continue();
      };
    };
  }));
}

const rc2Sliders = [['Brightness', 'brightness', 12], ['Vibrance', 'vibrance', 52],
  ['Highlights', 'highlights', -40], ['Shadows', 'shadows', 35]];

function isRc2Fixture(project, activeLayerId) {
  const adjustment = project?.layers?.find(layer => layer.isAdjustment);
  return project?.version === 2 && project.activeLayerId === activeLayerId && adjustment?.adjustmentVersion === 2 &&
    rc2Sliders.every(([, key, value]) => adjustment.adjustmentValues?.[key] === value);
}

async function seedRc2Recovery(page, origin) {
  await page.goto(origin);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  assert.equal(await page.locator('script[type=module]').getAttribute('src'), releaseScripts.v1);
  const psd = await releaseFixture('layered-12x10.psd');
  await pickFile(page, 'Open', { name: psd.name, mimeType: psd.mimeType, buffer: Buffer.from(psd.base64, 'base64') });
  const overlay = page.getByText('Blue overlay', { exact: true });
  await overlay.waitFor();
  const originalComposite = await exportedPixels(page);
  await page.getByRole('button', { name: 'Add adjustment layer', exact: true }).click();
  await page.getByRole('slider', { name: /^Brightness/ }).fill(String(rc2Sliders[0][2]));
  await page.getByRole('button', { name: /Advanced$/ }).click();
  for (const [name, , value] of rc2Sliders.slice(1)) {
    await page.getByRole('slider', { name: new RegExp('^' + name) }).fill(String(value));
  }
  await overlay.click();
  const saved = await saveProject(page);
  assert.deepEqual([saved.canvasWidth, saved.canvasHeight, saved.layers.length], [12, 10, 4]);
  assert.deepEqual(saved.layers.filter(layer => !layer.isAdjustment).map(layer => layer.name),
    ['Red base', 'Blue overlay', 'Hidden marker']);
  const savedOverlay = saved.layers.find(layer => layer.name === 'Blue overlay');
  assert(isRc2Fixture(saved, savedOverlay.id), 'RC2 must save version 2 with the new adjustment and the overlay selected');
  assert(savedOverlay.maskEnabled && savedOverlay.maskDataUrl, 'The PSD raster mask must be active in RC2');
  assert.equal(saved.layers.find(layer => layer.name === 'Hidden marker').visible, false);
  const pixels = await exportedPixels(page);
  const activePixels = await exportedPixels(page, false);
  assert.notEqual(pixels, originalComposite, 'The new adjustment must change the composite');
  assert.notEqual(pixels, activePixels, 'Exporting the active layer must differ from flattening the PSD');

  // Await each real IndexedDB read before closing the original installed editor.
  const deadline = Date.now() + 50000;
  while (Date.now() < deadline) {
    const copies = await recoveryCopies(page);
    const entry = copies.find(({ key, project }) => typeof key === 'string' && key.startsWith('autosave:') &&
      isRc2Fixture(project, savedOverlay.id));
    if (entry) {
      await assertSameProject(page, entry.project, saved);
      console.log(browser, 'shipped RC2 checkpointed the saved version 2 PSD project', pixels);
      return { project: saved, recovery: entry, pixels, activePixels };
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  assert.fail('RC2 did not checkpoint the saved version 2 project within 50 seconds');
}

async function verifyRc2Recovery(page, expected, restored) {
  await assertSameProject(page, restored, expected.project);
  assert.equal(await exportedPixels(page), expected.pixels, 'Offline restored composite must match shipped RC2');
  assert.equal(await exportedPixels(page, false), expected.activePixels, 'Offline restored active layer must match shipped RC2');
  const copies = await recoveryCopies(page);
  const stored = copies.find(({ key }) => key === expected.recovery.key);
  assert.deepEqual(stored?.project, expected.recovery.project, 'The shipped RC2 recovery entry must survive the upgrade');

  await page.locator('header').getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByText('Blue overlay', { exact: true }).waitFor({ state: 'hidden' });
  await pickFile(page, 'Load', {
    name: 'restored-rc2.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(restored)),
  });
  await page.getByText('Blue overlay', { exact: true }).waitFor();
  await assertSameProject(page, await saveProject(page), expected.project);
  assert.equal(await exportedPixels(page), expected.pixels, 'The offline re-saved project must reopen with the same pixels');
  console.log(browser, 'offline RC2 restore and manual JSON reopen preserved all layer, mask, adjustment and composite pixels',
    expected.pixels, expected.activePixels);
}

async function checkShell(page, origin, version, offline = false) {
  const response = await page.goto(origin);
  assert.equal(response?.status(), 200);
  if (offline) assert(response.fromServiceWorker(), 'The cold navigation must come from the service worker');
  const value = realBuilds
    ? await page.locator('script[type=module]').getAttribute('src')
    : await page.locator('meta[name=offline-upgrade-version]').getAttribute('content');
  assert.equal(value, realBuilds ? releaseScripts[version] : version, 'Unexpected app shell version');
  const dialog = realBuilds && !rc2 && version === 'v1'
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
  const seedRelease = rc2 ? seedRc2Recovery : seedRc1Recovery;
  const realSeed = realBuilds ? await seedRelease(page, origin) : null;
  const previousProject = realSeed ? realSeed.project : await seedRecovery(page, origin);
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
  const interruptedRecovery = await checkShell(interruptedPage, origin, 'v1', true);
  if (rc2) {
    assert.match(await interruptedRecovery.locator('#autosave-details').innerText(), /Layers: 4.*12 × 10/);
    const copies = await recoveryCopies(interruptedPage);
    assert.deepEqual(copies.find(({ key }) => key === realSeed.recovery.key), realSeed.recovery);
  }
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
  await coldPage.getByText(previousProject.layers[0].name, { exact: true }).waitFor();
  const restored = await saveProject(coldPage);
  assert.deepEqual([restored.canvasWidth, restored.canvasHeight, restored.activeLayerId],
    [previousProject.canvasWidth, previousProject.canvasHeight, previousProject.activeLayerId]);
  assert.deepEqual(restored.layers.map(({ name }) => name), previousProject.layers.map(({ name }) => name));
  const [originalPixels, restoredPixels] = await decodedPixels(coldPage,
    [previousProject.layers[0].dataUrl, restored.layers[0].dataUrl]);
  assert.deepEqual(restoredPixels, originalPixels);
  if (rc2) {
    await verifyRc2Recovery(coldPage, realSeed, restored);
  } else if (realSeed) {
    assert.equal(restored.version, 1, 'Unchanged legacy project must remain version 1');
    assert.deepEqual(restored.layers.find(layer => layer.isAdjustment)?.adjustmentValues,
      previousProject.layers.find(layer => layer.isAdjustment)?.adjustmentValues);
    assert.deepEqual(await exportedPixels(coldPage), realSeed.pixels, 'Offline restored composite must match RC1');
    const reloadedFile = { name: 'resaved.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(restored)) };
    await pickFile(coldPage, 'Load', reloadedFile);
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
  console.log(browser, 'new worker and recovery verified after offline browser restart', currentWorker);
} finally {
  try {
    if (app) await app.close();
    else await context?.close();
  } finally {
    if (server.listening) await stopServer();
    await rm(temporary, { recursive: true, force: true });
  }
}
