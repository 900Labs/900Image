import assert from 'node:assert/strict';

// Observe the third restore without retaining requests, images, canvases or
// pixel data. Use the same hooks for native and streamed paint restoration.
function observeSwitch({ size, marker }) {
  const store = IDBObjectStore.prototype;
  const request = IDBRequest.prototype;
  const image = HTMLImageElement.prototype;
  const context = CanvasRenderingContext2D.prototype;
  const get = store.get;
  const result = Object.getOwnPropertyDescriptor(request, 'result');
  const src = Object.getOwnPropertyDescriptor(image, 'src');
  const bitmap = window.ImageBitmap?.prototype;
  const close = bitmap?.close;
  const drawn = new WeakMap();
  const createImageBitmap = window.createImageBitmap;
  const { drawImage, putImageData, getImageData } = context;
  const mark = (name, ...counts) => console.debug(marker, name, ...counts);
  const fullSize = ({ canvas }) => canvas.width === size && canvas.height === size;
  let paintWritten = false;
  let maskWritten = false;
  let readbacks = 0;
  let readbackPixels = 0;
  let captureTurnEnded = false;

  store.get = function (...args) {
    if (this.name === 'projects') mark('project-request');
    return get.apply(this, args);
  };
  Object.defineProperty(request, 'result', { ...result, get() {
    if (this.source?.name !== 'projects') return result.get.call(this);
    mark('project-result-start');
    try { return result.get.call(this); }
    finally { mark('project-result-end'); }
  } });
  Object.defineProperty(image, 'src', { ...src, set(value) {
    // The native PNG reader loads an off-DOM image with an onload handler.
    if (!maskWritten && !this.isConnected && this.onload && typeof value === 'string' &&
        (value.startsWith('blob:') || value.startsWith('data:image/png;base64,'))) {
      mark(paintWritten ? 'mask-native-start' : 'paint-native-start');
    }
    src.set.call(this, value);
  } });
  if (createImageBitmap) {
    window.createImageBitmap = function (source, ...args) {
      if (!maskWritten && source instanceof Blob) mark(paintWritten ? 'mask-bitmap-start' : 'paint-bitmap-start');
      return createImageBitmap.call(this, source, ...args);
    };
  }
  if (close) {
    bitmap.close = function (...args) {
      const result = close.apply(this, args);
      if (drawn.has(this)) mark(drawn.get(this) + '-closed');
      return result;
    };
  }
  context.drawImage = function (source, ...args) {
    const written = drawImage.call(this, source, ...args);
    if (!maskWritten && fullSize(this) && (source instanceof HTMLImageElement || source instanceof ImageBitmap)) {
      const plane = paintWritten ? 'mask' : 'paint';
      if (source instanceof ImageBitmap) drawn.set(source, plane);
      mark(plane + '-written');
      maskWritten = paintWritten;
      paintWritten = true;
    }
    return written;
  };
  context.putImageData = function (...args) {
    const written = putImageData.apply(this, args);
    if (!paintWritten && fullSize(this) && args[0].width === size && args[0].height === size) {
      paintWritten = true;
      mark('paint-written');
    }
    return written;
  };
  context.getImageData = function (x, y, width, height, ...args) {
    if (maskWritten && !captureTurnEnded && x === 0 && width === size && fullSize(this)) {
      if (readbacks === 0) {
        mark('capture-read-start');
        queueMicrotask(() => {
          captureTurnEnded = true;
          mark('capture-turn-end', readbacks, readbackPixels);
        });
      }
      readbacks++;
      readbackPixels += width * height;
    }
    return getImageData.call(this, x, y, width, height, ...args);
  };
  window.stopChooserSwitchProfile = () => {
    store.get = get;
    Object.defineProperty(request, 'result', result);
    Object.defineProperty(image, 'src', src);
    if (close) bitmap.close = close;
    if (createImageBitmap) window.createImageBitmap = createImageBitmap;
    Object.assign(context, { drawImage, putImageData, getImageData });
    delete window.stopChooserSwitchProfile;
  };
}

