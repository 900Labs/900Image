import { describe, it, expect, vi } from 'vitest';
import { flattenToCanvas } from '../canvas/renderer';
import { createLayer, duplicateLayer, addMask, removeMask, toggleMask } from '../canvas/layer';
import type { Layer, AdjustmentValues } from '../types';

const zeroAdj: AdjustmentValues = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };

function makeLayer(w: number, h: number, name = 'test'): Layer {
  return createLayer(w, h, name);
}

function makeAdjLayer(w: number, h: number, adj: Partial<AdjustmentValues> = {}, name = 'adj'): Layer {
  const layer = createLayer(w, h, name);
  layer.isAdjustment = true;
  layer.adjustmentValues = { ...zeroAdj, ...adj };
  return layer;
}

function recordDraws(layer: Layer) {
  const calls: {
    source: CanvasImageSource;
    target: HTMLCanvasElement;
    size: [number, number];
    x: number;
    y: number;
    alpha: number;
    operation: string;
  }[] = [];
  const prototype = Object.getPrototypeOf(layer.ctx) as CanvasRenderingContext2D;
  const draw = vi.spyOn(prototype, 'drawImage').mockImplementation(function (
    this: CanvasRenderingContext2D, source: CanvasImageSource, x: number, y: number,
  ) {
    calls.push({
      source, target: this.canvas, size: [this.canvas.width, this.canvas.height],
      x, y, alpha: this.globalAlpha, operation: this.globalCompositeOperation,
    });
  });
  return { calls, restore: () => draw.mockRestore() };
}

describe('layer storage', () => {
  it('requests frequent readback for large layers at the 16 MiB boundary', () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    try {
      makeLayer(2048, 2047);
      expect(getContext).toHaveBeenLastCalledWith('2d');
      makeLayer(2048, 2048);
      expect(getContext).toHaveBeenLastCalledWith('2d', { willReadFrequently: true });
    } finally {
      getContext.mockRestore();
    }
  });
});

