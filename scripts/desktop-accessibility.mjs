import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';

const engines = { chromium, chrome: chromium, firefox, webkit, msedge: chromium };
const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), `Unknown browser: ${name}`);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const focused = locator => locator.evaluate(element => element === document.activeElement);
async function assertFocusVisible(locator) {
  assert(await locator.evaluate(element => {
    const css = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return element.matches(':focus-visible') && parseFloat(css.outlineWidth) >= 2 && css.outlineStyle !== 'none'
      && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
  }), 'Expected a visible keyboard focus indicator');
}

async function tabTo(page, target) {
  // Headless Firefox can stop at the page boundary. Navigate toward the target
  // instead of relying on the browser to wrap focus through its own toolbar.
  const backwards = await target.evaluate(element =>
    Boolean(document.activeElement.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING));
  const key = backwards ? `Shift+${page.traversalKey}` : page.traversalKey;
  for (let i = 0; i < 180; i++) {
    if (await focused(target)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} did not reach ${target}`);
}

async function modalEdges(page, dialog) {
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
  assert(await dialog.evaluate(el => el.contains(document.activeElement)), 'Initial focus must be in the dialog');
  const stops = dialog.locator('button, [href], input, select, textarea, [tabindex]').filter({ visible: true });
  const enabled = [];
  for (const stop of await stops.all()) {
    if (await stop.evaluate(el => el.tabIndex >= 0 && !el.matches(':disabled, input[type="hidden"]') && !el.closest('[hidden], .hidden, [inert]'))) enabled.push(stop);
  }
  assert(enabled.length > 1, 'Expected multiple dialog tab stops');
  const first = enabled[0], last = enabled.at(-1);
  for (let i = 0; i < enabled.length + 2 && !await focused(first); i++) {
    await page.keyboard.press(page.traversalKey ?? 'Tab');
    assert(await dialog.evaluate(el => el.contains(document.activeElement)), 'Tab escaped the modal');
  }
  assert(await focused(first), 'Keyboard traversal must reach the first dialog control');
  await page.keyboard.press('Shift+Tab');
  assert(await focused(last), 'Shift+Tab from the first control must wrap to the last');
  await page.keyboard.press('Tab');
  assert(await focused(first), 'Tab from the last control must wrap to the first');
}

async function openByKeyboard(page, trigger, name, initialFocus) {
  await tabTo(page, trigger);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name });
  await dialog.waitFor();
  if (initialFocus) await page.waitForFunction(element => document.activeElement === element, await initialFocus(dialog).elementHandle());
  await modalEdges(page, dialog);
  return dialog;
}

async function escapeTo(page, dialog, trigger) {
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(element => document.activeElement === element, await trigger.elementHandle());
}

async function verify(name, url) {
  const browser = await engines[name].launch({ ...(name === 'chrome' || name === 'msedge' ? { channel: name } : {}) });
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, locale: 'en-US' });
  const page = await context.newPage();
  // macOS WebKit reserves plain Tab for text fields unless full keyboard access is enabled.
  page.traversalKey = name === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  const top = label => button(page.locator('header'), label);
  let stage = 'startup';
  try {
    await page.goto(url);
    await page.keyboard.press(page.traversalKey);
    const skip = page.getByRole('link', { name: 'Skip to canvas' });
    assert(await focused(skip), 'Skip link should be the first focusable control');
    await assertFocusVisible(skip);
    await page.keyboard.press('Enter');
    assert(await focused(page.locator('#editor-canvas')), 'Skip link must focus the canvas');

    stage = 'New';
    const newButton = top('New');
    let dialog = await openByKeyboard(page, newButton, 'New Canvas');
    const width = dialog.getByRole('spinbutton', { name: 'Width' });
    const height = dialog.getByRole('spinbutton', { name: 'Height' });
    assert.equal(await width.count(), 1);
    assert.equal(await height.count(), 1);
    await escapeTo(page, dialog, newButton);
    dialog = await openByKeyboard(page, newButton, 'New Canvas');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('120');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('100');
    await tabTo(page, button(dialog, 'Create'));
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('footer').getByText('120 × 100px', { exact: true }).waitFor();
    const add = button(page, 'Add Layer');
    await tabTo(page, add);
    await page.keyboard.press('Enter');
    await page.locator('aside [draggable=true]').first().waitFor();
    console.log(`${name}: New keyboard traversal and focus return passed`);

    stage = 'Keyboard layer order';
    await page.keyboard.press('Enter');
    const rows = page.locator('aside [draggable=true]');
    await rows.nth(1).waitFor();
    const original = await rows.allTextContents();
    assert.notEqual(original[0], original[1]);
    await tabTo(page, rows.first());
    await page.keyboard.press('Alt+ArrowDown');
    assert.deepEqual(await rows.allTextContents(), [original[1], original[0]]);
    assert(await focused(rows.last()));
    await page.keyboard.press('Alt+ArrowUp');
    assert.deepEqual(await rows.allTextContents(), original);
    assert(await focused(rows.first()));
    console.log(`${name}: keyboard layer order and focus passed`);

    stage = 'Resize';
    const resize = top('Resize');
    dialog = await openByKeyboard(page, resize, 'Resize Canvas');
    assert.equal(await dialog.getByRole('spinbutton', { name: 'Width' }).count(), 1);
    assert.equal(await dialog.getByRole('spinbutton', { name: 'Height' }).count(), 1);
    assert.equal(await dialog.getByRole('button', { name: /Lock aspect ratio|Lock/ }).count(), 1);
    await escapeTo(page, dialog, resize);
    console.log(`${name}: Resize accessible names and focus passed`);

    stage = 'Export';
    const exportButton = top('Export');
    dialog = await openByKeyboard(page, exportButton, 'Export Image');
    assert.equal(await dialog.getByRole('textbox', { name: 'Filename' }).count(), 1);
    assert.equal(await button(dialog, 'PNG').count(), 1);
    await escapeTo(page, dialog, exportButton);
    console.log(`${name}: Export accessible names and focus passed`);

    stage = 'Print';
    const print = top('Print');
    dialog = await openByKeyboard(page, print, 'Print', panel => panel.getByRole('combobox', { name: 'Paper Size' }));
    for (const label of ['Paper Size', 'Orientation', 'Fit']) assert.equal(await dialog.getByRole('combobox', { name: label }).count(), 1);
    assert.equal(await dialog.getByRole('slider', { name: /Margin/ }).count(), 1);
    await escapeTo(page, dialog, print);
    console.log(`${name}: Print accessible names and focus passed`);

    stage = 'Batch';
    // Keep interception active across both key presses, including while the
    // first chooser closes. Each key should open exactly one picker.
    let pickerCount = 0;
    const countPicker = () => { pickerCount++; };
    page.on('filechooser', countPicker);
    const batch = top('Batch Processing');
    dialog = await openByKeyboard(page, batch, 'Batch Processing', panel => panel.getByRole('button', { name: /select files/i }));
    const chooseFiles = dialog.getByRole('button', { name: /select files/i });
    for (const key of ['Enter', 'Space']) {
      stage = `Batch ${key}`;
      await tabTo(page, chooseFiles);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press(key)]);
      assert.equal(chooser.isMultiple(), true, 'Batch picker must accept multiple files');
      await chooser.setFiles([]);
    }
    page.off('filechooser', countPicker);
    assert.equal(pickerCount, 2);
    await escapeTo(page, dialog, batch);
    console.log(`${name}: Batch accessible picker and focus passed`);

    stage = 'Layer mask';
    const addMask = button(page, 'Add layer mask');
    await tabTo(page, addMask);
    await assertFocusVisible(addMask);
    await page.keyboard.press('Enter');
    const paint = button(page, 'Paint mask');
    assert(await focused(paint), 'Adding a mask should move keyboard focus to Paint mask');
    await page.keyboard.press('Enter');
    assert.equal(await paint.getAttribute('aria-pressed'), 'true');
    const reveal = button(page, 'Reveal');
    await tabTo(page, reveal);
    await page.keyboard.press('Enter');
    assert.equal(await reveal.getAttribute('aria-pressed'), 'true');
    console.log(`${name}: layer mask keyboard controls passed`);

    stage = 'Recovery';
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const deadline = Date.now() + 15000;
    let hasCopy = false;
    while (Date.now() < deadline && !hasCopy) {
      hasCopy = await page.evaluate(() => new Promise(resolve => {
        const open = indexedDB.open('900image');
        open.onerror = () => resolve(false);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('projects').objectStore('projects').getAll();
          request.onsuccess = () => { resolve(request.result.some(item => item.layers?.length > 0)); db.close(); };
          request.onerror = () => { db.close(); resolve(false); };
        };
      }));
      if (!hasCopy) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(hasCopy, 'Expected a recovery copy before opening the manual chooser');
    const recover = top('Recover projects');
    dialog = await openByKeyboard(page, recover, 'Recover Previous Session?');
    assert.equal(await button(dialog, 'Restore').count(), 1);
    assert.equal(await button(dialog, 'Discard').count(), 1);
    await escapeTo(page, dialog, recover);
    console.log(`${name}: manual recovery chooser focus passed`);
    assert.deepEqual(errors, [], 'Browser emitted runtime errors');
  } catch (error) {
    throw new Error(`${name}: ${stage}: ${error.message}`, { cause: error });
  } finally {
    await context.close();
    await browser.close();
  }
}

const server = await preview({ build: { outDir: 'dist' }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  for (const name of names) await verify(name, server.resolvedUrls.local[0]);
} finally { await server.close(); }
