import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

const desktop = { width: 1366, height: 850 };
const phones = [{ width: 320, height: 720 }, { width: 390, height: 844 }];
const imageSize = { width: 180, height: 160 };
const brushPixel = [255, 255, 255, 255];
const headerButton = (page, name) => button(page.locator('header'), name);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const isFocused = locator => locator.evaluate(element => element === document.activeElement);

async function tabTo(page, target) {
  for (let count = 0; count < 160; count++) {
    if (await isFocused(target)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail('Tab navigation did not reach ' + target);
}

async function assertFocusVisible(locator) {
  assert(await locator.evaluate(element => {
    const box = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    return element.matches(':focus-visible') && parseFloat(css.outlineWidth) >= 2 &&
      css.outlineStyle !== 'none' && box.top >= 0 && box.bottom <= innerHeight &&
      box.left >= 0 && box.right <= innerWidth;
  }), 'Expected a visible keyboard focus indicator on ' + locator);
}

async function verifyKeyboard(page) {
  const skip = page.getByRole('link', { name: 'Skip to canvas' });
  await page.keyboard.press('Tab');
  assert(await isFocused(skip));
  await assertFocusVisible(skip);
  await page.keyboard.press('Enter');
  assert(await isFocused(page.locator('#editor-canvas')));

  await page.keyboard.press('b');
  const brush = headerButton(page, 'Brush');
  assert.equal(await brush.getAttribute('aria-pressed'), 'true');
  const newCanvas = headerButton(page, 'New');
  await tabTo(page, newCanvas);
  await assertFocusVisible(newCanvas);
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'New Canvas' });
  const width = dialog.getByRole('spinbutton', { name: 'Width' });
  const height = dialog.getByRole('spinbutton', { name: 'Height' });
  const create = button(dialog, 'Create');
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
  assert(await isFocused(width));
  await assertFocusVisible(width);
  assert.equal(await page.locator('.editor-shell').evaluate(element => element.inert), true);

  await page.keyboard.press('Shift+Tab');
  assert(await isFocused(create), 'Shift+Tab from the first dialog field wraps to Create');
  await page.keyboard.press('Tab');
  assert(await isFocused(width), 'Tab from Create wraps to the first dialog field');
  await page.keyboard.press('e');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert(await isFocused(newCanvas), 'Escape returns focus to the dialog trigger');
  assert.equal(await brush.getAttribute('aria-pressed'), 'true', 'Modal input does not switch editor tools');

  await page.keyboard.press('Enter');
  await dialog.waitFor();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(String(imageSize.width));
  await page.keyboard.press('Tab');
  assert(await isFocused(height));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(String(imageSize.height));
  await tabTo(page, create);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('footer').getByText('180 × 160px', { exact: true }).waitFor();

  const addLayer = button(page, 'Add Layer');
  await tabTo(page, addLayer);
  await page.keyboard.press('Enter');
  const layer = page.locator('aside [draggable=true]').first();
  await layer.waitFor();
  await tabTo(page, layer);
  await page.keyboard.press('F2');
  const name = page.getByRole('textbox', { name: 'Rename layer' });
  await name.waitFor();
  assert(await isFocused(name));
  await page.keyboard.type('Keyboard layer');
  await page.keyboard.press('Enter');
  await layer.getByText('Keyboard layer', { exact: true }).waitFor();
  assert(await isFocused(layer), 'Enter returns focus to the renamed layer');
  await assertFocusVisible(layer);
  await page.keyboard.press('F2');
  await name.waitFor();
  await page.keyboard.type('Cancelled rename');
  await page.keyboard.press('Escape');
  await name.waitFor({ state: 'hidden' });
  await layer.getByText('Keyboard layer', { exact: true }).waitFor();
  assert(await isFocused(layer), 'Escape returns focus to the layer without renaming it');

  await page.keyboard.press('ControlOrMeta+e');
  const exportDialog = page.getByRole('dialog', { name: 'Export Image' });
  await exportDialog.waitFor();
  assert(await exportDialog.evaluate(element => element.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await exportDialog.waitFor({ state: 'hidden' });
}

async function touchToolbar(page, label) {
  const control = headerButton(page, label);
  // The phone toolbar scrolls horizontally. Finish the scroll before dispatching
  // the next touch, including when a canvas gesture has just released capture.
  await control.evaluate(async element => {
    element.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await control.tap();
}

async function savedPixels(page, x = 90, y = 80) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    touchToolbar(page, 'Save'),
  ]).catch(async error => {
    const alerts = await page.getByRole('alert').allTextContents();
    throw new Error('Touch save failed. Editor messages: ' + JSON.stringify(alerts), { cause: error });
  });
  const project = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(project.canvasWidth, imageSize.width);
  assert.equal(project.canvasHeight, imageSize.height);
  assert.equal(project.layers.length, 1);
  const dataUrl = project.layers[0].dataUrl;
  const pixels = await page.evaluate(async ({ dataUrl, x, y }) => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(x, y, 1, 1).data];
  }, { dataUrl, x, y });
  return { dataUrl, pixels };
}

