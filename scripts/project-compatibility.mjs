import { readFile, mkdtemp, rm, stat, open, copyFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';
import { verifyInterruptedEditing } from './recovery-editing.mjs';

// Supply local assets with PROJECT_INPUT and, optionally, PROJECT_REFERENCE.
// PROJECT_EXPECTED may contain optional JSON metadata for comparison.
const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
let stage = 'configuration';
let server, browser, context, temporary;

function check(condition, message = 'Assertion failed') {
  if (!condition) throw new Error(message);
}

function optionsFrom(argv) {
  const allowed = new Set(['browser', 'width', 'height', 'layers', 'tolerance']);
  const result = {};
  for (const arg of argv) {
    if (['--recovery', '--no-workers', '--fork', '--quota'].includes(arg)) {
      const key = arg.slice(2);
      check(!result[key]);
      result[key] = true;
      continue;
    }
    const match = /^--([a-z-]+)=([^\s]+)$/.exec(arg);
    check(match && allowed.has(match[1]) && !(match[1] in result));
    result[match[1]] = match[2];
  }
  check(result.recovery || !(result['no-workers'] || result.fork || result.quota));
  result.browser ??= 'chromium';
  check(!result.quota || (result.browser === 'chromium' && !result.fork));
  result.tolerance ??= '0';
  check(Object.hasOwn(engines, result.browser));
  for (const key of ['width', 'height', 'layers']) {
    if (result[key]) check(/^\d+$/.test(result[key]) && Number(result[key]) > 0);
  }
  check(/^\d+$/.test(result.tolerance) && Number(result.tolerance) <= 255);
  return result;
}

function fileType(bytes) {
  if (bytes.subarray(0, 4).toString('ascii') === '8BPS') return { name: 'input.psd', mimeType: 'image/vnd.adobe.photoshop', psd: true };
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { name: 'input.png', mimeType: 'image/png', psd: false };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { name: 'input.jpg', mimeType: 'image/jpeg', psd: false };
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return { name: 'input.webp', mimeType: 'image/webp', psd: false };
  throw new Error('Unsupported asset');
}

async function pairPixels(page, first, second, tolerance) {
  await page.evaluate(() => {
    for (const id of ['qa-reference', 'qa-export']) {
      const input = document.createElement('input');
      input.type = 'file'; input.hidden = true; input.id = id; document.body.append(input);
    }
  });
  try {
    await page.locator('#qa-reference').setInputFiles(first);
    await page.locator('#qa-export').setInputFiles(second);
    return await page.evaluate(async tolerance => {
      const inputs = ['qa-reference', 'qa-export'].map(id => document.getElementById(id));
      const images = await Promise.all(inputs.map(input => createImageBitmap(input.files[0])));
      try {
        if (images[0].width !== images[1].width || images[0].height !== images[1].height) return { dimensionsMatch: false };
        const width = images[0].width, height = images[0].height;
        const canvases = images.map(() => document.createElement('canvas'));
        let maxDifference = 0, mismatchedChannels = 0, differentPixels = 0, pixelsOutsideTolerance = 0, sumDifference = 0;
        for (let y = 0; y < height; y += 64) {
          const rows = Math.min(64, height - y);
          const data = canvases.map((canvas, i) => {
            canvas.width = width; canvas.height = rows;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(images[i], 0, -y);
            return ctx.getImageData(0, 0, width, rows).data;
          });
          for (let i = 0; i < data[0].length; i += 4) {
            let changed = false, outside = false;
            for (let channel = 0; channel < 4; channel++) {
              const delta = Math.abs(data[0][i + channel] - data[1][i + channel]);
              maxDifference = Math.max(maxDifference, delta);
              sumDifference += delta;
              if (delta) changed = true;
              if (delta > tolerance) { mismatchedChannels++; outside = true; }
            }
            if (changed) differentPixels++;
            if (outside) pixelsOutsideTolerance++;
          }
        }
        return { dimensionsMatch: true, width, height, maxDifference, mismatchedChannels, differentPixels, pixelsOutsideTolerance, meanDifference: sumDifference / (width * height * 4) };
      } finally { images.forEach(image => image.close()); }
    }, tolerance);
  } finally {
    await page.evaluate(() => { document.getElementById('qa-reference')?.remove(); document.getElementById('qa-export')?.remove(); });
  }
}

async function sampleCenter(page, path) {
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file'; input.hidden = true; input.id = 'qa-center-input'; document.body.append(input);
  });
  try {
    await page.locator('#qa-center-input').setInputFiles(path);
    return await page.evaluate(async () => {
      const image = await createImageBitmap(document.getElementById('qa-center-input').files[0]);
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, Math.floor(image.width / 2), Math.floor(image.height / 2), 1, 1, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      } finally { image.close(); }
    });
  } finally { await page.evaluate(() => document.getElementById('qa-center-input')?.remove()); }
}

