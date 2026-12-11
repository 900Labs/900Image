import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getGradientAxis, getGradientBounds } from '../canvas/gradient';
import { editor } from '../stores/editor.svelte';

describe('gradient geometry', () => {
  it('projects both stops to the corners along a diagonal', () => {
    const axis = getGradientAxis({ x: 10, y: 20, width: 20, height: 20 }, 45);
    expect(axis.start.x).toBeCloseTo(10);
    expect(axis.start.y).toBeCloseTo(20);
    expect(axis.end.x).toBeCloseTo(30);
    expect(axis.end.y).toBeCloseTo(40);
  });

  it('intersects an offset layer and selection in layer coordinates', () => {
    const layer = { x: -10, y: 30, width: 50, height: 50 };
    expect(getGradientBounds(layer, { x: 10, y: 20, width: 40, height: 30 }))
      .toEqual({ x: 20, y: 0, width: 30, height: 20 });
    expect(getGradientBounds(layer, { x: 40, y: 30, width: 10, height: 10 })).toBeNull();
  });
});

describe('gradient changes in the editor', () => {
  beforeEach(() => {
    editor.newCanvas(50, 50);
    editor.addBlankLayer();
    editor.setTool('select');
    editor.setSelectionRect(null);
    editor.setGradientAngle(0);
    editor.gradientStartColor = '#102030';
    editor.gradientEndColor = '#7090ab';
  });

  it('keeps the selection and uses offset coordinates and both color stops', () => {
    const layer = editor.activeLayer!;
    layer.x = 12;
    layer.y = 5;
    const select = { x: 5, y: 15, width: 20, height: 15 };
    editor.setSelectionRect(select);
    editor.setTool('gradient');
    expect(editor.selectionRect).toEqual(select);

    const stops = vi.fn();
    const createGradient = vi.spyOn(layer.ctx, 'createLinearGradient').mockReturnValue({ addColorStop: stops });
    const fill = vi.spyOn(layer.ctx, 'fillRect');
    editor.commitGradient({ layer, start: { x: 12, y: 16 }, end: { x: 12, y: 26 } });

    expect(createGradient).toHaveBeenCalledWith(0, 11, 0, 21);
    expect(stops.mock.calls).toEqual([[0, '#102030'], [1, '#7090ab']]);
    expect(fill).toHaveBeenCalledWith(0, 10, 13, 15);
    expect(editor.gradientAngle).toBe(90);
  });

  it('applies the selected angle across the layer and undoes the pixels in one step', () => {
    const layer = editor.activeLayer!;
    const stroke = vi.spyOn(layer.ctx, 'createLinearGradient');
    const fill = vi.spyOn(layer.ctx, 'fillRect').mockImplementation(() => {
      const pixels = new ImageData(50, 50);
      pixels.data[0] = 123;
      layer.ctx.putImageData(pixels, 0, 0);
    });
    editor.setGradientAngle(180);
    editor.commitGradient();
    expect(stroke).toHaveBeenCalledWith(expect.closeTo(50), expect.closeTo(25), expect.closeTo(0), expect.closeTo(25));
    expect(fill).toHaveBeenCalledWith(0, 0, 50, 50);

    editor.undo();
    expect(editor.activeLayer?.id).toBe(layer.id);
    expect(editor.activeLayer?.ctx.getImageData(0, 0, 50, 50).data[0]).toBe(0);
    editor.redo();
    expect(editor.activeLayer?.ctx.getImageData(0, 0, 50, 50).data[0]).toBe(123);
  });

  it('ignores a non-overlapping selection and cannot overwrite an adjustment layer', () => {
    const layer = editor.activeLayer!;
    editor.setSelectionRect({ x: 60, y: 60, width: 5, height: 5 });
    const invalidTarget = vi.spyOn(layer.ctx, 'createLinearGradient');
    editor.commitGradient();
    expect(invalidTarget).not.toHaveBeenCalled();

    editor.setSelectionRect(null);
    editor.addAdjustmentLayer();
    const adjustment = vi.spyOn(editor.activeLayer!.ctx, 'createLinearGradient');
    editor.commitGradient();
    expect(adjustment).not.toHaveBeenCalled();
  });
});