export async function switchProbe(reader, mode, size) {
  const session = await reader.context().newCDPSession(reader);
  const marker = '900image-chooser-switch-profile';
  const events = [];
  const pending = new Map();
  const heapMarkers = ['project-result-end', 'paint-written', 'mask-written', 'capture-turn-end'];
  const maxEvents = 12;
  function reportHeap(phase, usage) {
    const { usedSize, backingStorageSize } = usage;
    assert(Number.isFinite(usedSize) && Number.isFinite(backingStorageSize), 'Missing Chromium heap counters');
    console.log(mode, 'switch-profile', phase, 'heap_bytes=' + usedSize, 'backing_bytes=' + backingStorageSize);
  }
  return {
    async snapshot(phase) {
      reportHeap(phase, await session.send('Runtime.getHeapUsage'));
    },
    async watchRestore() {
      session.on('Runtime.consoleAPICalled', ({ args, timestamp }) => {
        if (args[0]?.value !== marker || events.length > maxEvents) return;
        const name = args[1]?.value;
        events.push({ name, timestamp, readbacks: args[2]?.value, readbackPixels: args[3]?.value });
        if (heapMarkers.includes(name) && !pending.has(name)) {
          // A CDP query may be serviced after more renderer work. Report the
          // delay to its response along with each requested observation.
          pending.set(name, session.send('Runtime.getHeapUsage').then(
            usage => ({ usage, observedWithinMs: Date.now() + 1 - timestamp }),
            () => ({}),
          ));
        }
      });
      await session.send('Runtime.enable');
      await reader.evaluate(observeSwitch, { size, marker });
    },
    async reportRestore(expectBitmaps) {
      const { exceptionDetails } = await session.send('Runtime.evaluate', { expression: 'window.stopChooserSwitchProfile()' });
      assert(!exceptionDetails, 'Switch profile could not restore the browser APIs');
      const marks = Object.fromEntries(events.map(event => [event.name, event.timestamp]));
      const expected = ['project-request', 'project-result-start', 'project-result-end'];
      const spans = [
        ['project-request-to-result', 'project-request', 'project-result-end'],
        ['project-result-getter', 'project-result-start', 'project-result-end'],
        ['result-to-paint-write', 'project-result-end', 'paint-written'],
        ['paint-to-mask-write', 'paint-written', 'mask-written'],
        ['capture-turn', 'capture-read-start', 'capture-turn-end'],
      ];
      for (const plane of ['paint', 'mask']) {
        const bitmapStart = plane + '-bitmap-start';
        const nativeStart = plane + '-native-start';
        const written = plane + '-written';
        if (marks[bitmapStart] !== undefined) {
          expected.push(bitmapStart);
          if (marks[nativeStart] !== undefined) spans.push([plane + '-bitmap-attempt', bitmapStart, nativeStart]);
          else spans.push([plane + '-bitmap-to-write', bitmapStart, written]);
        }
        if (marks[nativeStart] !== undefined) {
          expected.push(nativeStart);
          spans.push([plane + '-native-source-to-write', nativeStart, written]);
        }
        expected.push(written);
        if (marks[bitmapStart] !== undefined && marks[nativeStart] === undefined) expected.push(plane + '-closed');
      }
      expected.push('capture-read-start', 'capture-turn-end');
      assert.deepEqual(events.map(({ name }) => name), expected,
        'Expected one project read, one paint and mask write and one history capture turn in order');
      assert(events.every(({ timestamp }, index) =>
        Number.isFinite(timestamp) && (index === 0 || timestamp >= events[index - 1].timestamp)), 'Invalid switch profile timestamps');
      assert(marks['mask-native-start'] !== undefined || marks['mask-bitmap-start'] !== undefined,
        'Expected a native image or bitmap decode for the mask');
      for (const [phase, start, end] of spans) {
        console.log(mode, 'switch-profile', phase, 'elapsed_ms=' + (marks[end] - marks[start]).toFixed(2));
      }
      const closes = events.filter(e => e.name.endsWith('-closed')).length;
      console.log(mode, 'switch-profile', 'bitmap_closes=' + closes);
      if (expectBitmaps) assert.equal(closes, 2, 'Expected both paint and mask to use and close a bitmap');
      const { readbacks, readbackPixels } = events.at(-1);
      assert(Number.isSafeInteger(readbacks) && readbacks > 0 && Number.isSafeInteger(readbackPixels) && readbackPixels > 0,
        'Expected numeric history readback counts');
      console.log(mode, 'switch-profile', 'history-readback_calls=' + readbacks, 'history-readback_pixels=' + readbackPixels);
      for (const [name, sample] of pending) {
        const { usage, observedWithinMs } = await sample;
        if (!usage) console.log(mode, 'switch-profile', 'after-' + name, 'heap_unavailable');
        else reportHeap('after-' + name + ' response_within_ms=' + observedWithinMs.toFixed(2), usage);
      }
      await session.detach();
    },
  };
}

// The reader clock is otherwise paused. Advance it only in this separate
// workload and verify that the large composite reaches the editor viewport.
export async function paintReader(reader, stage, mode, size) {
  await reader.evaluate(size => {
    const target = document.querySelector('#editor-canvas canvas[tabindex]');
    const proto = CanvasRenderingContext2D.prototype;
    const original = proto.drawImage;
    let draws = 0;
    proto.drawImage = function (source, ...args) {
      const result = original.call(this, source, ...args);
      if (this.canvas === target && source.width === size && source.height === size) draws++;
      return result;
    };
    window.finishViewportCheck = () => {
      proto.drawImage = original;
      delete window.finishViewportCheck;
      return draws;
    };
  }, size);
  await reader.context().clock.runFor(40);
  const draws = await reader.evaluate(() => window.finishViewportCheck());
  assert(draws > 0, 'Missing viewport draw after ' + stage);
  console.log(mode, stage, 'viewport_draws=' + draws);
}
