import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import type { Layer } from '../types';
import { LIMITS } from '../utils/limits';
import { pngBlobFragments } from '../utils/project-blob';
import { startProjectSave } from '../utils/project-save';
import type { ProjectFile } from '../utils/project';

type SaveRequest = { project: ProjectFile; images: ImageBitmap[]; maxBytes: number };

const workers: SaveWorker[] = [];
const createBitmap = vi.fn<(canvas: HTMLCanvasElement) => Promise<ImageBitmap>>();
const pageCanvases: SaveOffscreenCanvas[] = [];
const encodePng = vi.fn<(options: ImageEncodeOptions) => Promise<Blob>>();
const batchBytes = 16 * 36 * 1024;

class SaveWorker extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn<(request: SaveRequest, transfer: Transferable[]) => void>();
  terminate = vi.fn();

  constructor() {
    super();
    workers.push(this);
  }

  respond(data: unknown): void {
    const event = new MessageEvent('message', { data });
    this.onmessage?.(event);
    this.dispatchEvent(event);
  }

  fail(): void {
    const event = new ErrorEvent('error', { cancelable: true });
    this.onerror?.(event);
    this.dispatchEvent(event);
  }

  failToReadMessage(): void {
    const event = new MessageEvent('messageerror');
    this.onmessageerror?.(event);
    this.dispatchEvent(event);
  }
}

class SaveOffscreenCanvas {
  readonly transferFromImageBitmap = vi.fn<(image: ImageBitmap) => void>();

  constructor(public width: number, public height: number) {
    pageCanvases.push(this);
  }

  getContext(contextId: string) {
    return contextId === 'bitmaprenderer' ? { transferFromImageBitmap: this.transferFromImageBitmap } : null;
  }

  convertToBlob(options: ImageEncodeOptions): Promise<Blob> {
    return encodePng(options);
  }
}

function setColorSpace(ctx: CanvasRenderingContext2D, colorSpace: PredefinedColorSpace): void {
  Object.assign(ctx, { getContextAttributes: () => ({ colorSpace }) });
  vi.spyOn(ctx.canvas, 'getContext').mockReturnValue(ctx);
}

function saveLayer(width = 4000, height = 2000): Layer {
  const layer = createLayer(width, height);
  setColorSpace(layer.ctx, 'srgb');
  return layer;
}

function addSaveMask(layer: Layer, colorSpace: PredefinedColorSpace = 'srgb'): HTMLCanvasElement {
  const mask = document.createElement('canvas');
  mask.width = layer.width;
  mask.height = layer.height;
  layer.mask = mask;
  layer.maskCtx = mask.getContext('2d')!;
  setColorSpace(layer.maskCtx, colorSpace);
  return mask;
}

