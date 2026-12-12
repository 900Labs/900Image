import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import ts from 'typescript';
import { preview } from 'vite';

const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium };
const languages = ['en', 'es', 'fr', 'pt', 'hi', 'sw', 'ar'];
const desktop = { width: 1366, height: 850 };
const narrow = { width: 320, height: 720 };

async function loadCatalog(code) {
  // The catalogs are self-contained TypeScript modules. Transpiling also works on Node 20.
  const source = await readFile(new URL(`../src/lib/locales/${code}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } });
  const catalog = (await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')))[code];
  return key => {
    assert(Object.hasOwn(catalog, key), `${code} lacks a translation for ${key}`);
    return catalog[key];
  };
}

function role(area, name, label) {
  return area.getByRole(name, { name: label, exact: true });
}

async function assertLocale(page, code, t) {
  const selector = page.locator('#lang-select');
  const rtl = code === 'ar';
  await role(page, 'combobox', t('language.label')).waitFor();
  assert.equal(await selector.inputValue(), code);
  assert.deepEqual(await page.locator('html').evaluate(html => [html.lang, html.dir]), [code, rtl ? 'rtl' : 'ltr']);
  assert.equal(await page.title(), t('app.documentTitle'));
  await role(page, 'main', t('canvas.label')).waitFor();
  const skip = role(page, 'link', t('app.skip'));
  assert.equal(await skip.getAttribute('href'), '#editor-canvas');
  for (const key of ['action.open', 'action.new', 'action.undo', 'tool.gradient']) {
    await role(page.locator('header'), 'button', t(key)).waitFor();
  }
  await role(page.locator('footer'), 'button', t('status.zoomIn')).waitFor();
  await role(page.locator('footer'), 'checkbox', t('shortcut.singleLetter')).waitFor();
  await role(page, 'complementary', t('app.inspector')).waitFor();
}

async function assertLayout(page, code, viewport, isNarrow) {
  const layout = await page.evaluate(() => {
    const rect = element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const html = document.documentElement;
    const main = document.querySelector('#editor-canvas');
    const panels = document.querySelector('#editor-panels');
    const header = document.querySelector('header');
    const footer = document.querySelector('footer');
    return {
      documentWidth: html.scrollWidth, documentHeight: html.scrollHeight,
      canvas: rect(main), panels: rect(panels),
      bars: [header, footer].map(element => ({
        ...rect(element),
        overflow: getComputedStyle(element).overflowX,
        scrollWidth: element.scrollWidth,
      })),
    };
  });

  assert(layout.documentWidth <= viewport.width + 1, `${code}: page overflows horizontally`);
  assert(layout.documentHeight <= viewport.height + 1, `${code}: page overflows vertically`);
  assert(layout.canvas.width > 0 && layout.canvas.height > 0, `${code}: canvas area is usable`);
  assert(layout.panels.width > 0 && layout.panels.height > 0, `${code}: editor panels are usable`);
  for (const bar of layout.bars) {
    assert(bar.x >= -1 && bar.right <= viewport.width + 1);
    assert(['auto', 'scroll'].includes(bar.overflow), `${code}: editor bar must be independently scrollable`);
    if (isNarrow) assert(bar.scrollWidth > bar.width, `${code}: narrow editor bar should scroll`);
  }
  if (isNarrow) {
    assert(layout.canvas.bottom <= layout.panels.y, `${code}: narrow editor panels must be below the canvas`);
  } else {
    assert.equal(layout.canvas.y, layout.panels.y);
    if (code === 'ar') {
      assert(layout.panels.right <= layout.canvas.x, 'Arabic editor panels belong on the left');
    } else {
      assert(layout.canvas.right <= layout.panels.x, `${code}: editor panels belong on the right`);
    }
  }
  return layout.canvas.height;
}

async function checkDialog(page, trigger, title, assertions) {
  await trigger.click();
  const dialog = role(page, 'dialog', title);
  await dialog.waitFor();
  await page.waitForFunction(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return dialog?.getAttribute('aria-modal') === 'true' && dialog.contains(document.activeElement);
  });
  const box = await dialog.boundingBox();
  const { width, height } = page.viewportSize();
  assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1);
  await assertions(dialog);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await trigger.and(page.locator(':focus')).waitFor();
}

async function verify(name, catalogs) {
  const context = await engines[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
    viewport: desktop, locale: 'en-US',
  });
  let server;
  try {
    server = await preview({
      preview: { host: '127.0.0.1', port: 0 },
      logLevel: 'error',
    });
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    const selector = page.locator('#lang-select');
    await selector.waitFor();
    assert.equal(await selector.inputValue(), 'en', 'A new profile should start in English');
    const options = await selector.locator('option').evaluateAll(nodes =>
      nodes.map(option => [option.value, option.lang, option.dir]));
    assert.deepEqual(options.map(([code]) => code).sort(), [...languages].sort());
    for (const [value, lang, dir] of options) {
      assert.equal(lang, value);
      assert.equal(dir, value === 'ar' ? 'rtl' : 'ltr');
    }

    for (const [code, t] of catalogs) {
      await page.setViewportSize(desktop);
      await selector.selectOption(code);
      await assertLocale(page, code, t);
      await assertLayout(page, code, desktop, false);
      await checkDialog(page, role(page.locator('header'), 'button', t('action.new')), t('dialog.newCanvas'), async dialog => {
        await role(dialog, 'spinbutton', t('dialog.width')).waitFor();
        await role(dialog, 'spinbutton', t('dialog.height')).waitFor();
        await role(dialog, 'button', t('dialog.create')).waitFor();
        await role(dialog, 'button', t('dialog.cancel')).waitFor();
      });

      await page.setViewportSize(narrow);
      const canvasHeight = await assertLayout(page, code, narrow, true);
      const panelToggle = role(page, 'button', t('app.inspector'));
      const panels = role(page, 'complementary', t('app.inspector'));
      await panelToggle.click();
      assert.equal(await panelToggle.getAttribute('aria-expanded'), 'false');
      await panels.waitFor({ state: 'hidden' });
      assert((await page.locator('#editor-canvas').boundingBox()).height > canvasHeight);
      await panelToggle.click();
      await panels.waitFor();
      assert.equal(await panelToggle.getAttribute('aria-expanded'), 'true');

      await selector.scrollIntoViewIfNeeded();
      const bounds = await selector.boundingBox();
      assert(bounds.x >= -1 && bounds.x + bounds.width <= narrow.width + 1, `${code}: language switcher is reachable at 320px`);
      await checkDialog(page, role(page.locator('footer'), 'button', t('imageInfo.title')), t('imageInfo.title'), async dialog => {
        await dialog.getByText(t('imageInfo.dimensions'), { exact: true }).waitFor();
        await role(dialog, 'button', t('dialog.close')).waitFor();
      });
    }

    const shortcuts = code => role(page.locator('footer'), 'checkbox', catalogs.get(code)('shortcut.singleLetter'));
    const brush = code => role(page.locator('header'), 'button', catalogs.get(code)('tool.brush'));
    await shortcuts('ar').focus();
    await page.keyboard.press('Space');
    assert(!await shortcuts('ar').isChecked());
    await page.reload();
    await selector.waitFor();
    assert.equal(await selector.inputValue(), 'ar', 'Reload should restore the selected language');
    await assertLocale(page, 'ar', catalogs.get('ar'));
    await assertLayout(page, 'ar', narrow, true);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await server.close();
    server = undefined;
    await page.reload();
    await assertLocale(page, 'ar', catalogs.get('ar'));
    await assertLayout(page, 'ar', narrow, true);
    assert(!await shortcuts('ar').isChecked(), 'Shortcut preference must survive an offline restart');
    await page.locator('#editor-canvas').focus();
    await page.keyboard.press('b');
    assert.equal(await brush('ar').getAttribute('aria-pressed'), 'false');
    await shortcuts('ar').check();
    await page.locator('#editor-canvas').focus();
    await page.keyboard.press('b');
    assert.equal(await brush('ar').getAttribute('aria-pressed'), 'true');
    for (const [code, t] of catalogs) {
      await selector.selectOption(code);
      await assertLocale(page, code, t);
      await page.reload();
      await assertLocale(page, code, t);
      assert.equal(await selector.inputValue(), code);
      assert(await shortcuts(code).isChecked());
    }
    assert.deepEqual(errors, []);
    console.log(`${name}: seven locales, accessible dialogs, desktop and narrow layouts, Arabic RTL and offline persistence passed`);
  } finally {
    await context.close();
    await server?.close();
  }
}

const names = process.argv.slice(2);
if (!names.length) names.push('chromium');
for (const name of names) assert(Object.hasOwn(engines, name), 'Unknown browser: ' + name);
const catalogs = new Map(await Promise.all(languages.map(async code => [code, await loadCatalog(code)])));
for (const name of names) await verify(name, catalogs);
