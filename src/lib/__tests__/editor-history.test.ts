import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMask, createLayer } from '../canvas/layer';
import * as canvasLayers from '../canvas/layer';
import { editor } from '../stores/editor.svelte';
import type { Layer } from '../types';
import * as limits from '../utils/limits';
import * as projects from '../utils/project';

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

describe('editor history', () => {
  beforeEach(() => {
    resetEditor();
  });

  function addClippingStack() {
    editor.newCanvas(8, 8);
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
      firstPixel = 1, lastPixel = 1, maskPixel, colorSpace = 'srgb',
    }: {
      id?: string;
      width?: number;
      height?: number;
      opacity?: number;
      firstPixel?: number;
      lastPixel?: number;
      maskPixel?: number;
      colorSpace?: PredefinedColorSpace;
    } = {},
  ) {
    const layer = createLayer(width, height, name);
    layer.id = id;
    layer.opacity = opacity;
    if (maskPixel !== undefined) addMask(layer);

    function trackReads(ctx: CanvasRenderingContext2D, start: number, end: number) {
      const readHeights: number[] = [];
      ctx.getImageData = (_x, y, w, h) => {
        readHeights.push(h);
        const rgba = new ImageData(w, h);
        Object.defineProperty(rgba, 'colorSpace', { value: colorSpace });
        if (y === 0) rgba.data[0] = start;
        if (y + h === height) rgba.data[rgba.data.length - 1] = end;
        return rgba;
      };
      return readHeights;
    }

    return {
      document: { layers: [layer], width, height, activeLayerId: id },
      reads: trackReads(layer.ctx, firstPixel, lastPixel),
      maskReads: layer.maskCtx ? trackReads(layer.maskCtx, 0, maskPixel!) : [],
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
    return editor as unknown as {
      history: { layers: { data: ImageData; maskData: ImageData | null }[] }[];
      historyBytes: number;
    };
  }

  it('reuses exact A/B/A/B pixel and mask planes while keeping each replacement undoable', async () => {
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
    expect(b.maskReads.at(-1)).toBe(size);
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
    expect(otherId.reads).toEqual([size]);
    expect(otherShape.reads).toEqual([size / 2]);
    expect(savedOutsideLookback.data === savedA.data).toBe(false);
    expect(aOutsideLookback.reads).toHaveLength(2);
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
    expect(large.reads).toEqual([largeSize]);
    expect(sameLarge.reads.length).toBeGreaterThan(1);
    expect(sameLarge.reads.reduce((sum, h) => sum + h, 0)).toBe(largeSize);
    const { history } = getHistory();
    expect(history[3].layers[0].data === history[4].layers[0].data).toBe(true);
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
    expect(() => editor[direction]()).toThrow('test readback failure');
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

    expect(() => editor[direction]()).toThrow('test mask allocation failure');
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
});
