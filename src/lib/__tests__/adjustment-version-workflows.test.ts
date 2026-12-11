import { beforeEach, describe, expect, it } from 'vitest';
import { editor } from '../stores/editor.svelte';
import { createLayer, duplicateLayer } from '../canvas/layer';

const values = {
  brightness: 12, contrast: -5, saturation: 0, hue: 0, temperature: 0,
  vibrance: 30, exposure: 0, highlights: 20, shadows: -15,
};

describe('adjustment version in editor workflows', () => {
  beforeEach(() => {
    editor.newCanvas(20, 12);
    editor.addBlankLayer();
  });

  function legacyAdjustment() {
    editor.addAdjustmentLayer();
    const layer = editor.activeLayer!;
    layer.adjustmentVersion = 1;
    editor.setAdjustmentLayerValues(layer.id, values);
    return layer.id;
  }

  it('creates new layers with version 2 and preserves version on duplicate', () => {
    expect(createLayer(2, 2).adjustmentVersion).toBe(2);
    editor.addAdjustmentLayer();
    expect(editor.activeLayer?.adjustmentVersion).toBe(2);
    editor.activeLayer!.adjustmentVersion = 1;
    expect(duplicateLayer(editor.activeLayer!).adjustmentVersion).toBe(1);
    editor.duplicateActiveLayer();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    editor.undo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    editor.redo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
  });

  it('keeps legacy behavior through ordinary adjustment edits', () => {
    const id = legacyAdjustment();
    editor.setAdjustmentLayerValues(id, { ...values, brightness: 40 });
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    editor.undo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    expect(editor.activeLayer?.adjustmentValues).toEqual(values);
    editor.redo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    expect(editor.activeLayer?.adjustmentValues?.brightness).toBe(40);
  });

  it('upgrades explicitly without changing values and supports undo and redo', () => {
    const id = legacyAdjustment();
    editor.isDirty = false;
    const change = editor.changeVersion;
    editor.upgradeAdjustmentLayer(id);
    expect(editor.activeLayer?.adjustmentVersion).toBe(2);
    expect(editor.activeLayer?.adjustmentValues).toEqual(values);
    expect(editor.isDirty).toBe(true);
    expect(editor.changeVersion).toBeGreaterThan(change);
    editor.undo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(1);
    expect(editor.activeLayer?.adjustmentValues).toEqual(values);
    editor.redo();
    expect(editor.activeLayer?.adjustmentVersion).toBe(2);
    expect(editor.activeLayer?.adjustmentValues).toEqual(values);
  });

  it('does not change history or dirty state for ineligible layers', () => {
    const rasterId = editor.activeLayerId!;
    editor.addAdjustmentLayer();
    const updatedId = editor.activeLayerId!;
    editor.isDirty = false;
    const change = editor.changeVersion;
    const historyCount = (editor as unknown as { history: unknown[] }).history.length;
    editor.upgradeAdjustmentLayer(rasterId);
    editor.upgradeAdjustmentLayer(updatedId);
    editor.upgradeAdjustmentLayer('missing');
    expect(editor.isDirty).toBe(false);
    expect(editor.changeVersion).toBe(change);
    expect((editor as unknown as { history: unknown[] }).history).toHaveLength(historyCount);
  });

  it.each(['flipHorizontal', 'flipVertical', 'rotate90', 'rotateCanvas', 'resizeCanvas', 'applyCrop', 'rotateLayer'] as const)(
    'preserves version and adjustment values through %s and history', (operation) => {
      const id = legacyAdjustment();
      switch (operation) {
        case 'flipHorizontal': editor.flipHorizontal(); break;
        case 'flipVertical': editor.flipVertical(); break;
        case 'rotate90': editor.rotate90(true); break;
        case 'rotateCanvas': editor.rotateCanvas(45); break;
        case 'resizeCanvas': editor.resizeCanvas(18, 10); break;
        case 'applyCrop': editor.applyCrop(1, 1, 10, 8); break;
        case 'rotateLayer': editor.rotateLayer(90); break;
      }
      expect(editor.activeLayer).toMatchObject({ id, adjustmentVersion: 1, adjustmentValues: values });
      editor.undo();
      expect(editor.activeLayer).toMatchObject({ id, adjustmentVersion: 1, adjustmentValues: values });
      editor.redo();
      expect(editor.activeLayer).toMatchObject({ id, adjustmentVersion: 1, adjustmentValues: values });
    },
  );
});
