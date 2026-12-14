import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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
  // Use the real file picker path. Passing the entire JSON as a Playwright
  // buffer can exhaust memory in WebKit before the editor reads the file.
  const directory = await mkdtemp(join(tmpdir(), '900image-recovery-'));
  try {
    const file = join(directory, 'texture.json');
    await writeFile(file, JSON.stringify(project));
    await pick(page, 'Load', file);
    await check('Load');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  await context.clock.fastForward(31000);
  const copies = await waitForRecords(page, entries => entries.some(entry => entry.width === size));
  await page.reload();
  await page.locator('#autosave-entry').waitFor();
  assert.match(await page.locator('#autosave-details').innerText(), /1152/);
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await check('Restore');

  // An older editor can overwrite the selected key without the listing metadata.
  await button(page, 'Recover projects').click();
  const chooser = page.locator('#autosave-entry');
  const key = await chooser.inputValue();
  assert.match(await page.locator('#autosave-details').innerText(), /1152/);
  const replacement = await smallProject(page);
  replacement.savedAt = copies.find(entry => entry.width === size).savedAt + 1;
  await page.evaluate(async ({ key, replacement }) => {
    const request = operation => new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result);
      operation.onerror = () => reject(operation.error);
    });
    const db = await request(indexedDB.open('900image', 1));
    try {
      const index = db.transaction('projects').objectStore('projects').index('recoveryListing');
      if (!(await request(index.getAllKeys())).includes(key)) throw new Error('Expected an indexed recovery copy');
      await new Promise((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('projects').put(replacement, key);
      });
    } finally { db.close(); }
  }, { key, replacement });
  await button(page, 'Restore').click();
  await page.locator('#autosave-details').filter({ hasText: '7 × 7' }).waitFor();
  assert.equal(await chooser.inputValue(), key);
  assert.match(await dimensions(page), /1152/, 'A stale selection must leave the current project intact');
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const updated = JSON.parse(await download(page));
  assert.equal(updated.activeLayerId, replacement.activeLayerId);
  assert.equal(updated.layers[0].dataUrl, replacement.layers[0].dataUrl);
}

// Mask brush strokes can change a restored document without touching its paint.
async function verifyRestoredMaskEdit(context, open) {
  const page = await open();
  await make(page, 600);
  await button(page, 'Add layer mask').click();
  const original = JSON.parse(await download(page)).layers[0];
  await context.clock.fastForward(31000);
  await waitForRecords(page, entries => entries.length === 1 && entries[0].width === 600);
  await page.reload();
  await button(page, 'Restore').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  const saveMask = async () => {
    const saved = JSON.parse(await download(page));
    assert.equal(saved.activeLayerId, original.id);
    assert.equal(saved.layers.length, 1);
    const layer = saved.layers[0];
    assert(layer.maskEnabled && layer.maskDataUrl);
    assert(layer.dataUrl === original.dataUrl, 'Mask editing must preserve the layer PNG');
    return layer.maskDataUrl;
  };
  assert(await saveMask() === original.maskDataUrl, 'Restore must preserve the original mask');
  await button(page, 'Paint mask').click();
  await button(page, 'Hide').click();
  await page.locator('main canvas').first().click();
  const edited = await saveMask();
  const maskAlpha = src => page.evaluate(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const alpha = p => ctx.getImageData(p, p, 1, 1).data[3];
    return [alpha(300), alpha(0)];
  }, src);
  assert.deepEqual(await maskAlpha(original.maskDataUrl), [255, 255]);
  const [center, corner] = await maskAlpha(edited);
  assert(center < 255 && corner === 255, 'Hide must reduce mask alpha only in the painted area');
  await button(page, 'Undo').click();
  assert(await saveMask() === original.maskDataUrl, 'Undo must save the original mask');
  await button(page, 'Redo').click();
  assert(await saveMask() === edited, 'Redo must save the painted mask');
  await page.close();
}

// Inspect each small record separately; do not materialize every stored project
// at once, since other recovery tests exercise large images.
async function storedPixels(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('900image');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const request = operation => new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result);
      operation.onerror = () => reject(operation.error);
    });
    try {
      const keys = await request(db.transaction('projects').objectStore('projects').getAllKeys());
      const result = [];
      for (const key of keys) {
        const project = await request(db.transaction('projects').objectStore('projects').get(key));
        const image = new Image();
        image.src = project.layers[0].dataUrl;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        result.push({ key, savedAt: project.savedAt, width: project.canvasWidth,
          layers: project.layers.length, pixel: [...ctx.getImageData(0, 0, 1, 1).data] });
      }
      return result;
    } finally { db.close(); }
  });
}

async function waitForPixels(page, predicate) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const entries = await storedPixels(page);
    if (predicate(entries)) return entries;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('Timed out waiting for recovery pixels');
}

async function smallProject(page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 7;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 7, 7);
    return canvas.toDataURL();
  });
  return { version: 1, canvasWidth: 7, canvasHeight: 7, savedAt: 1, activeLayerId: 'seed',
    layers: [{ id: 'seed', name: 'Shared paint', x: 0, y: 0, width: 7, height: 7,
      visible: true, opacity: 1, blendMode: 'normal', dataUrl, maskDataUrl: null, maskEnabled: false }] };
}

