import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });

// The timer and tab switches could trigger extra writes during these tests.
// Drive each checkpoint with pagehide. Recovery-smoke covers normal scheduling.
function observeWrites(controlTabSwitches) {
  if (controlTabSwitches) {
    const ignoreNative = event => { if (event.isTrusted) event.stopImmediatePropagation(); };
    document.addEventListener('visibilitychange', ignoreNative, true);
    window.addEventListener('pagehide', ignoreNative, true);
  }
  const interval = window.setInterval;
  window.setInterval = (callback, ms, ...args) =>
    ms === 30_000 ? 0 : interval.call(window, callback, ms, ...args);
  const put = IDBObjectStore.prototype.put;
  window.checkpoints = [];
  IDBObjectStore.prototype.put = function (record, key) {
    const request = put.call(this, record, key);
    if (this.name !== 'projects' || this.transaction.db.name !== '900image') return request;
    const tx = this.transaction;
    const interrupt = window.interruptWrites;
    const event = { key, savedAt: record.savedAt, requested: false };
    request.addEventListener('success', () => {
      event.requested = true;
      if (interrupt) tx.abort();
    });
    for (const type of ['complete', 'abort']) {
      tx.addEventListener(type, () => window.checkpoints.push({ ...event, type, error: tx.error?.name }));
    }
    return request;
  };
}

async function checkpoint(page, outcome = 'complete') {
  await page.evaluate(fail => {
    window.checkpoints.length = 0;
    window.interruptWrites = fail;
    window.dispatchEvent(new Event('pagehide'));
  }, outcome === 'interrupt');
  await page.waitForFunction(() => window.checkpoints.length > 0);
  const event = await page.evaluate(() => window.checkpoints[0]);
  assert(event.requested && event.type === (outcome === 'complete' ? 'complete' : 'abort'));
  if (outcome === 'quota') assert.equal(event.error, 'QuotaExceededError');
  return event;
}

async function failLastMask(page, project) {
  // The new mask on the top layer is the last canvas in the synchronous
  // checkpoint capture. Restore the native encoder before the next write.
  const planes = project.layers.reduce((n, layer) => n + (layer.maskDataUrl ? 2 : 1), 0) + 1;
  const failed = await page.evaluate(last => {
    const encode = HTMLCanvasElement.prototype.toDataURL;
    let count = 0;
    try {
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (args[0] === 'image/png' && ++count === last) return 'data:,';
        return encode.apply(this, args);
      };
      window.dispatchEvent(new Event('pagehide'));
      return count === last;
    } finally {
      HTMLCanvasElement.prototype.toDataURL = encode;
    }
  }, planes);
  assert(failed);
  await page.getByRole('alert').filter({ hasText: 'Autosave failed' }).waitFor();
  assert.equal(await page.locator('#unsaved-status').count(), 1);
  assert.equal(await page.evaluate(() => window.checkpoints.length), 0);
}

async function paintMask(page) {
  await button(page, 'Add layer mask').click();
  await button(page, 'Paint mask').click();
  await button(page, 'Hide').click();
  await page.locator('main canvas').first().click();
  await page.locator('#unsaved-status').waitFor({ state: 'attached' });
}

