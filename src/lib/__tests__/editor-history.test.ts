import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMask, createLayer } from '../canvas/layer';
import * as canvasLayers from '../canvas/layer';
import { editor } from '../stores/editor.svelte';
import { toast } from '../stores/toast.svelte';
import { i18n } from '../utils/i18n.svelte';
import type { Layer } from '../types';
import * as limits from '../utils/limits';
import * as projects from '../utils/project';
import { bytesToDataUrl, RASTER_FIXTURES } from './binary-fixtures';

function expectHistoryFailure(action: () => void): void {
  const report = vi.spyOn(toast, 'error').mockImplementation(() => {});
  try {
    action();
    expect(report).toHaveBeenCalledExactlyOnceWith(i18n.t('toast.historyFailed'));
  } finally {
    report.mockRestore();
  }
}

function resetEditor(): void {
  const internal = editor as unknown as {
    layers: unknown[];
    activeLayerId: string | null;
    width: number;
    height: number;
    history: unknown[];
    historyBytes: number;
    redoStack: unknown[];
    redoBytes: number;
    canUndo: boolean;
    canRedo: boolean;
    snapToGrid: boolean;
    gridSize: number;
  };

  internal.layers = [];
  internal.activeLayerId = null;
  internal.width = 0;
  internal.height = 0;
  internal.history = [];
  internal.historyBytes = 0;
  internal.redoStack = [];
  internal.redoBytes = 0;
  internal.canUndo = false;
  internal.canRedo = false;
  internal.snapToGrid = false;
  internal.gridSize = 32;
}

function emulateStripCopies() {
  // History writes compact planes in strips. Use a pixel-backed context so a full
  // readback checks every strip and respects the last strip's dirty rectangle.
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const prepared = new WeakSet<CanvasRenderingContext2D>();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement, type: string, options?: unknown,
  ) {
    const ctx = originalGetContext.call(this, type, options) as CanvasRenderingContext2D | null;
    if (type !== '2d' || !ctx || prepared.has(ctx)) return ctx;
    prepared.add(ctx);
    let width = 0;
    let height = 0;
    let pixels = new Uint8ClampedArray();
    const ensureSize = () => {
      if (width !== this.width || height !== this.height) {
        width = this.width;
        height = this.height;
        pixels = new Uint8ClampedArray(width * height * 4);
      }
    };
    ctx.getImageData = (x, y, w, h) => {
      ensureSize();
      const image = new ImageData(w, h);
      const colorSpace = (options as { colorSpace?: PredefinedColorSpace } | undefined)?.colorSpace ?? 'srgb';
      Object.defineProperty(image, 'colorSpace', { value: colorSpace });
      if (x === 0 && w === width) {
        image.data.set(pixels.subarray(y * width * 4, (y + h) * width * 4));
        return image;
      }
      for (let row = 0; row < h; row++) {
        const offset = ((y + row) * width + x) * 4;
        image.data.set(pixels.subarray(offset, offset + w * 4), row * w * 4);
      }
      return image;
    };
    ctx.putImageData = ((image: ImageData, x: number, y: number,
      dirtyX: number = 0, dirtyY: number = 0, dirtyWidth: number = image.width, dirtyHeight: number = image.height) => {
      ensureSize();
      if (x === 0 && dirtyX === 0 && image.width === width && dirtyWidth === width) {
        const start = dirtyY * width * 4;
        pixels.set(image.data.subarray(start, start + dirtyHeight * width * 4), (y + dirtyY) * width * 4);
        return;
      }
      for (let row = dirtyY; row < dirtyY + dirtyHeight; row++) {
        const source = (row * image.width + dirtyX) * 4;
        const target = ((y + row) * width + x + dirtyX) * 4;
        pixels.set(image.data.subarray(source, source + dirtyWidth * 4), target);
      }
    }) as typeof ctx.putImageData;
    return ctx;
  } as typeof HTMLCanvasElement.prototype.getContext);
}

describe('editor history', () => {
  beforeEach(() => {
    resetEditor();
  });

  afterEach(() => vi.restoreAllMocks());

  function addClippingStack() {
    // The default canvas stub has no PNG bytes. Use a matching 2x2 image
    // for the snapshots that exercise clipping and recovery metadata.
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(bytesToDataUrl(RASTER_FIXTURES[0].bytes, 'image/png'));
    editor.newCanvas(2, 2);
    editor.addBlankLayer();
    editor.addBlankLayer();
    editor.toggleLayerClipping();
    editor.duplicateActiveLayer();
    return editor.layers.map(layer => layer.id);
  }

  it('keeps live clipping through duplication, transforms, undo and redo', async () => {
    const [base, first, second] = addClippingStack();
    expect(editor.layers.map(layer => !!layer.clipped)).toEqual([false, true, true]);
    editor.flipHorizontal();
    expect(editor.layers.map(layer => !!layer.clipped)).toEqual([false, true, true]);
    editor.toggleLayerClipping();
    expect(editor.activeLayer?.clipped).toBe(false);
    editor.undo();
    expect(editor.activeLayer?.clipped).toBe(true);
    editor.redo();
    expect(editor.activeLayer?.clipped).toBe(false);
    editor.setActiveLayer(first);
    editor.toggleLayerClipping();
    expect((await editor.recoverySnapshot())?.version).toBe(1);
    expect(editor.layers.map(layer => layer.id)).toEqual([base, first, second]);
  });

  it('keeps the group backdrop and color blend through history and recovery', async () => {
    const [base, first] = addClippingStack();
    editor.layers[0].clippingPassThrough = true;
    editor.setLayerBlendMode(first, 'lighter-color');
    editor.undo();
    expect(editor.layers[0].clippingPassThrough).toBe(true);
    expect(editor.layers[1].blendMode).toBe('normal');
    editor.redo();
    const project = await editor.recoverySnapshot();
    expect(project?.layers[0]).toMatchObject({ id: base, clippingPassThrough: true });
    expect(project?.layers[1]).toMatchObject({ id: first, blendMode: 'lighter-color', clipped: true });
  });

  it('keeps pass-through only while its original stack is attached', () => {
    const [base, first, second] = addClippingStack();
    editor.layers[0].clippingPassThrough = true;
    editor.setActiveLayer(base);
    editor.duplicateActiveLayer();
    expect(editor.activeLayer?.clippingPassThrough).toBeUndefined();
    editor.deleteLayer(second);
    editor.deleteLayer(first);
    expect(editor.layers.find(layer => layer.id === base)?.clippingPassThrough).toBeUndefined();
    editor.undo();
    expect(editor.layers.find(layer => layer.id === base)?.clippingPassThrough).toBe(true);
    editor.setActiveLayer(first);
    editor.toggleLayerClipping();
    expect(editor.layers.find(layer => layer.id === base)?.clippingPassThrough).toBeUndefined();
  });

  it('moves stacks as a unit and allows sibling reordering without rebinding a clip', () => {
    const [base, first, second] = addClippingStack();
    editor.addBlankLayer();
    const other = editor.activeLayerId;
    editor.moveLayer(1, 0);
    editor.moveLayer(2, 3);
    expect(editor.layers.map(layer => layer.id)).toEqual([base, first, second, other]);
    editor.moveLayer(1, 2);
    editor.moveLayer(0, 1);
    expect(editor.layers.map(layer => layer.id)).toEqual([other, base, second, first]);
    editor.moveLayer(0, 2);
    expect(editor.layers.map(layer => layer.id)).toEqual([base, second, first, other]);
    editor.setActiveLayer(base);
    editor.duplicateActiveLayer();
    expect(editor.layers.slice(1).map(layer => layer.id)).toEqual([base, second, first, other]);
  });

  it('keeps adjustments outside the stack and prevents unsafe merges', () => {
    const [base, first, second] = addClippingStack();
    editor.setActiveLayer(first);
    expect(editor.canMergeDown).toBe(false);
    editor.mergeDown();
    editor.setActiveLayer(base);
    expect(editor.canToggleClipping).toBe(false);
    editor.addAdjustmentLayer();
    expect(editor.layers.slice(0, 3).map(layer => layer.id)).toEqual([base, first, second]);
    expect(editor.canToggleClipping).toBe(false);
    editor.addBlankLayer();
    editor.toggleLayerClipping();
    expect(editor.activeLayer?.clipped).toBeFalsy();
    editor.setActiveLayer(second);
    editor.setAdjustmentUpdatePending(true);
    expect(editor.canToggleClipping).toBe(false);
    editor.setAdjustmentUpdatePending(false);
    expect(editor.canToggleClipping).toBe(true);
  });

  it('hides released children on base deletion and restores their links on undo', async () => {
    const [base] = addClippingStack();
    editor.deleteLayer(base);
    expect(editor.layers.map(layer => [layer.visible, layer.clipped])).toEqual([[false, false], [false, false]]);
    editor.undo();
    expect(editor.layers.slice(1).every(layer => layer.clipped && layer.visible)).toBe(true);
    expect((await editor.recoverySnapshot())?.version).toBe(3);
  });

  it('redoes a single undone canvas creation', () => {
    editor.newCanvas(10, 10);
    expect(editor.width).toBe(10);
    expect(editor.height).toBe(10);

    editor.undo();
    expect(editor.width).toBe(0);
    expect(editor.height).toBe(0);
    expect(editor.canRedo).toBe(true);

    editor.redo();
    expect(editor.width).toBe(10);
    expect(editor.height).toBe(10);
    expect(editor.canUndo).toBe(true);
  });

  it('releases replaced canvases only after saving independent layer and mask history', () => {
    editor.newCanvas(12, 8);
    editor.addBlankLayer();
    editor.addLayerMask();
    const previous = editor.activeLayer!;
    editor.newCanvas(5, 6);
    expect([previous.canvas.width, previous.mask!.width]).toEqual([0, 0]);

    editor.undo();
    const restored = editor.activeLayer!;
    expect(restored.id).toBe(previous.id);
    expect([restored.canvas.width, restored.mask!.width]).toEqual([12, 12]);
    expect(restored.maskEnabled).toBe(true);
    editor.redo();
    expect(editor.width).toBe(5);
    expect([restored.canvas.width, restored.mask!.width]).toEqual([0, 0]);
  });

  it('undoes and redoes layer setting changes', () => {
    editor.newCanvas(10, 10);
    editor.addBlankLayer();
    const id = editor.activeLayerId!;

    editor.setLayerOpacity(id, 0.4);
    expect(editor.activeLayer?.opacity).toBe(0.4);

    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(1);

    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.4);
  });

  it('releases consumed undo entries and clears redo when a new edit branches', () => {
    editor.newCanvas(10, 10);
    editor.addBlankLayer();
    const firstLayerId = editor.activeLayerId!;
    const internal = editor as unknown as { history: unknown[]; historyBytes: number; redoBytes: number };

    editor.setLayerOpacity(firstLayerId, 0.4);
    editor.undo();
    expect(editor.canRedo).toBe(true);
    expect(internal.history).toHaveLength(2);
    expect(internal.historyBytes).toBe(0);
    expect(internal.redoBytes).toBe(400);

    editor.redo();
    expect(internal.history).toHaveLength(3);
    expect(internal.historyBytes).toBe(400);
    expect(internal.redoBytes).toBe(0);

    editor.undo();
    editor.addBlankLayer();
    expect(editor.canRedo).toBe(false);
    expect(internal.history).toHaveLength(3);
    expect(internal.historyBytes).toBe(400);
    expect(internal.redoBytes).toBe(0);
    editor.undo();
    expect(editor.activeLayerId).toBe(firstLayerId);
    expect(editor.activeLayer?.opacity).toBe(1);
  });

  it('commits opacity previews as a single undo step', () => {
    editor.newCanvas(10, 10);
    editor.addBlankLayer();
    const id = editor.activeLayerId!;
    const internal = editor as unknown as { history: unknown[] };
    const historyBeforePreview = internal.history.length;

    editor.previewLayerOpacity(id, 0.8);
    editor.previewLayerOpacity(id, 0.2);
    expect(editor.activeLayer?.opacity).toBe(0.2);
    expect(internal.history.length).toBe(historyBeforePreview);

    editor.commitLayerOpacity(id, 0.2, 1);
    expect(internal.history.length).toBe(historyBeforePreview + 1);

    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(1);

    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.2);
  });

  it('snaps points only when snap-to-grid is enabled', () => {
    expect(editor.snapPointToGrid({ x: 17, y: 47 })).toEqual({ x: 17, y: 47 });

    editor.toggleSnapToGrid();
    editor.setGridSize(16);

    expect(editor.snapPointToGrid({ x: 17, y: 47 })).toEqual({ x: 16, y: 48 });
  });

  it('does not allocate an undo snapshot that exceeds the history budget', () => {
    const getImageData = vi.fn();
    const internal = editor as unknown as {
      layers: Array<{ width: number; height: number; mask: null; ctx: { getImageData: typeof getImageData } }>;
      history: unknown[];
      canUndo: boolean;
      pushHistory(): void;
    };
    internal.layers = Array.from({ length: 5 }, () => ({
      width: 4_000,
      height: 4_000,
      mask: null,
      ctx: { getImageData },
    }));
    internal.history = [{}];
    internal.canUndo = true;

    internal.pushHistory();

    expect(getImageData).not.toHaveBeenCalled();
    expect(internal.history).toEqual([]);
    expect(internal.canUndo).toBe(false);
  });

  it('rejects a resize that would exceed the decoded-document budget', () => {
    const internal = editor as unknown as {
      layers: Array<{ id: string; width: number; height: number; mask: null }>;
    };
    internal.layers = Array.from({ length: 5 }, (_, index) => ({
      id: `layer-${index}`,
      width: 10,
      height: 10,
      mask: null,
    }));

    expect(() => editor.resizeCanvas(4_000, 4_000)).toThrow(/decoded image memory/);
  });

  it('preserves masks and adjustment metadata across layer transforms', () => {
    editor.newCanvas(20, 20);
    editor.addAdjustmentLayer();
    const id = editor.activeLayerId!;
    editor.setAdjustmentLayerValues(id, {
      brightness: 25,
      contrast: 0,
      saturation: 0,
      hue: 0,
      temperature: 0,
      vibrance: 0,
      exposure: 0,
      highlights: 0,
      shadows: 0,
    });
    editor.addLayerMask();

    editor.flipHorizontal();

    expect(editor.activeLayerId).toBe(id);
    expect(editor.activeLayer?.isAdjustment).toBe(true);
    expect(editor.activeLayer?.adjustmentValues?.brightness).toBe(25);
    expect(editor.activeLayer?.mask).not.toBeNull();
    expect(editor.activeLayer?.maskEnabled).toBe(true);
  });
});