async function inspectInput(path, rasterOnly = false) {
  const info = await stat(path);
  check(info.isFile() && info.size > 0 && info.size <= 100 * 1024 * 1024);
  const handle = await open(path, 'r');
  let header;
  try {
    header = Buffer.alloc(12);
    const result = await handle.read(header, 0, header.length, 0);
    check(result.bytesRead === header.length);
  } finally { await handle.close(); }
  const type = fileType(header);
  check(!(rasterOnly && type.psd));
  check(info.size <= (type.psd ? 100 : 50) * 1024 * 1024);
  return { type, size: info.size };
}

function validateExpected(expected) {
  if (expected === undefined) return;
  check(expected !== null && typeof expected === 'object' && !Array.isArray(expected));
  check(Object.keys(expected).every(key => ['width', 'height', 'layerCount', 'layers'].includes(key)));
  for (const key of ['width', 'height', 'layerCount']) {
    if (Object.hasOwn(expected, key)) check(Number.isSafeInteger(expected[key]) && expected[key] > 0);
  }
  if (!Object.hasOwn(expected, 'layers')) return;
  check(Array.isArray(expected.layers));
  for (const layer of expected.layers) {
    check(layer !== null && typeof layer === 'object' && !Array.isArray(layer));
    for (const [key, value] of Object.entries(layer)) {
      check(['name', 'visible', 'opacity', 'blendMode', 'maskEnabled', 'hasMask', 'isAdjustment', 'clipped'].includes(key));
      if (['visible', 'maskEnabled', 'hasMask', 'isAdjustment', 'clipped'].includes(key)) check(typeof value === 'boolean');
      else if (key === 'opacity') check(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1);
      else check(typeof value === 'string');
    }
  }
}

async function projectMatches(page, actual, expected) {
  const { savedAt: _actualTime, layers: actualLayers, ...a } = actual;
  const { savedAt: _expectedTime, layers: expectedLayers, ...b } = expected;
  if (!isDeepStrictEqual(a, b) || !Array.isArray(actualLayers) || !Array.isArray(expectedLayers)
    || actualLayers.length !== expectedLayers.length) return false;
  for (let i = 0; i < actualLayers.length; i++) {
    const { dataUrl: actualImage, maskDataUrl: actualMask, ...actualMetadata } = actualLayers[i];
    const { dataUrl: expectedImage, maskDataUrl: expectedMask, ...expectedMetadata } = expectedLayers[i];
    if (!isDeepStrictEqual(actualMetadata, expectedMetadata)) return false;
    for (const [first, second] of [[actualImage, expectedImage], [actualMask, expectedMask]]) {
      if (first === second) continue;
      if (typeof first !== 'string' || typeof second !== 'string'
        || !first.startsWith('data:image/png;base64,') || !second.startsWith('data:image/png;base64,')) return false;
      const firstPath = join(temporary, 'layer-a.png');
      const secondPath = join(temporary, 'layer-b.png');
      try {
        await writeFile(firstPath, Buffer.from(first.slice('data:image/png;base64,'.length), 'base64'));
        await writeFile(secondPath, Buffer.from(second.slice('data:image/png;base64,'.length), 'base64'));
        const diff = await pairPixels(page, firstPath, secondPath, 0);
        if (!diff.dimensionsMatch || diff.mismatchedChannels !== 0) return false;
      } finally { await rm(firstPath, { force: true }); await rm(secondPath, { force: true }); }
    }
  }
  return true;
}

