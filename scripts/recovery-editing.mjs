import assert from 'node:assert/strict';

const button = (page, name) => page.getByRole('button', { name, exact: true });

// Observe the transaction, not just the put. A successful request can still
// roll back. Keep interrupting exit writes until this test tab closes.
function observeWrites() {
  // The real 30-second timer could commit while a slow export is running.
  // Leave lifecycle saves intact and test the timer in recovery-smoke.
  const interval = window.setInterval;
  window.setInterval = (callback, ms, ...args) =>
    ms === 30_000 ? 0 : interval.call(window, callback, ms, ...args);
  const put = IDBObjectStore.prototype.put;
  window.checkpoints = [];
  IDBObjectStore.prototype.put = function (record, key) {
    const request = put.call(this, record, key);
    if (this.name !== 'projects' || this.transaction.db.name !== '900image') return request;
    const tx = this.transaction;
    const event = { key, savedAt: record.savedAt, requested: false };
    request.addEventListener('success', () => {
      event.requested = true;
      if (window.interruptWrites) tx.abort();
    });
    for (const type of ['complete', 'abort']) {
      tx.addEventListener(type, () => window.checkpoints.push({ ...event, type }));
    }
    return request;
  };
}

async function checkpoint(page, interrupt) {
  await page.evaluate(fail => {
    window.checkpoints.length = 0;
    window.interruptWrites = fail;
    window.dispatchEvent(new Event('pagehide'));
  }, interrupt);
  await page.waitForFunction(() => window.checkpoints.length > 0);
  const event = await page.evaluate(() => window.checkpoints[0]);
  assert(event.requested && event.type === (interrupt ? 'abort' : 'complete'));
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
  const { projectEditor, projectMatches, pairPixels, setStage } = helpers;
  const open = async () => {
    const page = await context.newPage();
    await page.addInitScript(observeWrites);
    await page.goto(url);
    return page;
  };
  const recover = async (label, expected, composite) => {
    const reader = await open();
    const dialog = reader.getByRole('dialog', { name: 'Recover Previous Session?' });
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
  const original = await checkpoint(writer, false);

  setStage('interrupted mask write');
  await paintMask(writer);
  const maskedPng = await ui.exportPng('masked');
  const change = await pairPixels(writer, editedPng, maskedPng, 0);
  assert(change.dimensionsMatch && change.mismatchedChannels > 0);
  const interrupted = await checkpoint(writer, true);
  assert(interrupted.key === original.key && interrupted.savedAt > original.savedAt);
  await writer.getByRole('alert').filter({ hasText: 'Autosave failed' }).waitFor();
  assert.equal(await writer.locator('#unsaved-status').count(), 1);
  await writer.close();

  setStage('reopening the previous checkpoint');
  const retry = await recover('previous', edited.data, editedPng);
  setStage('committing the repeated mask edit');
  await paintMask(retry);
  // A second mouse stroke can land on a different document pixel after
  // layout or zoom changes. Compare against this tab's actual rendered edit.
  const committedPng = await projectEditor(retry).exportPng('committed');
  const repeated = await pairPixels(retry, editedPng, committedPng, 0);
  assert(repeated.dimensionsMatch && repeated.mismatchedChannels > 0);
  setStage('failed mask encoding');
  await failLastMask(retry, edited.data);
  setStage('retry after encoder failure');
  const latest = await checkpoint(retry, false);
  assert(latest.key === original.key && latest.savedAt > original.savedAt);
  const updated = (await projectEditor(retry).save('updated')).data;
  const top = updated.layers.at(-1);
  assert(top.id === edited.data.activeLayerId && top.maskEnabled && top.maskDataUrl);
  await retry.close();

  setStage('reopening the updated checkpoint');
  const final = await recover('recovered', updated, committedPng);
  await final.close();
  console.log('Recovery preserved the previous edit after an aborted write and the updated mask after an encoding retry');
}