describe('large project replacement history', () => {
  const size = 384;
  const largeSize = 2_048;
  const largePlaneBytes = largeSize * largeSize * 4;
  const stripRows = (width: number) => Math.floor((512 * 1_024) / (width * 4));
  const project: projects.ProjectFile = {
    version: 1,
    canvasWidth: size,
    canvasHeight: size,
    activeLayerId: null,
    layers: [],
    savedAt: 0,
  };

  beforeEach(resetEditor);
  afterEach(() => vi.restoreAllMocks());

  function fixture(
    name: string,
    {
      id = 'shared-layer', width = size, height = size, opacity = 1,
      firstPixel = 1, lastPixel = 1, maskPixel, maskFirstPixel = 0, colorSpace = 'srgb',
      opaquePaint = false, lastPaintAlpha = 255,
    }: {
      id?: string;
      width?: number;
      height?: number;
      opacity?: number;
      firstPixel?: number;
      lastPixel?: number;
      maskPixel?: number;
      maskFirstPixel?: number;
      colorSpace?: PredefinedColorSpace;
      opaquePaint?: boolean;
      lastPaintAlpha?: number;
    } = {},
  ) {
    const layer = createLayer(width, height, name);
    layer.id = id;
    layer.opacity = opacity;
    if (maskPixel !== undefined) addMask(layer);

    function trackReads(ctx: CanvasRenderingContext2D, start: number, end: number, opaque = false) {
      const readHeights: number[] = [];
      ctx.getImageData = (_x, y, w, h) => {
        readHeights.push(h);
        const rgba = new ImageData(w, h);
        Object.defineProperty(rgba, 'colorSpace', { value: colorSpace });
        if (opaque) {
          for (let i = 0; i < rgba.data.length; i += 4) {
            const columnFromRight = w - 1 - (i / 4) % w;
            const contrast = (columnFromRight % 2) * 128;
            const row = y + Math.floor(i / (w * 4));
            const rowFromBottom = height - 1 - row;
            rgba.data[i] = (row + columnFromRight + contrast) % 256;
            rgba.data[i + 1] = (51 + columnFromRight + rowFromBottom + contrast) % 256;
            rgba.data[i + 2] = (168 + 3 * columnFromRight + rowFromBottom + contrast) % 256;
            rgba.data[i + 3] = 255;
          }
        }
        if (y === 0) rgba.data[0] = start;
        if (y + h === height) {
          if (opaque) rgba.data[rgba.data.length - 2] = end;
          rgba.data[rgba.data.length - 1] = opaque ? lastPaintAlpha : end;
        }
        return rgba;
      };
      return readHeights;
    }

    return {
      document: { layers: [layer], width, height, activeLayerId: id },
      reads: trackReads(layer.ctx, firstPixel, lastPixel, opaquePaint),
      maskReads: layer.maskCtx ? trackReads(layer.maskCtx, maskFirstPixel, maskPixel!) : [],
    };
  }

  function loadFixtures(fixtures: ReturnType<typeof fixture>[]) {
    const importProject = vi.spyOn(projects, 'importProject');
    for (const fixture of fixtures) importProject.mockResolvedValueOnce(fixture.document);
  }

  function countSmallFixturesAsLarge() {
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((width, height) =>
      width * height === size * size ? largePlaneBytes : estimatePixelBytes(width, height),
    );
  }

  function getHistory() {
    type Channel = number | Uint8Array | { minimum: number; bits: number; bytes: Uint8Array };
    type PaintStrip = Uint8Array | Uint8ClampedArray | { red: Channel; green: Channel; blue: Channel };
    type Paint = ImageData | { strips: PaintStrip[]; colorSpace: PredefinedColorSpace };
    type Snapshot = { layers: { data: Paint; maskData: ImageData | null }[] };
    return editor as unknown as {
      history: Snapshot[];
      historyBytes: number;
      redoStack: Snapshot[];
      redoBytes: number;
    };
  }

  function projectWithRedo(): Layer {
    countSmallFixturesAsLarge();
    editor.newCanvas(size, size);
    editor.addBlankLayer();
    editor.addLayerMask();
    const id = editor.activeLayerId!;
    editor.setLayerOpacity(id, 0.65);
    editor.setLayerOpacity(id, 0.35);
    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(0.65);
    expect(editor.canUndo).toBe(true);
    expect(editor.canRedo).toBe(true);
    return editor.activeLayer!;
  }

  function replacementState() {
    const { history, historyBytes, redoStack, redoBytes } = getHistory();
    return {
      history: [...history],
      historyBytes,
      redoStack: [...redoStack],
      redoBytes,
      canUndo: editor.canUndo,
      canRedo: editor.canRedo,
      activeLayerId: editor.activeLayerId,
      size: [editor.width, editor.height],
      documentVersion: editor.documentVersion,
      changeVersion: editor.changeVersion,
      isDirty: editor.isDirty,
    };
  }

  // Five replacements and eight history steps can exceed five seconds under hosted coverage.
  it('reuses exact A/B/A/B pixel and mask planes while keeping each replacement undoable', { timeout: 15_000 }, async () => {
    emulateStripCopies();
    countSmallFixturesAsLarge();
    const a = fixture('A', { opacity: 0.1, lastPixel: 1, maskPixel: 10 });
    const b = fixture('B', { opacity: 0.2, lastPixel: 2, maskPixel: 20 });
    const aAgain = fixture('A again', { opacity: 0.3, lastPixel: 1, maskPixel: 10 });
    const bAgain = fixture('B again', { opacity: 0.4, lastPixel: 2, maskPixel: 20 });
    const aCurrent = fixture('A current', { opacity: 0.5, lastPixel: 1, maskPixel: 10 });
    loadFixtures([a, b, aAgain, bAgain, aCurrent]);
    vi.spyOn(projects, 'loadProjectFile').mockResolvedValueOnce(project);

    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);
    await editor.loadProject(new File([], 'project.json'));
    await editor.restoreAutosave(project);

    const { history, historyBytes } = getHistory();
    const [savedA, savedB, savedAAgain, savedBAgain] = history.slice(1).map(({ layers }) => layers[0]);
    expect(savedA.data === savedB.data).toBe(false);
    expect(savedA.maskData === savedB.maskData).toBe(false);
    expect(savedAAgain === savedA).toBe(false);
    expect(savedAAgain.data === savedA.data).toBe(true);
    expect(savedAAgain.maskData === savedA.maskData).toBe(true);
    expect(savedBAgain.data === savedB.data).toBe(true);
    expect(savedBAgain.maskData === savedB.maskData).toBe(true);
    expect(historyBytes).toBe(4 * 2 * largePlaneBytes);

    expect(b.reads.at(-1)).toBe(size);
    expect(b.maskReads.at(-1)! * size * 4).toBeLessThanOrEqual(512 * 1_024);
    expect(b.maskReads.at(-1)).toBeLessThan(size);
    for (const heights of [aAgain.reads, aAgain.maskReads, bAgain.reads, bAgain.maskReads]) {
      expect(heights.length).toBeGreaterThan(1);
      expect(heights.reduce((sum, h) => sum + h, 0)).toBe(size);
      expect(Math.max(...heights) * size * 4).toBeLessThanOrEqual(512 * 1_024);
    }

    function expectActive(name: string, opacity: number, lastPixel: number, maskPixel: number) {
      const active = editor.activeLayer!;
      expect(active.name).toBe(name);
      expect(active.opacity).toBe(opacity);
      expect(active.ctx.getImageData(0, 0, size, size).data.at(-1)).toBe(lastPixel);
      expect(active.maskCtx!.getImageData(0, 0, size, size).data.at(-1)).toBe(maskPixel);
    }

    editor.undo();
    expectActive('B again', 0.4, 2, 20);
    editor.undo();
    expectActive('A again', 0.3, 1, 10);
    editor.undo();
    expectActive('B', 0.2, 2, 20);
    editor.undo();
    expectActive('A', 0.1, 1, 10);
    editor.redo();
    expectActive('B', 0.2, 2, 20);
    editor.redo();
    expectActive('A again', 0.3, 1, 10);
    editor.redo();
    expectActive('B again', 0.4, 2, 20);
    editor.redo();
    expectActive('A current', 0.5, 1, 10);
  });

  it('bounds the candidate search and matches layer pixels and masks independently', async () => {
    countSmallFixturesAsLarge();
    const a = fixture('A', { maskPixel: 20 });
    const changed = fixture('Changed pixels', { firstPixel: 5, maskPixel: 20 });
    const colorSpaceChanged = fixture('Different color space', { colorSpace: 'display-p3', maskPixel: 20 });
    const otherId = fixture('Other ID', { id: 'other-layer', maskPixel: 20 });
    const otherShape = fixture('Other dimensions', { width: size * 2, height: size / 2, maskPixel: 20 });
    const aOutsideLookback = fixture('A after four other projects', { maskPixel: 20 });
    const fixtures = [a, changed, colorSpaceChanged, otherId, otherShape, aOutsideLookback, fixture('Next')];
    loadFixtures(fixtures);

    for (const _ of fixtures) await editor.restoreAutosave(project);

    const { history } = getHistory();
    const [savedA, savedChanged, savedColorSpaceChanged, , , savedOutsideLookback] = history
      .slice(1).map(({ layers }) => layers[0]);
    expect(savedChanged.data === savedA.data).toBe(false);
    expect(savedChanged.maskData === savedA.maskData).toBe(true);
    expect(changed.reads).toHaveLength(2);
    expect(changed.reads.at(-1)).toBe(size);
    expect(savedColorSpaceChanged.data === savedA.data).toBe(false);
    expect(savedColorSpaceChanged.maskData === savedA.maskData).toBe(false);
    expect(colorSpaceChanged.reads).toHaveLength(2);
    expect(otherId.reads).toEqual([stripRows(size), size]);
    expect(otherShape.reads).toEqual([stripRows(size * 2), size / 2]);
    expect(savedOutsideLookback.data === savedA.data).toBe(false);
    expect(aOutsideLookback.reads).toHaveLength(2);
  });

  it('falls back to a complete RGBA read when a large mask is not reconstructible', async () => {
    countSmallFixturesAsLarge();
    const colored = fixture('colored', { maskPixel: 20, maskFirstPixel: 1 });
    loadFixtures([colored, fixture('next')]);
    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);
    expect(colored.maskReads).toEqual([Math.floor((512 * 1_024) / (size * 4)), size]);
    const mask = getHistory().history[1].layers[0].maskData!;
    expect('alpha' in mask).toBe(false);
    expect(mask.data[0]).toBe(1);
    expect(mask.data.at(-1)).toBe(20);
  });

  it('uses the real byte threshold to choose strip reads', async () => {
    const small = fixture('Small');
    const sameSmall = fixture('Same small');
    const large = fixture('Large', { width: largeSize, height: largeSize });
    const sameLarge = fixture('Same large', { width: largeSize, height: largeSize });
    const fixtures = [small, sameSmall, large, sameLarge, fixture('Next')];
    loadFixtures(fixtures);

    for (const _ of fixtures) await editor.restoreAutosave(project);

    expect(sameSmall.reads).toEqual([size]);
    expect(large.reads).toEqual([stripRows(largeSize), largeSize]);
    expect(sameLarge.reads.length).toBeGreaterThan(1);
    expect(sameLarge.reads.reduce((sum, h) => sum + h, 0)).toBe(largeSize);
    const { history } = getHistory();
    expect(history[3].layers[0].data === history[4].layers[0].data).toBe(true);
  });

  it('stores opaque paint in bounded RGB strips and reuses only exact paint across switches', async () => {
    emulateStripCopies();
    countSmallFixturesAsLarge();
    const a = fixture('A', { opacity: 0.4, opaquePaint: true });
    const b = fixture('B', { lastPixel: 215, opaquePaint: true });
    const sameA = fixture('Same A', { opaquePaint: true });
    const p3 = fixture('P3', { opaquePaint: true, colorSpace: 'display-p3' });
    const small = fixture('Small', { width: 4, height: 4, opaquePaint: true });
    const fixtures = [a, b, sameA, p3, small, fixture('Next')];
    const aPixels = a.document.layers[0].ctx.getImageData(0, 0, size, size).data;
    const bPixels = b.document.layers[0].ctx.getImageData(0, 0, size, size).data;
    a.reads.length = 0;
    b.reads.length = 0;
    loadFixtures(fixtures);
    for (const _ of fixtures) await editor.restoreAutosave(project);

    const { history, historyBytes } = getHistory();
    const [paintA, paintB, paintSameA, paintP3, paintSmall] = history.slice(1).map(({ layers }) => layers[0].data);
    if (!('strips' in paintA) || !('strips' in paintP3)) throw new Error('opaque paint was not compacted');
    expect(paintA.strips.map((strip) => strip instanceof Uint8Array ? strip.byteLength : 0)).toEqual([
      size * stripRows(size) * 3, size * (size - stripRows(size)) * 3,
    ]);
    expect(paintA.strips.every((strip) => strip instanceof Uint8Array)).toBe(true);
    expect(paintA.colorSpace).toBe('srgb');
    expect(paintP3.colorSpace).toBe('display-p3');
    expect(paintB === paintA).toBe(false);
    expect(paintSameA === paintA).toBe(true);
    expect(paintP3 === paintA).toBe(false);
    expect('strips' in paintSmall).toBe(false);
    expect(historyBytes).toBe(4 * largePlaneBytes + 4 * 4 * 4);
    const stripHeights = [stripRows(size), size - stripRows(size)];
    expect(a.reads).toEqual(stripHeights);
    expect(sameA.reads).toEqual(stripHeights);
    expect(p3.reads).toEqual(stripHeights);
    expect(small.reads).toEqual([4]);
    expect(b.reads).toEqual(stripHeights);

    function expectActive(name: string, pixels: Uint8ClampedArray) {
      const active = editor.activeLayer!;
      expect(active.name).toBe(name);
      expect(active.ctx.getImageData(0, 0, size, size).data.every((value, i) => value === pixels[i])).toBe(true);
    }

    editor.undo();
    editor.undo();
    editor.undo();
    expectActive('Same A', aPixels);
    editor.undo();
    expectActive('B', bPixels);
    editor.undo();
    expectActive('A', aPixels);
    expect(editor.activeLayer?.opacity).toBe(0.4);
    expect(getHistory().redoStack.at(-1)?.layers[0].data).toHaveProperty('strips.length', 2);
    expect(getHistory().redoBytes).toBe(historyBytes);
    editor.redo();
    expectActive('B', bPixels);
    editor.redo();
    expectActive('Same A', aPixels);
    expect(getHistory().historyBytes).toBe(2 * largePlaneBytes);
    expect(getHistory().history.at(-1)?.layers[0].data).toHaveProperty('strips.length', 2);
  });

  function useTwoRowStrips(width: number, height: number) {
    emulateStripCopies();
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((w, h) => {
      if (w === width && h === height) return largePlaneBytes;
      if (w === width && h === 1) return 256 * 1024;
      return estimatePixelBytes(w, h);
    });

    function paintFixture(name: string, data: Uint8ClampedArray) {
      const result = fixture(name, { width, height });
      result.document.layers[0].ctx.getImageData = (_x, y, w, h) => {
        const image = new ImageData(w, h);
        image.data.set(data.subarray(y * w * 4, (y + h) * w * 4));
        Object.defineProperty(image, 'colorSpace', { value: 'srgb' });
        return image;
      };
      return result;
    }

    function expectActive(name: string, expected: Uint8ClampedArray) {
      expect(editor.activeLayer?.name).toBe(name);
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(expected);
    }

    return { width, height, paintFixture, expectActive };
  }

  it('stores constant channels without RGBA and preserves exact comparisons through Undo and Redo', async () => {
    const { width, height, paintFixture, expectActive } = useTwoRowStrips(5, 7);
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const strip = Math.floor(i / (2 * width));
      const wideSample = i + (i % 2) * 128;
      pixels.set([
        strip === 0 || strip === 1 ? 11 : wideSample + 1,
        strip === 0 || strip === 2 ? 22 : wideSample + 2,
        strip === 0 || strip === 3 ? 33 : wideSample + 3,
        255,
      ], i * 4);
    }
    const changedConstant = pixels.slice();
    for (let i = 0; i < 2 * width; i++) changedConstant[i * 4] = 91;
    const changedVarying = pixels.slice();
    changedVarying[changedVarying.length - 3] = 201;
    const changedAlpha = pixels.slice();
    changedAlpha[changedAlpha.length - 1] = 128;

    const fixtures = [
      paintFixture('Base', pixels), paintFixture('Same pixels', pixels),
      paintFixture('Constant changed', changedConstant), paintFixture('Varying changed', changedVarying),
      paintFixture('Alpha changed', changedAlpha), fixture('Next'),
    ];
    loadFixtures(fixtures);
    for (const _ of fixtures) await editor.restoreAutosave(project);

    const { history, historyBytes } = getHistory();
    const [base, same, constant, varying, alpha] = history.slice(1).map(({ layers }) => layers[0].data);
    if (!('strips' in base) || !('strips' in alpha)) throw new Error('paint strips were not captured');
    const channel = (offset: number, length: number, index: number) =>
      Uint8Array.from({ length }, (_, i) => pixels[(offset + i) * 4 + index]);
    expect(base.strips).toEqual([
      { red: 11, green: 22, blue: 33 },
      { red: 11, green: channel(10, 10, 1), blue: channel(10, 10, 2) },
      { red: channel(20, 10, 0), green: 22, blue: channel(20, 10, 2) },
      { red: channel(30, 5, 0), green: channel(30, 5, 1), blue: 33 },
    ]);
    for (const strip of base.strips) {
      if (!('red' in strip)) throw new Error('constant channels were not stored as scalars');
      for (const value of [strip.red, strip.green, strip.blue]) {
        if (typeof value === 'number') continue;
        if (!(value instanceof Uint8Array)) throw new Error('an eight-bit channel was packed');
        expect(value.buffer.byteLength).toBe(value.byteLength);
      }
    }
    expect(same === base).toBe(true);
    for (const changed of [constant, varying, alpha]) expect(changed === base).toBe(false);
    expect(alpha.strips.at(-1)).toEqual(changedAlpha.slice(-width * 4));
    expect(historyBytes).toBe(5 * largePlaneBytes);

    for (const [name, expected] of [
      ['Alpha changed', changedAlpha], ['Varying changed', changedVarying],
      ['Constant changed', changedConstant], ['Same pixels', pixels],
    ] as const) {
      editor.undo();
      expectActive(name, expected);
    }
    editor.redo();
    expectActive('Constant changed', changedConstant);
  });

  it('packs narrow opaque ranges and compares and restores every RGB byte', async () => {
    const { width, height, paintFixture, expectActive } = useTwoRowStrips(7, 3);
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const column = i % width;
      pixels.set(i < 2 * width
        ? [17 + i % 2, 181 + i % 8, 15 + (i * 19) % 128, 255]
        : [205 + column % 4, (column % 2 ? 201 : 25) + column, 216, 255], i * 4);
    }
    const colorChange = pixels.slice();
    colorChange[12 * 4 + 1] = 188;
    const alphaChange = pixels.slice();
    alphaChange[alphaChange.length - 1] = 0;

    const fixtures = [paintFixture('Base', pixels), paintFixture('Same pixels', pixels),
      paintFixture('Color changed', colorChange), paintFixture('Alpha changed', alphaChange), fixture('Next')];
    loadFixtures(fixtures);
    for (const _ of fixtures) await editor.restoreAutosave(project);

    const { history, historyBytes } = getHistory();
    const [base, same, color, alpha] = history.slice(1).map(({ layers }) => layers[0].data);
    if (!('strips' in base) || !('strips' in alpha)) throw new Error('paint was not captured in strips');
    const [top, tail] = base.strips;
    if (!('red' in top) || !('red' in tail)) throw new Error('narrow ranges kept interleaved pixels');
    for (const [channel, minimum, bits, length] of [
      [top.red, 17, 1, 2], [top.green, 181, 3, 6], [top.blue, 15, 7, 13], [tail.red, 205, 2, 2],
    ] as const) {
      if (typeof channel === 'number' || channel instanceof Uint8Array) throw new Error('channel was not bit-packed');
      expect([channel.minimum, channel.bits, channel.bytes.byteLength, channel.bytes.buffer.byteLength]).toEqual([
        minimum, bits, length, length,
      ]);
    }
    expect(tail.green).toEqual(Uint8Array.of(25, 202, 27, 204, 29, 206, 31));
    expect(tail.blue).toBe(216);
    expect(same === base).toBe(true);
    expect(color === base).toBe(false);
    expect(alpha === base).toBe(false);
    expect(alpha.strips.at(-1)).toEqual(alphaChange.slice(-width * 4));
    expect(historyBytes).toBe(4 * largePlaneBytes);

    editor.undo();
    expectActive('Alpha changed', alphaChange);
    editor.undo();
    expectActive('Color changed', colorChange);
    editor.undo();
    expectActive('Same pixels', pixels);
    editor.redo();
    expectActive('Color changed', colorChange);
  });

  it('stores full-range repeats and preserves late differences and shared strips', async () => {
    const { width, height, paintFixture, expectActive } = useTwoRowStrips(103, 5);
    // The first four red values recur before the complete pattern does.
    const red = Uint8Array.of(0, 255, 41, 192, 0, 255, 41, 192, 0, 255, 41, 192, 7);
    const blue = Uint8Array.of(19, 255, 6, 40, 0, 128, 83);
    const pixels = new Uint8ClampedArray(width * height * 4);
    let seed = 101;
    for (let i = 0; i < width * height; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const column = i % width;
      const green = column === 0 ? 0 : column === 1 ? 255 : seed & 255;
      pixels.set([red[i % red.length], green, blue[i % blue.length], 255], i * 4);
    }
    const changed = pixels.slice();
    const last = pixels.length - 4;
    changed[last] = 149;
    const translucent = changed.slice();
    translucent[last + 3] = 128;
    const fixtures = [paintFixture('Pattern', pixels), paintFixture('Same pattern', pixels),
      paintFixture('Late color', changed), paintFixture('Late alpha', translucent), fixture('Next')];
    loadFixtures(fixtures);
    for (const _ of fixtures) await editor.restoreAutosave(project);

    const { history, historyBytes } = getHistory();
    const [base, same, lateColor, lateAlpha] = history.slice(1).map(({ layers }) => layers[0].data);
    if (!('strips' in base) || !('strips' in lateColor) || !('strips' in lateAlpha)) throw new Error('expected paint strips');
    const [top, , tail] = base.strips;
    const changedTail = lateColor.strips[2];
    if (!('red' in top) || !('red' in tail) || !('red' in changedTail)) throw new Error('expected separate channels');
    expect(top.red).toEqual(red);
    expect(top.blue).toEqual(blue);
    expect(top.green).toEqual(Uint8Array.from({ length: 2 * width }, (_, i) => pixels[i * 4 + 1]));
    expect(tail.red).toEqual(Uint8Array.from(red, (_, i) => red[(4 * width + i) % red.length]));
    expect(changedTail.red).toEqual(Uint8Array.from({ length: width }, (_, i) => changed[(4 * width + i) * 4]));
    expect(lateAlpha.strips[2]).toEqual(translucent.slice(-width * 4));
    expect(same).toBe(base);
    expect(lateColor.strips[0]).toBe(top);
    expect(lateAlpha.strips[0]).toBe(top);
    expect(historyBytes).toBe(4 * largePlaneBytes);

    editor.undo();
    expectActive('Late alpha', translucent);
    editor.undo();
    expectActive('Late color', changed);
    editor.undo();
    expectActive('Same pattern', pixels);
    expect(top.red).toEqual(red);
    editor.redo();
    expectActive('Late color', changed);
  });

  it.each([0, 254])('keeps RGBA for just the final strip when its last pixel has alpha %i', async (lastPaintAlpha) => {
    emulateStripCopies();
    countSmallFixturesAsLarge();
    const a = fixture('Opaque', { opaquePaint: true, lastPixel: 91 });
    const b = fixture('Translucent', { opaquePaint: true, lastPixel: 91, lastPaintAlpha });
    const sameB = fixture('Same translucent', { opaquePaint: true, lastPixel: 91, lastPaintAlpha });
    const fixtures = [a, b, sameB, fixture('Next')];
    const expected = b.document.layers[0].ctx.getImageData(0, 0, size, size).data;
    b.reads.length = 0;
    loadFixtures(fixtures);
    for (const _ of fixtures) await editor.restoreAutosave(project);

    const [savedA, savedB, savedSameB] = getHistory().history.slice(1).map(({ layers }) => layers[0].data);
    if (!('strips' in savedA) || !('strips' in savedB)) throw new Error('opaque strips were not compacted');
    const [opaque, rgba] = savedB.strips;
    expect(opaque instanceof Uint8Array).toBe(true);
    expect(opaque === savedA.strips[0]).toBe(true);
    if (!(rgba instanceof Uint8ClampedArray)) throw new Error('late paint transparency was lost');
    expect(rgba.byteLength).toBe(size * (size - stripRows(size)) * 4);
    expect(Array.from(rgba.slice(-4))).toEqual([(size - 1) % 256, 51, 91, lastPaintAlpha]);
    expect(savedSameB === savedB).toBe(true);
    expect(b.reads).toEqual([stripRows(size), size - stripRows(size)]);
    expect(sameB.reads).toEqual(b.reads);
    editor.undo();
    const restored = editor.activeLayer!.ctx.getImageData(0, 0, size, size).data;
    expect(restored.every((value, i) => value === expected[i])).toBe(true);
  });

  it.for(['native', 'absent', 'throwing', 'late hidden RGB'] as const)('preserves project Undo and Redo with mask transfer %s', async (mode, task) => {
    const descriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transferToFixedLength');
    const native = descriptor?.value as ArrayBuffer['transferToFixedLength'] | undefined;
    const fallsBackToRgba = mode === 'late hidden RGB';
    if ((mode === 'native' || fallsBackToRgba) && typeof native !== 'function') task.skip();

    const { width, height } = useTwoRowStrips(9, 5);
    const a = fixture('Previous', { width, height, opaquePaint: true, maskPixel: 20 });
    const b = fixture('Current', { width, height, opacity: 0.4, opaquePaint: true, lastPixel: 91, lastPaintAlpha: 128, maskPixel: 30 });
    const [previousLayer] = a.document.layers;
    const [currentLayer] = b.document.layers;
    const previousPaint = previousLayer.ctx.getImageData(0, 0, width, height).data;
    const previousMask = previousLayer.maskCtx!.getImageData(0, 0, width, height).data;
    previousMask[3] = 39;
    const currentPaint = currentLayer.ctx.getImageData(0, 0, width, height).data;
    // The first strip matches the raw history candidate; the second differs while opaque.
    currentPaint[2 * width * 4] = 211;
    const currentMask = new Uint8ClampedArray(width * height * 4);
    for (const [index, alpha] of [[0, 255], [7, 255], [8, 255], [17, 255], [19, 31], [20, 255], [22, 128], [37, 255], [44, 255]]) {
      currentMask.set([255, 255, 255, alpha], index * 4);
    }
    if (fallsBackToRgba) currentMask[4 * width * 4] = 17;
    const aliasedMask = new Uint8ClampedArray(width * 4 + 8).fill(91);
    const finalMask = aliasedMask.subarray(4, -4);
    finalMask.set(currentMask.subarray(4 * width * 4));
    const originalAlias = aliasedMask.slice();
    function mockReadback(ctx: CanvasRenderingContext2D, pixels: ImageData['data'], final?: ImageData['data']) {
      ctx.getImageData = (_x, y, w, h) => {
        const bytes = y === 4 && final ? final : pixels.slice(y * w * 4, (y + h) * w * 4);
        const image = new ImageData(bytes, w, h);
        Object.defineProperty(image, 'colorSpace', { value: 'srgb' });
        return image;
      };
    }
    mockReadback(currentLayer.ctx, currentPaint);
    mockReadback(currentLayer.maskCtx!, currentMask, finalMask);
    loadFixtures([a, b]);
    await editor.restoreAutosave(project);
    // Ordinary edits save raw paint. A project switch then reuses that immutable plane.
    editor.setLayerOpacity(previousLayer.id, 0.75);
    // Force a real mask comparison miss on Redo while keeping the raw paint candidate.
    mockReadback(previousLayer.maskCtx!, previousMask);
    const original = getHistory().history.at(-1)!.layers[0].data;
    if (!('data' in original)) throw new Error('ordinary edit did not save raw paint');
    expect(original.data).toEqual(previousPaint);
    await editor.restoreAutosave(project);
    expect(getHistory().history.at(-1)!.layers[0].data).toBe(original);

    const transfer = vi.fn(function (this: ArrayBuffer, length: number) {
      if (mode === 'throwing') throw new TypeError('test transfer failure');
      return native!.call(this, length);
    });
    Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', {
      configurable: true, writable: true, value: mode === 'absent' ? undefined : transfer,
    });
    try {
      const state = replacementState();
      const live = editor.activeLayer;
      const allocation = vi.spyOn(canvasLayers, 'createLayer').mockImplementationOnce(() => {
        throw new Error('test staging failure following mask readback');
      });
      expectHistoryFailure(() => editor.undo());
      expect(replacementState()).toEqual(state);
      expect(editor.activeLayer).toBe(live);
      expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, width, height).data).toEqual(currentMask);
      allocation.mockRestore();
      transfer.mockClear();

      editor.undo();
      expect(editor.activeLayer?.name).toBe('Previous');
      expect(editor.activeLayer?.opacity).toBe(0.75);
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(previousPaint);
      expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, width, height).data).toEqual(previousMask);
      expect(original.data).toEqual(previousPaint);
      expect(aliasedMask).toEqual(originalAlias);
      expect(getHistory().redoBytes).toBe(2 * largePlaneBytes);

      const saved = getHistory().redoStack.at(-1)!.layers[0];
      if (!('strips' in saved.data) || !saved.maskData) throw new Error('expected paint and mask strips in Redo');
      expect(saved.data.strips.map(strip => ArrayBuffer.isView(strip) ? strip.byteLength : 0)).toEqual([54, 54, 36]);
      expect(saved.data.strips[0]).toBeInstanceOf(Uint8Array);
      expect((saved.data.strips[0] as Uint8Array).buffer).not.toBe(original.data.buffer);
      expect(saved.data.strips[2]).toBeInstanceOf(Uint8ClampedArray);
      if (fallsBackToRgba) {
        expect(saved.maskData.data).toEqual(currentMask);
      } else {
        if (!('alpha' in saved.maskData)) throw new Error('expected compact mask strips in Redo');
        const mask = saved.maskData as unknown as { alpha: { packed: boolean; bytes: Uint8Array }[] };
        expect(mask.alpha.map(({ packed, bytes }) => [packed, bytes.byteLength, bytes.buffer.byteLength])).toEqual([
          [true, 3, 3], [false, 18, 18], [true, 2, 2],
        ]);
        expect(mask.alpha[2].bytes.buffer).not.toBe(aliasedMask.buffer);
      }
      expect(transfer.mock.calls.map(([length]) => length)).toEqual(mode === 'absent' ? [] : [3, 18]);
      transfer.mockClear();

      const beforeRedo = replacementState();
      const consumed = saved.data.strips.slice(0, 2) as Uint8Array[];
      const originalBytes = consumed.map(view => view.slice());
      const failRedo = vi.spyOn(canvasLayers, 'createLayer').mockImplementationOnce(() => {
        throw new Error('test Redo allocation failure');
      });
      expectHistoryFailure(() => editor.redo());
      expect(replacementState()).toEqual(beforeRedo);
      expect(consumed.map(view => view.slice())).toEqual(originalBytes);
      expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, width, height).data).toEqual(previousMask);
      expect(transfer).not.toHaveBeenCalled();
      failRedo.mockRestore();
      transfer.mockClear();

      editor.redo();
      expect(transfer.mock.calls.map(([length]) => length)).toEqual(mode === 'absent' ? [] : [0, 0]);
      if (mode === 'absent' || mode === 'throwing') expect(consumed.map(view => view.slice())).toEqual(originalBytes);
      else expect(consumed.map(view => view.byteLength)).toEqual([0, 0]);
      expect(saved.data.strips[2]).toEqual(currentPaint.slice(4 * width * 4));
      expect(editor.activeLayer?.name).toBe('Current');
      expect(editor.activeLayer?.opacity).toBe(0.4);
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(currentPaint);
      expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, width, height).data).toEqual(currentMask);
      expect(original.data).toEqual(previousPaint);
      expect(getHistory().redoBytes).toBe(0);
    } finally {
      if (descriptor) Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', descriptor);
      else Reflect.deleteProperty(ArrayBuffer.prototype, 'transferToFixedLength');
    }
  });

  it.for(['native', 'absent', 'throwing'] as const)('releases only unshared compact paint after successful Undo or Redo with transfer %s', async (mode, task) => {
    const descriptor = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transferToFixedLength');
    const native = descriptor?.value as ArrayBuffer['transferToFixedLength'] | undefined;
    if (mode === 'native' && typeof native !== 'function') task.skip();
    const { width, height } = useTwoRowStrips(9, 9);
    const a = fixture('Older', { width, height, opaquePaint: true, lastPaintAlpha: 128 });
    const pixelsA = a.document.layers[0].ctx.getImageData(0, 0, width, height).data;
    for (let i = 4 * width; i < 6 * width; i++) {
      pixelsA[i * 4] = 45 + i % 4;
      pixelsA[i * 4 + 2] = 212;
    }
    const pixelsB = pixelsA.slice();
    pixelsB[2 * width * 4] ^= 17;
    const pixelsC = pixelsB.slice();
    pixelsC[2 * width * 4] ^= 31;
    const pixelsD = pixelsB.slice();
    pixelsD[4 * width * 4] ^= 13;
    const fixtures = [a, fixture('Consumed', { width, height }), fixture('Current', { width, height }), fixture('Prior Redo', { width, height })];
    for (const [i, pixels] of [pixelsA, pixelsB, pixelsC, pixelsD].entries()) {
      fixtures[i].document.layers[0].ctx.getImageData = (_x, y, w, h) => {
        const image = new ImageData(pixels.slice(y * w * 4, (y + h) * w * 4), w, h);
        Object.defineProperty(image, 'colorSpace', { value: 'srgb' });
        return image;
      };
    }
    loadFixtures(fixtures);
    const transfer = vi.fn(function (this: ArrayBuffer, length: number) {
      if (mode === 'throwing') throw new TypeError('test transfer failure');
      return native!.call(this, length);
    });
    Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', {
      configurable: true, writable: true, value: mode === 'absent' ? undefined : transfer,
    });
    try {
      for (const _ of fixtures) await editor.restoreAutosave(project);
      expect(transfer).not.toHaveBeenCalled();
      editor.undo();
      const { history, redoStack } = getHistory();
      const older = history.at(-2)!.layers[0].data;
      const target = history.at(-1)!.layers[0].data;
      const priorRedo = redoStack.at(-1)!.layers[0].data;
      if (!('strips' in older) || !('strips' in target) || !('strips' in priorRedo)) throw new Error('expected compact paint');
      expect(target.strips[0] === older.strips[0]).toBe(true);
      expect(target.strips[1] === priorRedo.strips[1]).toBe(true);
      expect(target.strips[1] === older.strips[1]).toBe(false);
      type Strip = (typeof target.strips)[number];
      function arrays(strip: Strip) {
        if (ArrayBuffer.isView(strip)) return [strip];
        return [strip.red, strip.green, strip.blue].flatMap(value =>
          typeof value === 'number' ? [] : [value instanceof Uint8Array ? value : value.bytes]);
      }
      const retained = [...older.strips, ...priorRedo.strips, target.strips[4]].flatMap(arrays);
      const spent = target.strips.slice(2, 4).flatMap(arrays);
      const retainedBytes = retained.map(view => view.slice());
      const spentBytes = spent.map(view => view.slice());
      expect(spent.map(view => view.byteLength)).toEqual([5, 18, 54]);
      const state = replacementState();
      const allocation = vi.spyOn(canvasLayers, 'createLayer').mockImplementationOnce(() => {
        throw new Error('test target allocation failure');
      });
      transfer.mockClear();
      expectHistoryFailure(() => editor.undo());
      expect(transfer).not.toHaveBeenCalled();
      expect(replacementState()).toEqual(state);
      expect(spent.map(view => view.slice())).toEqual(spentBytes);
      allocation.mockRestore();
      transfer.mockClear();

      editor.undo();
      expect(editor.activeLayer?.name).toBe('Consumed');
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(pixelsB);
      expect(retained.map(view => view.slice())).toEqual(retainedBytes);
      const attempted = transfer.mock.contexts;
      expect(attempted).toHaveLength(mode === 'absent' ? 0 : spent.length);
      for (const view of retained) expect(attempted).not.toContain(view.buffer);
      for (const view of spent) expect(attempted.some(buffer => buffer === view.buffer)).toBe(mode !== 'absent');
      if (mode === 'native') expect(spent.map(view => view.byteLength)).toEqual([0, 0, 0]);
      else expect(spent.map(view => view.slice())).toEqual(spentBytes);

      const newRedo = getHistory().redoStack.at(-1)!.layers[0].data;
      if (!('strips' in newRedo)) throw new Error('expected compact redo paint');
      expect(newRedo.strips[0] === target.strips[0]).toBe(true);
      expect(newRedo.strips[1] === target.strips[1]).toBe(false);
      const redoViews = newRedo.strips.flatMap(arrays);
      const redoBytes = redoViews.map(view => view.slice());
      transfer.mockClear();
      const beforeRedo = replacementState();
      const failRedo = vi.spyOn(canvasLayers, 'createLayer').mockImplementationOnce(() => {
        throw new Error('test Redo failed after capture');
      });
      expectHistoryFailure(() => editor.redo());
      expect(replacementState()).toEqual(beforeRedo);
      expect(redoViews.map(view => view.slice())).toEqual(redoBytes);
      expect(transfer).not.toHaveBeenCalled();
      failRedo.mockRestore();
      transfer.mockClear();
      editor.redo();
      const released = newRedo.strips.slice(1, 4).flatMap(arrays);
      expect(transfer.mock.contexts).toHaveLength(mode === 'absent' ? 0 : released.length);
      expect(retained.map(view => view.slice())).toEqual(retainedBytes);
      for (const [i, view] of redoViews.entries()) {
        if (mode === 'native' && released.includes(view)) expect(view.byteLength).toBe(0);
        else expect(view.slice()).toEqual(redoBytes[i]);
      }
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(pixelsC);
      editor.redo();
      expect(editor.activeLayer!.ctx.getImageData(0, 0, width, height).data).toEqual(pixelsD);
    } finally {
      if (descriptor) Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', descriptor);
      else Reflect.deleteProperty(ArrayBuffer.prototype, 'transferToFixedLength');
    }
  });

  it('leaves the live project and compact snapshot intact if a later strip write fails', async () => {
    emulateStripCopies();
    countSmallFixturesAsLarge();
    const a = fixture('Opaque', { opaquePaint: true });
    const b = fixture('Current');
    loadFixtures([a, b]);
    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);

    const entry = getHistory().history.at(-1);
    const active = editor.activeLayer;
    const allocateLayer = createLayer;
    let staging: Layer | undefined;
    const allocation = vi.spyOn(canvasLayers, 'createLayer').mockImplementation((...args) => {
      staging = allocateLayer(...args);
      const { ctx } = staging;
      const put = ctx.putImageData.bind(ctx);
      ctx.putImageData = ((...params: [ImageData, number, number, number, number, number, number]) => {
        if (params[2] > 0) throw new Error('test strip write failure');
        put(...params);
      }) as typeof ctx.putImageData;
      return staging;
    });

    expectHistoryFailure(() => editor.undo());
    expect([staging!.canvas.width, staging!.canvas.height]).toEqual([0, 0]);
    expect(editor.activeLayer === active).toBe(true);
    expect(getHistory().history.at(-1) === entry).toBe(true);
    expect(getHistory().historyBytes).toBe(largePlaneBytes);
    expect(getHistory().redoBytes).toBe(0);

    allocation.mockRestore();
    editor.undo();
    expect(editor.activeLayer?.name).toBe('Opaque');
  });

  it('keeps existing Undo and Redo after a replacement decode is rejected', async () => {
    const active = projectWithRedo();
    const original = replacementState();
    const error = new Error('test project decode failure');
    vi.spyOn(projects, 'importProject').mockRejectedValueOnce(error);

    await expect(editor.restoreAutosave(project)).rejects.toBe(error);
    expect(replacementState()).toEqual(original);
    expect(editor.activeLayer === active).toBe(true);
    expect([active.canvas.width, active.mask?.width]).toEqual([size, size]);

    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.35);
    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(0.65);
    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(1);
  });

  it('keeps a pending restore from changing the history of edits and Undo made while it imports', async () => {
    const active = projectWithRedo();
    const incoming = fixture('Stale', { id: 'stale-layer', maskPixel: 20 });
    let resolve!: (document: typeof incoming.document) => void;
    vi.spyOn(projects, 'importProject').mockImplementationOnce(() => new Promise(r => { resolve = r; }));

    const restoring = editor.restoreAutosave(project);
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    editor.setLayerOpacity(active.id, 0.25);
    editor.undo();
    const edited = editor.activeLayer!;
    const afterEdit = replacementState();
    expect(edited.opacity).toBe(0.65);
    expect(editor.canRedo).toBe(true);
    resolve(incoming.document);

    await expect(restoring).rejects.toThrow();
    expect(replacementState()).toEqual(afterEdit);
    expect(editor.activeLayer === edited).toBe(true);
    expect([edited.canvas.width, edited.mask?.width]).toEqual([size, size]);
    const [stale] = incoming.document.layers;
    expect([stale.canvas.width, stale.canvas.height, stale.mask?.width, stale.mask?.height]).toEqual([0, 0, 0, 0]);

    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.25);
  });

  it('keeps the existing Redo and allows retry when outgoing mask readback fails during restore', async () => {
    const active = projectWithRedo();
    const original = replacementState();
    const error = new Error('test outgoing mask readback failure');
    vi.spyOn(active.maskCtx!, 'getImageData').mockImplementationOnce(() => { throw error; });
    let staged: Layer | undefined;
    const importProject = vi.spyOn(projects, 'importProject').mockImplementationOnce(async () => {
      const { document } = fixture('First attempt', { id: 'failed-layer', maskPixel: 20 });
      [staged] = document.layers;
      return document;
    });

    await expect(editor.restoreAutosave(project)).rejects.toBe(error);
    expect(replacementState()).toEqual(original);
    expect(editor.activeLayer === active).toBe(true);
    expect([active.canvas.width, active.mask?.width]).toEqual([size, size]);
    // History capture may fail before any incoming layers are allocated.
    if (staged) {
      expect([staged.canvas.width, staged.canvas.height, staged.mask?.width, staged.mask?.height]).toEqual([0, 0, 0, 0]);
    }

    importProject.mockReset().mockResolvedValueOnce(fixture('Retry', { id: 'retry-layer', maskPixel: 30 }).document);
    await editor.restoreAutosave(project);
    expect(editor.activeLayer?.id).toBe('retry-layer');
    expect(editor.canRedo).toBe(false);
    editor.undo();
    expect(editor.activeLayer?.id).toBe(active.id);
    expect(editor.activeLayer?.opacity).toBe(0.65);
    expect(editor.activeLayer?.maskEnabled).toBe(true);
  });

  it.each(['Load', 'Restore'])('rejects a lost layer before %s can clear over-budget history', async action => {
    const active = projectWithRedo();
    const original = replacementState();
    const read = vi.spyOn(active.ctx, 'getImageData');
    const readMask = vi.spyOn(active.maskCtx!, 'getImageData');
    // The paint alone fills the budget, before counting the live mask.
    vi.mocked(limits.estimatePixelBytes).mockReturnValue(limits.LIMITS.maxHistoryBytes);
    const incoming = fixture('Lost', { maskPixel: 20 });
    const [layer] = incoming.document.layers;
    layer.ctx.isContextLost = () => true;
    loadFixtures([incoming]);
    vi.spyOn(projects, 'loadProjectFile').mockResolvedValueOnce(project);

    const attempt = action === 'Load' ? editor.loadProject(new File([], 'test.json')) : editor.restoreAutosave(project);
    await expect(attempt).rejects.toThrow(limits.UserFacingError);
    expect(read).not.toHaveBeenCalled();
    expect(readMask).not.toHaveBeenCalled();
    expect(replacementState()).toEqual(original);
    expect(editor.activeLayer).toBe(active);
    expect([layer.canvas.width, layer.mask?.width]).toEqual([0, 0]);
  });

  it.each([
    ['incoming', 'paint'], ['incoming', 'mask'], ['outgoing', 'paint'], ['outgoing', 'mask'],
  ] as const)('rejects late loss of the %s %s context during project restore', async (document, plane) => {
    const active = projectWithRedo();
    const live = editor.layers;
    const original = replacementState();
    const incoming = fixture('Incoming', { id: 'incoming', maskPixel: 20 });
    const second = fixture('Incoming top', { id: 'incoming-top', maskPixel: 40 });
    incoming.document.layers.push(...second.document.layers);
    const importProject = vi.spyOn(projects, 'importProject').mockResolvedValueOnce(incoming.document);

    const target = document === 'incoming' ? incoming.document.layers[0] : active;
    const context = plane === 'paint' ? target.ctx : target.maskCtx!;
    let lost = false;
    context.isContextLost = () => lost;
    const capture = plane === 'paint' ? active.ctx : active.maskCtx!;
    const readPixels = capture.getImageData.bind(capture);
    const readback = vi.spyOn(capture, 'getImageData').mockImplementationOnce((...args) => {
      const pixels = readPixels(...args);
      lost = true;
      return pixels;
    });

    await expect(editor.restoreAutosave(project)).rejects.toThrow(limits.UserFacingError);
    expect(readback).toHaveBeenCalled();
    expect(lost).toBe(true);
    expect(editor.layers).toBe(live);
    expect(editor.activeLayer).toBe(active);
    expect(replacementState()).toEqual(original);
    expect([active.canvas.width, active.canvas.height, active.mask?.width, active.mask?.height])
      .toEqual([size, size, size, size]);
    for (const { canvas, mask } of incoming.document.layers) {
      expect([canvas.width, canvas.height, mask?.width, mask?.height]).toEqual([0, 0, 0, 0]);
    }

    lost = false;
    readback.mockRestore();
    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.35);
    editor.undo();
    expect(editor.activeLayer?.opacity).toBe(0.65);

    const retry = fixture('Retry', { id: 'retry', maskPixel: 20 });
    importProject.mockResolvedValueOnce(retry.document);
    await editor.restoreAutosave(project);
    expect(editor.activeLayerId).toBe('retry');
    expect(editor.canRedo).toBe(false);
    editor.undo();
    expect(editor.activeLayer?.id).toBe(active.id);
    expect(editor.activeLayer?.opacity).toBe(0.65);
    expect(editor.activeLayer?.maskEnabled).toBe(true);
  });

  it.each(['undo', 'redo'] as const)('leaves %s retryable after readback and partial restore failures', async (direction) => {
    editor.newCanvas(8, 8);
    editor.addBlankLayer();
    editor.addBlankLayer();
    editor.addLayerMask();
    const outgoingId = editor.activeLayerId;
    const incoming = fixture('Incoming', { width: 10, height: 10, maskPixel: 20 });
    incoming.document.layers.unshift(createLayer(10, 10, 'Incoming base'));
    loadFixtures([incoming]);
    await editor.restoreAutosave(project);
    if (direction === 'redo') editor.undo();
    editor.isDirty = false;

    const store = editor as unknown as {
      history: unknown[];
      historyBytes: number;
      redoStack: unknown[];
      redoBytes: number;
      documentId: number;
    };
    const state = () => ({
      history: [...store.history],
      historyBytes: store.historyBytes,
      redo: [...store.redoStack],
      redoBytes: store.redoBytes,
      documentId: store.documentId,
      documentVersion: editor.documentVersion,
      changeVersion: editor.changeVersion,
      isDirty: editor.isDirty,
      canUndo: editor.canUndo,
      canRedo: editor.canRedo,
      activeLayerId: editor.activeLayerId,
      size: [editor.width, editor.height],
      canvases: editor.layers.map((l) => [l.canvas.width, l.canvas.height, l.mask?.width, l.mask?.height]),
    });
    const originalState = state();
    const originalLayers = editor.layers;
    vi.spyOn(editor.activeLayer!.ctx, 'getImageData').mockImplementationOnce(() => {
      throw new Error('test readback failure');
    });
    expectHistoryFailure(() => editor[direction]());
    expect(state()).toEqual(originalState);

    const allocateLayer = createLayer;
    const staged: Layer[] = [];
    vi.spyOn(canvasLayers, 'createLayer').mockImplementation((...args) => {
      const layer = allocateLayer(...args);
      staged.push(layer);
      return layer;
    });
    const getContext = HTMLCanvasElement.prototype.getContext;
    const maskContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement, type: string, options?: unknown,
    ) {
      if (staged.at(-1)?.mask === this) throw new Error('test mask allocation failure');
      return getContext.call(this, type, options);
    } as typeof getContext);

    expectHistoryFailure(() => editor[direction]());
    expect(state()).toEqual(originalState);
    expect(editor.layers).toBe(originalLayers);
    expect(staged.map((l) => [l.canvas.width, l.canvas.height])).toEqual([[0, 0], [0, 0]]);
    expect([staged[1].mask?.width, staged[1].mask?.height]).toEqual([0, 0]);

    maskContext.mockRestore();
    editor[direction]();
    expect(editor.activeLayerId).toBe(direction === 'redo' ? incoming.document.activeLayerId : outgoingId);
    expect(editor.width).toBe(direction === 'redo' ? 10 : 8);
    expect(editor.isDirty).toBe(true);
  });

  it.each(['paint', 'mask'] as const)('leaves both stacks unchanged on reported outgoing %s context loss', async plane => {
    const previous = fixture('Previous', { id: 'previous', maskPixel: 20 });
    const current = fixture('Current', { id: 'current', maskPixel: 40 });
    loadFixtures([previous, current]);
    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);
    const live = editor.activeLayer!;
    const state = replacementState();
    const ctx = plane === 'paint' ? live.ctx : live.maskCtx!;
    ctx.isContextLost = vi.fn(() => true);
    expectHistoryFailure(() => editor.undo());
    expect(ctx.isContextLost).toHaveBeenCalled();
    expect(editor.activeLayer).toBe(live);
    expect(replacementState()).toEqual(state);
    ctx.isContextLost = () => false;
    editor.undo();
    expect(editor.activeLayer?.id).toBe('previous');
    editor.redo();
    expect(editor.activeLayer?.id).toBe('current');
  });

  it.each(['paint', 'mask'] as const)('discards a rebuilt layer on reported %s context loss', async plane => {
    countSmallFixturesAsLarge();
    const previous = fixture('Previous', { id: 'previous', maskPixel: 20 });
    const current = fixture('Current', { id: 'current', maskPixel: 40 });
    loadFixtures([previous, current]);
    await editor.restoreAutosave(project);
    await editor.restoreAutosave(project);
    const live = editor.layers;
    const state = replacementState();
    const getContext = HTMLCanvasElement.prototype.getContext;
    const lost = vi.fn(() => true);
    const contexts = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement, type: string, options?: { colorSpace?: PredefinedColorSpace },
    ) {
      const ctx = getContext.call(this, type, options);
      if (type === '2d' && ctx && Boolean(options?.colorSpace) === (plane === 'mask')) {
        (ctx as CanvasRenderingContext2D).isContextLost = lost;
      }
      return ctx;
    } as typeof getContext);
    const allocate = vi.spyOn(canvasLayers, 'createLayer');
    expectHistoryFailure(() => editor.undo());
    expect(lost).toHaveBeenCalled();
    expect(editor.layers).toBe(live);
    expect(replacementState()).toEqual(state);
    const staged = allocate.mock.results[0].value as Layer;
    expect([staged.canvas.width, staged.canvas.height, staged.mask?.width, staged.mask?.height]).toEqual([0, 0, 0, 0]);
    contexts.mockRestore();
    editor.undo();
    expect(editor.activeLayer?.id).toBe('previous');
    editor.redo();
    expect(editor.activeLayer?.id).toBe('current');
  });

  it.each(['first mask', 'outgoing readback', 'second mask'] as const)(
    'limits early mask staging to one canvas and cleans up after a failed %s', async (failure) => {
      countSmallFixturesAsLarge();
      const previous = fixture('Previous', { id: 'previous', maskPixel: 20 });
      const previousBase = fixture('Base', { id: 'base', maskPixel: 40 });
      previous.document.layers.unshift(...previousBase.document.layers);
      const current = fixture('Current', { id: 'current' });
      loadFixtures([previous, current]);
      await editor.restoreAutosave(project);
      await editor.restoreAutosave(project);

      const live = editor.layers;
      const state = replacementState();
      const staged: HTMLCanvasElement[] = [];
      const allocatePaint = vi.spyOn(canvasLayers, 'createLayer');
      const getContext = HTMLCanvasElement.prototype.getContext;
      const allocateMask = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
        this: HTMLCanvasElement, type: string, options?: { colorSpace?: PredefinedColorSpace },
      ) {
        if (type === '2d' && options?.colorSpace) {
          staged.push(this);
          if (failure === 'first mask' || (failure === 'second mask' && staged.length === 2)) return null;
        }
        return getContext.call(this, type, options);
      } as typeof getContext);
      const readPaint = vi.spyOn(live[0].ctx, 'getImageData');
      if (failure === 'outgoing readback') readPaint.mockImplementationOnce(() => {
        throw new Error('test outgoing readback after first mask staging');
      });

      expectHistoryFailure(() => editor.undo());
      expect(replacementState()).toEqual(state);
      expect(editor.layers).toBe(live);
      expect(allocatePaint).toHaveBeenCalledTimes(failure === 'second mask' ? 2 : 0);
      if (failure === 'first mask') expect(readPaint).not.toHaveBeenCalled();
      else expect(readPaint).toHaveBeenCalled();
      expect(staged).toHaveLength(failure === 'second mask' ? 2 : 1);
      for (const mask of staged) expect([mask.width, mask.height]).toEqual([0, 0]);

      allocateMask.mockRestore();
      editor.undo();
      expect(editor.layers.map(layer => [layer.id, layer.mask?.width])).toEqual([['base', size], ['previous', size]]);
      expect(editor.canRedo).toBe(true);
    },
  );
});