function checkExpected(project, expected) {
  if (expected === undefined) return;
  if (Object.hasOwn(expected, 'width')) check(project.canvasWidth === expected.width);
  if (Object.hasOwn(expected, 'height')) check(project.canvasHeight === expected.height);
  if (Object.hasOwn(expected, 'layerCount')) check(project.layers.length === expected.layerCount);
  if (Object.hasOwn(expected, 'layers')) {
    check(expected.layers.length === project.layers.length);
    for (let i = 0; i < expected.layers.length; i++) {
      const wanted = expected.layers[i], actual = project.layers[i];
      for (const [key, value] of Object.entries(wanted)) {
        if (key === 'hasMask') check(Boolean(actual.maskDataUrl) === value);
        else if (key === 'clipped') check((actual.clipped === true) === value);
        else if (key === 'opacity') check(Math.abs(actual.opacity - value) < 1e-6);
        else check(actual[key] === value);
      }
    }
  }
}

function projectEditor(page) {
  const top = name => button(page.locator('header'), name);
  const pick = async (label, file) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top(label).click()]);
    await chooser.setFiles(file);
  };
  const download = async (target, path) => {
    const [file] = await Promise.all([page.waitForEvent('download'), target.click()]);
    check(await file.failure() === null);
    await file.saveAs(path);
  };
  const save = async name => {
    const path = join(temporary, name + '.json');
    await download(top('Save'), path);
    return { path, data: JSON.parse(await readFile(path, 'utf8')) };
  };
  const exportPng = async name => {
    const path = join(temporary, name + '.png');
    await top('Export').click();
    const dialog = page.getByRole('dialog', { name: 'Export Image' });
    await download(button(dialog, 'Export'), path);
    await dialog.waitFor({ state: 'hidden' });
    return path;
  };
  const load = async file => {
    const previous = page.getByRole('alert').filter({ hasText: 'Project loaded successfully' });
    if (await previous.count()) await previous.last().waitFor({ state: 'hidden', timeout: 10000 });
    await pick('Load', file);
    await page.getByRole('alert').filter({ hasText: 'Project loaded successfully' }).last().waitFor();
  };
  return { top, pick, save, exportPng, load };
}

