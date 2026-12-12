import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const pngSignature = '89504e470d0a1a0a';
const pngDataUrl = bytes => 'data:image/png;base64,' + bytes.toString('base64');

async function createProject(page) {
  return page.evaluate(() => {
    const png = (width, height, paint) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      paint?.(canvas.getContext('2d'));
      return canvas.toDataURL('image/png');
    };
    const solid = (width, height, color) => png(width, height, ctx => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
    });
    const base = {
      x: 8, y: 8, width: 64, height: 48, opacity: 1, visible: true, blendMode: 'normal',
      maskDataUrl: null, maskEnabled: false, isAdjustment: false, adjustmentValues: null,
    };
    return {
      version: 1, canvasWidth: 96, canvasHeight: 64, activeLayerId: 'overlay', savedAt: 0,
      layers: [
        { ...base, id: 'base', name: 'Base swatch', dataUrl: solid(64, 48, '#385a78') },
        {
          ...base, id: 'overlay', name: 'Masked swatch', x: 28, y: 16, width: 40, height: 32, opacity: 0.5,
          dataUrl: solid(40, 32, '#802850'), maskEnabled: true,
          maskDataUrl: png(40, 32, ctx => {
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, 20, 32);
          }),
        },
        {
          ...base, id: 'marker', name: 'Hidden marker', x: 75, y: 4, width: 16, height: 16,
          visible: false, blendMode: 'screen', dataUrl: solid(16, 16, '#206000'),
        },
        {
          ...base, id: 'brighten', name: 'Brightness adjustment', x: 0, y: 0, width: 96, height: 64,
          dataUrl: png(96, 64), isAdjustment: true,
          adjustmentValues: {
            brightness: 10, contrast: 0, saturation: 0, hue: 0, temperature: 0,
            vibrance: 0, exposure: 0, highlights: 0, shadows: 0,
          },
        },
      ],
    };
  });
}

async function decode(page, src) {
  return page.evaluate(async dataUrl => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    const width = canvas.width = image.naturalWidth;
    const height = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return { width, height, pixels: [...ctx.getImageData(0, 0, width, height).data] };
  }, src);
}

function pixelAt(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return image.pixels.slice(offset, offset + 4);
}

function assertPixel(actual, expected, tolerance, where) {
  assert(actual.every((channel, i) => Math.abs(channel - expected[i]) <= tolerance),
    `${where}: expected RGBA ${expected}, got ${actual}`);
}

function assertFlattened(image) {
  assert.deepEqual([image.width, image.height], [96, 64]);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const blend = x >= 28 && x < 48 && y >= 16 && y < 48;
      const base = x >= 8 && x < 72 && y >= 8 && y < 56;
      const expected = blend ? [118, 91, 126, 255] : base ? [82, 116, 146, 255] : [0, 0, 0, 0];
      assertPixel(pixelAt(image, x, y), expected, base ? 2 : 0, `Composite (${x}, ${y})`);
    }
  }
}

async function assertSavedProject(page, original, saved) {
  assert.deepEqual(
    [saved.version, saved.canvasWidth, saved.canvasHeight, saved.activeLayerId],
    [original.version, original.canvasWidth, original.canvasHeight, original.activeLayerId],
  );
  assert.equal(saved.layers.length, original.layers.length);
  for (const [index, layer] of saved.layers.entries()) {
    const { dataUrl, maskDataUrl, ...metadata } = layer;
    const { dataUrl: expectedImage, maskDataUrl: expectedMask, ...expectedMetadata } = original.layers[index];
    assert.deepEqual(metadata, expectedMetadata);
    assert.deepEqual(await decode(page, dataUrl), await decode(page, expectedImage), layer.name);
    if (expectedMask) {
      assert.deepEqual(await decode(page, maskDataUrl), await decode(page, expectedMask), layer.name + ' mask');
    } else {
      assert.equal(maskDataUrl, null);
    }
  }
}

