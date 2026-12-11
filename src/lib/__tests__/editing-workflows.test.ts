import { beforeEach, describe, expect, it, vi } from 'vitest';
import { editor } from '../stores/editor.svelte';
import type { AdjustmentValues } from '../types';
import { LIMITS } from '../utils/limits';

const adjustments: AdjustmentValues = {
  brightness: 25, contrast: -10, saturation: 0, hue: 0, temperature: 0,
  vibrance: 0, exposure: 0, highlights: 0, shadows: 0,
};

function cleanBaseline() {
  // Establish a clean boundary without involving the browser download API.
  editor.isDirty = false;
  return editor.changeVersion;
}

function expectChanged(version: number) {
  expect(editor.isDirty).toBe(true);
  expect(editor.changeVersion).toBeGreaterThan(version);
}

describe('editor mutation workflows', () => {
  beforeEach(() => {
    editor.newCanvas(20, 12);
    editor.addBlankLayer();
  });

  it('duplicates a masked layer and undo/redo preserves independent layer identities', () => {
    editor.addLayerMask();
    const source = editor.activeLayer!;
    const version = cleanBaseline();
    editor.duplicateActiveLayer();
    const copy = editor.activeLayer!;
    expect(copy.id).not.toBe(source.id);
    expect(copy.mask).not.toBeNull();
    expect(copy.mask).not.toBe(source.mask);
    expectChanged(version);
    editor.undo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([source.id]);
    editor.redo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([source.id, copy.id]);
    expect(editor.activeLayer?.maskEnabled).toBe(true);
  });

  it('toggles and removes a mask while undo/redo restores its enabled state', () => {
    editor.addLayerMask();
    const version = cleanBaseline();
    editor.toggleLayerMask();
    expect(editor.activeLayer?.maskEnabled).toBe(false);
    expectChanged(version);
    editor.removeLayerMask();
    expect(editor.activeLayer?.mask).toBeNull();
    editor.undo();
    expect(editor.activeLayer?.mask).not.toBeNull();
    expect(editor.activeLayer?.maskEnabled).toBe(false);
    editor.undo();
    expect(editor.activeLayer?.maskEnabled).toBe(true);
    editor.redo();
    expect(editor.activeLayer?.maskEnabled).toBe(false);
    editor.redo();
    expect(editor.activeLayer?.mask).toBeNull();
  });

  it('reorders layers without changing their identities and restores the order', () => {
    editor.addBlankLayer();
    editor.addBlankLayer();
    const before = editor.layers.map((layer) => layer.id);
    const version = cleanBaseline();
    editor.moveLayer(0, 2);
    expect(editor.layers.map((layer) => layer.id)).toEqual([before[1], before[2], before[0]]);
    expectChanged(version);
    editor.undo();
    expect(editor.layers.map((layer) => layer.id)).toEqual(before);
    editor.redo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([before[1], before[2], before[0]]);
  });

  it('restores blend mode, visibility and names through successive undo and redo', () => {
    const id = editor.activeLayerId!;
    const originalName = editor.activeLayer!.name;
    const version = cleanBaseline();
    editor.renameLayer(id, 'Artwork');
    editor.setLayerBlendMode(id, 'multiply');
    editor.toggleLayerVisibility(id);
    expectChanged(version);
    editor.undo();
    expect(editor.activeLayer?.visible).toBe(true);
    editor.undo();
    expect(editor.activeLayer?.blendMode).toBe('normal');
    editor.undo();
    expect(editor.activeLayer?.name).toBe(originalName);
    editor.redo();
    editor.redo();
    editor.redo();
    expect(editor.activeLayer).toMatchObject({ name: 'Artwork', blendMode: 'multiply', visible: false });
  });

  it('restores adjustment-layer values independently of the caller object', () => {
    editor.addAdjustmentLayer();
    const id = editor.activeLayerId!;
    const values = { ...adjustments };
    const version = cleanBaseline();
    editor.setAdjustmentLayerValues(id, values);
    values.brightness = 99;
    expect(editor.activeLayer?.adjustmentValues?.brightness).toBe(25);
    expectChanged(version);
    editor.undo();
    expect(editor.activeLayer?.adjustmentValues?.brightness).toBe(0);
    editor.redo();
    expect(editor.activeLayer?.adjustmentValues).toMatchObject({ brightness: 25, contrast: -10 });
  });

  it('copies and pastes a selected region in place with an undoable layer', () => {
    editor.setSelectionRect({ x: 2, y: 3, width: 5, height: 4 });
    const version = cleanBaseline();
    editor.copySelection();
    expect(editor.isDirty).toBe(false);
    expect(editor.changeVersion).toBe(version);
    editor.pasteClipboard(true);
    const pastedId = editor.activeLayerId;
    expect(editor.activeLayer).toMatchObject({ width: 5, height: 4, x: 2, y: 3 });
    expectChanged(version);
    editor.undo();
    expect(editor.layers).toHaveLength(1);
    editor.redo();
    expect(editor.layers).toHaveLength(2);
    expect(editor.activeLayerId).toBe(pastedId);
    expect(editor.activeLayer).toMatchObject({ x: 2, y: 3 });
  });

  it('cuts a valid selection and makes the cut undoable', () => {
    editor.setSelectionRect({ x: 2, y: 3, width: 5, height: 4 });
    const layer = editor.activeLayer!;
    const clear = vi.spyOn(layer.ctx, 'clearRect');
    const version = cleanBaseline();
    editor.cutSelection();
    expect(clear).toHaveBeenCalledWith(2, 3, 5, 4);
    expect(editor.clipboard).toMatchObject({ width: 5, height: 4 });
    expectChanged(version);
    editor.undo();
    expect(editor.activeLayerId).toBe(layer.id);
    expect(editor.canRedo).toBe(true);
    editor.redo();
    expect(editor.activeLayerId).toBe(layer.id);
  });

  it('resizes and crops a masked layer with reversible document dimensions', () => {
    editor.addLayerMask();
    const id = editor.activeLayerId;
    const version = cleanBaseline();
    editor.resizeCanvas(30, 18);
    expect(editor.activeLayer).toMatchObject({ id, width: 30, height: 18 });
    expect(editor.activeLayer?.mask).not.toBeNull();
    expectChanged(version);
    editor.applyCrop(2, 3, 10, 8);
    expect([editor.width, editor.height]).toEqual([10, 8]);
    expect(editor.activeLayer?.mask).not.toBeNull();
    editor.undo();
    expect([editor.width, editor.height]).toEqual([30, 18]);
    editor.undo();
    expect([editor.width, editor.height]).toEqual([20, 12]);
    editor.redo();
    editor.redo();
    expect([editor.width, editor.height]).toEqual([10, 8]);
    expect(editor.activeLayer?.maskEnabled).toBe(true);
  });

  it('rotates a masked non-square canvas and restores dimensions on undo', () => {
    editor.addLayerMask();
    const id = editor.activeLayerId;
    const version = cleanBaseline();
    editor.rotate90(true);
    expect([editor.width, editor.height]).toEqual([12, 20]);
    expect(editor.activeLayer).toMatchObject({ id, width: 12, height: 20 });
    expect(editor.activeLayer?.mask).not.toBeNull();
    expectChanged(version);
    editor.undo();
    expect([editor.width, editor.height]).toEqual([20, 12]);
    editor.redo();
    expect([editor.width, editor.height]).toEqual([12, 20]);
  });

  it('commits a constrained rectangle and records a single reversible edit', () => {
    editor.setTool('rectangle');
    editor.setShapeMode('stroke');
    const ctx = editor.activeLayer!.ctx;
    const rect = vi.spyOn(ctx, 'rect');
    const version = cleanBaseline();
    editor.commitShape({ x: 1, y: 1 }, { x: 5, y: 3 }, true);
    expect(rect).toHaveBeenCalledWith(1, 1, 4, 4);
    expectChanged(version);
    editor.undo();
    expect(editor.canRedo).toBe(true);
    editor.redo();
    expect(editor.isDirty).toBe(true);
  });
  it('merges the base pair into a full-canvas composite and keeps upper layers', () => {
    editor.addLayerMask();
    const bottomId = editor.activeLayerId!;
    editor.setLayerOpacity(bottomId, 0.6);
    editor.addBlankLayer();
    const topId = editor.activeLayerId!;
    editor.activeLayer!.x = 3;
    editor.activeLayer!.y = 2;
    editor.setLayerOpacity(topId, 0.5);
    editor.addBlankLayer();
    const upper = editor.activeLayer!;
    editor.setActiveLayer(topId);
    const version = cleanBaseline();
    expect(editor.canMergeDown).toBe(true);
    editor.mergeDown();
    expect(editor.layers).toHaveLength(2);
    expect(editor.layers[1]).toBe(upper);
    expect(editor.activeLayer).toMatchObject({ width: 23, height: 14, x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal', mask: null });
    expectChanged(version);
    editor.undo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([bottomId, topId, upper.id]);
    expect(editor.layers[0]).toMatchObject({ opacity: 0.6, maskEnabled: true });
    expect(editor.layers[1]).toMatchObject({ x: 3, y: 2, opacity: 0.5 });
    editor.redo();
    expect(editor.layers).toHaveLength(2);
    expect(editor.layers[1].id).toBe(upper.id);
  });

  it('retains off-canvas pixel bounds when merging raster layers', () => {
    editor.activeLayer!.x = -4;
    editor.addBlankLayer();
    editor.activeLayer!.x = 5;
    editor.activeLayer!.y = -3;
    editor.mergeDown();
    expect(editor.activeLayer).toMatchObject({ x: -4, y: -3, width: 29, height: 15 });
    expect([editor.width, editor.height]).toEqual([20, 12]);
  });

  it('merges a base adjustment layer and preserves undo metadata', () => {
    const baseId = editor.activeLayerId!;
    editor.addAdjustmentLayer();
    const adjustmentId = editor.activeLayerId!;
    editor.setAdjustmentLayerValues(adjustmentId, adjustments);
    editor.mergeDown();
    expect(editor.layers).toHaveLength(1);
    expect(editor.activeLayer?.isAdjustment).toBe(false);
    editor.undo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([baseId, adjustmentId]);
    expect(editor.activeLayer?.adjustmentValues).toMatchObject({ brightness: 25 });
    editor.redo();
    expect(editor.layers).toHaveLength(1);
  });

  it('merges normal higher layers without replacing the backdrop', () => {
    editor.addBlankLayer();
    editor.addBlankLayer();
    const [backdrop, bottom, top] = editor.layers;
    const version = cleanBaseline();
    expect(editor.canMergeDown).toBe(true);
    editor.mergeDown();
    expect(editor.layers).toHaveLength(2);
    expect(editor.layers[0]).toBe(backdrop);
    expectChanged(version);
    editor.undo();
    expect(editor.layers.map((layer) => layer.id)).toEqual([backdrop.id, bottom.id, top.id]);
    editor.redo();
    expect(editor.layers).toHaveLength(2);
  });

  it('refuses backdrop-dependent pairs and adjustment boundary changes', () => {
    editor.addBlankLayer();
    editor.addBlankLayer();
    editor.setLayerBlendMode(editor.activeLayerId!, 'multiply');
    const original = [...editor.layers];
    const version = cleanBaseline();
    expect(editor.mergeDownUnsafe).toBe(true);
    expect(editor.canMergeDown).toBe(false);
    editor.mergeDown();
    expect(editor.layers).toEqual(original);
    expect(editor.changeVersion).toBe(version);
    editor.setActiveLayer(original[1].id);
    editor.addAdjustmentLayer();
    editor.setActiveLayer(original[1].id);
    // The pair is ordinary pixel layers, so an upper adjustment keeps the same input.
    expect(editor.canMergeDown).toBe(true);
    editor.setActiveLayer(editor.layers[2].id);
    expect(editor.mergeDownUnsafe).toBe(true);
  });

  it('disables merge for no lower layer or while a preview is active', () => {
    const version = cleanBaseline();
    expect(editor.canMergeDown).toBe(false);
    editor.mergeDown();
    expect(editor.changeVersion).toBe(version);
    editor.addBlankLayer();
    editor.setShapePreviewActive(true);
    expect(editor.canMergeDown).toBe(false);
    editor.mergeDown();
    expect(editor.layers).toHaveLength(2);
    editor.setShapePreviewActive(false);
    expect(editor.canMergeDown).toBe(true);
  });

  it('refuses adjustment merges that would discard off-canvas pixels', () => {
    editor.activeLayer!.x = -1;
    editor.addAdjustmentLayer();
    expect(editor.mergeDownUnsafe).toBe(true);
    editor.mergeDown();
    expect(editor.layers).toHaveLength(2);
  });

  it('checks the combined decoded document budget before allocating a merge', () => {
    editor.addBlankLayer();
    editor.addBlankLayer();
    editor.setActiveLayer(editor.layers[1].id);
    const before = [...editor.layers];
    const version = cleanBaseline();
    const limits = LIMITS as { maxDecodedDocumentBytes: number };
    const previous = limits.maxDecodedDocumentBytes;
    limits.maxDecodedDocumentBytes = 1;
    try {
      expect(() => editor.mergeDown()).toThrow(/decoded image memory/i);
      expect(editor.layers).toEqual(before);
      expect(editor.changeVersion).toBe(version);
    } finally {
      limits.maxDecodedDocumentBytes = previous;
    }
  });

});