async function waitForPaint(page, point) {
  await page.waitForFunction(({ x, y }) => {
    const canvas = document.querySelector('main canvas');
    const rect = canvas.getBoundingClientRect();
    const context = canvas.getContext('2d');
    const pixel = context.getImageData(x - rect.left, y - rect.top, 1, 1).data;
    return pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255 && pixel[3] === 255;
  }, point);
}

async function verifyTouch(page, viewport) {
  const layout = await page.evaluate(() => {
    const main = document.querySelector('main');
    const panel = document.querySelector('#editor-panels');
    const header = document.querySelector('header');
    const footer = document.querySelector('footer');
    return {
      stacked: main.getBoundingClientRect().bottom <= panel.getBoundingClientRect().top,
      scrollHeader: header.scrollWidth > header.clientWidth,
      scrollFooter: footer.scrollWidth > footer.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
    };
  });
  assert.deepEqual(layout, { stacked: true, scrollHeader: true, scrollFooter: true, pageWidth: viewport.width });

  await touchToolbar(page, 'New');
  const dialog = page.getByRole('dialog', { name: 'New Canvas' });
  await dialog.getByRole('spinbutton', { name: 'Width' }).fill(String(imageSize.width));
  await dialog.getByRole('spinbutton', { name: 'Height' }).fill(String(imageSize.height));
  await button(dialog, 'Create').tap();
  await button(page, 'Add Layer').tap();
  await touchToolbar(page, 'Brush');
  const canvas = page.locator('main canvas').first();
  const bounds = await canvas.boundingBox();
  const center = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
  const session = await page.context().newCDPSession(page);
  const finger = (dx, dy, id = 1) => ({ x: center.x + dx, y: center.y + dy, id });
  const touch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
  const stroke = async y => {
    await touch('touchStart', finger(-32, y));
    await touch('touchMove', finger(0, y));
    await waitForPaint(page, finger(0, y));
  };

  try {
    await stroke(0);
    // Hold the finger still before lifting. A single instantaneous 32px move
    // and release can suppress the next tap's click in Linux Chromium.
    await page.waitForTimeout(150);
    await touch('touchEnd');
    const painted = await savedPixels(page);
    assert.deepEqual(painted.pixels, brushPixel);

    await touchToolbar(page, 'Undo');
    const undone = await savedPixels(page);
    assert.deepEqual(undone.pixels, [0, 0, 0, 0]);

    await stroke(30);
    await touch('touchCancel');
    assert.equal((await savedPixels(page)).dataUrl, undone.dataUrl, 'Cancel must remove provisional pixels');
    assert(await headerButton(page, 'Redo').isEnabled(), 'Cancel must preserve redo');

    await stroke(-30);
    const zoomPercent = page.locator('footer').getByText('100%', { exact: true });
    await zoomPercent.waitFor();
    await touch('touchStart', finger(0, -30), finger(48, -30, 2));
    await touch('touchMove', finger(-16, -30), finger(64, -30, 2));
    await zoomPercent.waitFor({ state: 'hidden' });
    await touch('touchEnd');
    assert.equal((await savedPixels(page)).dataUrl, undone.dataUrl, 'Pinch must remove provisional pixels');
    assert(await headerButton(page, 'Redo').isEnabled(), 'Pinch must preserve redo');
    await touchToolbar(page, 'Redo');
    assert.equal((await savedPixels(page)).dataUrl, painted.dataUrl, 'Redo must restore the committed stroke');
  } finally {
    await session.detach();
  }
}

async function runInContext(browser, url, options, workflow) {
  const context = await browser.newContext({ locale: 'en-US', acceptDownloads: true, ...options });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await headerButton(page, 'New').waitFor();
    await workflow(page);
    assert.deepEqual(errors, [], 'Browser emitted runtime errors');
  } finally {
    await context.close();
  }
}

const names = process.argv.slice(2);
for (const name of names.length ? names : ['chromium']) {
  assert(['chromium', 'chrome'].includes(name), 'Unknown browser: ' + name);
  const server = await preview({
    build: { outDir: process.env.INPUT_SMOKE_DIST ?? 'dist' },
    preview: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  let browser;
  try {
    browser = await chromium.launch({ channel: name === 'chrome' ? name : undefined });
    const url = server.resolvedUrls.local[0];
    await runInContext(browser, url, { viewport: desktop }, verifyKeyboard);
    console.log(name, 'keyboard navigation, visible focus, modal Escape and keyboard layer rename passed');
    for (const viewport of phones) {
      await runInContext(browser, url, { viewport, isMobile: true, hasTouch: true }, page => verifyTouch(page, viewport));
      console.log(name, viewport.width + ' × ' + viewport.height, 'touch stroke, cancel, pinch and undo/redo pixels passed');
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}
