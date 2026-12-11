import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const patches = [
  { id: 'highlights', name: 'Legacy Highlights', value: -1, rgb: [192, 192, 192], x: 0 },
  { id: 'shadows', name: 'Legacy Shadows', value: -1, rgb: [64, 64, 64], x: 8 },
  { id: 'vibrance', name: 'Legacy Vibrance', value: 100, rgb: [200, 50, 50], x: 16 },
];
const legacyExpected = [[224, 224, 224, 255], [96, 96, 96, 255], [200, 51, 51, 255], [192, 192, 192, 255]];
const size = { width: 36, height: 12 };

function createV1Project(page) {
  return page.evaluate(({ size, patches }) => {
    const png = (width, height, rgb) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      if (rgb) {
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = `rgb(${rgb.join(',')})`;
        ctx.fillRect(0, 0, width, 6);
        ctx.globalAlpha = 0.5;
        ctx.fillRect(0, 6, width, 6);
      }
      return canvas.toDataURL('image/png');
    };
    const properties = { x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal' };
    const swatch = (id, name, x, rgb) => ({
      ...properties, id, name, x, width: 8, height: size.height, dataUrl: png(8, size.height, rgb),
    });
    const adjustments = {
      brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0,
      exposure: 0, highlights: 0, shadows: 0,
    };
    const layers = patches.flatMap(({ id, name, value, rgb, x }) => [
      swatch(id + '-swatch', name + ' swatch', x, rgb),
      {
        ...properties, id, name, width: size.width, height: size.height, dataUrl: png(size.width, size.height),
        isAdjustment: true, adjustmentValues: { ...adjustments, [id]: value },
      },
    ]);
    layers.push(swatch('new-swatch', 'Unadjusted swatch', 24, [192, 192, 192]));
    return {
      version: 1, canvasWidth: size.width, canvasHeight: size.height, activeLayerId: patches[0].id,
      layers, savedAt: 0,
    };
  }, { size, patches });
}

async function samplePng(page, bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const result = await page.evaluate(async data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    const width = canvas.width = image.naturalWidth;
    const height = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
    const sampleXs = [4, 12, 20, 28];
    return {
      width, height,
      colors: sampleXs.map(x => pixel(x, 2)),
      alpha: sampleXs.map(x => pixel(x, 8)[3]),
      transparent: pixel(34, 8),
    };
  }, bytes.toString('base64'));
  assert.deepEqual([result.width, result.height], [size.width, size.height]);
  assert.deepEqual(result.alpha, [128, 128, 128, 128], 'Adjustments changed partially transparent pixels’ alpha');
  assert.deepEqual(result.transparent, [0, 0, 0, 0], 'Adjustments changed a fully transparent pixel');
  return result.colors;
}

