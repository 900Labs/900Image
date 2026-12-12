import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, chrome: chromium, msedge: chromium, webkit, firefox };
const button = (page, label) => page.getByRole('button', { name: label, exact: true });
const beforeUnloadGuard = page => page.evaluate(() =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const dimensions = page => page.locator('footer span').first().innerText();

async function make(page, size) {
  await button(page, 'New').click();
  for (const field of await page.getByRole('dialog').locator('input[type=number]').all()) {
    await field.fill(String(size));
  }
  await button(page, 'Create').click();
  assert.equal(await beforeUnloadGuard(page), false);
  await button(page, 'Add Layer').click();
  await button(page, 'Gradient').click();
  await button(page, 'Apply Gradient').click();
  assert.equal(await beforeUnloadGuard(page), true);
}

// Real IndexedDB operations complete independently of the simulated browser clock.
async function records(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('900image');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('projects').objectStore('projects').getAll();
        request.onsuccess = () => resolve(request.result.map(record => ({
          width: record.canvasWidth, savedAt: record.savedAt, layers: record.layers.length,
        })).sort((a, b) => a.width - b.width));
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}

async function waitForRecords(page, expected) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const entries = await records(page);
    if (expected(entries)) return entries;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('Unexpected recovery copies: ' + JSON.stringify(await records(page)));
}

async function confirm(page, action, accept = false) {
  const pending = page.waitForEvent('dialog').then(async prompt => {
    assert.equal(prompt.type(), 'confirm');
    if (accept) await prompt.accept();
    else await prompt.dismiss();
  });
  await Promise.all([pending, action()]);
}

async function pick(page, label, file) {
  const chooser = page.waitForEvent('filechooser');
  await button(page, label).click();
  await (await chooser).setFiles(file);
}

async function download(page) {
  const file = page.waitForEvent('download');
  await button(page, 'Save').click();
  const data = await readFile(await (await file).path());
  assert.equal(await beforeUnloadGuard(page), false);
  return data;
}

// Exercise the large native PNG reader on a layer and a separate mask. Use
// the same browser's encoder for both the original and the saved copies.
async function verifyLargeProject(page, context) {
  const size = 1152;
  const [dataUrl, maskDataUrl] = await page.evaluate(size => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(size, size);
    let seed = 42;
    return [false, true].map(mask => {
      for (let i = 0; i < image.data.length; i += 4) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        image.data[i] = seed & 255;
        image.data[i + 1] = (seed >>> 8) & 255;
        image.data[i + 2] = (seed >>> 16) & 255;
        image.data[i + 3] = mask && i % 64 === 0 ? 0 : 255;
      }
      ctx.putImageData(image, 0, 0);
      return canvas.toDataURL();
    });
  }, size);
  assert(Math.min(dataUrl.length, maskDataUrl.length) > 4 * 1024 * 1024);
  const layer = {
    id: 'paint', name: 'Masked texture', width: size, height: size, x: 0, y: 0,
    visible: true, opacity: 1, blendMode: 'normal', dataUrl, maskDataUrl, maskEnabled: true,
  };
  const project = {
    version: 1, canvasWidth: size, canvasHeight: size, savedAt: 1, activeLayerId: layer.id, layers: [layer],
  };
  const check = async step => {
    await page.getByText(layer.name, { exact: true }).waitFor();
    const saved = JSON.parse(await download(page));
    assert.equal(saved.activeLayerId, layer.id);
    assert.equal(saved.layers.length, 1);
    assert.equal(saved.layers[0].maskEnabled, true);
    assert(saved.layers[0].dataUrl === dataUrl, step + ' changed the layer PNG');
    assert(saved.layers[0].maskDataUrl === maskDataUrl, step + ' changed the mask PNG');
  };
  await pick(page, 'Load', {
    name: 'texture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
  });
  await check('Load');
  await context.clock.fastForward(31000);
  await waitForRecords(page, entries => entries.some(entry => entry.width === size));
  await page.reload();
  await page.locator('#autosave-entry').waitFor();
  assert.match(await page.locator('#autosave-details').innerText(), /1152/);
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await check('Restore');
}

