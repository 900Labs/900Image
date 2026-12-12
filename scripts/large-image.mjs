import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const memoryEnabled = process.argv.includes('--memory');
const sessions = process.argv.includes('--sessions');
const concurrent = process.argv.includes('--concurrent');
assert(!(sessions && concurrent), 'Run --sessions and --concurrent separately');
const options = Object.fromEntries(process.argv.slice(2).filter(arg => !['--memory', '--sessions', '--concurrent'].includes(arg)).map(arg => {
  const match = /^--(size|mode|browser)=(.+)$/.exec(arg);
  assert(match, `Unknown argument: ${arg}`);
  return [match[1], match[2]];
}));
const size = options.size ?? 'smoke';
const mode = options.mode ?? 'compare';
const browserName = options.browser ?? 'chromium';
assert(['smoke', 'full'].includes(size), 'Use --size=smoke or --size=full');
assert(['worker', 'fallback', 'compare'].includes(mode), 'Use --mode=worker, --mode=fallback or --mode=compare');
assert(['chromium', 'chrome'].includes(browserName), 'Use --browser=chromium or --browser=chrome');
const dimension = size === 'full' ? 4000 : 512;
const temporary = await mkdtemp(join(tmpdir(), '900image-raster-'));
const fixture = join(temporary, 'synthetic.jpg');
const server = await preview({ preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
const url = server.resolvedUrls.local[0];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const seconds = start => ((performance.now() - start) / 1000).toFixed(2);

// Sample only an isolated cgroup v2 root, as used in the constrained runs.
// The kernel peak includes file caches and all earlier phases of this run.
function memoryTelemetry(runMode) {
  const disabled = { phase() {}, stop() {} };
  if (!memoryEnabled) return disabled;
  const read = (name, pattern) => {
    try {
      const value = readFileSync('/sys/fs/cgroup/memory.' + name, 'utf8');
      return Number(pattern ? value.match(pattern)?.[1] : value);
    } catch { return NaN; }
  };
  const kills = () => read('events', /^oom_kill (\d+)$/m);
  let label, timer, startKills, peakAnon;
  try {
    if (process.platform !== 'linux' || !/^0::\/$/m.test(readFileSync('/proc/self/cgroup', 'utf8'))) {
      throw new Error('incompatible cgroup');
    }
    startKills = kills();
    if (!Number.isFinite(startKills)) throw new Error('inaccessible counters');
  } catch {
    console.log(runMode, 'memory unavailable (requires an isolated Linux cgroup v2)');
    return disabled;
  }

  function sample() {
    const bytes = read('stat', /^anon (\d+)$/m);
    peakAnon = Math.max(peakAnon, bytes);
  }
  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    sample();
    const total = read('peak');
    const endKills = kills();
    if ([peakAnon, total, startKills, endKills].every(Number.isFinite)) {
      console.log(runMode, 'memory', label, 'sampled_anon_bytes=' + peakAnon,
        'cgroup_peak_bytes=' + total, 'oom_kill_delta=' + (endKills - startKills));
    } else console.log(runMode, 'memory', label, 'unavailable');
    startKills = endKills;
  }
  return {
    phase(next) {
      stop();
      label = next;
      peakAnon = 0;
      sample();
      timer = setInterval(sample, 25);
      timer.unref();
    },
    stop,
  };
}

async function restrictToLocal(context) {
  const blocked = [];
  await context.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin === new URL(url).origin || request.protocol === 'blob:' || request.protocol === 'data:') return route.continue();
    blocked.push(true);
    return route.abort();
  });
  return blocked;
}

