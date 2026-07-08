import { beforeEach, describe, expect, it } from 'vitest';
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
});
