import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterWorkerRequest, FilterWorkerResponse } from '../filters/filter-worker';
import { FILTER_PRESETS } from '../filters/presets';
import { editor } from '../stores/editor.svelte';

const SIZE = 512;
let worker: TestWorker | undefined;

class TestWorker {
  request?: FilterWorkerRequest;
  transfer?: Transferable[];
  onmessage?: (event: MessageEvent<FilterWorkerResponse>) => void;
  onerror?: (event: ErrorEvent) => void;
  terminate = vi.fn();

  constructor() {
    worker = this;
  }

  postMessage(request: FilterWorkerRequest, transfer: Transferable[]): void {
    this.transfer = transfer;
    this.request = structuredClone(request, { transfer });
  }

  finish(): void {
    const request = this.request!;
    const result = new Uint8ClampedArray(request.pixels.byteLength);
    result.set(new Uint8ClampedArray(request.pixels));
    const filter = FILTER_PRESETS.find(({ id }) => id === request.id)!;
    filter.apply(result, request.width, request.height);
    this.onmessage?.(new MessageEvent('message', { data: { status: 'complete', pixels: result.buffer } }));
  }

  fail(): void {
    this.onerror?.(new ErrorEvent('error', { cancelable: true }));
  }
}

function preparePixels(): void {
  const layer = editor.activeLayer!;
  const pixels = new ImageData(SIZE, SIZE);
  const center = (SIZE + 1) * 4;
  pixels.data.set([160, 45, 37, 255], center);
  layer.ctx.putImageData(pixels, 0, 0);

  // The jsdom canvas mock returns its stored pixels by reference. Real readback returns a copy.
  const getImageData = layer.ctx.getImageData.bind(layer.ctx);
  vi.spyOn(layer.ctx, 'getImageData').mockImplementation((x, y, width, height) => {
    return new ImageData(new Uint8ClampedArray(getImageData(x, y, width, height).data), width, height);
  });
}

function readPixels(): Uint8ClampedArray {
  return editor.activeLayer!.ctx.getImageData(0, 0, SIZE, SIZE).data;
}

function expectedPixels(id: 'blur' | 'sharpen', image: Uint8ClampedArray): Uint8ClampedArray {
  const expected = new Uint8ClampedArray(image);
  FILTER_PRESETS.find((filter) => filter.id === id)!.apply(expected, SIZE, SIZE);
  return expected;
}

function expectPixels(expected: Uint8ClampedArray): void {
  const actual = readPixels();
  expect(actual.length).toBe(expected.length);
  expect(actual.every((channel, index) => channel === expected[index])).toBe(true);
}

describe('large filter application', () => {
  beforeEach(() => {
    worker = undefined;
    vi.stubGlobal('Worker', TestWorker);
    editor.newCanvas(SIZE, SIZE);
    editor.addBlankLayer();
    preparePixels();
  });

  afterEach(() => {
    editor.setShapePreviewActive(false);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['blur', 'sharpen'] as const)('transfers pixels for %s and records one undoable edit', async (id) => {
    const source = readPixels();
    const revision = editor.activeLayer!.revision;
    const job = editor.applyFilterPreset(id);
    expect(editor.pendingFilter).toBe(id);
    expect(worker?.request?.id).toBe(id);
    expect((worker?.transfer?.[0] as ArrayBuffer).byteLength).toBe(0);
    expect(await editor.applyFilterPreset('invert')).toBe('skipped');
    expect(editor.activeLayer?.revision).toBe(revision);

    worker!.finish();
    expect(await job).toBe('applied');
    expect(editor.pendingFilter).toBeNull();
    expect(worker!.terminate).toHaveBeenCalledOnce();
    const expected = expectedPixels(id, source);
    expectPixels(expected);
    editor.undo();
    expectPixels(source);
    editor.redo();
    expectPixels(expected);
  });

  it('discards an old result after undo replaces the layer with the same ID', async () => {
    const layer = editor.activeLayer!;
    editor.setLayerOpacity(layer.id, 0.6);
    const job = editor.applyFilterPreset('blur');
    editor.undo();
    expect(editor.activeLayerId).toBe(layer.id);
    expect(editor.activeLayer?.canvas).not.toBe(layer.canvas);

    worker!.finish();
    expect(await job).toBe('discarded');
    expect(editor.canRedo).toBe(true);
    expect(editor.pendingFilter).toBeNull();
  });

  it.each(['pixels changed', 'selection changed', 'stroke started'] as const)(
    'discards a result after the %s',
    async (edit) => {
      const source = readPixels();
      const layerId = editor.activeLayer!.id;
      const job = editor.applyFilterPreset('blur');
      if (edit === 'pixels changed') {
        editor.activeLayer!.revision++;
      } else if (edit === 'selection changed') {
        editor.addBlankLayer();
        editor.setActiveLayer(layerId);
      } else {
        editor.beginStroke();
      }

      worker!.finish();
      expect(await job).toBe('discarded');
      expectPixels(source);
      expect(editor.pendingFilter).toBeNull();
    },
  );

  it('rereads the source when the worker fails to start after transfer', async () => {
    const source = readPixels();
    const job = editor.applyFilterPreset('blur');
    worker!.fail();
    expect(await job).toBe('applied');
    expectPixels(expectedPixels('blur', source));
    expect(worker!.terminate).toHaveBeenCalledOnce();
    expect(editor.pendingFilter).toBeNull();
  });

  it('discards pending results and blocks new filters during a shape preview', async () => {
    const source = readPixels();
    const job = editor.applyFilterPreset('blur');
    editor.setShapePreviewActive(true);
    worker!.finish();
    expect(await job).toBe('discarded');
    expect(editor.canApplyFilter).toBe(false);
    expect(await editor.applyFilterPreset('blur')).toBe('skipped');
    expectPixels(source);

    editor.setShapePreviewActive(false);
    expect(editor.canApplyFilter).toBe(true);
  });

  it('applies the same filter when workers are unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    const source = readPixels();
    expect(await editor.applyFilterPreset('sharpen')).toBe('applied');
    expectPixels(expectedPixels('sharpen', source));
    expect(editor.pendingFilter).toBeNull();
  });

  it('clears the busy state and keeps the undo stack when the filter algorithm fails', async () => {
    const source = readPixels();
    const job = editor.applyFilterPreset('blur');
    worker!.onmessage?.(new MessageEvent('message', { data: { status: 'failed' } }));
    await expect(job).rejects.toThrow('Filter worker failed');

    expect(editor.pendingFilter).toBeNull();
    expectPixels(source);
    editor.undo();
    expect(editor.activeLayer).toBeNull();
  });
});