describe('renderComposite', () => {
  it('renders without error for single layer', () => {
    const layer = makeLayer(4, 4, 'l1');
    expect(() => flattenToCanvas([layer], 4, 4)).not.toThrow();
  });

  it('renders without error for multiple layers', () => {
    const l1 = makeLayer(4, 4, 'l1');
    const l2 = makeLayer(4, 4, 'l2');
    l2.opacity = 0.5;
    expect(() => flattenToCanvas([l1, l2], 4, 4)).not.toThrow();
  });

  it('skips invisible layers without error', () => {
    const l1 = makeLayer(4, 4, 'l1');
    const l2 = makeLayer(4, 4, 'l2');
    l2.visible = false;
    expect(() => flattenToCanvas([l1, l2], 4, 4)).not.toThrow();
  });

  it('renders adjustment layer above normal layers', () => {
    const l1 = makeLayer(4, 4, 'l1');
    const adj = makeAdjLayer(4, 4, { brightness: 50 });
    const l2 = makeLayer(4, 4, 'l2');
    expect(() => flattenToCanvas([l1, adj, l2], 4, 4)).not.toThrow();
  });

  it('adjustment layer with all-zero values renders without error', () => {
    const l1 = makeLayer(4, 4, 'l1');
    const adj = makeAdjLayer(4, 4, {});
    expect(() => flattenToCanvas([l1, adj], 4, 4)).not.toThrow();
  });

  it('multiple adjustment layers render without error', () => {
    const l0 = makeLayer(4, 4, 'l0');
    const adj0 = makeAdjLayer(4, 4, { brightness: 50 }, 'adj0');
    const l1 = makeLayer(4, 4, 'l1');
    const adj1 = makeAdjLayer(4, 4, { brightness: 100 }, 'adj1');
    expect(() => flattenToCanvas([l0, adj0, l1, adj1], 4, 4)).not.toThrow();
  });

  it('renders with masked layers without error', () => {
    const l1 = makeLayer(4, 4, 'l1');
    addMask(l1);
    expect(() => flattenToCanvas([l1], 4, 4)).not.toThrow();
  });

  it('uses the base and child masks inside the clipping run and applies the base opacity and blend once', () => {
    const base = createLayer(4, 3, 'base', 3, 2);
    base.blendMode = 'screen';
    base.opacity = 0.6;
    addMask(base);
    const hidden = { ...makeLayer(8, 8), clipped: true, visible: false };
    const child = createLayer(8, 8, 'child', 1, 0);
    child.clipped = true;
    child.opacity = 0.5;
    addMask(child);

    const draws = recordDraws(base);
    try {
      const output = flattenToCanvas([base, hidden, child], 12, 12);
      const [baseDraw, baseMaskDraw, childDraw, childMaskDraw, clippedDraw, finalDraw] = draws.calls;
      const group = baseDraw.target;
      const maskedChild = childDraw.target;
      expect(draws.calls).toHaveLength(6);
      expect(baseDraw).toMatchObject({ source: base.canvas, size: [4, 3], x: 0, y: 0, alpha: 1 });
      expect(baseMaskDraw).toMatchObject({ source: base.mask, target: group, operation: 'destination-in' });
      expect(childDraw).toMatchObject({ source: child.canvas, size: [4, 3], x: -2, y: -2 });
      expect(childMaskDraw).toMatchObject({ source: child.mask, target: maskedChild, operation: 'destination-in' });
      expect(clippedDraw).toMatchObject({ source: maskedChild, target: group, x: 0, y: 0, alpha: 0.5, operation: 'source-atop' });
      expect(finalDraw).toMatchObject({ source: group, target: output, x: 3, y: 2, alpha: 0.6, operation: 'screen' });
      expect([group.width, group.height, maskedChild.width, maskedChild.height]).toEqual([0, 0, 0, 0]);
    } finally { draws.restore(); }
  });

  it('renders valid clipping under an adjustment and skips orphans, hidden bases and cross-adjustment attachments', () => {
    const orphan = { ...makeLayer(4, 4), clipped: true };
    const hiddenBase = { ...makeLayer(4, 4), visible: false };
    const hiddenChild = { ...makeLayer(4, 4), clipped: true };
    const base = makeLayer(4, 4);
    const child = { ...makeLayer(4, 4), clipped: true };
    const adjustment = makeAdjLayer(4, 4, { brightness: 50 });
    const clippedAdjustment = { ...makeAdjLayer(4, 4, { brightness: 50 }), clipped: true };
    const afterAdjustment = { ...makeLayer(4, 4), clipped: true };

    const draws = recordDraws(base);
    try {
      const output = flattenToCanvas(
        [orphan, hiddenBase, hiddenChild, base, child, clippedAdjustment, adjustment, afterAdjustment], 4, 4,
      );
      const [baseDraw, clippedDraw, groupDraw, adjustedDraw] = draws.calls;
      expect(draws.calls).toHaveLength(4);
      expect(baseDraw.source).toBe(base.canvas);
      expect(clippedDraw).toMatchObject({ source: child.canvas, target: baseDraw.target, operation: 'source-atop' });
      expect(groupDraw).toMatchObject({ source: baseDraw.target, target: adjustedDraw.source });
      expect(adjustedDraw.target).toBe(output);
    } finally { draws.restore(); }
  });

  it('restores base coverage after applying a nonnormal clipping blend', () => {
    const base = makeLayer(4, 4);
    const child = { ...makeLayer(4, 4), clipped: true, blendMode: 'multiply' as const, opacity: 0.5 };
    addMask(base);
    const draws = recordDraws(base);
    try {
      const output = flattenToCanvas([base, child], 4, 4);
      const [baseDraw, blendDraw, coverageDraw, maskDraw, finalDraw] = draws.calls;
      expect(draws.calls).toHaveLength(5);
      expect(blendDraw).toMatchObject({ source: child.canvas, alpha: 0.5, operation: 'multiply' });
      expect(coverageDraw).toMatchObject({ source: base.canvas, alpha: 1, operation: 'destination-in' });
      expect(maskDraw).toMatchObject({ source: base.mask, operation: 'destination-in' });
      expect(finalDraw).toMatchObject({ source: baseDraw.target, target: output });
    } finally { draws.restore(); }
  });

  it('allocates only the output when no visible clipped child intersects a base', () => {
    const base = makeLayer(4, 4);
    const clipped = { ...createLayer(4, 4, 'outside', 4, 0), clipped: true };
    const create = vi.spyOn(document, 'createElement');
    try {
      const output = flattenToCanvas([base, clipped], 8, 4);
      expect(create.mock.results.map(call => call.value)).toEqual([output]);
    } finally { create.mockRestore(); }
  });

  it('releases temporary mask and adjustment surfaces while keeping the result and source intact', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    const adjustment = makeAdjLayer(4, 4, { brightness: 50 });
    const create = vi.spyOn(document, 'createElement');
    try {
      const output = flattenToCanvas([layer, adjustment], 4, 4);
      const temporary = create.mock.results.map(call => call.value)
        .filter(canvas => canvas instanceof HTMLCanvasElement && canvas !== output);
      expect(temporary).toHaveLength(2);
      for (const canvas of temporary) expect([canvas.width, canvas.height]).toEqual([0, 0]);
      for (const canvas of [output, layer.canvas, layer.mask!]) expect([canvas.width, canvas.height]).toEqual([4, 4]);
    } finally { create.mockRestore(); }
  });

  it('renders empty layer list without error', () => {
    expect(() => flattenToCanvas([], 4, 4)).not.toThrow();
  });
});

