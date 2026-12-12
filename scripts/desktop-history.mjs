import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, chrome: chromium, firefox, webkit, msedge: chromium };
const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), `Unknown browser: ${name}`);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function verify(name, url) {
  const context = await engines[name].launchPersistentContext('', {
    ...(name === 'chrome' || name === 'msedge' ? { channel: name } : {}),
    viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true,
  });
  const page = context.pages()[0] ?? await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const top = label => button(page.locator('header'), label);
  let stage = 'startup';
  try {
    await page.addInitScript(() => {
      // Capture the exact project Blob while exercising the Save button.
      // Suppress repeated native downloads, which Chromium gates per origin.
      const projects = new Map();
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => {
        const url = create(blob);
        if (blob.type === 'application/json') projects.set(url, blob);
        return url;
      };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        const project = projects.get(this.href);
        if (!project || !this.download.endsWith('.json')) return click.call(this);
        projects.delete(this.href);
        window.__historySave = project.text();
      };
    });
    await page.goto(url);
    const png = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 180; canvas.height = 160;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#385a78'; ctx.fillRect(0, 0, 180, 160);
      ctx.fillStyle = '#d83248'; ctx.fillRect(40, 35, 90, 75);
      ctx.fillStyle = '#f6d564'; ctx.fillRect(75, 65, 50, 50);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top('Open').click()]);
    await chooser.setFiles({ name: 'History fixture.png', mimeType: 'image/png', buffer: png });
    await page.getByText('History fixture', { exact: true }).waitFor();
    const save = async () => {
      await page.evaluate(() => { delete window.__historySave; });
      await top('Save').click();
      await page.waitForFunction(() => Boolean(window.__historySave));
      return page.evaluate(async () => {
        // Translucent pixels can round differently in PNGs yet decode to the same
        // canvas values. Compare every decoded RGBA byte and all project metadata.
        async function fingerprint(src) {
          const image = new Image();
          image.src = src;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(image, 0, 0);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const digest = await crypto.subtle.digest('SHA-256', pixels);
          return [canvas.width, canvas.height, ...new Uint8Array(digest)];
        }
        const project = JSON.parse(await window.__historySave);
        delete project.savedAt;
        for (const layer of project.layers) {
          layer.dataUrl = await fingerprint(layer.dataUrl);
          if (layer.maskDataUrl) layer.maskDataUrl = await fingerprint(layer.maskDataUrl);
        }
        return project;
      });
    };
    const drag = async (x1, y1, x2, y2) => {
      const box = await page.locator('main canvas').first().boundingBox();
      assert(box);
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x + x1, y + y1);
      await page.mouse.down();
      await page.mouse.move(x + x2, y + y2, { steps: 8 });
      await page.mouse.up();
    };
    const check = async (label, action, assertEdit) => {
      stage = label;
      const before = await save();
      await action();
      const after = await save();
      assert.notDeepEqual(after, before, `${label} must change the saved document`);
      assertEdit(before, after);
      await top('Undo').click();
      const undone = await save();
      assert.deepEqual(undone, before, `${label} undo must restore the previous saved document`);
      await top('Redo').click();
      const redone = await save();
      assert.deepEqual(redone, after, `${label} redo must restore the edited saved document`);
      console.log(`${name}: ${label} undo/redo passed`);
    };

    const pixelsChanged = (before, after) => assert.notDeepEqual(after.layers[0].dataUrl, before.layers[0].dataUrl);
    await check('brush', async () => {
      await top('Brush').click();
      await drag(-25, -5, 25, -5);
    }, pixelsChanged);

    await check('eraser', async () => {
      await top('Eraser').click();
      await drag(-10, -5, 15, -5);
    }, pixelsChanged);

    await check('move', async () => {
      await top('Move').click();
      await drag(0, 0, 16, 11);
    }, (before, after) => assert.notDeepEqual([after.layers[0].x, after.layers[0].y], [before.layers[0].x, before.layers[0].y]));

    await check('rectangle', async () => {
      await top('Rectangle').click();
      await drag(-30, -25, 30, 25);
    }, pixelsChanged);

    await check('crop', async () => {
      await top('Crop').click();
      await drag(-55, -45, 55, 45);
      await button(page, 'Apply crop').click();
    }, (before, after) => assert(after.canvasWidth < before.canvasWidth && after.canvasHeight < before.canvasHeight));

    await check('resize', async () => {
      await top('Resize').click();
      const dialog = page.getByRole('dialog', { name: 'Resize Canvas' });
      await dialog.getByRole('spinbutton', { name: 'Width' }).fill('80');
      await button(dialog, 'Apply').click();
      await dialog.waitFor({ state: 'hidden' });
    }, (_, after) => assert.equal(after.canvasWidth, 80));

    await check('rotate', () => top('Rotate 90° clockwise').click(), (before, after) => {
      assert.deepEqual([after.canvasWidth, after.canvasHeight], [before.canvasHeight, before.canvasWidth]);
    });

    await check('layer opacity', async () => {
      await page.locator('#layer-opacity').fill('55');
      await page.locator('#layer-opacity').dispatchEvent('change');
    }, (_, after) => assert.equal(after.layers[0].opacity, 0.55));

    await check('layer blend mode', () => page.locator('#layer-blend').selectOption('multiply'),
      (_, after) => assert.equal(after.layers[0].blendMode, 'multiply'));

    // This small layer uses the synchronous filter path.
    await check('sharpen filter', () => button(page, 'Sharpen').click(), pixelsChanged);

    await check('pixel adjustment', async () => {
      const panel = page.locator('aside');
      await panel.getByRole('slider', { name: /^Brightness/ }).fill('35');
      await button(panel, 'Apply').click();
    }, pixelsChanged);

    assert.deepEqual(errors, [], 'No uncaught page errors');
  } catch (error) {
    throw new Error(`${name}: ${stage} failed: ${error.message}`, { cause: error });
  } finally {
    await context.close();
  }
}

const server = await preview({ build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0]);
} finally {
  await server.close();
}