// The existing project test supplies a visibly edited top layer and the
// matching PNG. Compare files after fresh Restore actions, never against a
// second read of the same IndexedDB value. The caller suppresses input details.
export async function verifyInterruptedEditing(context, url, edited, editedPng, helpers) {
  const { projectEditor, projectMatches, pairPixels, setStage, fork = false } = helpers;
  const open = async () => {
    const page = await context.newPage();
    await page.addInitScript(observeWrites, fork || Boolean(helpers.quota));
    await page.goto(url);
    return page;
  };
  const recover = async (label, expected, composite, selection) => {
    const reader = await open();
    const dialog = reader.getByRole('dialog', { name: 'Recover Previous Session?' });
    await dialog.waitFor();
    const chooser = dialog.locator('#autosave-entry');
    // A bad write can disappear from the chooser but still occupy a key.
    const keys = await reader.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('900image');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction('projects').objectStore('projects').getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        db.close();
      };
    }));
    assert.deepEqual(keys.sort(), selection ? [...selection.keys].sort() : [original.key]);
    if (selection) {
      const offered = await chooser.locator('option').evaluateAll(options => options.map(option => option.value));
      assert(offered.length === selection.keys.length && selection.keys.every(key => offered.includes(key)),
        'The recovery chooser must offer exactly the two committed keys');
      await chooser.selectOption(selection.key);
    } else {
      assert.equal(await chooser.count(), 0, 'Expected one previous checkpoint');
    }
    await button(dialog, 'Restore').click();
    await dialog.waitFor({ state: 'hidden' });
    await reader.locator('#unsaved-status').waitFor({ state: 'attached' });
    const ui = projectEditor(reader);
    setStage(label + ' layer and mask comparison');
    const restored = await ui.save(label);
    assert(await projectMatches(reader, restored.data, expected));
    setStage(label + ' composite comparison');
    const pixels = await pairPixels(reader, composite, await ui.exportPng(label), 0);
    assert(pixels.dimensionsMatch && pixels.mismatchedChannels === 0);
    return reader;
  };

  setStage('committing the painted project');
  const writer = await open();
  const ui = projectEditor(writer);
  await ui.load(edited.path);
  const original = await checkpoint(writer);

  setStage('interrupted mask write');
  await paintMask(writer);
  const maskedPng = await ui.exportPng('masked');
  const change = await pairPixels(writer, editedPng, maskedPng, 0);
  assert(change.dimensionsMatch && change.mismatchedChannels > 0);
  const interrupted = await checkpoint(writer, 'interrupt');
  assert(interrupted.key === original.key && interrupted.savedAt > original.savedAt);
  await writer.getByRole('alert').filter({ hasText: 'Autosave failed' }).waitFor();
  assert.equal(await writer.locator('#unsaved-status').count(), 1);
  if (!fork) await writer.close();

  setStage('reopening the previous checkpoint');
  const retry = await recover('previous', edited.data, editedPng);
  setStage('committing the repeated mask edit');
  await paintMask(retry);
  // A second mouse stroke can land on a different document pixel after
  // layout or zoom changes. Compare against this tab's actual rendered edit.
  const committedPng = await projectEditor(retry).exportPng('committed');
  const repeated = await pairPixels(retry, editedPng, committedPng, 0);
  assert(repeated.dimensionsMatch && repeated.mismatchedChannels > 0);
  if (helpers.quota) {
    setStage('Chromium storage quota refusal');
    const session = await context.newCDPSession(retry);
    const origin = new URL(url).origin;
    try {
      await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1024 });
      const { quota, overrideActive } = await session.send('Storage.getUsageAndQuota', { origin });
      assert(overrideActive && quota === 1024);
      // Chromium can reuse a previous allowance for about 30 seconds. An
      // override alone is not evidence that the transaction was rejected.
      await new Promise(resolve => setTimeout(resolve, 35_000));
      const warning = retry.getByRole('alert').filter({ hasText: 'Autosave failed' });
      assert.equal(await warning.count(), 0);
      const rejected = await checkpoint(retry, 'quota');
      assert.equal(rejected.key, original.key);
      await warning.waitFor();
      assert.equal(await retry.locator('#unsaved-status').count(), 1);
      setStage('checking the original after quota refusal');
      const old = await recover('quota-previous', edited.data, editedPng);
      await old.close();
    } finally {
      await session.send('Storage.overrideQuotaForOrigin', { origin });
      await session.detach();
    }
  } else {
    // The app warns once per failure streak. Keep the two failures in
    // separate runs so each must independently display its warning.
    setStage('failed mask encoding');
    await failLastMask(retry, edited.data);
  }
  setStage('retry after failed checkpoint');
  const latest = await checkpoint(retry);
  assert(latest.key === original.key && latest.savedAt > original.savedAt);
  const updated = (await projectEditor(retry).save('updated')).data;
  const top = updated.layers.at(-1);
  assert(top.id === edited.data.activeLayerId && top.maskEnabled && top.maskDataUrl);

  if (fork) {
    setStage('editing the interrupted writer after the other tab commits');
    await writer.bringToFront();
    assert.equal(await writer.locator('#unsaved-status').count(), 1);
    await button(writer, 'Add Layer').click();
    await ui.top('Brush').click();
    const [r, g, b] = await helpers.sampleCenter(writer, maskedPng);
    await writer.locator('#brush-color').fill(r + g + b > 384 ? '#000000' : '#ffffff');
    await writer.locator('main canvas').first().click();
    const forkPng = await ui.exportPng('fork-reference');
    const added = await pairPixels(writer, maskedPng, forkPng, 0);
    assert(added.dimensionsMatch && added.mismatchedChannels > 0);
    const distinct = await pairPixels(writer, committedPng, forkPng, 0);
    assert(distinct.dimensionsMatch && distinct.mismatchedChannels > 0);

    setStage('committing the changed stale writer');
    const branched = await checkpoint(writer);
    assert(typeof branched.key === 'string' && branched.key !== original.key && branched.savedAt > original.savedAt);
    const forked = (await ui.save('fork-reference')).data;
    const forkLayer = forked.layers.at(-1);
    const staleMask = forked.layers.at(-2);
    assert(forked.layers.length === updated.layers.length + 1 && forkLayer.visible && forkLayer.id === forked.activeLayerId);
    assert(staleMask.id === top.id && staleMask.maskEnabled && staleMask.maskDataUrl);
    await writer.close();
    await retry.close();

    // Both tabs are gone. Use the actual committed keys, regardless of how
    // the chooser orders the copies, and the downloads made before Restore.
    const keys = [latest.key, branched.key];
    setStage('reopening the original key after the fork');
    const originalReader = await recover('retained-branch', updated, committedPng, { key: latest.key, keys });
    await originalReader.close();
    setStage('reopening the new key after the fork');
    const forkReader = await recover('new-branch', forked, forkPng, { key: branched.key, keys });
    await forkReader.close();
    console.log('The interrupted writer and the other tab both recovered matching layers, masks and rendered pixels');
    return;
  }
  await retry.close();

  setStage('reopening the updated checkpoint');
  const final = await recover('recovered', updated, committedPng);
  await final.close();
  console.log(helpers.quota
    ? 'Chromium rejected the write with QuotaExceededError and preserved the previous copy and retry'
    : 'Recovery preserved the previous edit after an aborted write and the updated mask after an encoding retry');
}
