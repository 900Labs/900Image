import { beforeEach, describe, expect, it, vi } from 'vitest';
import { editor } from '../stores/editor.svelte';

function resetEditor(): void {
  const internal = editor as unknown as {
    layers: unknown[];
    activeLayerId: string | null;
    width: number;
    height: number;
    history: unknown[];
    historyIndex: number;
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
  internal.historyIndex = -1;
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

  it('clears redo when a new edit is made after undo', () => {
    editor.newCanvas(10, 10);
    editor.addBlankLayer();
    const firstLayerId = editor.activeLayerId!;

    editor.setLayerOpacity(firstLayerId, 0.4);
    editor.undo();
    expect(editor.canRedo).toBe(true);

    editor.addBlankLayer();
    expect(editor.canRedo).toBe(false);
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
      historyIndex: number;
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
    internal.historyIndex = 0;
    internal.canUndo = true;

    internal.pushHistory();

    expect(getImageData).not.toHaveBeenCalled();
    expect(internal.history).toEqual([]);
    expect(internal.historyIndex).toBe(-1);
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