function testBitmap(canvas: HTMLCanvasElement) {
  return { width: canvas.width, height: canvas.height, close: vi.fn() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function deferredBitmap(canvas: HTMLCanvasElement) {
  const image = testBitmap(canvas);
  const pending = deferred<ImageBitmap>();
  return { image, promise: pending.promise, finish: () => pending.resolve(image), reject: pending.reject };
}

function maskedSnapshots() {
  const layer = saveLayer();
  const mask = addSaveMask(layer);
  const bitmaps = [testBitmap(layer.canvas), testBitmap(mask)];
  for (const bitmap of bitmaps) createBitmap.mockResolvedValueOnce(bitmap);
  return { layer, mask, bitmaps };
}

function expectReleased(canvases: number, bitmaps: ReturnType<typeof testBitmap>[]): void {
  expect(pageCanvases).toHaveLength(canvases);
  for (const canvas of pageCanvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
  for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce();
}

function start(layers: Layer[]) {
  return startProjectSave(layers, 4000, 2000, layers[0]?.id ?? null);
}

async function posted(worker: SaveWorker) {
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
  return worker.postMessage.mock.calls[0];
}

beforeEach(() => {
  workers.length = 0;
  pageCanvases.length = 0;
  encodePng.mockReset().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  createBitmap.mockReset().mockImplementation(async canvas => testBitmap(canvas));
  vi.stubGlobal('Worker', SaveWorker);
  vi.stubGlobal('OffscreenCanvas', SaveOffscreenCanvas);
  vi.stubGlobal('createImageBitmap', createBitmap);
  vi.stubGlobal('navigator', { userActivation: { isActive: true } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('large project save preparation', () => {
  it.each(['OffscreenCanvas', 'createImageBitmap'] as const)(
    'uses the synchronous path when %s is unavailable',
    (feature) => {
      vi.stubGlobal(feature, undefined);
      expect(start([saveLayer()])).toBeUndefined();
      expect(createBitmap).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
    },
  );

  it('uses the synchronous path without OffscreenCanvas PNG encoding', () => {
    vi.stubGlobal('OffscreenCanvas', class {});
    expect(start([saveLayer()])).toBeUndefined();
    expect(createBitmap).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it.each([undefined, { isActive: false }])('uses the synchronous path without an active gesture (%j)', activation => {
    vi.stubGlobal('navigator', { userActivation: activation });
    expect(start([saveLayer()])).toBeUndefined();
    expect(createBitmap).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('requires an individual plane of at least eight million pixels', () => {
    const layer = saveLayer(4000, 1999);
    addSaveMask(layer);
    expect(start([layer, saveLayer(4000, 1999)])).toBeUndefined();
    expect(createBitmap).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('includes masks in the limit on total snapshot pixels', () => {
    const layer = saveLayer(4000, 4000);
    addSaveMask(layer);
    expect(start([layer, saveLayer(1, 1)])).toBeUndefined();
    expect(createBitmap).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('accepts a paint and mask at exactly the total snapshot limit', async () => {
    const layer = saveLayer(4000, 4000);
    addSaveMask(layer);
    const save = start([layer]);
    expect(save).toBeDefined();
    const [worker] = workers;
    const [request] = await posted(worker);
    expect(request.images).toHaveLength(2);
    const blob = new Blob(['{}'], { type: 'application/json' });
    worker.respond(blob);
    await expect(save).resolves.toEqual({ version: 1, blob });
  });

  it.each(['paint', 'mask'] as const)('uses the synchronous path for a Display P3 %s', (plane) => {
    const layer = saveLayer();
    addSaveMask(layer, plane === 'mask' ? 'display-p3' : 'srgb');
    if (plane === 'paint') setColorSpace(layer.ctx, 'display-p3');
    expect(start([layer])).toBeUndefined();
    expect(createBitmap).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('captures every plane in order at invocation and transfers immutable save metadata', async () => {
    const base = saveLayer();
    base.name = 'Färg "夜" 🎨';
    base.x = -9;
    base.y = 11;
    base.opacity = 0.6;
    base.clippingPassThrough = true;
    const mask = addSaveMask(base);
    const clipped = saveLayer(2, 2);
    clipped.clipped = true;
    const adjustment = saveLayer(2, 2);
    adjustment.isAdjustment = true;
    adjustment.adjustmentValues = {
      brightness: 12, contrast: 0, saturation: 0, hue: 0, temperature: 0,
      vibrance: 0, exposure: 0, highlights: 5, shadows: 0,
    };
    const canvases = [base.canvas, mask, clipped.canvas, adjustment.canvas];
    const snapshots = canvases.map(deferredBitmap);
    for (const snapshot of snapshots) createBitmap.mockReturnValueOnce(snapshot.promise);

    const save = startProjectSave([base, clipped, adjustment], 4001, 2001, clipped.id);
    expect(createBitmap.mock.calls.map(([canvas]) => canvas)).toEqual(canvases);
    const [worker] = workers;
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(base.name).toBe('Färg "夜" 🎨');
    expect(adjustment.adjustmentValues.highlights).toBe(5);

    base.name = 'Changed while pending';
    base.opacity = 1;
    adjustment.adjustmentValues.highlights = 77;
    for (const snapshot of [...snapshots].reverse()) snapshot.finish();

    const [request, transfer] = await posted(worker);
    const images = snapshots.map(({ image }) => image);
    expect(request.images).toEqual(images);
    for (const [index, image] of images.entries()) {
      expect(transfer[index]).toBe(image);
    }
    expect(transfer).toHaveLength(images.length);
    expect(request.maxBytes).toBe(LIMITS.maxProjectFileBytes);
    expect(request.project).toMatchObject({
      version: 3, canvasWidth: 4001, canvasHeight: 2001, activeLayerId: clipped.id,
      layers: [
        { id: base.id, name: 'Färg "夜" 🎨', x: -9, y: 11, opacity: 0.6, clippingPassThrough: true, maskEnabled: false },
        { id: clipped.id, clipped: true },
        { id: adjustment.id, isAdjustment: true, adjustmentValues: { highlights: 5 }, adjustmentVersion: 2 },
      ],
    });
    expect(base.name).toBe('Changed while pending');
    expect(adjustment.adjustmentValues.highlights).toBe(77);
    const blob = new Blob(['{}'], { type: 'application/json' });
    worker.respond(blob);
    const result = await save;
    expect(result?.version).toBe(3);
    expect(result?.blob).toBe(blob);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each(['worker', 'page'] as const)('falls back after a rejected %s snapshot while another is stalled', async (path) => {
    vi.useFakeTimers();
    if (path === 'page') vi.stubGlobal('Worker', undefined);
    const layer = saveLayer();
    const anotherLayer = saveLayer(2, 2);
    const failed = deferredBitmap(layer.canvas);
    const ready = testBitmap(addSaveMask(layer));
    const late = deferredBitmap(anotherLayer.canvas);
    createBitmap.mockReturnValueOnce(failed.promise).mockResolvedValueOnce(ready).mockReturnValueOnce(late.promise);

    const settled = vi.fn();
    void start([layer, anotherLayer])?.then(settled);
    failed.reject(new Error('snapshot failed'));
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
    expect(ready.close).toHaveBeenCalledOnce();
    expect(late.image.close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    late.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(late.image.close).toHaveBeenCalledOnce();
    if (path === 'worker') {
      expect(workers[0].postMessage).not.toHaveBeenCalled();
      expect(workers[0].terminate).toHaveBeenCalledOnce();
    }
    expect(pageCanvases).toHaveLength(0);
  });

  it('closes all untransferred bitmaps after a postMessage exception and allows a later Save', async () => {
    const layer = saveLayer();
    const mask = addSaveMask(layer);
    const bitmaps = [testBitmap(layer.canvas), testBitmap(mask)];
    for (const bitmap of bitmaps) createBitmap.mockResolvedValueOnce(bitmap);
    const save = start([layer]);
    const [worker] = workers;
    worker.postMessage.mockImplementationOnce(() => { throw new Error('transfer failed'); });

    await expect(save).resolves.toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
    for (const bitmap of bitmaps) expect(bitmap.close).toHaveBeenCalledOnce();

    const retry = start([layer]);
    const [, retryWorker] = workers;
    await posted(retryWorker);
    const blob = new Blob(['{}'], { type: 'application/json' });
    retryWorker.respond(blob);
    await expect(retry).resolves.toEqual({ version: 1, blob });
    expect(retryWorker.terminate).toHaveBeenCalledOnce();
  });

  it.each(['error', 'messageerror'] as const)('terminates on worker %s and permits fallback', async (failure) => {
    const save = start([saveLayer()]);
    const [worker] = workers;
    await posted(worker);
    if (failure === 'error') worker.fail();
    else worker.failToReadMessage();
    await expect(save).resolves.toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each([null, { type: 'application/json' }, new Blob(['not JSON'], { type: 'text/plain' })])(
    'terminates and falls back on a result without a JSON Blob (%j)',
    async (result) => {
      const save = start([saveLayer()]);
      const [worker] = workers;
      await posted(worker);
      worker.respond(result);
      await expect(save).resolves.toBeNull();
      expect(worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it('rejects a project reported over the file limit and terminates the worker', async () => {
    const save = start([saveLayer()]);
    const [worker] = workers;
    await posted(worker);
    worker.respond('too-large');
    await expect(save).rejects.toThrow('Project file is too large.');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('closes snapshots that arrive after a timeout and never posts them', async () => {
    vi.useFakeTimers();
    try {
      const layer = saveLayer();
      const late = deferredBitmap(layer.canvas);
      const ready = testBitmap(addSaveMask(layer));
      createBitmap.mockReturnValueOnce(late.promise).mockResolvedValueOnce(ready);
      const saving = start([layer]);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(saving).resolves.toBeNull();
      expect(ready.close).toHaveBeenCalledOnce();
      late.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(late.image.close).toHaveBeenCalledOnce();
      expect(workers[0].postMessage).not.toHaveBeenCalled();
      expect(workers[0].terminate).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each(['paint', 'mask'] as const)('rejects a lost %s before starting the save', plane => {
    const layer = saveLayer();
    addSaveMask(layer);
    (plane === 'paint' ? layer.ctx : layer.maskCtx!).isContextLost = () => true;
    expect(() => start([layer])).toThrow('The browser could not encode this image.');
    expect(createBitmap).not.toHaveBeenCalled();
  });

  it('keeps the document unsaved on gesture expiry and uses ordinary Save on retry', async () => {
    vi.resetModules();
    const isolated = await import('../utils/project-save');
    const layer = saveLayer();
    const save = () => isolated.startProjectSave([layer], 4000, 2000, layer.id);
    const saving = save();
    await posted(workers[0]);
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    workers[0].respond(new Blob(['{}'], { type: 'application/json' }));
    await expect(saving).rejects.toThrow('The browser could not encode this image.');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    vi.stubGlobal('navigator', { userActivation: { isActive: true } });
    expect(save()).toBeUndefined();
  });
});

describe('sequential page encoding', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', undefined);
  });

  it.each(['absent', 'blocked at construction'] as const)(
    'serializes exact paint and mask fragments in sequence when Worker is %s',
    async mode => {
      if (mode === 'blocked at construction') {
        vi.stubGlobal('Worker', class {
          constructor() { throw new Error('worker blocked'); }
        });
      }
      const { layer, mask, bitmaps } = maskedSnapshots();
      layer.name = 'Färg "夜" 🎨';
      const originalName = layer.name;
      const paintBytes = Uint8Array.from({ length: 2 * batchBytes + 1 }, (_, index) => (index * 53 + 7) % 251);
      const maskBytes = Uint8Array.from({ length: batchBytes + 2 }, (_, index) => (index * 137 + 11) % 253);
      const paint = new Blob([paintBytes], { type: 'image/png' });
      const paintSlices = vi.spyOn(paint, 'slice');
      const maskPng = new Blob([maskBytes], { type: 'image/png' });
      const maskSlices = vi.spyOn(maskPng, 'slice');
      const firstEncode = deferred<void>();
      encodePng.mockImplementation(async () => {
        const canvas = pageCanvases.at(-1)!;
        const bitmap = canvas.transferFromImageBitmap.mock.calls[0][0];
        if (pageCanvases.length === 1) await firstEncode.promise;
        return bitmap === bitmaps[0] ? paint : maskPng;
      });

      const saving = start([layer]);
      expect(createBitmap.mock.calls.map(([canvas]) => canvas)).toEqual([layer.canvas, mask]);
      layer.name = 'Changed after Save';
      await vi.waitFor(() => expect(encodePng).toHaveBeenCalledExactlyOnceWith({ type: 'image/png' }));
      expect(pageCanvases).toHaveLength(1);
      expect(pageCanvases[0].transferFromImageBitmap).toHaveBeenCalledOnce();
      expect([pageCanvases[0].width, pageCanvases[0].height]).toEqual([layer.width, layer.height]);

      firstEncode.resolve();
      const saved = await saving;
      expect(saved?.version).toBe(1);
      expect(saved?.blob.type).toBe('application/json');
      const text = await saved!.blob.text();
      const project: ProjectFile = JSON.parse(text);
      expect(text.indexOf('"dataUrl":')).toBeLessThan(text.indexOf('"maskDataUrl":'));
      expect(project).toMatchObject({
        canvasWidth: 4000, canvasHeight: 2000, activeLayerId: layer.id,
        layers: [{ id: layer.id, name: originalName, maskEnabled: false }],
      });
      const [{ dataUrl, maskDataUrl }] = project.layers;
      const prefix = 'data:image/png;base64,';
      for (const [url, original] of [[dataUrl, paintBytes], [maskDataUrl, maskBytes]] as const) {
        expect(url?.startsWith(prefix)).toBe(true);
        const decoded = Uint8Array.from(atob(url!.slice(prefix.length)), character => character.charCodeAt(0));
        expect(decoded.byteLength).toBe(original.byteLength);
        expect(decoded.findIndex((byte, index) => byte !== original[index])).toBe(-1);
      }
      expect(encodePng.mock.calls).toEqual([[{ type: 'image/png' }], [{ type: 'image/png' }]]);
      expect(pageCanvases.map(canvas => canvas.transferFromImageBitmap.mock.calls.flat())).toEqual(
        expect.arrayContaining(bitmaps.map(bitmap => [bitmap])),
      );
      expect(paintSlices.mock.calls).toEqual([[0, batchBytes], [batchBytes, 2 * batchBytes], [2 * batchBytes, 3 * batchBytes]]);
      expect(maskSlices.mock.calls).toEqual([[0, batchBytes], [batchBytes, 2 * batchBytes]]);
      expectReleased(2, bitmaps);
      expect(workers).toHaveLength(0);
    },
  );

  it('takes both snapshots during the click and encodes the single layer mask first', async () => {
    const layer = saveLayer();
    const mask = addSaveMask(layer);
    const paintSnapshot = deferredBitmap(layer.canvas);
    const maskSnapshot = deferredBitmap(mask);
    createBitmap.mockReturnValueOnce(paintSnapshot.promise).mockReturnValueOnce(maskSnapshot.promise);
    const saving = start([layer]);

    expect(createBitmap.mock.calls.map(([canvas]) => canvas)).toEqual([layer.canvas, mask]);
    maskSnapshot.finish();
    await Promise.resolve();
    expect(pageCanvases).toHaveLength(0);
    paintSnapshot.finish();

    await expect(saving).resolves.toMatchObject({ version: 1 });
    expect(pageCanvases[0].transferFromImageBitmap).toHaveBeenCalledExactlyOnceWith(maskSnapshot.image);
    expect(pageCanvases[1].transferFromImageBitmap).toHaveBeenCalledExactlyOnceWith(paintSnapshot.image);
    expectReleased(2, [paintSnapshot.image, maskSnapshot.image]);
  });

  it.each([1, 2])('keeps paint in file order with %i unmasked layers', async count => {
    const layers = [saveLayer(), saveLayer(2, 2)].slice(0, count);
    const bitmaps = layers.map(layer => testBitmap(layer.canvas));
    for (const [index, bitmap] of bitmaps.entries()) {
      createBitmap.mockResolvedValueOnce(bitmap);
      encodePng.mockResolvedValueOnce(new Blob([Uint8Array.of(index + 1)], { type: 'image/png' }));
    }

    const saved = await start(layers);
    const project: ProjectFile = JSON.parse(await saved!.blob.text());
    expect(createBitmap.mock.calls.map(([canvas]) => canvas)).toEqual(layers.map(layer => layer.canvas));
    expect(project.layers.map(layer => [layer.id, layer.maskDataUrl])).toEqual(layers.map(layer => [layer.id, null]));
    for (const [index, bitmap] of bitmaps.entries()) {
      expect(pageCanvases[index].transferFromImageBitmap).toHaveBeenCalledExactlyOnceWith(bitmap);
      expect(project.layers[index].dataUrl).toBe('data:image/png;base64,' + btoa(String.fromCharCode(index + 1)));
    }
    expectReleased(count, bitmaps);
  });

  it('releases the current canvas and every snapshot if PNG conversion rejects', async () => {
    const { layer, bitmaps } = maskedSnapshots();
    encodePng.mockRejectedValueOnce(new Error('PNG encoding failed'));

    await expect(start([layer])).resolves.toBeNull();

    expect(encodePng).toHaveBeenCalledOnce();
    expectReleased(1, bitmaps);
  });

  it('releases the page canvas when bitmaprenderer is unavailable and falls back', async () => {
    const { layer, bitmaps } = maskedSnapshots();
    vi.spyOn(SaveOffscreenCanvas.prototype, 'getContext').mockReturnValueOnce(null);

    await expect(start([layer])).resolves.toBeNull();

    expect(encodePng).not.toHaveBeenCalled();
    expectReleased(1, bitmaps);
  });

  it('rejects a project beyond the combined Base64 budget before reading an oversized PNG', async () => {
    const { layer, bitmaps } = maskedSnapshots();
    const blockSize = 1024 * 1024;
    const block = new Blob([new Uint8Array(blockSize)]);
    // The second plane fits alone. Including the first plane pushes the sum over.
    const maxPlaneBytes = Math.floor((LIMITS.maxProjectFileBytes - 'data:image/png;base64,'.length) / 4) * 3;
    const blocks = Array.from({ length: Math.floor(maxPlaneBytes / blockSize) }, () => block);
    const secondPlane = new Blob([...blocks, block.slice(0, maxPlaneBytes % blockSize)], { type: 'image/png' });
    const secondPlaneReads = vi.spyOn(secondPlane, 'slice');
    encodePng.mockResolvedValueOnce(new Blob(['first plane'], { type: 'image/png' })).mockResolvedValueOnce(secondPlane);

    await expect(start([layer])).rejects.toThrow('Project file is too large.');

    expect(encodePng).toHaveBeenCalledTimes(2);
    expect(secondPlaneReads).not.toHaveBeenCalled();
    expectReleased(2, bitmaps);
  });

  it('aborts stalled conversion at the timeout, releases the canvas, and never starts the second plane', async () => {
    vi.useFakeTimers();
    const { layer, bitmaps } = maskedSnapshots();
    const stalled = deferred<Blob>();
    encodePng.mockReturnValueOnce(stalled.promise);
    const saving = start([layer]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(encodePng).toHaveBeenCalledOnce();
    expect([pageCanvases[0].width, pageCanvases[0].height]).toEqual([layer.width, layer.height]);

    await vi.advanceTimersByTimeAsync(1);
    await expect(saving).resolves.toBeNull();
    expectReleased(1, bitmaps);
    const latePng = new Blob(['paint'], { type: 'image/png' });
    const lateRead = vi.spyOn(latePng, 'slice');
    stalled.resolve(latePng);
    await vi.advanceTimersByTimeAsync(0);
    expect(lateRead).not.toHaveBeenCalled();
    expect(encodePng).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops reading PNG batches after an in-flight slice resolves beyond the timeout', async () => {
    vi.useFakeTimers();
    const { layer, bitmaps } = maskedSnapshots();
    const png = new Blob([new Uint8Array(2 * batchBytes + 1)], { type: 'image/png' });
    const firstBatch = png.slice(0, batchBytes);
    const secondBatch = png.slice(batchBytes, 2 * batchBytes);
    const stalled = deferred<ArrayBuffer>();
    vi.spyOn(secondBatch, 'arrayBuffer').mockReturnValueOnce(stalled.promise);
    const reads = vi.spyOn(png, 'slice').mockReturnValueOnce(firstBatch).mockReturnValueOnce(secondBatch);
    encodePng.mockResolvedValueOnce(png);

    const saving = start([layer]);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(saving).resolves.toBeNull();
    expectReleased(1, bitmaps);
    expect(reads.mock.calls).toEqual([[0, batchBytes], [batchBytes, 2 * batchBytes]]);

    stalled.resolve(new ArrayBuffer(batchBytes));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(encodePng).toHaveBeenCalledOnce();
  });

  it.each(['absent', 'rejected', 'supported'])('preserves PNG bytes with %s transfer support', async support => {
    const png = new Blob([Uint8Array.of(0, 1, 255, 254)]);
    const slice = png.slice();
    const read = await slice.arrayBuffer();
    const transfer = vi.fn(() => {
      if (support === 'rejected') throw new TypeError('Transfer unavailable');
      return new ArrayBuffer(0);
    });
    Object.defineProperty(read, 'transferToFixedLength', { value: support === 'absent' ? undefined : transfer });
    vi.spyOn(slice, 'arrayBuffer').mockResolvedValueOnce(read);
    vi.spyOn(png, 'slice').mockReturnValueOnce(slice);

    const fragments = await pngBlobFragments(png, new AbortController().signal);
    expect(await new Blob([...(fragments ?? [])]).text()).toBe('"data:image/png;base64,AAH//g=="');
    if (support === 'absent') expect(transfer).not.toHaveBeenCalled();
    else expect(transfer).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('keeps Base64 fragments bounded within each read and releases them on abort', async () => {
    const abort = new AbortController();
    const png = new Blob([new Uint8Array(batchBytes + 1)], { type: 'image/png' });
    const fragments = await pngBlobFragments(png, abort.signal);
    const fragmentSizes = fragments?.slice(1, -1).map(fragment => fragment instanceof Blob ? fragment.size : null);
    expect(fragmentSizes).toEqual([...Array(16).fill(48 * 1024), 4]);

    abort.abort();
    expect(fragments).toHaveLength(0);
  });

  it('rejects an expired gesture after page encoding and uses ordinary Save on retry', async () => {
    vi.resetModules();
    const { startProjectSave: isolatedSave } = await import('../utils/project-save');
    const { layer, bitmaps } = maskedSnapshots();
    const stalled = deferred<Blob>();
    encodePng.mockReturnValueOnce(stalled.promise);
    const save = () => isolatedSave([layer], 4000, 2000, layer.id);
    const saving = save();
    await vi.waitFor(() => expect(encodePng).toHaveBeenCalledOnce());

    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    stalled.resolve(new Blob(['paint'], { type: 'image/png' }));
    await expect(saving).rejects.toThrow('The browser could not encode this image.');
    expectReleased(2, bitmaps);

    vi.stubGlobal('navigator', { userActivation: { isActive: true } });
    expect(save()).toBeUndefined();
    expect(createBitmap).toHaveBeenCalledTimes(2);
  });
});
