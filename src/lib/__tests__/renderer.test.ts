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
