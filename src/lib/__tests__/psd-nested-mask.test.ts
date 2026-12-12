import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import { applyNestedGroupMask, projectPsdMask } from '../utils/psd-mask';

function member(x: number, y: number, width: number, alpha: number[], mask = alpha.map(() => 255),
  color = [0, 0, 0], opacity = 1, visible = true) {
  const height = alpha.length / width;
  const layer = createLayer(width, height, 'Paint', x, y);
  layer.mask = document.createElement('canvas');
  layer.mask.width = width;
  layer.mask.height = height;
  layer.maskCtx = layer.mask.getContext('2d')!;
  layer.maskEnabled = true;
  layer.opacity = opacity;
  layer.visible = visible;

  const paint = Uint8ClampedArray.from(alpha.flatMap(value => [...color, value]));
  const coverage = Uint8ClampedArray.from(mask.flatMap(value => [0, 0, 0, value]));
  const read = (pixels: Uint8ClampedArray, x: number, y: number, w: number, h: number) => {
    const output = new ImageData(w, h);
    for (let row = 0; row < h; row++) {
      const start = ((y + row) * width + x) * 4;
      output.data.set(pixels.subarray(start, start + w * 4), row * w * 4);
    }
    return output;
  };
  const paintRead = vi.spyOn(layer.ctx, 'getImageData').mockImplementation((x, y, w, h) => read(paint, x, y, w, h));
  const paintWrite = vi.spyOn(layer.ctx, 'putImageData');
  const maskRead = vi.spyOn(layer.maskCtx, 'getImageData').mockImplementation((x, y, w, h) => read(coverage, x, y, w, h));
  vi.spyOn(layer.maskCtx, 'putImageData').mockImplementation((image, x, y) => {
    for (let row = 0; row < image.height; row++) {
      coverage.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), ((y + row) * width + x) * 4);
    }
  });
  vi.spyOn(layer.maskCtx, 'clearRect').mockImplementation((x, y, w, h) => {
    for (let row = 0; row < h; row++) {
      const start = ((y + row) * width + x) * 4;
      coverage.fill(0, start, start + w * 4);
    }
  });
  return { layer, color, alpha, opacity, mask, paintRead, paintWrite, maskRead,
    alphas: () => [...coverage].filter((_, i) => i % 4 === 3) };
}

function group(x: number, y: number, width: number, values: number[], defaultColor = 255) {
  const pixels = new ImageData(width, values.length / width);
  values.forEach((value, i) => { pixels.data[i * 4] = value; });
  return projectPsdMask({ x: 0, y: 0 }, x - 2, y + 3,
    { left: 2, top: -3, positionRelativeToLayer: true, defaultColor }, pixels);
}

describe('isolated nested PSD group mask pass', () => {
  it('uses the relative group origin and ignores invisible and zero-opacity paint for attenuation', () => {
    const bottom = member(0, 1, 4, [255, 255, 255, 255]);
    const top = member(2, 1, 2, [255, 255], [128, 255]);
    const hidden = member(1, 1, 2, [255, 255], undefined, undefined, 1, false);
    const clear = member(1, 1, 2, [255, 255], undefined, undefined, 0);

    applyNestedGroupMask([bottom.layer, top.layer, hidden.layer, clear.layer], group(1, 1, 2, [128, 64]));

    expect(bottom.alphas()).toEqual([255, 128, 36, 255]);
    expect(top.alphas()).toEqual([32, 255]);
    expect(hidden.alphas()).toEqual([128, 64]);
    expect(clear.alphas()).toEqual([128, 64]);
    expect(hidden.paintRead).not.toHaveBeenCalled();
    expect(clear.paintRead).not.toHaveBeenCalled();
    expect(bottom.paintWrite).not.toHaveBeenCalled();
  });

  it('clears only mask coverage outside a black-default group and skips displaced paint', () => {
    const middle = member(0, 0, 3, Array(9).fill(255));
    const outside = member(5, 5, 2, [255, 255]);
    applyNestedGroupMask([middle.layer, outside.layer], group(1, 1, 1, [128], 0));
    expect(middle.alphas()).toEqual([0, 0, 0, 0, 128, 0, 0, 0, 0]);
    expect(outside.alphas()).toEqual([0, 0]);
    expect(middle.maskRead.mock.calls).toEqual([[1, 1, 1, 1]]);
    expect(outside.maskRead).not.toHaveBeenCalled();
    expect(outside.paintWrite).not.toHaveBeenCalled();
  });

  it('preserves the independent normal composition of two overlapping masks in postorder', () => {
    const bottom = member(0, 0, 3, [200, 180, 255], [255, 170, 255], [220, 0, 20], 0.8);
    const innerBottom = member(1, 0, 2, [255, 230], [170, 100], [10, 240, 40]);
    const innerTop = member(0, 0, 3, [120, 255, 200], [255, 200, 170], [0, 30, 230], 0.75);
    const top = member(2, 0, 1, [255], [128], [230, 120, 0]);
    const stack = [bottom, innerBottom, innerTop, top];
    const innerMask = [96, 160];
    const outerMask = [128, 64, 200];

    applyNestedGroupMask([innerBottom.layer, innerTop.layer], group(1, 0, 2, innerMask));
    applyNestedGroupMask(stack.map(entry => entry.layer), group(0, 0, 3, outerMask));

    // Independent source-over on premultiplied RGBA, applying a mask to the
    // composite of each group. This never uses the imported masks.
    const over = (below: number[], above: number[]) => above.map((value, i) => value + below[i] * (1 - above[3] / 255));
    const leaf = (entry: typeof bottom, x: number, edited = false) => {
      const i = x - entry.layer.x;
      const m = (edited ? entry.alphas() : entry.mask)[i] ?? 0;
      const a = (entry.alpha[i] ?? 0) * m * entry.opacity / (255 * 255);
      return [...entry.color, 255].map(channel => channel * a);
    };
    for (let x = 0; x < 3; x++) {
      const inner = over(leaf(innerBottom, x), leaf(innerTop, x)).map(value => value * (innerMask[x - 1] ?? 255) / 255);
      const expected = over(over(leaf(bottom, x), inner), leaf(top, x)).map(value => value * outerMask[x] / 255);
      const actual = stack.reduce((composite, entry) => over(composite, leaf(entry, x, true)), [0, 0, 0, 0]);
      expect(Math.max(...actual.map((value, i) => Math.abs(value - expected[i])))).toBeLessThan(1.5);
    }
    expect(stack.every(entry => !entry.paintWrite.mock.calls.length)).toBe(true);
  });

  it('leaves group coverage unchanged when a clipping run is supplied', () => {
    const base = member(0, 0, 1, [255]);
    const clipped = member(0, 0, 1, [255]);
    clipped.layer.clipped = true;
    applyNestedGroupMask([base.layer, clipped.layer], group(0, 0, 1, [128]));
    expect(base.alphas()).toEqual([255]);
    expect(clipped.alphas()).toEqual([255]);
  });
});
