import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { writePsdBuffer } from 'ag-psd';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const psdMimeType = 'image/vnd.adobe.photoshop';
// Scale each point of the same reference artwork into a rectangular block.
// The large case exercises 15.96 MP while keeping all mask boundaries integral.
const large = process.argv.includes('--large');
const sx = large ? 200 : 1;
const sy = large ? 285 : 1;
const dimensions = { width: 20 * sx, height: 14 * sy };
const baseColor = [192, 128, 64];
const multiplyColor = [128, 64, 255];
const multiplyOpacity = (128 / 255) * (192 / 255) * (204 / 255);

function imageData(width, height, colorAt) {
  const stride = width * sx * 4;
  const data = new Uint8ClampedArray(stride * height * sy);
  for (let y = 0; y < height; y++) {
    const row = y * sy * stride;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colorAt(x, y);
      const rgba = [r, g, b, a];
      for (let dx = 0; dx < sx; dx++) data.set(rgba, row + (x * sx + dx) * 4);
    }
    for (let dy = 1; dy < sy; dy++) data.copyWithin(row + dy * stride, row, row + stride);
  }
  return { width: width * sx, height: height * sy, data };
}

function solid(width, height, color) {
  return imageData(width, height, () => color);
}

function fixture() {
  const multiply = {
    name: 'Masked tint', left: 4 * sx, top: 3 * sy, blendMode: 'multiply', opacity: 204 / 255,
    imageData: solid(8, 6, multiplyColor),
    mask: {
      left: 6 * sx, top: 4 * sy, defaultColor: 255, positionRelativeToLayer: false,
      imageData: imageData(4, 4, x => Array(3).fill([0, 128, 255, 255][x])),
    },
  };
  const relative = {
    name: 'Relative mask', left: -2 * sx, top: 10 * sy, imageData: solid(6, 4, [0, 96, 224]),
    mask: {
      left: -sx, top: -sy, positionRelativeToLayer: true, defaultColor: 0,
      imageData: solid(5, 4, [255, 255, 255]),
    },
  };
  const disabled = {
    name: 'Disabled mask', left: 14 * sx, top: 10 * sy, imageData: solid(3, 2, [48, 180, 96]),
    mask: {
      left: 14 * sx, top: 10 * sy, defaultColor: 0, disabled: true, imageData: solid(3, 2, [0, 0, 0]),
    },
  };
  const realMaskOnly = {
    name: 'Real raster mask', left: 17 * sx, top: 10 * sy, imageData: solid(3, 3, [240, 40, 120]),
    realMask: {
      left: 18 * sx, top: 11 * sy, defaultColor: 0, imageData: solid(2, 1, [255, 255, 255]),
    },
  };
  return writePsdBuffer({
    ...dimensions,
    children: [
      { name: 'Base', imageData: solid(20, 14, baseColor) },
      {
        name: 'Outer', opacity: 128 / 255, blendMode: 'pass through',
        children: [{ name: 'Inner', opacity: 192 / 255, blendMode: 'pass through', children: [multiply] }],
      },
      relative,
      disabled,
      realMaskOnly,
      {
        name: 'Hidden', hidden: true, blendMode: 'pass through',
        children: [{ name: 'Nested', children: [
          { name: 'Marker', imageData: solid(20, 14, [0, 255, 0]) },
        ] }],
      },
    ],
  });
}

function tooDeepFixture() {
  let layer = { name: 'Leaf', imageData: solid(1, 1, [255, 0, 0]) };
  for (let depth = 1; depth <= 22; depth++) layer = { name: 'Group ' + depth, children: [layer] };
  return writePsdBuffer({ width: sx, height: sy, children: [layer] });
}