describe('compressed mask history integration', () => {
  type CompactMask = {
    alpha: readonly { packed: boolean; bytes: Uint8Array }[];
    rgb: 0 | 255;
    colorSpace: PredefinedColorSpace;
  };
  type Snapshot = { layers: { maskData: ImageData | CompactMask }[] };
  const logicalPlaneBytes = 16 * 1024 * 1024;
  const width = 9;
  const height = 3;
  const binaryAlpha = [
    255, 0, 255, 0, 0, 0, 0, 255, 255,
    0, 0, 0, 0, 0, 0, 255, 0, 255,
    0, 255, 0, 0, 0, 0, 0, 255, 255,
  ];
  const softAlpha = [...binaryAlpha.slice(0, 18), 0, 127, 0, 0, 0, 0, 0, 255, 1];

  beforeEach(resetEditor);
  afterEach(() => vi.restoreAllMocks());

  function pixelsForAlpha(alpha: number[]): number[] {
    return alpha.flatMap(opacity => {
      const rgb = opacity ? 255 : 0;
      return [rgb, rgb, rgb, opacity];
    });
  }

  function useTwoMaskStrips(): void {
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((w, h) => {
      if (w === width && h === height) return logicalPlaneBytes;
      if (w === width && h === 1) return 256 * 1024;
      return estimatePixelBytes(w, h);
    });
  }

  function writeTwoStripMask(pixels: number[]): void {
    const image = new ImageData(width, height);
    image.data.set(pixels);
    editor.activeLayer!.maskCtx!.putImageData(image, 0, 0);
  }

  it('stores soft alpha bytes only for reconstructible large masks', () => {
    editor.newCanvas(4, 1);
    editor.addBlankLayer();
    editor.addLayerMask();
    const estimatePixelBytes = limits.estimatePixelBytes;
    let planeBytes = logicalPlaneBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((width, height) =>
      width === 4 && height === 1 ? planeBytes : estimatePixelBytes(width, height),
    );
    const internal = editor as unknown as { captureSnapshot(): Snapshot };
    const mask = editor.activeLayer!.maskCtx!;
    const capture = (pixels: number[], colorSpace: PredefinedColorSpace = 'srgb') => {
      const image = new ImageData(4, 1);
      image.data.set(pixels);
      Object.defineProperty(image, 'colorSpace', { value: colorSpace });
      vi.spyOn(mask, 'getImageData').mockReturnValueOnce(image);
      return internal.captureSnapshot().layers[0].maskData;
    };
    const white = [0, 0, 0, 0, 255, 255, 255, 1, 255, 255, 255, 127, 255, 255, 255, 255];
    const compressed = capture(white, 'display-p3');
    expect('alpha' in compressed).toBe(true);
    if (!('alpha' in compressed)) throw new Error('mask was not compressed');
    expect(compressed.alpha).toEqual([{ packed: false, bytes: Uint8Array.of(0, 1, 127, 255) }]);
    expect(compressed.colorSpace).toBe('display-p3');
    expect(compressed.rgb).toBe(255);
    const black = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 127, 0, 0, 0, 255];
    const compactBlack = capture(black);
    expect('alpha' in compactBlack).toBe(true);
    if (!('alpha' in compactBlack)) throw new Error('black mask was not compressed');
    expect(compactBlack.alpha).toEqual([{ packed: false, bytes: Uint8Array.of(0, 1, 127, 255) }]);
    expect(compactBlack.rgb).toBe(0);
    const mixed = [...white];
    mixed.splice(4, 3, 0, 0, 0);
    expect('alpha' in capture(mixed)).toBe(false);

    planeBytes--;
    expect('alpha' in capture(white)).toBe(false);
    planeBytes++;
    for (const index of [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14]) {
      const colored = [...white];
      colored[index] = colored[index] === 0 ? 1 : 254;
      const snapshot = capture(colored);
      expect('alpha' in snapshot).toBe(false);
      if ('alpha' in snapshot) throw new Error('colored mask was compressed');
      expect(Array.from(snapshot.data)).toEqual(colored);
    }
  });

  it('reuses compressed masks only when every pixel and the color space match', () => {
    editor.newCanvas(4, 1);
    editor.addBlankLayer();
    editor.addLayerMask();
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((width, height) =>
      width === 4 && height === 1 ? logicalPlaneBytes : estimatePixelBytes(width, height),
    );
    const internal = editor as unknown as { history: Snapshot[]; captureSnapshot(reuse?: boolean): Snapshot };
    internal.history = [];
    const ctx = editor.activeLayer!.maskCtx!;
    const pixels = [0, 0, 0, 0, 255, 255, 255, 1, 255, 255, 255, 127, 255, 255, 255, 255];
    const read = vi.spyOn(ctx, 'getImageData');
    function capture(bytes: number[], colorSpace: PredefinedColorSpace = 'srgb') {
      read.mockImplementation((_x, _y, width, height) => {
        const image = new ImageData(width, height);
        image.data.set(bytes);
        Object.defineProperty(image, 'colorSpace', { value: colorSpace });
        return image;
      });
      const snapshot = internal.captureSnapshot(true);
      internal.history.push(snapshot);
      return snapshot.layers[0].maskData;
    }
    const original = capture(pixels);
    expect('alpha' in original).toBe(true);
    expect(capture(pixels)).toBe(original);
    const black = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 127, 0, 0, 0, 255];
    const blackSnapshot = capture(black);
    expect('alpha' in blackSnapshot).toBe(true);
    expect(blackSnapshot).not.toBe(original);
    expect(capture(black)).toBe(blackSnapshot);
    const changedFirst = [...pixels];
    changedFirst.splice(0, 4, 255, 255, 255, 1);
    expect(capture(changedFirst)).not.toBe(original);
    const changedLast = [...pixels];
    changedLast[15] = 254;
    expect(capture(changedLast)).not.toBe(original);
    expect(capture(pixels, 'display-p3')).not.toBe(original);
  });

  it('packs binary alpha through partial bytes and compares both strips exactly', () => {
    emulateStripCopies();
    editor.newCanvas(width, height);
    editor.addBlankLayer();
    editor.addLayerMask();
    useTwoMaskStrips();
    const internal = editor as unknown as { history: Snapshot[]; captureSnapshot(reuse?: boolean): Snapshot };
    internal.history = [];
    function capture(pixels: number[]) {
      writeTwoStripMask(pixels);
      return internal.captureSnapshot(true);
    }

    // A fully transparent strip establishes no color for later strips.
    for (const rgb of [0, 255]) {
      const lateColor = new Array(27 * 4).fill(0);
      lateColor.splice(26 * 4, 4, rgb, rgb, rgb, 255);
      const mask = capture(lateColor).layers[0].maskData;
      expect(mask).toMatchObject({
        rgb,
        alpha: [
          { packed: true, bytes: Uint8Array.of(0, 0, 0) },
          { packed: true, bytes: Uint8Array.of(0, 1) },
        ],
      });
    }

    const pixels = pixelsForAlpha(binaryAlpha);
    const originalSnapshot = capture(pixels);
    const original = originalSnapshot.layers[0].maskData;
    if (!('alpha' in original)) throw new Error('binary mask was not compressed');
    expect(original.alpha).toEqual([
      { packed: true, bytes: Uint8Array.of(133, 129, 2) },
      { packed: true, bytes: Uint8Array.of(130, 1) },
    ]);
    internal.history.push(originalSnapshot);
    expect(capture(pixels).layers[0].maskData).toBe(original);

    const softPixels = pixelsForAlpha(softAlpha);
    const softSnapshot = capture(softPixels);
    const soft = softSnapshot.layers[0].maskData;
    if (!('alpha' in soft)) throw new Error('mixed mask was not compressed');
    expect(soft).not.toBe(original);
    expect(soft.alpha).toEqual([
      { packed: true, bytes: Uint8Array.of(133, 129, 2) },
      { packed: false, bytes: Uint8Array.of(0, 127, 0, 0, 0, 0, 0, 255, 1) },
    ]);
    internal.history.push(softSnapshot);
    expect(capture(softPixels).layers[0].maskData).toBe(soft);

    // Both sides of the strip boundary, the first bit, and the final bit.
    for (const index of [0, 17, 18, 26]) {
      const changed = [...binaryAlpha];
      changed[index] = 255 - changed[index];
      expect(capture(pixelsForAlpha(changed)).layers[0].maskData).not.toBe(original);
    }

    const hiddenRgb = [...pixels];
    hiddenRgb[18 * 4] = 1;
    const fallback = capture(hiddenRgb).layers[0].maskData;
    if ('alpha' in fallback) throw new Error('invisible RGB was compressed');
    expect(Array.from(fallback.data)).toEqual(hiddenRgb);
  });

  it('keeps active paint and mask in RGBA and restores them when a touch gesture is cancelled', () => {
    editor.newCanvas(4, 1);
    editor.addBlankLayer();
    editor.addLayerMask();
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((width, height) =>
      width === 4 && height === 1 ? logicalPlaneBytes : estimatePixelBytes(width, height),
    );
    const ctx = editor.activeLayer!.maskCtx!;
    const paint = editor.activeLayer!.ctx;
    const beforePaint = new ImageData(4, 1);
    beforePaint.data.set([11, 12, 13, 255, 21, 22, 23, 255, 31, 32, 33, 255, 41, 42, 43, 255]);
    paint.putImageData(beforePaint, 0, 0);
    const before = new ImageData(4, 1);
    before.data.set([0, 0, 0, 0, 255, 255, 255, 1, 255, 255, 255, 127, 255, 255, 255, 255]);
    ctx.putImageData(before, 0, 0);
    const token = editor.beginGestureHistory();
    expect(token).not.toBeNull();
    const internal = editor as unknown as {
      gestureHistory: { snapshot: { layers: { data: ImageData | { strips: Uint8Array[] }; maskData: ImageData | CompactMask }[] } };
    };
    const saved = internal.gestureHistory.snapshot.layers[0];
    expect('alpha' in saved.maskData).toBe(false);
    expect('strips' in saved.data).toBe(false);
    const changed = new ImageData(4, 1);
    changed.data.fill(42);
    paint.putImageData(changed, 0, 0);
    ctx.putImageData(changed, 0, 0);
    const put = vi.spyOn(ctx, 'putImageData');
    const putPaint = vi.spyOn(paint, 'putImageData');
    editor.endGestureHistory(token!, false);
    expect(put).toHaveBeenCalledWith(saved.maskData, 0, 0);
    expect(putPaint).toHaveBeenCalledWith(saved.data, 0, 0);
    expect(Array.from(ctx.getImageData(0, 0, 4, 1).data)).toEqual(Array.from(before.data));
    expect(Array.from(paint.getImageData(0, 0, 4, 1).data)).toEqual(Array.from(beforePaint.data));
    expect(editor.isGestureHistoryActive(token!)).toBe(false);
  });

  it('charges the full logical size and restores mask pixels through undo and redo', () => {
    editor.newCanvas(4, 1);
    editor.addBlankLayer();
    editor.addLayerMask();
    const id = editor.activeLayerId!;
    const estimatePixelBytes = limits.estimatePixelBytes;
    vi.spyOn(limits, 'estimatePixelBytes').mockImplementation((width, height) =>
      width === 4 && height === 1 ? logicalPlaneBytes : estimatePixelBytes(width, height),
    );
    const internal = editor as unknown as {
      historyBytes: number;
      redoBytes: number;
      history: unknown[];
      redoStack: unknown[];
    };
    internal.history = [];
    internal.redoStack = [];
    internal.historyBytes = 0;
    internal.redoBytes = 0;

    const before = [0, 0, 0, 0, 255, 255, 255, 1, 255, 255, 255, 127, 255, 255, 255, 255];
    const after = [254, 255, 255, 255, 255, 255, 255, 200, 0, 0, 0, 0, 255, 255, 255, 1];
    const writeMask = (pixels: number[]) => {
      const image = new ImageData(4, 1);
      image.data.set(pixels);
      editor.activeLayer!.maskCtx!.putImageData(image, 0, 0);
    };
    const maskPixels = () => Array.from(editor.activeLayer!.maskCtx!.getImageData(0, 0, 4, 1).data);

    writeMask(before);
    editor.setLayerOpacity(id, 0.5);
    writeMask(after);
    expect(internal.historyBytes).toBe(2 * logicalPlaneBytes);
    editor.undo();
    expect(maskPixels()).toEqual(before);
    expect(editor.activeLayer?.opacity).toBe(1);
    expect(internal.redoBytes).toBe(2 * logicalPlaneBytes);
    editor.redo();
    expect(maskPixels()).toEqual(after);
    expect(editor.activeLayer?.opacity).toBe(0.5);
    expect(internal.historyBytes).toBe(2 * logicalPlaneBytes);
  });

  it('restores a packed mask and a soft final strip through undo and redo at full logical cost', () => {
    emulateStripCopies();
    editor.newCanvas(width, height);
    editor.addBlankLayer();
    editor.addLayerMask();
    useTwoMaskStrips();
    const internal = editor as unknown as { historyBytes: number; redoBytes: number };
    const before = pixelsForAlpha(binaryAlpha);
    const after = pixelsForAlpha(softAlpha);
    const currentMask = () => Array.from(editor.activeLayer!.maskCtx!.getImageData(0, 0, width, height).data);

    const priorBytes = internal.historyBytes;
    writeTwoStripMask(before);
    editor.setLayerOpacity(editor.activeLayerId!, 0.5);
    writeTwoStripMask(after);
    expect(internal.historyBytes).toBe(priorBytes + 2 * logicalPlaneBytes);
    editor.undo();
    expect(currentMask()).toEqual(before);
    expect(editor.activeLayer?.opacity).toBe(1);
    expect(internal.historyBytes).toBe(priorBytes);
    expect(internal.redoBytes).toBe(2 * logicalPlaneBytes);
    editor.redo();
    expect(currentMask()).toEqual(after);
    expect(editor.activeLayer?.opacity).toBe(0.5);
    expect(internal.historyBytes).toBe(priorBytes + 2 * logicalPlaneBytes);
    expect(internal.redoBytes).toBe(0);
  });
});