describe('layer masks', () => {
  it('addMask creates a white mask (fully visible)', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    expect(layer.mask).not.toBeNull();
    expect(layer.maskCtx).not.toBeNull();
    expect(layer.maskEnabled).toBe(true);
  });

  it('addMask is idempotent', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    const firstMask = layer.mask;
    addMask(layer);
    expect(layer.mask).toBe(firstMask);
  });

  it('toggleMask disables and enables mask', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    expect(layer.maskEnabled).toBe(true);
    toggleMask(layer);
    expect(layer.maskEnabled).toBe(false);
    toggleMask(layer);
    expect(layer.maskEnabled).toBe(true);
  });

  it('toggleMask on layer without mask does nothing', () => {
    const layer = makeLayer(4, 4);
    toggleMask(layer);
    expect(layer.maskEnabled).toBe(false);
  });

  it('removeMask clears mask data', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    removeMask(layer);
    expect(layer.mask).toBeNull();
    expect(layer.maskCtx).toBeNull();
    expect(layer.maskEnabled).toBe(false);
  });
});

describe('duplicateLayer', () => {
  it('copies opacity and visibility', () => {
    const layer = makeLayer(4, 4);
    layer.opacity = 0.5;
    layer.visible = false;
    const copy = duplicateLayer(layer);
    expect(copy.opacity).toBe(0.5);
    expect(copy.visible).toBe(false);
  });

  it('copies blend mode', () => {
    const layer = makeLayer(4, 4);
    layer.blendMode = 'multiply';
    const copy = duplicateLayer(layer);
    expect(copy.blendMode).toBe('multiply');
  });

  it('copies mask data', () => {
    const layer = makeLayer(4, 4);
    addMask(layer);
    const copy = duplicateLayer(layer);
    expect(copy.mask).not.toBeNull();
    expect(copy.maskCtx).not.toBeNull();
    expect(copy.maskEnabled).toBe(true);
  });

  it('copies adjustment layer data', () => {
    const layer = makeLayer(4, 4);
    layer.isAdjustment = true;
    layer.adjustmentValues = { ...zeroAdj, brightness: 42, contrast: -10 };
    const copy = duplicateLayer(layer);
    expect(copy.isAdjustment).toBe(true);
    expect(copy.adjustmentValues).not.toBeNull();
    expect(copy.adjustmentValues!.brightness).toBe(42);
    expect(copy.adjustmentValues!.contrast).toBe(-10);
  });

  it('copies name with " copy" suffix by default', () => {
    const layer = makeLayer(4, 4, 'MyLayer');
    const copy = duplicateLayer(layer);
    expect(copy.name).toBe('MyLayer copy');
  });

  it('uses provided name when given', () => {
    const layer = makeLayer(4, 4, 'MyLayer');
    const copy = duplicateLayer(layer, 'CustomName');
    expect(copy.name).toBe('CustomName');
  });
});