async function verify(name, context, origin) {
  const errors = [];
  async function open() {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    return page;
  }

  const start = Date.now();
  await context.clock.install({ time: new Date(start) });
  await context.clock.pauseAt(new Date(start + 2000));
  const first = await open();
  await context.clock.fastForward(5000);
  const second = await open();
  await make(first, 601);
  await make(second, 702);
  await context.clock.fastForward(26000);
  await waitForRecords(first, entries => entries.some(entry => entry.width === 601));
  await context.clock.fastForward(5000);
  const copies = await waitForRecords(second, entries => entries.length === 2);
  assert.deepEqual(copies.map(entry => entry.width), [601, 702]);
  await context.clock.fastForward(30000);
  assert.deepEqual(await records(first), copies, 'An idle tab must not rewrite recovery data');
  assert(await beforeUnloadGuard(first), 'Autosave must not silently clear the close warning');
  await first.close();
  await second.close();

  const page = await open();
  const chooser = page.locator('#autosave-entry');
  await chooser.waitFor();
  assert.equal(await chooser.locator('option').count(), 2);
  await button(page, 'Start fresh').click();
  assert.deepEqual(await records(page), copies);
  await button(page, 'Recover projects').click();
  await chooser.selectOption({ index: 1 });
  assert.match(await page.locator('#autosave-details').innerText(), /601/);
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.match(await dimensions(page), /601/);
  assert(await beforeUnloadGuard(page));
  const data = await download(page);
  assert.equal(JSON.parse(data).canvasWidth, 601);

  // A canceled replacement keeps the current document and the input reusable.
  await button(page, 'Add Layer').click();
  await button(page, 'New').click();
  await confirm(page, () => button(page, 'Create').click());
  await button(page, 'Cancel').click();
  await confirm(page, () => pick(page, 'Open', join(process.cwd(), 'release-fixtures', 'layered-12x10.psd')));
  const file = { name: 'recovery.json', mimeType: 'application/json', buffer: data };
  await confirm(page, () => pick(page, 'Load', file));
  assert.equal(await page.locator('aside [draggable=true]').count(), 2);
  assert(await beforeUnloadGuard(page));
  await confirm(page, () => pick(page, 'Load', file), true);
  await page.waitForFunction(() => document.querySelectorAll('aside [draggable=true]').length === 1);
  assert.equal(await beforeUnloadGuard(page), false);

  await button(page, 'Recover projects').click();
  await chooser.selectOption({ index: 0 });
  assert.match(await page.locator('#autosave-details').innerText(), /702/);
  await confirm(page, () => button(page, 'Discard').click());
  assert.deepEqual(await records(page), copies);
  await confirm(page, () => button(page, 'Discard').click(), true);
  await chooser.waitFor({ state: 'detached' });
  assert.deepEqual(await records(page), [copies[0]]);
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.match(await dimensions(page), /601/);

  // Save clears the close warning. The next checkpoint must still include the edit.
  await button(page, 'Add Layer').click();
  const saved = JSON.parse(await download(page));
  assert.equal(saved.layers.length, 2);
  await context.clock.fastForward(30000);
  await waitForRecords(page, entries => entries.length === 1 && entries[0].layers === 2);
  await page.reload();
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const recovered = JSON.parse(await download(page));
  delete saved.savedAt;
  delete recovered.savedAt;
  assert.deepEqual(recovered, saved, 'The next recovery copy must match the downloaded project');
  await verifyLargeProject(page, context);
  assert.deepEqual(errors, []);
  console.log(name, 'independent autosaves, idle tabs, selective restore/discard, replacement guards, post-save recovery and large masked project passed');
}

const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  for (const name of names) {
    const context = await engines[name].launchPersistentContext('', {
      channel: ['chrome', 'msedge'].includes(name) ? name : undefined, locale: 'en-US', acceptDownloads: true,
    });
    try {
      await verify(name, context, server.resolvedUrls.local[0]);
    } finally {
      await context.close();
    }
  }
} finally {
  await server.close();
}
