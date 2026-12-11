import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const requested = process.argv.slice(2);
const desktop = { width: 1366, height: 850 };
const fixture = file => join(process.cwd(), 'release-fixtures', file);
const jsonFile = project => ({
  name: 'project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
});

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