async function decodePng(page, dataUrl) {
  return page.evaluate(async ({ src, sx, sy }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    // Hash every decoded row in strips so the verifier does not allocate another
    // full-size canvas, RGBA buffer and digest input alongside the editor.
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = sy;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = [];
    const digest = [];
    for (let y = 0; y < height; y += sy) {
      ctx.clearRect(0, 0, width, sy);
      ctx.drawImage(image, 0, y, width, sy, 0, 0, width, sy);
      const data = ctx.getImageData(0, 0, width, sy).data;
      digest.push(...new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
      for (let x = 0; x < width; x += sx) {
        const index = x * 4;
        pixels.push(...data.subarray(index, index + 4));
      }
    }
    canvas.width = canvas.height = 0;
    image.removeAttribute('src');
    return { width, height, pixels, digest };
  }, { src: dataUrl, sx, sy });
}

function pixelAt(image, x, y) {
  const index = (y * (image.width / sx) + x) * 4;
  return image.pixels.slice(index, index + 4);
}

function assertComposite(image) {
  assert.deepEqual([image.width, image.height], [dimensions.width, dimensions.height]);
  const blended = alpha => [
    ...baseColor.map((base, i) => Math.round(base * (1 - (1 - multiplyColor[i] / 255) * alpha))),
    255,
  ];
  const samples = [
    { x: 19, y: 1, rgba: [...baseColor, 255], label: 'hidden ancestor' },
    { x: 4, y: 5, rgba: blended(multiplyOpacity), label: 'mask default outside absolute bounds', tolerance: 2 },
    { x: 6, y: 5, rgba: [...baseColor, 255], label: 'absolute black mask' },
    { x: 7, y: 5, rgba: blended(multiplyOpacity * 128 / 255), label: 'absolute partial mask', tolerance: 2 },
    { x: 8, y: 5, rgba: blended(multiplyOpacity), label: 'nested opacity and multiply blend', tolerance: 2 },
    { x: 0, y: 10, rgba: [0, 96, 224, 255], label: 'relative mask on negative layer offset' },
    { x: 2, y: 10, rgba: [...baseColor, 255], label: 'relative mask right edge' },
    { x: 0, y: 13, rgba: [...baseColor, 255], label: 'relative mask bottom edge' },
    { x: 15, y: 11, rgba: [48, 180, 96, 255], label: 'disabled mask' },
    { x: 17, y: 11, rgba: [...baseColor, 255], label: 'real raster mask default' },
    { x: 18, y: 11, rgba: [240, 40, 120, 255], label: 'real raster mask only' },
  ];
  for (const { x, y, rgba, label, tolerance = 0 } of samples) {
    const actual = pixelAt(image, x, y);
    assert(actual.every((value, i) => Math.abs(value - rgba[i]) <= tolerance),
      `${label} at (${x}, ${y}): got ${actual}, expected ${rgba}`);
  }
}

async function assertProject(page, project) {
  assert.deepEqual([project.canvasWidth, project.canvasHeight], [dimensions.width, dimensions.height]);
  assert.deepEqual(project.layers.map(({ name, x, y, width, height, visible, blendMode, maskEnabled }) =>
    [name, x / sx, y / sy, width / sx, height / sy, visible, blendMode, maskEnabled]), [
    ['Base', 0, 0, 20, 14, true, 'normal', false],
    ['Outer/Inner/Masked tint', 4, 3, 8, 6, true, 'multiply', true],
    ['Relative mask', -2, 10, 6, 4, true, 'normal', true],
    ['Disabled mask', 14, 10, 3, 2, true, 'normal', false],
    ['Real raster mask', 17, 10, 3, 3, true, 'normal', true],
    ['Hidden/Nested/Marker', 0, 0, 20, 14, false, 'normal', false],
  ]);
  assert(Math.abs(project.layers[1].opacity - multiplyOpacity) < 1e-9, 'Saved opacity must include both ancestors');
  for (const [index, points] of [
    [1, [[0, 0, 255], [2, 2, 0], [3, 2, 128], [4, 2, 255]]],
    [2, [[2, 0, 255], [4, 0, 0], [2, 3, 0]]],
    [3, [[0, 0, 0]]],
    [4, [[0, 1, 0], [1, 1, 255], [2, 2, 0]]],
  ]) {
    const layer = project.layers[index];
    const mask = await decodePng(page, layer.maskDataUrl);
    assert.deepEqual([mask.width, mask.height], [layer.width, layer.height], layer.name + ' mask dimensions');
    for (const [x, y, alpha] of points) assert.equal(pixelAt(mask, x, y)[3], alpha, layer.name + ' mask alpha');
  }
}

async function verify(name, serverUrl, layered, excessiveDepth) {
  const context = await engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
    viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block',
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(large ? 90000 : 20000);
    const errors = [];
    const confirmations = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => {
      confirmations.push(dialog.type());
      await dialog.accept();
    });
    const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
    const top = label => button(label, page.locator('header'));
    const dialog = page.getByRole('dialog');
    const pick = async (label, file) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top(label).click()]);
      await chooser.setFiles(file);
    };
    const download = async trigger => {
      const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
      return readFile(await file.path());
    };
    const save = async () => JSON.parse((await download(top('Save'))).toString('utf8'));
    const exportPng = async () => {
      await top('Export').click();
      const bytes = await download(button('Export', dialog));
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      await dialog.waitFor({ state: 'hidden' });
      return 'data:image/png;base64,' + bytes.toString('base64');
    };

    await page.goto(serverUrl);
    if (!large) {
      // Some engines round translucent channels during canvas export. Compare
      // the merged image with the same pixels from an ordinary editable layer.
      const sample = () => solid(3, 2, [0, 40, 120, 128]);
      const control = writePsdBuffer({
        width: 3, height: 2, children: [{ name: 'Translucent control', imageData: sample() }],
      });
      await pick('Open', { name: 'control.psd', mimeType: psdMimeType, buffer: control });
      await page.getByText('Translucent control', { exact: true }).waitFor();
      const expected = await decodePng(page, await exportPng());
      await save();
      const merged = writePsdBuffer({
        width: 3, height: 2, imageData: sample(),
        children: [{ name: 'Empty placeholder' }],
      });
      await pick('Open', { name: 'merged.psd', mimeType: psdMimeType, buffer: merged });
      await page.getByRole('alert').filter({ hasText: 'as one merged image' }).waitFor();
      await page.getByText('Background', { exact: true }).waitFor();
      const background = await save();
      assert.deepEqual(background.layers.map(layer => layer.name), ['Background']);
      const rendered = await decodePng(page, await exportPng());
      assert.deepEqual([rendered.width, rendered.height], [3, 2]);
      assert.deepEqual(rendered, expected);
      for (let i = 0; i < rendered.pixels.length; i += 4) {
        assert.equal(rendered.pixels[i], 0, 'White matte must not tint red');
        assert.equal(rendered.pixels[i + 3], 128, 'Preserve partial alpha');
      }
      console.log(`${name}: empty PSD layer records fell back to the saved composite`);
    }
    await pick('Open', { name: 'nested.psd', mimeType: psdMimeType, buffer: layered });
    await page.getByRole('alert').filter({ hasText: 'Compare with the original' }).waitFor();
    const originalLayer = page.getByText('Outer/Inner/Masked tint', { exact: true });
    await originalLayer.waitFor();
    const original = await save();
    const firstExport = await exportPng();

    await top('New').click();
    await button('Create', dialog).click();
    await originalLayer.waitFor({ state: 'hidden' });
    await pick('Load', {
      name: 'nested-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)),
    });
    await originalLayer.waitFor();
    const reloaded = await save();
    const secondExport = await exportPng();

    // Keep an unsaved edit and its history through a rejected replacement.
    await originalLayer.dblclick();
    const nameInput = page.getByRole('textbox', { name: 'Rename layer' });
    await nameInput.fill('Unsaved tint name');
    await nameInput.press('Enter');
    const editedLayer = page.getByText('Unsaved tint name', { exact: true });
    await editedLayer.waitFor();
    const previousPrompts = confirmations.length;
    await pick('Open', { name: 'too-deep.psd', mimeType: psdMimeType, buffer: excessiveDepth });
    await page.getByRole('alert').filter({ hasText: /Could not load too-deep\.psd: PSD group nesting is too deep/ }).waitFor();
    assert.deepEqual(confirmations.slice(previousPrompts), ['confirm']);
    assert(await editedLayer.isVisible(), 'The edited project must survive a rejected replacement');
    assert.equal(await page.locator('aside [draggable=true]').count(), original.layers.length);
    const preservedExport = await exportPng();
    await top('Undo').click();
    await originalLayer.waitFor();
    const undoneExport = await exportPng();
    assert.deepEqual(errors, []);

    // Keep decoded verification buffers out of the editor's undo and export peaks.
    const verifier = await context.newPage();
    await page.close();
    await verifier.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await verifier.goto(serverUrl);
    await assertProject(verifier, original);
    await assertProject(verifier, reloaded);
    const before = await decodePng(verifier, firstExport);
    assertComposite(before);
    assert.deepEqual(await decodePng(verifier, secondExport), before, 'Save and reload must preserve every composite pixel');
    assert.deepEqual(await decodePng(verifier, preservedExport), before, 'Rejected PSD must preserve every composite pixel');
    assert.deepEqual(await decodePng(verifier, undoneExport), before, 'Undo must restore every composite pixel');
    console.log(`${name}: nested PSD layers, masks, compositing, project reload and rejected replacement passed`);
  } finally {
    await context.close();
  }
}

const names = process.argv.slice(2).filter(arg => arg !== '--large');
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const layered = fixture();
console.log(`PSD fixture ${dimensions.width}x${dimensions.height}, ${layered.length} bytes`);
const excessiveDepth = tooDeepFixture();
const server = await preview({
  preview: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0], layered, excessiveDepth);
} finally {
  await server.close();
}