async function verifySharedCopyFork(context, open) {
  const seed = await open();
  const project = await smallProject(seed);
  await pick(seed, 'Load', { name: 'shared.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)) });
  await seed.getByText('Shared paint', { exact: true }).waitFor();
  await context.clock.fastForward(31000);
  const [initial] = await waitForPixels(seed, entries => entries.length === 1);
  assert.deepEqual(initial.pixel, [255, 0, 0, 255]);
  await seed.close();

  const first = await open();
  const second = await open();
  try {
    for (const tab of [first, second]) {
      await tab.getByRole('dialog', { name: 'Recover Previous Session?' }).waitFor();
      assert.match(await tab.locator('#autosave-details').innerText(), /7/);
    }
    for (const tab of [first, second]) {
      await button(tab, 'Restore').click();
      await tab.getByRole('dialog').waitFor({ state: 'hidden' });
      await tab.getByText('Shared paint', { exact: true }).waitFor();
    }
    // Both editors change before the shared clock advances to either save.
    await button(first, 'Invert').click();
    await first.waitForFunction(() => document.querySelector('button[title="Invert"]')?.disabled === false);
    await button(second, 'Grayscale').click();
    await second.waitForFunction(() => document.querySelector('button[title="Grayscale"]')?.disabled === false);
    const hasLocks = await first.evaluate(() => Boolean(navigator.locks));
    if (hasLocks) {
      // Hold the same origin-wide lock so both periodic requests must wait.
      await first.evaluate(async () => {
        let acquired;
        const ready = new Promise(resolve => { acquired = resolve; });
        window.recoveryTestLock = navigator.locks.request('900image:periodic-autosave', async () => {
          acquired();
          await new Promise(resolve => { window.releaseRecoveryTestLock = resolve; });
        });
        await ready;
      });
      try {
        await context.clock.fastForward(31000);
        const end = Date.now() + 10000;
        let pending = 0;
        while (Date.now() < end) {
          pending = await first.evaluate(async () =>
            (await navigator.locks.query()).pending.filter(lock => lock.name === '900image:periodic-autosave').length);
          if (pending === 2) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.equal(pending, 2, 'Both periodic saves must wait for the lock');
        assert.deepEqual(await storedPixels(first), [initial], 'No recovery record may change while the lock is held');
      } finally {
        await first.evaluate(async () => {
          window.releaseRecoveryTestLock();
          await window.recoveryTestLock;
        });
      }
    } else {
      await context.clock.fastForward(31000);
    }
    const copies = await waitForPixels(first, entries => entries.length === 2);
    const inverted = copies.find(entry => entry.pixel.join(',') === '0,255,255,255');
    const gray = copies.find(entry => entry.pixel.join(',') === '76,76,76,255');
    assert(inverted && gray, 'Each tab must keep its own filtered pixels');
    assert.notEqual(inverted.key, gray.key, 'A stale save must fork to a separate record');
    assert([inverted, gray].every(entry => entry.width === 7 && entry.layers === 1));
    assert([inverted, gray].some(entry => entry.key === initial.key), 'One writer retains the selected copy');

    // Either tab can win the initial write. Edit the one that had to fork.
    const [fork, retained, tab] = inverted.key === initial.key
      ? [gray, inverted, second] : [inverted, gray, first];
    const expected = fork.pixel.map((channel, i) => i === 3 ? channel : 255 - channel);
    await button(tab, 'Invert').click();
    await tab.waitForFunction(() => document.querySelector('button[title="Invert"]')?.disabled === false);
    await context.clock.fastForward(31000);
    const later = await waitForPixels(tab, entries => entries.length === 2 &&
      entries.some(entry => entry.key === fork.key && entry.savedAt > fork.savedAt));
    assert.deepEqual(later.find(entry => entry.key === fork.key).pixel, expected);
    assert.deepEqual(later.find(entry => entry.key === retained.key), retained,
      'The original writer must keep its own pixels and timestamp');
  } finally {
    await first.close();
    await second.close();
  }
}

async function runScenario(context, origin, scenario) {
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
  await scenario(context, open);
  assert.deepEqual(errors, []);
}

async function verifyRecovery(context, open) {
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
  await page.close();
}

const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  for (const name of names) {
    // Each scenario starts with an empty disposable profile.
    for (const scenario of [verifyRecovery, verifySharedCopyFork, verifyRestoredMaskEdit]) {
      const context = await engines[name].launchPersistentContext('', {
        channel: ['chrome', 'msedge'].includes(name) ? name : undefined, locale: 'en-US', acceptDownloads: true,
      });
      try {
        await runScenario(context, server.resolvedUrls.local[0], scenario);
      } finally {
        await context.close();
      }
    }
    console.log(name, 'independent autosaves, idle tabs, selective restore/discard, replacement guards, post-save recovery, large masked project, legacy overwrite, shared-copy fork and restored mask edits passed');
  }
} finally {
  await server.close();
}
