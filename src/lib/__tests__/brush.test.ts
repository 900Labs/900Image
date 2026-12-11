import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrushSettings from '../components/BrushSettings.svelte';
import CanvasArea from '../components/CanvasArea.svelte';
import LayerPanel from '../components/LayerPanel.svelte';
import { paintBrushSegment } from '../canvas/brush';
import { editor } from '../stores/editor.svelte';
import { i18n } from '../utils/i18n.svelte';

function renderCanvas(): HTMLCanvasElement {
  const { container } = render(CanvasArea);
  const canvas = container.querySelector('canvas')!;
  canvas.setPointerCapture = vi.fn();
  editor.viewport.zoom = 1;
  editor.viewport.panX = 0;
  editor.viewport.panY = 0;
  return canvas;
}

function pointer(canvas: HTMLCanvasElement, type: string, extra: Record<string, unknown> = {}) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, {
    pointerId: 1, pointerType: 'mouse', clientX: 16, clientY: 16,
    button: 0, pressure: 0.5, altKey: false, shiftKey: false, ...extra,
  });
  canvas.dispatchEvent(event);
}

function tap(canvas: HTMLCanvasElement, extra: Record<string, unknown> = {}) {
  pointer(canvas, 'pointerdown', extra);
  pointer(canvas, 'pointerup', extra);
}

describe('brush and mask painting', () => {
  beforeEach(() => {
    editor.newCanvas(32, 32);
    editor.addBlankLayer();
    editor.setTool('brush');
    editor.setBrushSize(8);
    editor.setBrushHardness(1);
    editor.setBrushOpacity(1);
    editor.usePenPressure = false;
    editor.maskPaintEffect = 'hide';
  });

  afterEach(() => vi.restoreAllMocks());

  it('hides and reveals by painting mask alpha while preserving image pixels and undo history', async () => {
    render(LayerPanel);
    const canvas = renderCanvas();
    await fireEvent.click(screen.getByRole('button', { name: i18n.t('layer.maskAdd') }));
    const paintToggle = screen.getByRole('button', { name: i18n.t('layer.maskPaint') });
    await fireEvent.click(paintToggle);
    expect(paintToggle).toHaveAttribute('aria-pressed', 'true');

    const layer = editor.activeLayer!;
    const imagePaint = vi.spyOn(layer.ctx, 'fill');
    const mask = layer.maskCtx!;
    const visible = new ImageData(32, 32);
    visible.data[3] = 255;
    mask.putImageData(visible, 0, 0);
    const operations: GlobalCompositeOperation[] = [];
    vi.spyOn(mask, 'fill').mockImplementation(() => {
      operations.push(mask.globalCompositeOperation);
      // jsdom does not rasterize canvas fills. Simulate the resulting alpha for history checks.
      mask.putImageData(mask.globalCompositeOperation === 'destination-out' ? new ImageData(32, 32) : visible, 0, 0);
    });

    tap(canvas);
    expect(mask.getImageData(0, 0, 32, 32).data[3]).toBe(0);
    await fireEvent.click(screen.getByRole('button', { name: i18n.t('layer.maskReveal') }));
    tap(canvas);
    expect(mask.getImageData(0, 0, 32, 32).data[3]).toBe(255);
    expect(operations).toEqual(['destination-out', 'source-over']);
    expect(imagePaint).not.toHaveBeenCalled();

    editor.undo();
    expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, 32, 32).data[3]).toBe(0);
    expect(editor.isPaintingMask).toBe(true);
    editor.redo();
    expect(editor.activeLayer!.maskCtx!.getImageData(0, 0, 32, 32).data[3]).toBe(255);
  });

  it('does not retarget an in-flight mask stroke when the mask is disabled', () => {
    editor.addLayerMask();
    editor.setMaskPainting(true);
    const layer = editor.activeLayer!;
    const maskPaint = vi.spyOn(layer.maskCtx!, 'fill');
    const imagePaint = vi.spyOn(layer.ctx, 'stroke');
    const canvas = renderCanvas();

    pointer(canvas, 'pointerdown');
    editor.toggleLayerMask();
    pointer(canvas, 'pointermove', { clientX: 24 });
    pointer(canvas, 'pointerup', { clientX: 24 });
    expect(maskPaint).toHaveBeenCalledTimes(1);
    expect(imagePaint).not.toHaveBeenCalled();
    expect(editor.isPaintingMask).toBe(false);

    editor.toggleLayerMask();
    expect(editor.isPaintingMask).toBe(false);
  });

  it('uses the selected hardness and opacity with optional pen pressure', async () => {
    render(BrushSettings);
    const hardness = screen.getByRole('slider', { name: new RegExp(i18n.t('brush.hardness')) });
    const opacity = screen.getByRole('slider', { name: new RegExp(i18n.t('brush.opacity')) });
    await fireEvent.input(hardness, { target: { value: '40' } });
    await fireEvent.input(opacity, { target: { value: '25' } });
    await fireEvent.click(screen.getByRole('checkbox', { name: i18n.t('brush.penPressure') }));

    const canvas = renderCanvas();
    const context = editor.activeLayer!.ctx;
    const addColorStop = vi.fn();
    const gradient = vi.spyOn(context, 'createRadialGradient').mockReturnValue({ addColorStop });
    const alpha: number[] = [];
    vi.spyOn(context, 'fill').mockImplementation(() => alpha.push(context.globalAlpha));

    tap(canvas, { pointerType: 'pen', pressure: 0.5 });
    tap(canvas);
    expect(gradient).toHaveBeenNthCalledWith(1, 16, 16, 0, 16, 16, 4);
    expect(gradient).toHaveBeenNthCalledWith(2, 16, 16, 0, 16, 16, 8);
    expect(addColorStop).toHaveBeenNthCalledWith(2, 0.4, editor.brushColor);
    expect(addColorStop).toHaveBeenNthCalledWith(3, 1, 'transparent');
    expect(alpha).toEqual([0.25, 0.25]);
  });

  it('only generates soft brush dabs near the layer on a long move', () => {
    const context = editor.activeLayer!.ctx;
    const gradient = vi.spyOn(context, 'createRadialGradient');

    paintBrushSegment(context, { color: '#fff', operation: 'source-over', hardness: 0.5, opacity: 1 },
      { x: 100_000, y: 16, radius: 2 }, { x: -100_000, y: 16, radius: 2 });

    expect(gradient).toHaveBeenCalled();
    expect(gradient.mock.calls.length).toBeLessThan(50);
    expect(gradient.mock.calls.every(([x]) => x >= -2 && x <= 34)).toBe(true);
  });
});
