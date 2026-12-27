import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const requested = process.argv.slice(2);
const desktop = { width: 1366, height: 850 };
const fixture = file => join(process.cwd(), 'release-fixtures', file);
const jsonFile = project => ({
  name: 'project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
});

async function checkReleaseAssets(page) {
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  for (const directive of ["script-src 'self'", "connect-src 'self'", "object-src 'none'"]) {
    assert(csp.split(';').map(value => value.trim()).includes(directive), 'Missing policy: ' + directive);
  }
  const manifestUrl = await page.locator('link[rel=manifest]').getAttribute('href');
  assert.equal(manifestUrl, '/manifest.webmanifest');
  const manifest = await page.evaluate(async path => (await fetch(path)).json(), manifestUrl);
  assert.deepEqual([manifest.start_url, manifest.scope, manifest.display], ['/', '/', 'standalone']);
  assert(manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    const url = new URL(icon.src, page.url());
    assert.equal(url.origin, new URL(page.url()).origin);
    const response = await page.request.get(url.href);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['content-type'].split(';')[0], icon.type);
    assert.deepEqual(await response.body(), await readFile(join('public', url.pathname)));
  }
}

function readStoredZip(bytes) {
  // The batch exporter writes a ZIP32 archive with STORE entries and no comment.
  const end = bytes.length - 22;
  assert(end >= 0 && bytes.readUInt32LE(end) === 0x06054b50, 'Batch ZIP has no end record');
  const count = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  assert(start + bytes.readUInt32LE(end + 12) === end, 'Batch ZIP has an invalid central directory');
  const entries = new Map();
  let at = start;
  for (let i = 0; i < count; i++) {
    assert(at + 46 <= end && bytes.readUInt32LE(at) === 0x02014b50, 'Invalid batch ZIP directory entry');
    const size = bytes.readUInt32LE(at + 20);
    assert(bytes.readUInt16LE(at + 10) === 0 && size === bytes.readUInt32LE(at + 24), 'Expected a stored batch image');
    const nameStart = at + 46;
    const nameEnd = nameStart + bytes.readUInt16LE(at + 28);
    const next = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    assert(next <= end, 'Truncated batch ZIP directory');
    const local = bytes.readUInt32LE(at + 42);
    assert(local + 30 <= start && bytes.readUInt32LE(local) === 0x04034b50, 'Invalid batch ZIP local header');
    const localNameEnd = local + 30 + bytes.readUInt16LE(local + 26);
    const dataStart = localNameEnd + bytes.readUInt16LE(local + 28);
    assert(dataStart + size <= start && bytes.readUInt16LE(local + 8) === 0, 'Invalid stored batch image');
    assert(bytes.subarray(local + 30, localNameEnd).equals(bytes.subarray(nameStart, nameEnd)), 'Batch ZIP member names disagree');
    const filename = bytes.toString('utf8', nameStart, nameEnd);
    assert(!entries.has(filename), 'Duplicate batch ZIP member');
    const data = bytes.subarray(dataStart, dataStart + size);
    assert(crc32(data) === bytes.readUInt32LE(at + 16), 'Invalid batch ZIP member checksum');
    entries.set(filename, data);
    at = next;
  }
  assert.equal(at, end, 'Batch ZIP directory entry count must match');
  return entries;
}

async function checkBatchDownloads(page, dialog, button, download) {
  await dialog.getByRole('combobox', { name: 'Format', exact: true }).selectOption('png');
  await button('Process', dialog).click();
  await page.getByRole('alert').filter({ hasText: 'Batch processing complete' }).waitFor();
  await dialog.getByText('Results (50/50)', { exact: true }).waitFor();

  const downloads = [];
  const recordDownload = file => downloads.push(file.suggestedFilename());
  page.on('download', recordDownload);
  try {
    const archive = await download(button('Download All (ZIP)', dialog));
    assert(downloads.length === 1 && downloads[0].endsWith('.zip'), 'Download All must produce one ZIP');
    const entries = readStoredZip(archive);
    assert.equal(entries.size, 50, 'Batch ZIP must include all accepted images');
    const signature = Buffer.from('89504e470d0a1a0a', 'hex');
    for (let i = 0; i < 50; i++) {
      assert(entries.get(`${i}.png`)?.subarray(0, 8).equals(signature), 'Expected a named PNG in the batch ZIP');
    }
    const samples = ['0.png', '25.png', '49.png'].map(filename => entries.get(filename).toString('base64'));
    const valid = await page.evaluate(async images => {
      for (const [index, encoded] of images.entries()) {
        const color = [[0, 0, 0, 255], [125, 0, 0, 255], [245, 0, 0, 255]][index];
        const image = new Image();
        image.src = 'data:image/png;base64,' + encoded;
        await image.decode();
        if (image.width !== 2 || image.height !== 2) return false;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 2;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, 2, 2).data;
        if (!pixels.every((value, i) => value === color[i % 4])) return false;
      }
      return true;
    }, samples);
    assert(valid, 'Representative batch PNGs must preserve dimensions and the color for each filename');

    const single = await download(button('Download 0.png', dialog));
    assert(downloads.length === 2 && downloads[1] === '0.png', 'The row action must download one PNG');
    assert(single.equals(entries.get('0.png')), 'The row PNG must match its ZIP member');
  } finally {
    page.off('download', recordDownload);
  }
}