async function generateFixture() {
  const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' });
  try {
    const blocked = await restrictToLocal(context);
    const page = await context.newPage();
    await page.goto(url);
    const event = page.waitForEvent('download');
    await page.evaluate(async dimension => {
      const canvas = document.createElement('canvas');
      canvas.width = dimension; canvas.height = dimension;
      const ctx = canvas.getContext('2d');
      const image = ctx.createImageData(dimension, dimension);
      // Spatial gradients and repeatable fine texture exercise both compression and filters.
      for (let y = 0, i = 0; y < dimension; y++) {
        for (let x = 0; x < dimension; x++, i += 4) {
          const noise = ((Math.imul(x + 19, 1103515245) ^ Math.imul(y + 31, 12345)) >>> 24) & 31;
          const wave = ((x * 3 + y * 5) & 255);
          image.data[i] = (Math.floor(x * 160 / dimension) + noise + (wave >> 2)) & 255;
          image.data[i + 1] = (Math.floor(y * 160 / dimension) + noise + (wave >> 3)) & 255;
          image.data[i + 2] = ((x ^ y) & 63) + noise * 2 + 40;
          image.data[i + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob || blob.type !== 'image/jpeg') throw new Error('Cannot create JPEG fixture');
      const anchor = document.createElement('a');
      anchor.href = URL.createObjectURL(blob); anchor.download = 'synthetic.jpg'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
    }, dimension);
    await (await event).saveAs(fixture);
    const bytes = (await stat(fixture)).size;
    assert(bytes < 50 * 1024 * 1024, 'Fixture must remain below the import size limit');
    assert.equal(blocked.length, 0, 'Unexpected external request during fixture generation');
    console.log(`fixture ${dimension}x${dimension} JPEG bytes=${bytes}`);
  } finally { await context.close(); }
}

// Wait for the editor's periodic write to commit without copying a large project
// out of IndexedDB. The paused clock is shared by the tabs in this context.
async function waitForCopies(page, expected) {
  if (expected) {
    await page.clock.fastForward(31000);
    if (concurrent) await page.clock.resume();
  }
  const deadline = Date.now() + 30000;
  for (;;) {
    const count = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('900image');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction('projects').objectStore('projects').count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    });
    if (count === expected) return;
    assert(count < expected && Date.now() < deadline, `Expected ${expected} recovery copies, got ${count}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

async function recover(page, memory) {
  memory.phase('autosave');
  await waitForCopies(page, 1);
  memory.phase('reload-dialog');
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Recover Previous Session?' });
  if (memoryEnabled) await dialog.waitFor();
  memory.phase('restore-readiness');
  await button(dialog, 'Restore').click();
  await dialog.waitFor({ state: 'hidden' });
  if (memoryEnabled) await page.getByText('synthetic', { exact: true }).waitFor();
}

// Compare repeat downloads with the exact PNGs already decoded and verified in this
// run. Streaming keeps the verifier from allocating another full image in the editor.
async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function saveSecondCopy(page, memory, errors) {
  memory.phase(concurrent ? 'second-open' : 'second-copy');
  const second = await page.context().newPage();
  second.on('pageerror', error => errors.push(error.message));
  try {
    await second.goto(url);
    if (!concurrent) await button(second, 'Start fresh').click();
    const [chooser] = await Promise.all([
      second.waitForEvent('filechooser'), button(second.locator('header'), 'Open').click(),
    ]);
    await chooser.setFiles(fixture);
    await second.getByText('synthetic', { exact: true }).waitFor();
    if (concurrent) {
      // Both tabs should reach the first timer with an empty store.
      await waitForCopies(second, 0);
      memory.phase('concurrent-save');
    }
    await waitForCopies(second, 2);
    if (concurrent) {
      for (const tab of [page, second]) {
        assert.equal(await tab.evaluate(() => window.lifecycleSave), false, 'Unexpected hide before both timer saves');
      }
    }
  } finally { await second.close(); }
}

async function confirmRestore(dialog) {
  await Promise.all([
    dialog.page().waitForEvent('dialog').then(async prompt => {
      assert.equal(prompt.type(), 'confirm');
      await prompt.accept();
    }),
    button(dialog, 'Restore').click(),
  ]);
  await dialog.waitFor({ state: 'hidden' });
}

async function repeatRecovery(page, memory, exportPng, original, filtered, errors) {
  await saveSecondCopy(page, memory, errors);
  // The newer copy has the original pixels. Switch between it and the
  // sharpened copy twice without navigating or restarting the editor.
  const dialog = page.getByRole('dialog', { name: 'Recover Previous Session?' });
  const picker = dialog.locator('#autosave-entry');
  let keys;
  for (let round = 0; round < 4; round++) {
    const label = `repeat-${round + 1}`;
    memory.phase(label + '-picker');
    await button(page, 'Recover projects').click();
    await picker.waitFor();
    const options = await picker.locator('option').evaluateAll(items => items.map(item => item.value));
    assert.equal(options.length, 2);
    assert.notEqual(options[0], options[1]);
    keys ??= options;
    assert.deepEqual(options, keys, 'Same two checkpoints in newest-first order');
    await picker.selectOption({ index: round % 2 });
    memory.phase(label + '-restore');
    await confirmRestore(dialog);
    await exportPng(label, round % 2 ? filtered : original);
  }

  for (const [action, expected] of [['Undo', original], ['Redo', filtered]]) {
    memory.phase('history-' + action);
    await button(page.locator('header'), action).click();
    await exportPng('history-' + action, expected);
  }
}

async function concurrentRecovery(page, memory, exportPng, original, filtered, errors) {
  await saveSecondCopy(page, memory, errors);
  memory.phase('concurrent-reload');
  await page.reload();
  const dialog = page.getByRole('dialog', { name: 'Recover Previous Session?' });
  const picker = dialog.locator('#autosave-entry');
  // The tabs share a clock, so either record can appear first.
  const pending = new Set([original.pngHash, filtered.pngHash]);
  for (let index = 0; index < 2; index++) {
    if (index) await button(page, 'Recover projects').click();
    await picker.waitFor();
    assert.equal(await picker.locator('option').count(), 2);
    await picker.selectOption({ index });
    if (index) await confirmRestore(dialog);
    else {
      await button(dialog, 'Restore').click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await exportPng('concurrent-' + index, pending);
  }
  assert.equal(pending.size, 0, 'Both versions must be recovered');
}

async function verify(runMode) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 850 }, locale: 'en-US', acceptDownloads: true, serviceWorkers: 'block',
  });
  const errors = [];
  const memory = memoryTelemetry(runMode);
  try {
    const blocked = await restrictToLocal(context);
    if (concurrent) await context.addInitScript(() => {
      window.lifecycleSave = false;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) window.lifecycleSave = true;
      });
      window.addEventListener('pagehide', () => { window.lifecycleSave = true; });
    });
    // A worker can start, fail and silently fall back. Require its completed pixel buffer.
    await context.addInitScript(mode => {
      window.filterResults = [];
      if (mode === 'fallback') {
        window.Worker = undefined;
        return;
      }
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options);
          if (/filter\.worker/.test(String(url))) {
            this.addEventListener('message', ({ data }) => {
              if (data?.status === 'complete' && data.pixels instanceof ArrayBuffer) {
                window.filterResults.push(data.pixels.byteLength);
              }
            });
          }
        }
      };
    }, runMode);
    const page = await context.newPage();
    page.setDefaultTimeout(90000);
    const startTime = Date.now();
    await page.clock.install({ time: new Date(startTime) });
    await page.clock.pauseAt(new Date(startTime + 2000));
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    const top = name => button(page.locator('header'), name);
    const pick = async (label, file) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), top(label).click()]);
      await chooser.setFiles(file);
    };
    const download = async (target, path) => {
      const [file] = await Promise.all([page.waitForEvent('download'), target.click()]);
      assert.equal(await file.failure(), null);
      await file.saveAs(path);
      await file.delete();
      return (await stat(path)).size;
    };
    const hashPng = async path => {
      await page.evaluate(() => {
        const input = document.createElement('input');
        input.type = 'file'; input.id = 'raster-qa-hash-input'; input.hidden = true;
        document.body.append(input);
      });
      const input = page.locator('#raster-qa-hash-input');
      await input.setInputFiles(path);
      return page.evaluate(async () => {
        const input = document.getElementById('raster-qa-hash-input');
        try {
          const image = await createImageBitmap(input.files[0]);
          const canvas = document.createElement('canvas');
          canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0); image.close();
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          const { width, height } = canvas;
          canvas.width = canvas.height = 0;
          const hash = await crypto.subtle.digest('SHA-256', pixels);
          return { width, height, hash: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('') };
        } finally { input.remove(); }
      });
    };
    const exportPng = async (label, reference) => {
      const path = join(temporary, `${runMode}-${label}.png`);
      memory.phase(label + '-export');
      await top('Export').click();
      const dialog = page.getByRole('dialog', { name: 'Export Image' });
      const bytes = await download(button(dialog, 'Export'), path);
      await dialog.waitFor({ state: 'hidden' });
      memory.phase(label + '-verify');
      if (reference) {
        const digest = await fileHash(path);
        if (reference instanceof Set) assert(reference.delete(digest), label + ' must match a remaining checkpoint');
        else assert.equal(digest, reference.pngHash, label + ' must reproduce the verified PNG');
        await rm(path);
        return;
      }
      const pngHash = (sessions || concurrent) && (label === 'original' || label === 'filtered') ? await fileHash(path) : undefined;
      const decoded = await hashPng(path);
      assert.deepEqual([decoded.width, decoded.height], [dimension, dimension]);
      await rm(path);
      return { hash: decoded.hash, bytes, pngHash };
    };

    memory.phase('edit');
    let start = performance.now();
    await pick('Open', fixture);
    await page.getByText('synthetic', { exact: true }).waitFor();
    console.log(`${runMode} import_seconds=${seconds(start)}`);
    const original = await exportPng('original');
    memory.phase('sharpen');
    start = performance.now();
    await button(page, 'Sharpen').click();
    await page.waitForFunction(() => document.querySelector('button[title="Sharpen"]')?.disabled === false, null, { polling: 100 });
    console.log(`${runMode} filter_seconds=${seconds(start)}`);
    const results = await page.evaluate(() => window.filterResults);
    assert.deepEqual(results, runMode === 'worker' ? [dimension * dimension * 4] : []);
    const filtered = await exportPng('filtered');
    assert.notEqual(filtered.hash, original.hash, 'Sharpen must change decoded pixels');

    if (concurrent) {
      await concurrentRecovery(page, memory, exportPng, original, filtered, errors);
      assert.deepEqual(errors, [], 'No uncaught page errors');
      assert.equal(blocked.length, 0, 'Unexpected external request during concurrent recovery');
      console.log(`${runMode} both concurrent checkpoints recovered filtered_sha256=${filtered.hash}`);
      return filtered.hash;
    }

    memory.phase('save-undo');
    const projectPath = join(temporary, `${runMode}-project.json`);
    const projectBytes = await download(top('Save'), projectPath);
    assert(projectBytes <= 80 * 1024 * 1024, 'Project must fit the save limit');
    await top('Undo').click();
    const undone = await exportPng('undo');
    assert.equal(undone.hash, original.hash, 'Undo must restore every decoded pixel');
    page.once('dialog', dialog => dialog.accept());
    memory.phase('load');
    await pick('Load', projectPath);
    await page.getByRole('alert').filter({ hasText: 'Project loaded successfully' }).waitFor();
    const reloaded = await exportPng('reloaded');
    assert.equal(reloaded.hash, filtered.hash, 'Reload must restore the filtered pixels');
    console.log(`${runMode} save, undo and reload passed`);
    await recover(page, memory);
    if (sessions) {
      // Avoid creating a full verification canvas in the newly reopened editor.
      await exportPng('restored', filtered);
      await repeatRecovery(page, memory, exportPng, original, filtered, errors);
      console.log(`${runMode} two copies, four same-page restores, Undo and Redo passed`);
    } else {
      const restored = await exportPng('restored');
      assert.equal(restored.hash, filtered.hash, 'Restore must recover the filtered pixels');
    }
    assert.deepEqual(errors, [], 'No uncaught page errors');
    assert.equal(blocked.length, 0, 'Unexpected external request during raster test');
    console.log(`${runMode} restored workers=${results.length} original_sha256=${original.hash} filtered_sha256=${filtered.hash} png_bytes=${filtered.bytes} project_bytes=${projectBytes}`);
    return filtered.hash;
  } finally { memory.stop(); await context.close(); }
}

try {
  browser = await chromium.launch({ ...(browserName === 'chrome' ? { channel: 'chrome' } : {}) });
  await generateFixture();
  const hashes = [];
  for (const runMode of mode === 'compare' ? ['worker', 'fallback'] : [mode]) hashes.push(await verify(runMode));
  if (hashes.length === 2) assert.equal(hashes[0], hashes[1], 'Worker and fallback decoded pixels must match');
  console.log(`${browserName} ${size} ${mode} passed`);
} finally {
  await browser?.close();
  await server.close();
  await rm(temporary, { recursive: true, force: true });
}