async function interceptPrint(page) {
  await page.addInitScript(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      if (!popup) return popup;
      popup.print = () => {
        const doc = popup.document;
        const style = doc.querySelector('style');
        const image = doc.querySelector('img');
        const imageRule = [...style.sheet.cssRules].find(rule => rule.selectorText === 'img');
        const bodyStyle = popup.getComputedStyle(doc.body);
        window.printRequests ??= [];
        window.printRequests.push({
          title: doc.title, direction: bodyStyle.direction, styles: style.textContent,
          imageWidth: imageRule.style.width, imageHeight: imageRule.style.height, imageFit: imageRule.style.objectFit,
          display: bodyStyle.display, alignment: bodyStyle.alignItems, justification: bodyStyle.justifyContent,
          overflow: bodyStyle.overflow, dataUrl: image.src,
        });
      };
      return popup;
    };
  });
}

async function verify(name, serverUrl) {
  const context = await engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
    viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true,
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('popup', popup => popup.on('pageerror', error => errors.push(error.message)));
    page.on('dialog', dialog => dialog.accept());
    await interceptPrint(page);
    const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
    const top = label => button(label, page.locator('header'));
    const dialog = page.getByRole('dialog');
    const load = async (project, layerName = 'Masked swatch') => {
      const chooser = page.waitForEvent('filechooser');
      await top('Load').click();
      await (await chooser).setFiles({
        name: 'layered-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.getByText(layerName, { exact: true }).waitFor();
    };
    const download = async trigger => {
      const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
      return { bytes: await readFile(await file.path()), filename: file.suggestedFilename() };
    };
    const exportImage = async (format, options = {}) => {
      await top('Export').click();
      await button(format, dialog).click();
      if (options.activeLayer) await dialog.getByRole('checkbox', { name: 'Flatten all layers' }).uncheck();
      if (options.width) {
        await dialog.getByRole('checkbox', { name: 'Resize on export' }).check();
        const width = dialog.getByPlaceholder('Width');
        assert.equal(await width.inputValue(), '40');
        assert.equal(await dialog.getByPlaceholder('Height').inputValue(), '32');
        await width.fill(String(options.width));
        assert.equal(await dialog.getByPlaceholder('Height').inputValue(), String(options.height));
      }
      const { bytes, filename } = await download(button('Export', dialog));
      await dialog.waitFor({ state: 'hidden' });
      if (format === 'PNG') {
        assert.match(filename, /\.png$/);
        assert.equal(bytes.subarray(0, 8).toString('hex'), pngSignature);
        return decode(page, pngDataUrl(bytes));
      }
      assert.match(filename, /\.jpg$/);
      assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff');
      return decode(page, 'data:image/jpeg;base64,' + bytes.toString('base64'));
    };

    await page.goto(serverUrl);
    const project = await createProject(page);
    await load(project);
    const before = await exportImage('PNG');
    assertFlattened(before);
    const saved = await download(top('Save'));
    assert.match(saved.filename, /\.json$/);
    const savedProject = JSON.parse(saved.bytes.toString('utf8'));
    await assertSavedProject(page, project, savedProject);

    await top('New').click();
    await button('Create', dialog).click();
    await page.getByText('Masked swatch', { exact: true }).waitFor({ state: 'hidden' });
    await load(savedProject);
    const after = await exportImage('PNG');
    assert.deepEqual(after, before, 'Reloading the downloaded project changed the composite pixels.');

    const jpeg = await exportImage('JPEG');
    assert.deepEqual([jpeg.width, jpeg.height], [96, 64]);
    assertPixel(pixelAt(jpeg, 37, 31), [118, 91, 126, 255], 8, 'JPEG overlay');
    assertPixel(pixelAt(jpeg, 62, 31), [82, 116, 146, 255], 8, 'JPEG base');

    await top('Print').click();
    await dialog.getByRole('combobox', { name: 'Paper Size' }).selectOption('a4');
    await dialog.getByRole('combobox', { name: 'Orientation' }).selectOption('landscape');
    await dialog.getByRole('slider').fill('12');
    const previewImage = dialog.getByRole('img', { name: 'Print Preview' });
    assert.deepEqual(await decode(page, await previewImage.getAttribute('src')), after);

    const layouts = [
      { mode: 'contain', width: 273, height: 182, objectFit: 'contain' },
      { mode: 'cover', width: 279, height: 186, objectFit: 'cover' },
      { mode: 'actual', width: 25.4, height: 25.4 * 64 / 96, objectFit: '' },
    ];
    for (const [index, layout] of layouts.entries()) {
      await dialog.getByRole('combobox', { name: 'Fit', exact: true }).selectOption(layout.mode);
      await button('Print', dialog).click();
      try {
        await page.waitForFunction(count => window.printRequests?.length >= count, index + 1);
      } catch (error) {
        console.error('Print capture failed:', errors);
        throw error;
      }
      const printed = await page.evaluate(i => window.printRequests[i], index);
      assert.equal(printed.title, 'Print - 900Image');
      assert.equal(printed.direction, 'ltr');
      assert.match(printed.styles, /@page\s*\{\s*size:\s*a4 landscape;\s*margin:\s*12mm;/);
      assert.deepEqual([printed.display, printed.alignment, printed.justification, printed.overflow],
        ['flex', 'center', 'center', 'hidden']);
      assert.match(printed.imageWidth, /mm$/);
      assert.match(printed.imageHeight, /mm$/);
      assert(Math.abs(parseFloat(printed.imageWidth) - layout.width) < 0.01, layout.mode + ' print width');
      assert(Math.abs(parseFloat(printed.imageHeight) - layout.height) < 0.01, layout.mode + ' print height');
      assert.equal(printed.imageFit, layout.objectFit);
      assert.deepEqual(await decode(page, printed.dataUrl), after, layout.mode + ' print pixels');
    }
    assert.equal(await page.evaluate(() => window.printRequests.length), layouts.length);
    await button('Close', dialog).click();

    const raw = await exportImage('PNG', { activeLayer: true });
    assert.deepEqual([raw.width, raw.height], [40, 32]);
    assertPixel(pixelAt(raw, 30, 16), [128, 40, 80, 255], 0, 'Unflattened active layer');
    const resized = await exportImage('PNG', { activeLayer: true, width: 80, height: 64 });
    assert.deepEqual([resized.width, resized.height], [80, 64]);
    assertPixel(pixelAt(resized, 70, 50), [128, 40, 80, 255], 1, 'Resized active layer');

    const alphas = Array.from({ length: 256 }, (_, alpha) => alpha);
    const translucent = await page.evaluate(alphas => {
      const canvas = document.createElement('canvas');
      const width = canvas.width = alphas.length;
      const height = canvas.height = 4;
      const ctx = canvas.getContext('2d');
      const image = ctx.createImageData(width, height);
      for (let i = 0; i < width * height; i++) {
        image.data.set([i % 256, (i * 17) % 256, (i * 59) % 256, alphas[i % width]], i * 4);
      }
      ctx.putImageData(image, 0, 0);
      return {
        x: 0, y: 0, width, height, id: 'alpha-ramp', name: 'Translucent alpha ramp',
        opacity: 1, visible: true, blendMode: 'normal', maskDataUrl: null, maskEnabled: false,
        isAdjustment: false, adjustmentValues: null, dataUrl: canvas.toDataURL('image/png'),
      };
    }, alphas);
    const singleLayer = {
      version: 1, canvasWidth: translucent.width, canvasHeight: translucent.height,
      activeLayerId: translucent.id, savedAt: 0, layers: [translucent],
    };
    await load(singleLayer, translucent.name);
    const directPng = await exportImage('PNG');
    const directJpeg = await exportImage('JPEG');
    assert.deepEqual([directPng.width, directPng.height], [translucent.width, translucent.height]);
    assert.deepEqual(alphas.map((_, x) => pixelAt(directPng, x, 2)[3]), alphas, 'PNG export changed the alpha ramp');

    const hidden = { ...translucent, id: 'hidden-ramp', name: 'Hidden comparison layer', visible: false };
    await load({ ...singleLayer, layers: [translucent, hidden] }, hidden.name);
    assert.deepEqual(await exportImage('PNG'), directPng, 'Direct and composited PNG pixels differ');
    assert.deepEqual(await exportImage('JPEG'), directJpeg, 'Direct and composited JPEG pixels differ');
    assert.deepEqual(errors, []);
    console.log(`${name}: layered JSON round trip, transparent PNG, resized active layer, JPEG and three print layouts passed`);
  } finally {
    await context.close();
  }
}

const names = process.argv.slice(2);
if (names.length === 0) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const server = await preview({
  build: { outDir: process.env.LAYERED_OUTPUT_DIST ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0]);
} finally {
  await server.close();
}
