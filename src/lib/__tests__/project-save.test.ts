import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import type { Layer } from '../types';
import { LIMITS } from '../utils/limits';
import { startProjectSave } from '../utils/project-save';
import type { ProjectFile } from '../utils/project';

type SaveRequest = { project: ProjectFile; images: ImageBitmap[]; maxBytes: number };

const workers: SaveWorker[] = [];
const createBitmap = vi.fn<(canvas: HTMLCanvasElement) => Promise<ImageBitmap>>();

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
  async convertToBlob(): Promise<Blob> {
    return new Blob(['test']);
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

function deferredBitmap(canvas: HTMLCanvasElement) {
  const image = testBitmap(canvas);
  let resolve!: (image: ImageBitmap) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ImageBitmap>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { image, promise, finish: () => resolve(image), reject };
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
  createBitmap.mockReset().mockImplementation(async canvas => testBitmap(canvas));
  vi.stubGlobal('Worker', SaveWorker);
  vi.stubGlobal('OffscreenCanvas', SaveOffscreenCanvas);
  vi.stubGlobal('createImageBitmap', createBitmap);
  vi.stubGlobal('navigator', { userActivation: { isActive: true } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('large project save preparation', () => {
  it.each(['Worker', 'OffscreenCanvas', 'createImageBitmap'] as const)(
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

  it('falls back if the worker constructor throws before taking snapshots', async () => {
    vi.stubGlobal('Worker', class {
      constructor() {
        throw new Error('worker blocked');
      }
    });
    expect((await start([saveLayer()])) ?? null).toBeNull();
    expect(createBitmap).not.toHaveBeenCalled();
  });

  it('closes successful siblings even if a snapshot rejects while another is pending', async () => {
    const layer = saveLayer();
    const mask = addSaveMask(layer);
    const first = deferredBitmap(layer.canvas);
    const second = deferredBitmap(mask);
    createBitmap.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const save = start([layer]);
    const [worker] = workers;
    first.reject(new Error('snapshot failed'));
    await Promise.resolve();
    second.finish();

    await expect(save).resolves.toBeNull();
    expect(second.image.close).toHaveBeenCalledOnce();
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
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