function assertCorrectedTone(pixel, original, label) {
  assert(pixel.slice(0, 3).every(channel => channel <= original && channel >= original - 2),
    `${label} at −1 should be close to the original and never brighten it: ${pixel}`);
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
    page.on('dialog', dialog => dialog.accept());
    const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
    const top = label => button(label, page.locator('header'));
    const dialog = page.getByRole('dialog');
    const update = button('Update controls');
    const selectLayer = name => page.locator('aside').getByText(name, { exact: true }).click();
    const changeAdvanced = async (label, value) => {
      const advanced = page.getByRole('button', { name: /Advanced$/ });
      if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click();
      await page.getByRole('slider', { name: new RegExp('^' + label) }).fill(String(value));
    };
    const load = async project => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top('Load').click()]);
      await chooser.setFiles({
        name: 'adjustment-project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
      });
      await page.getByText('Legacy Highlights', { exact: true }).waitFor();
    };
    const download = async trigger => {
      const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
      return readFile(await file.path());
    };
    const exportPixels = async () => {
      await top('Export').click();
      const colors = await samplePng(page, await download(button('Export', dialog)));
      await dialog.waitFor({ state: 'hidden' });
      return colors;
    };
    const save = async () => JSON.parse((await download(top('Save'))).toString('utf8'));

    await page.goto(serverUrl);
    const original = await createV1Project(page);
    await load(original);
    assert.deepEqual(await exportPixels(), legacyExpected, 'Version 1 pixels must agree with db372294');
    const resavedLegacy = await save();
    assert.equal(resavedLegacy.version, 1, 'Saving legacy controls should remain compatible with version 1');
    assert(resavedLegacy.layers.every(layer => layer.adjustmentVersion === undefined));
    if (process.env.ADJUSTMENT_SMOKE_LEGACY_ONLY === '1') {
      assert.deepEqual(errors, []);
      console.log(`${name}: version 1 reference pixels and alpha passed`);
      return;
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await update.scrollIntoViewIfNeeded();
    const target = await update.boundingBox();
    assert(target && target.height >= 44 && target.x >= 0 && target.x + target.width <= 390,
      'The update button must fit the mobile panel and retain the minimum touch height');
    await update.click();
    await update.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1366, height: 850 });
    const highlightsUpdated = await exportPixels();
    assertCorrectedTone(highlightsUpdated[0], 192, 'Highlights');
    assert.deepEqual(highlightsUpdated.slice(1), legacyExpected.slice(1), 'Update must affect only its layer');
    await top('Undo').click();
    await update.waitFor();
    assert.deepEqual(await exportPixels(), legacyExpected, 'Undo must restore the legacy pixels');
    await top('Redo').click();
    await update.waitFor({ state: 'hidden' });
    assert.deepEqual(await exportPixels(), highlightsUpdated, 'Redo must restore the updated pixels');

    const v2 = await save();
    assert.equal(v2.version, 2);
    await page.getByRole('alert').filter({ hasText: 'Version 2' }).waitFor();
    const savedAdjustments = v2.layers.filter(layer => layer.isAdjustment);
    assert.deepEqual(savedAdjustments.map(layer => [layer.id, layer.adjustmentVersion]), [
      ['highlights', 2], ['shadows', 1], ['vibrance', 1],
    ]);
    assert.deepEqual(savedAdjustments.map(layer => layer.adjustmentValues[layer.id]), [-1, -1, 100]);
    assert.equal(v2.activeLayerId, 'highlights');
    await top('New').click();
    await button('Create', dialog).click();
    await page.getByText('Legacy Highlights', { exact: true }).waitFor({ state: 'hidden' });
    await load(v2);
    await update.waitFor({ state: 'hidden' });
    assert.deepEqual(await exportPixels(), highlightsUpdated, 'Reload must persist the mixed adjustment rendering');

    await selectLayer('Legacy Shadows');
    await update.click();
    await selectLayer('Legacy Vibrance');
    await update.click();
    const corrected = await exportPixels();
    assertCorrectedTone(corrected[1], 64, 'Shadows');
    const rgb = corrected[2].slice(0, 3);
    assert(Math.max(...rgb) - Math.min(...rgb) > 150, `Positive Vibrance should increase color spread: ${rgb}`);

    await selectLayer('Legacy Shadows');
    await changeAdvanced('Shadows', -50);
    await selectLayer('Unadjusted swatch');
    await button('Add adjustment layer').click();
    await update.waitFor({ state: 'hidden' });
    await changeAdvanced('Highlights', -50);
    const added = await exportPixels();
    assert(added[1].slice(0, 3).every(channel => channel < 64), 'Updated Shadows should darken shadows at −50');
    assert(added[3].slice(0, 3).every(channel => channel < 192), 'A newly added adjustment should darken highlights at −50');
    assert.deepEqual([added[0], added[2]], [corrected[0], corrected[2]]);
    const withNew = await save();
    const newLayer = withNew.layers.find(layer => layer.id === withNew.activeLayerId);
    assert.equal(newLayer.adjustmentVersion, 2);
    assert.equal(newLayer.adjustmentValues.highlights, -50);
    assert.deepEqual(errors, []);
    console.log(`${name}: legacy adjustment pixels, alpha, update, undo/redo, mixed reload and new layer passed`);
  } finally {
    await context.close();
  }
}

const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const server = await preview({
  build: { outDir: process.env.ADJUSTMENT_SMOKE_DIST ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0]);
} finally {
  await server.close();
}