async function checkLimits({ page, pick, top, button, dialog, project, save, download }) {
  // Sparse files exercise the real File.size checks without putting 230 MiB into memory.
  const directory = await mkdtemp(join(tmpdir(), '900image-limits-'));
  try {
    for (const [action, extension, size] of [['Open', 'png', 50], ['Open', 'psd', 100], ['Load', 'json', 80]]) {
      const path = join(directory, 'oversize.' + extension);
      await writeFile(path, '');
      await truncate(path, size * 1024 * 1024 + 1);
      await pick(action, path);
      await page.getByText('Maximum is ' + size + '.0 MB.').waitFor();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const external = structuredClone(project);
  external.layers[0].dataUrl = 'https://example.invalid/blocked.png';
  await pick('Load', jsonFile(external));
  await page.getByText(/must be an embedded PNG image/).waitFor();

  const unexpectedDownloads = [];
  const recordDownload = file => unexpectedDownloads.push(file.suggestedFilename());
  page.on('download', recordDownload);
  await top('Export').click();
  await dialog.getByLabel('Resize on export').check();
  await dialog.getByPlaceholder('Width').fill('8193');
  await button('Export', dialog).click();
  await page.getByText(/Maximum dimension is 8192px/).waitFor();
  await button('Cancel', dialog).click();
  page.off('download', recordDownload);
  assert.deepEqual(unexpectedDownloads, []);

  await top('Batch Processing').click();
  const inputs = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const ctx = canvas.getContext('2d');
    return Array.from({ length: 51 }, (_, i) => {
      ctx.fillStyle = `rgb(${i * 5}, 0, 0)`;
      ctx.fillRect(0, 0, 2, 2);
      return canvas.toDataURL('image/png').split(',')[1];
    });
  });
  await dialog.locator('#batch-file-input').setInputFiles(inputs.map((data, i) =>
    ({ name: i + '.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })));
  await page.getByText(/The batch limit is 50 files/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^Remove / }).count(), 50);
  await checkBatchDownloads(page, dialog, button, download);
  await button('Close', dialog).last().click();

  const after = await save();
  assert.deepEqual(after, { ...project, savedAt: after.savedAt }, 'Rejected inputs must leave the open project intact');
}

async function verify(name) {
  assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
  // Firefox disables service workers in private windows. Use a disposable profile for every run.
  const context = await engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
    viewport: desktop, acceptDownloads: true, locale: 'en-US',
  });
  let server;
  try {
    server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    const workers = [];
    const origin = new URL(server.resolvedUrls.local[0]).origin;
    context.on('request', request => {
      const url = new URL(request.url());
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) errors.push(url.href);
    });
    await page.addInitScript(() => {
      window.blockedResources = [];
      document.addEventListener('securitypolicyviolation', event => window.blockedResources.push(event.blockedURI));
    });
    page.on('pageerror', err => errors.push(err.message));
    page.on('dialog', dialog => {
      if (dialog.type() !== 'confirm' && dialog.type() !== 'beforeunload') errors.push(dialog.message());
      return dialog.accept();
    });
    page.on('worker', worker => workers.push(worker.url()));
    const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
    const top = label => button(label, page.locator('header'));
    const dialog = page.getByRole('dialog');
    const pick = async (label, files) => {
      const chooser = page.waitForEvent('filechooser');
      await top(label).click();
      await (await chooser).setFiles(files);
    };
    const download = async trigger => {
      const file = page.waitForEvent('download');
      await trigger.click();
      return readFile(await (await file).path());
    };
    const save = async () => JSON.parse((await download(top('Save'))).toString());
    const exportImage = async format => {
      await top('Export').click();
      await button(format, dialog).click();
      const bytes = await download(button('Export', dialog));
      const type = bytes[0] === 137 ? 'PNG' : bytes[0] === 255 ? 'JPEG' :
        bytes.toString('ascii', 8, 12) === 'WEBP' ? 'WEBP' : 'unknown';
      assert.equal(type, format);
      return bytes;
    };

    await page.goto(server.resolvedUrls.local[0]);
    await top('New').waitFor();
    console.log(name, await page.evaluate(() => navigator.userAgent));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await checkReleaseAssets(page);
    const canvas = page.locator('main canvas').first();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector('main canvas').clientWidth === 390);
    const box = await canvas.boundingBox();
    await button('Editor panels').click();
    await page.waitForFunction(height => document.querySelector('main canvas').clientHeight > height, box.height);
    await button('Editor panels').click();
    for (const locale of ['es', 'fr', 'pt', 'ar', 'hi', 'sw', 'en']) {
      await page.locator('#lang-select').selectOption(locale);
      assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, locale);
      assert.doesNotMatch(await page.locator('body').innerText(), /\b(?:toast|canvas|action|layer|tool|status|filters|dialog)\.\w+/);
    }
    await page.setViewportSize(desktop);
    await pick('Open', ['red-2x2.png', 'red-2x2.jpg', 'red-2x2.webp'].map(fixture));
    const waitForLayers = count => page.waitForFunction(
      n => document.querySelectorAll('aside [draggable=true]').length === n, count,
    );
    await waitForLayers(3);
    const rasters = await save();
    assert.equal(rasters.layers.length, 3);
    assert.equal(rasters.canvasWidth, 2);
    await pick('Open', fixture('red-2x2.psd'));
    await waitForLayers(1);
    const openLayered = async () => {
      await pick('Open', fixture('layered-12x10.psd'));
      await page.getByText('Blue overlay', { exact: true }).waitFor();
    };
    await openLayered();
    const psd = await save();
    assert.deepEqual(psd.layers.map(l => l.name), ['Red base', 'Blue overlay', 'Hidden marker']);
    assert(Math.abs(psd.layers[1].opacity - 128 / 255) < 0.001);
    assert(psd.layers[1].maskDataUrl && !psd.layers[2].visible);
    const png = await exportImage('PNG');
    const [width, height, blend, masked] = await page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(img, 0, 0);
      return [img.width, img.height, ...[4, 7].map(x => [...ctx.getImageData(x, 3, 1, 1).data])];
    }, png.toString('base64'));
    assert.deepEqual([width, height], [12, 10]);
    assert(blend.every((v, i) => Math.abs(v - [117, 73, 130, 255][i]) <= 2));
    assert.deepEqual(masked, [200, 40, 30, 255]);
    // Merge the masked, half-opacity layer down onto its base, and verify
    // every output pixel as well as the editable state following Undo.
    await page.getByText('Blue overlay', { exact: true }).click();
    await button('Merge Down').click();
    await waitForLayers(2);
    const merged = await exportImage('PNG');
    const changed = await page.evaluate(async images => {
      const [before, after] = await Promise.all(images.map(async encoded => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + encoded;
        await image.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, 12, 10).data;
      }));
      return before.filter((value, i) => value !== after[i]).length;
    }, [png, merged].map(data => data.toString('base64')));
    assert.equal(changed, 0, 'Merge Down must preserve the masked composite');
    await page.keyboard.press('Control+z');
    await waitForLayers(3);
    const separated = await save();
    assert.equal(separated.layers[1].maskDataUrl, psd.layers[1].maskDataUrl);
    await exportImage('JPEG');
    const webp = await page.evaluate(() => document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp;'));
    if (webp) {
      await exportImage('WEBP');
    } else {
      await top('Export').click();
      assert(await button('WEBP', dialog).isDisabled());
      assert(await dialog.locator('#export-webp-note').isVisible());
      await button('Cancel', dialog).click();
      await top('Batch Processing').click();
      assert(await dialog.locator('#batch-webp-note').isVisible());
      assert(await dialog.locator('option[value="webp"]').evaluate(el => el.disabled));
      await button('Close', dialog).last().click();
    }
    console.log(name, 'layout, locales, raster and PSD pixels passed, WebP encoder available:', webp);

    psd.layers[0].name = '';
    psd.layers[1].name = 'X'.repeat(121);
    await pick('Load', jsonFile(psd));
    await page.getByText('X'.repeat(120), { exact: true }).waitFor();
    const repaired = await save();
    assert.equal(repaired.layers[0].name, 'Layer');
    assert.equal(repaired.layers[1].name.length, 120);
    assert.equal(repaired.layers[1].maskEnabled, true);
    assert.equal(repaired.layers[1].opacity, psd.layers[1].opacity);
    await checkLimits({ page, pick, top, button, dialog, project: repaired, save, download });
    assert.deepEqual(await page.evaluate(() => window.blockedResources), []);
    console.log(name, 'manifest, CSP, file, project, export and batch limits passed');
    await top('New').click();
    for (const field of await dialog.locator('input[type=number]').all()) await field.fill('600');
    await button('Create').click();
    await button('Add Layer').click();
    await top('Gradient').click();
    await button('Apply Gradient').click();
    const before = await save();
    assert.equal(before.canvasWidth, 600);
    assert.equal(before.layers.length, 1);
    await button('Add layer mask').click();
    await button('Paint mask').click();
    await button('Hide').click();
    await canvas.click();
    const hidden = await save();
    assert.equal(hidden.layers[0].dataUrl, before.layers[0].dataUrl);
    await page.keyboard.press('Control+z');
    const undone = await save();
    assert.notEqual(hidden.layers[0].maskDataUrl, undone.layers[0].maskDataUrl);
    await page.keyboard.press('Control+Shift+z');
    assert.equal((await save()).layers[0].maskDataUrl, hidden.layers[0].maskDataUrl);

    // Wait for the real autosave timer, then remove the origin server completely.
    const hasAutosave = () => page.evaluate(async mask => {
      const db = await new Promise(resolve => {
        const request = indexedDB.open('900image');
        request.onsuccess = () => resolve(request.result);
      });
      const stored = await new Promise(resolve => {
        const request = db.transaction('projects').objectStore('projects').getAll();
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return stored.some(project => project.layers[0]?.maskDataUrl === mask);
    }, hidden.layers[0].maskDataUrl);
    const deadline = Date.now() + 65000;
    while (!await hasAutosave()) {
      assert(Date.now() < deadline, 'Timed out waiting for the saved mask in IndexedDB');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    console.log(name, 'autosave verified');
    await server.close();
    server = undefined;
    await page.reload();
    assert(await hasAutosave(), 'The saved mask must persist after an offline reload');
    await button('Restore').click();
    await button('Paint mask').waitFor();
    const restored = await save();
    assert.equal(restored.layers[0].maskDataUrl, hidden.layers[0].maskDataUrl);
    // A linear ramp can survive a symmetric blur unchanged. Add a sharp alpha edge,
    // then verify that the filter softens it even on engines without gradient dithering.
    await top('Eraser').click();
    await canvas.click();
    const sample = async () => {
      const project = await save();
      return page.evaluate(async dataUrl => {
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        const surface = document.createElement('canvas');
        surface.width = image.width;
        surface.height = image.height;
        const ctx = surface.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const row = ctx.getImageData(0, 300, 600, 1).data;
        const alpha = row.filter((_, i) => i % 4 === 3);
        return {
          dark: row[4 * 10], light: row[4 * 590], center: alpha[300],
          partial: alpha.filter(value => value > 0 && value < 255).length,
        };
      }, project.layers[0].dataUrl);
    };
    const sharp = await sample();
    assert(sharp.dark < 20 && sharp.light > 235, 'Gradient should span the layer');
    assert.equal(sharp.center, 0, 'Eraser should make a transparent center');
    await button('Gaussian Blur').click();
    await page.waitForFunction(() => document.querySelector('button[title="Gaussian Blur"]')?.disabled === false);
    const blurred = await sample();
    console.log(name, 'partial alpha pixels on the center line', sharp.partial, '->', blurred.partial);
    assert(blurred.partial > sharp.partial, 'Blur should soften the erased edge');
    await openLayered();
    assert.deepEqual(errors, []);
    console.log(name, 'project, masks, undo, redo, offline recovery, blur and PSD passed', workers);
  } finally {
    await server?.close();
    await context.close();
  }
}

for (const name of requested.length ? requested : ['chromium']) await verify(name);
