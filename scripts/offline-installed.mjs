import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { InstalledApp } from './installed-app.mjs';

const channels = process.argv.slice(2);
if (!channels.length) channels.push('chromium');
for (const name of channels) assert(['chromium', 'chrome', 'msedge'].includes(name), 'Unknown browser: ' + name);
const fixture = join(process.cwd(), 'release-fixtures', 'layered-12x10.psd');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const header = (page, name) => button(page.locator('header'), name);

async function pick(page, label, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), header(page, label).click()]);
  await chooser.setFiles(file);
}

async function download(page, target) {
  const [file] = await Promise.all([page.waitForEvent('download'), target.click()]);
  assert.equal(await file.failure(), null);
  return readFile(await file.path());
}

async function project(page) {
  return JSON.parse((await download(page, header(page, 'Save'))).toString('utf8'));
}

async function pixels(page) {
  await header(page, 'Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export Image' });
  const bytes = await download(page, button(dialog, 'Export'));
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, data: [...ctx.getImageData(0, 0, image.width, image.height).data] };
  }, bytes.toString('base64'));
}

function pixel(image, x, y) {
  return image.data.slice((y * image.width + x) * 4, (y * image.width + x + 1) * 4);
}

function sameProject(actual, expected) {
  const { savedAt: _actualTime, ...a } = actual;
  const { savedAt: _expectedTime, ...b } = expected;
  assert.deepEqual(a, b, 'Downloaded editable document must match the saved project');
}

async function editOffline(page) {
  await pick(page, 'Open', fixture);
  await page.getByText('Blue overlay', { exact: true }).waitFor();
  const before = await pixels(page);
  assert.deepEqual([before.width, before.height], [12, 10]);
  assert(pixel(before, 4, 3).every((v, i) => Math.abs(v - [117, 73, 130, 255][i]) <= 2));
  assert.deepEqual(pixel(before, 7, 3), [200, 40, 30, 255]);
  await button(page, 'Add Layer').click();
  await header(page, 'Brush').click();
  const canvas = await page.locator('main canvas').first().boundingBox();
  assert(canvas);
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  const after = await pixels(page);
  assert.notDeepEqual(after.data, before.data, 'The brush edit must visibly change the exported pixels');
  assert.deepEqual(pixel(after, 6, 5), [255, 255, 255, 255]);
  const file = await download(page, header(page, 'Save'));
  const saved = JSON.parse(file.toString('utf8'));
  assert.deepEqual([saved.canvasWidth, saved.canvasHeight, saved.layers.length], [12, 10, 4]);
  assert.deepEqual(saved.layers.slice(0, 3).map(layer => layer.name), ['Red base', 'Blue overlay', 'Hidden marker']);
  assert(saved.layers[1].maskDataUrl && saved.layers[1].maskEnabled && !saved.layers[2].visible);
  assert.equal(saved.activeLayerId, saved.layers[3].id);
  return { saved, file, after };
}

async function checkRecovery(page, { saved, file, after }) {
  const dialog = page.getByRole('dialog', { name: 'Recover Previous Session?' });
  await dialog.waitFor();
  assert.match(await dialog.locator('#autosave-details').innerText(), /Layers: 4.*12 × 10/);
  await button(dialog, 'Restore').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('Blue overlay', { exact: true }).waitFor();
  sameProject(await project(page), saved);
  assert.deepEqual(await pixels(page), after);
  // Replace the restored document so a no-op Load cannot pass the comparison.
  await header(page, 'New').click();
  await button(page.getByRole('dialog'), 'Create').click();
  await page.getByText('Blue overlay', { exact: true }).waitFor({ state: 'hidden' });
  await pick(page, 'Load', { name: 'saved-offline.json', mimeType: 'application/json', buffer: file });
  await page.getByRole('alert').filter({ hasText: 'Project loaded successfully' }).waitFor();
  sameProject(await project(page), saved);
  assert.deepEqual(await pixels(page), after);
}

// Wait for the real periodic snapshot before closing the browser. A pagehide
// write cannot be relied upon to finish when the entire browser shuts down.
async function waitForAutosave(page, saved) {
  const deadline = Date.now() + 50000;
  while (Date.now() < deadline) {
    const copies = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('900image');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const read = db.transaction('projects').objectStore('projects').getAll();
        db.close();
        read.onerror = () => reject(read.error);
        read.onsuccess = () => resolve(read.result);
      };
    }));
    const current = copies.find(copy => copy.activeLayerId === saved.activeLayerId);
    if (current?.layers.at(-1)?.dataUrl === saved.layers.at(-1).dataUrl) {
      sameProject(current, saved);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.fail('Timed out waiting for the edited project in IndexedDB');
}

for (const channel of channels) {
  const temporary = await mkdtemp(join(tmpdir(), '900image-installed-'));
  let server, app;
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    app = new InstalledApp(channel, temporary, server.resolvedUrls.local[0]);
    await app.install();
    await server.close();
    server = undefined;
    const page = await app.restartOffline();
    const edit = await editOffline(page);
    await waitForAutosave(page, edit.saved);
    console.log(channel, 'offline PSD, masked export, brush, JSON download and autosave passed');
    await checkRecovery(await app.restartOffline(), edit);
    console.log(channel, 'offline recovery and file reopen passed');
  } finally {
    try {
      await app?.close();
    } finally {
      await server?.close();
      await rm(temporary, { recursive: true, force: true });
    }
  }
}