try {
  const options = optionsFrom(process.argv.slice(2));
  const inputPath = process.env.PROJECT_INPUT;
  check(inputPath);
  const inputInfo = await inspectInput(inputPath);
  const inputType = inputInfo.type;
  const referencePath = process.env.PROJECT_REFERENCE;
  const referenceInfo = referencePath ? await inspectInput(referencePath, true) : null;
  const expectedText = process.env.PROJECT_EXPECTED;
  const expected = expectedText === undefined ? undefined : JSON.parse(expectedText);
  validateExpected(expected);
  const tolerance = Number(options.tolerance);
  temporary = await mkdtemp(join(tmpdir(), '900image-project-'));
  const input = join(temporary, inputType.name);
  await copyFile(inputPath, input);
  check((await stat(input)).size === inputInfo.size);
  let reference = null;
  if (referencePath) {
    reference = join(temporary, `reference.${referenceInfo.type.name.split('.').at(-1)}`);
    await copyFile(referencePath, reference);
    check((await stat(reference)).size === referenceInfo.size);
  } else if (!inputType.psd) reference = input;
  server = await preview({ build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  browser = await engines[options.browser].launch({ ...(options.browser === 'chrome' || options.browser === 'msedge' ? { channel: options.browser } : {}) });
  let blockedRequests = 0, pageErrors = 0;
  const url = server.resolvedUrls.local[0];
  const origin = new URL(url).origin;
  const freshContext = async () => {
    context = await browser.newContext({ viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block' });
    context.setDefaultTimeout(45000);
    context.on('page', tab => tab.on('pageerror', () => { pageErrors++; }));
    await context.route('**/*', route => {
      const request = new URL(route.request().url());
      if (request.origin === origin || request.protocol === 'blob:' || request.protocol === 'data:') return route.continue();
      blockedRequests++;
      return route.abort();
    });
  };
  await freshContext();
  const page = await context.newPage();
  await page.goto(url);
  const { top, pick, save, exportPng, load } = projectEditor(page);

  stage = 'import';
  await pick('Open', input);
  const notice = await page.getByRole('alert').first().innerText();
  check(notice.startsWith('Loaded '));
  if (notice.includes('as one merged image')) console.log('PSD notice: merged image');
  if (notice.includes('Compare with the original')) console.log('PSD notice: compare with original');
  const first = await save('original');
  check(first.data.canvasWidth > 0 && first.data.canvasHeight > 0 && first.data.layers.length > 0);
  for (const [option, actual] of [['width', first.data.canvasWidth], ['height', first.data.canvasHeight], ['layers', first.data.layers.length]]) {
    if (options[option]) check(actual === Number(options[option]));
  }
  checkExpected(first.data, expected);
  console.log(`Imported ${inputType.psd ? 'layered image' : 'raster'}: ${first.data.canvasWidth}x${first.data.canvasHeight}, layers=${first.data.layers.length}`);
  const originalPng = await exportPng('original');
  let referencePassed = true;
  if (reference) {
    stage = 'reference comparison';
    const diff = await pairPixels(page, reference, originalPng, tolerance);
    referencePassed = diff.dimensionsMatch && diff.mismatchedChannels === 0;
    if (diff.dimensionsMatch) console.log(`Reference pixels: tolerance=${tolerance}, different pixels=${diff.differentPixels}, maximum channel difference=${diff.maxDifference}, mean channel difference=${diff.meanDifference.toFixed(4)}, pixels outside tolerance=${diff.pixelsOutsideTolerance}, channels outside tolerance=${diff.mismatchedChannels}`);
    else console.log('Reference pixels: dimensions differ');
  } else console.log('No reference supplied. Only project persistence is checked for this PSD.');

  stage = 'new and load original';
  await top('New').click();
  const newDialog = page.getByRole('dialog', { name: 'New Canvas' });
  await button(newDialog, 'Create').click();
  await newDialog.waitFor({ state: 'hidden' });
  await load(first.path);
  const reopened = await save('reopened');
  check(await projectMatches(page, reopened.data, first.data));
  const reopenedPng = await exportPng('reopened');
  const initialDiff = await pairPixels(page, originalPng, reopenedPng, 0);
  check(initialDiff.dimensionsMatch && initialDiff.mismatchedChannels === 0);
  console.log('Original project: all layers, masks, active ID and rendered pixels survived New and Load');

  stage = 'add layer';
  await button(page, 'Add Layer').click();
  stage = 'select brush';
  await top('Brush').click();
  // Pick a contrasting brush without exposing the source pixel in output.
  stage = 'choose brush color';
  const center = await sampleCenter(page, originalPng);
  await page.locator('#brush-color').fill(center[0] + center[1] + center[2] > 384 ? '#000000' : '#ffffff');
  stage = 'draw brush';
  const box = await page.locator('main canvas').first().boundingBox();
  check(box);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  stage = 'save edited project';
  const edited = await save('edited');
  check(edited.data.layers.length === first.data.layers.length + 1 && edited.data.activeLayerId === edited.data.layers.at(-1).id);
  stage = 'export edited project';
  const editedPng = await exportPng('edited');
  stage = 'compare edited output';
  const changed = await pairPixels(page, originalPng, editedPng, 0);
  check(changed.dimensionsMatch && changed.mismatchedChannels > 0);
  stage = 'reload edited project';
  await load(edited.path);
  stage = 'verify edited round trip';
  const editedReopened = await save('edited-reopened');
  check(await projectMatches(page, editedReopened.data, edited.data));
  const editedReopenedPng = await exportPng('edited-reopened');
  const editedDiff = await pairPixels(page, editedPng, editedReopenedPng, 0);
  check(editedDiff.dimensionsMatch && editedDiff.mismatchedChannels === 0);
  console.log('Edited project: visible brush edit, all layers, masks, active ID and rendered pixels survived Load');
  if (options.recovery) {
    stage = 'interruption setup';
    await context.close();
    await freshContext();
    if (options['no-workers']) await context.addInitScript(() => {
      delete window.Worker;
      if (typeof window.Worker !== 'undefined') throw new Error('Worker API remained available');
    });
    await verifyInterruptedEditing(context, url, edited, editedPng, {
      fork: options.fork, quota: options.quota,
      projectEditor, projectMatches, pairPixels, sampleCenter, setStage(name) { stage = name; },
    });
  }
  check(pageErrors === 0 && blockedRequests === 0);
  stage = 'reference comparison';
  check(referencePassed);
  console.log('Compatibility check passed');
} catch {
  // Never emit paths, input names, project contents, image data, page errors or browser diagnostics.
  console.error(`Compatibility check failed during ${stage}`);
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
}
