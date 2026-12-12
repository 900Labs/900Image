import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import CanvasArea from '../components/CanvasArea.svelte';
import { editor } from '../stores/editor.svelte';
import { LIMITS } from '../utils/limits';

function pointer(canvas: HTMLCanvasElement, type: string, id: number, x: number, y: number, extra: Record<string, unknown> = {}) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0, pressure: 0.5, altKey: false, shiftKey: false, ...extra });
  canvas.dispatchEvent(event);
}

function setup() {
  const { container, unmount } = render(CanvasArea);
  const canvas = container.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  return { canvas, unmount };
}

describe('canvas pointer gestures', () => {
  beforeEach(() => {
    editor.newCanvas(100, 100);
    editor.addBlankLayer();
    editor.viewport.zoom = 1;
    editor.viewport.panX = 0;
    editor.viewport.panY = 0;
    editor.snapToGrid = false;
  });

  it('commits the gradient on release and uses the final pointer position', () => {
    editor.setTool('gradient');
    const layer = editor.activeLayer!;
    const gradient = vi.spyOn(layer.ctx, 'createLinearGradient');
    const { canvas } = setup();
    const from = editor.viewport.screenToCanvas(10, 10);
    const to = editor.viewport.screenToCanvas(45, 28);
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 30, 25);
    expect(gradient).not.toHaveBeenCalled();
    pointer(canvas, 'pointerup', 1, 45, 28);
    expect(gradient).toHaveBeenCalledExactlyOnceWith(from.x, from.y, to.x, to.y);
    gradient.mockRestore();
  });

  it('discards a gradient drag on pointer cancellation or pinch', () => {
    editor.setTool('gradient');
    const layer = editor.activeLayer!;
    const gradient = vi.spyOn(layer.ctx, 'createLinearGradient');
    const pixels = vi.spyOn(layer.ctx, 'getImageData');
    const { canvas } = setup();

    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    pointer(canvas, 'pointercancel', 1, 20, 20);
    pointer(canvas, 'pointerdown', 2, 10, 10);
    pointer(canvas, 'pointermove', 2, 20, 20);
    pointer(canvas, 'pointerdown', 3, 30, 30);
    pointer(canvas, 'pointerup', 3, 30, 30);
    pointer(canvas, 'pointerup', 2, 20, 20);

    expect(gradient).not.toHaveBeenCalled();
    expect(pixels).not.toHaveBeenCalled();
    gradient.mockRestore();
    pixels.mockRestore();
  });

  it.each(['brush', 'eraser'] as const)('does not draw with %s when a second finger starts a pinch', (tool) => {
    editor.setTool(tool);
    const layer = editor.activeLayer!;
    const revision = layer.revision;
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointerdown', 2, 20, 20);
    pointer(canvas, 'pointermove', 2, 30, 30);
    pointer(canvas, 'pointerup', 2, 30, 30);
    pointer(canvas, 'pointermove', 1, 15, 15);
    pointer(canvas, 'pointerup', 1, 15, 15);
    expect(layer.revision).toBe(revision);
  });

  it('draws a touch tap and ignores a cancelled pending touch', () => {
    editor.setTool('brush');
    const layer = editor.activeLayer!;
    const revision = layer.revision;
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointercancel', 1, 10, 10);
    expect(layer.revision).toBe(revision);
    pointer(canvas, 'pointerdown', 2, 10, 10);
    pointer(canvas, 'pointerup', 2, 10, 10);
    expect(layer.revision).toBeGreaterThan(revision);
  });

  it('sets the clone source with Alt-click instead of panning', () => {
    editor.setTool('clone');
    const { canvas } = setup();
    const panX = editor.viewport.panX;
    const expected = editor.viewport.screenToCanvas(10, 12);
    pointer(canvas, 'pointerdown', 1, 10, 12, { pointerType: 'mouse', altKey: true });
    pointer(canvas, 'pointerup', 1, 10, 12, { pointerType: 'mouse', altKey: true });
    expect(editor.cloneSource).toEqual(expected);
    expect(editor.viewport.panX).toBe(panX);
  });

  it('rolls back a touch stroke when another finger begins a pinch', () => {
    editor.setTool('brush');
    const layer = editor.activeLayer!;
    const restore = vi.spyOn(layer.ctx, 'putImageData');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    pointer(canvas, 'pointerdown', 2, 30, 30);
    expect(restore).toHaveBeenCalled();
    restore.mockRestore();
  });

  it('preserves redo when a touch stroke is interrupted by pinch', () => {
    editor.setLayerOpacity(editor.activeLayerId!, 0.4);
    editor.undo();
    expect(editor.canRedo).toBe(true);
    editor.setTool('brush');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    pointer(canvas, 'pointerdown', 2, 30, 30);
    pointer(canvas, 'pointerup', 2, 30, 30);
    pointer(canvas, 'pointerup', 1, 20, 20);
    expect(editor.canRedo).toBe(true);
    editor.redo();
    expect(editor.activeLayer?.opacity).toBe(0.4);
  });

  it('makes a completed touch stroke undoable', () => {
    editor.setTool('brush');
    const { canvas } = setup();
    const layer = editor.activeLayer!;
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    const changed = new ImageData(100, 100);
    changed.data[0] = 123;
    layer.ctx.putImageData(changed, 0, 0);
    pointer(canvas, 'pointerup', 1, 20, 20);
    editor.undo();
    expect(editor.activeLayer!.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(0);
  });

  it('evicts old history and keeps accepting touch strokes at the budget', () => {
    const limits = LIMITS as { maxHistoryBytes: number };
    const original = limits.maxHistoryBytes;
    limits.maxHistoryBytes = 120_000;
    try {
      editor.setTool('brush');
      const layer = editor.activeLayer!;
      const { canvas } = setup();
      const revision = layer.revision;
      for (let id = 1; id <= 8; id++) {
        pointer(canvas, 'pointerdown', id, 10, 10);
        pointer(canvas, 'pointermove', id, 20, 20);
        pointer(canvas, 'pointerup', id, 20, 20);
      }
      expect(layer.revision).toBeGreaterThanOrEqual(revision + 8);
      const history = editor as unknown as { historyBytes: number; redoBytes: number };
      expect(history.historyBytes + history.redoBytes).toBeLessThanOrEqual(limits.maxHistoryBytes);
      expect(editor.canUndo).toBe(true);
    } finally {
      limits.maxHistoryBytes = original;
    }
  });

  it('keeps redo on a cancelled touch when old undo entries can be evicted', () => {
    editor.setLayerOpacity(editor.activeLayerId!, 0.4);
    editor.undo();
    const limits = LIMITS as { maxHistoryBytes: number };
    const original = limits.maxHistoryBytes;
    limits.maxHistoryBytes = 80_000;
    try {
      editor.setTool('brush');
      const { canvas } = setup();
      pointer(canvas, 'pointerdown', 1, 10, 10);
      pointer(canvas, 'pointermove', 1, 20, 20);
      pointer(canvas, 'pointercancel', 1, 20, 20);
      expect(editor.canRedo).toBe(true);
      editor.redo();
      expect(editor.activeLayer?.opacity).toBe(0.4);
    } finally {
      limits.maxHistoryBytes = original;
    }
  });

  it('does not undo a separate edit when the touch is interrupted', () => {
    editor.setTool('brush');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    editor.setLayerOpacity(editor.activeLayerId!, 0.3);
    pointer(canvas, 'pointerdown', 2, 30, 30);
    expect(editor.activeLayer!.opacity).toBe(0.3);
    editor.undo();
    expect(editor.activeLayer!.opacity).toBe(1);
  });

  it('stops a touch stroke when the active layer changes', () => {
    editor.addBlankLayer();
    const first = editor.layers[0];
    const second = editor.activeLayer!;
    editor.setTool('brush');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10);
    pointer(canvas, 'pointermove', 1, 20, 20);
    const firstRevision = first.revision;
    editor.setActiveLayer(first.id);
    pointer(canvas, 'pointermove', 1, 30, 30);
    pointer(canvas, 'pointercancel', 1, 30, 30);
    expect(first.revision).toBe(firstRevision);
    expect(editor.activeLayer).toBe(first);
    expect(second.revision).toBeGreaterThan(0);
  });

  it.each(['undo', 'redo'] as const)('keeps shape preview pixels out of %s history', (command) => {
    editor.setLayerOpacity(editor.activeLayerId!, 0.4);
    if (command === 'redo') editor.undo();
    const layer = editor.activeLayer!;
    const originalOpacity = layer.opacity;
    const preview = new ImageData(100, 100);
    preview.data[0] = 123;
    const stroke = vi.spyOn(layer.ctx, 'stroke').mockImplementation(() => layer.ctx.putImageData(preview, 0, 0));
    editor.setTool('rectangle');
    editor.setShapeMode('stroke');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10, { pointerType: 'mouse' });
    pointer(canvas, 'pointermove', 1, 30, 30, { pointerType: 'mouse' });
    expect(layer.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(123);

    editor[command]();
    expect(editor.activeLayer).toBe(layer);
    expect(editor.activeLayer?.opacity).toBe(originalOpacity);
    expect(editor.canUndo).toBe(false);
    expect(editor.canRedo).toBe(false);

    pointer(canvas, 'pointercancel', 1, 30, 30, { pointerType: 'mouse' });
    editor[command]();
    expect(editor.activeLayer?.opacity).toBe(command === 'undo' ? 1 : 0.4);
    editor[command === 'undo' ? 'redo' : 'undo']();
    expect(editor.activeLayer?.opacity).toBe(originalOpacity);
    expect(editor.activeLayer?.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(0);
    stroke.mockRestore();
  });

  it.each(['pointermove', 'pointerup'] as const)('discards the shape preview after switching layers on %s', (event) => {
    const other = editor.activeLayer!;
    const otherPixels = new ImageData(100, 100);
    otherPixels.data[0] = 45;
    other.ctx.putImageData(otherPixels, 0, 0);
    editor.addBlankLayer();
    const layer = editor.activeLayer!;
    const preview = new ImageData(100, 100);
    preview.data[0] = 123;
    const stroke = vi.spyOn(layer.ctx, 'stroke').mockImplementation(() => layer.ctx.putImageData(preview, 0, 0));
    editor.setTool('rectangle');
    editor.setShapeMode('stroke');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10, { pointerType: 'mouse' });
    pointer(canvas, 'pointermove', 1, 30, 30, { pointerType: 'mouse' });
    expect(layer.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(123);

    editor.setActiveLayer(other.id);
    pointer(canvas, event, 1, 40, 40, { pointerType: 'mouse' });
    expect(other.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(45);
    expect(layer.ctx.getImageData(0, 0, 100, 100).data[0]).toBe(0);
    if (event === 'pointermove') pointer(canvas, 'pointerup', 1, 40, 40, { pointerType: 'mouse' });
    stroke.mockRestore();
  });

  it('moves the clone sample by the same distance as the destination', () => {
    editor.setTool('clone');
    const layer = editor.activeLayer!;
    const draw = vi.spyOn(layer.ctx, 'drawImage');
    const { canvas } = setup();
    pointer(canvas, 'pointerdown', 1, 10, 10, { pointerType: 'mouse', altKey: true });
    pointer(canvas, 'pointerup', 1, 10, 10, { pointerType: 'mouse', altKey: true });
    pointer(canvas, 'pointerdown', 2, 30, 30, { pointerType: 'mouse' });
    const first = draw.mock.calls[0] as unknown as number[];
    pointer(canvas, 'pointermove', 2, 40, 30, { pointerType: 'mouse' });
    const last = draw.mock.calls.at(-1) as unknown as number[];
    expect(last[1] - first[1]).toBeCloseTo(last[5] - first[5]);
    draw.mockRestore();
  });

  it('cancels pending render frames on unmount', () => {
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame');
    const { unmount } = setup();
    window.dispatchEvent(new Event('resize'));
    unmount();
    expect(cancel).toHaveBeenCalled();
    cancel.mockRestore();
  });
});
