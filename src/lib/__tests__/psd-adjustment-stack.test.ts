import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import type { Layer } from '../types';
import { drawPsdAdjustmentStack } from '../utils/psd-adjustment-stack';
import { createPsdAdjustmentPlan } from '../utils/psd-brightness';

function raster(width: number, height: number, input = new Uint8ClampedArray(width * height * 4)) {
  const layer = createLayer(width, height, 'Paint', -3, 5);
  const painted = new Uint8ClampedArray(input.length);
  const read = vi.spyOn(layer.ctx, 'getImageData').mockImplementation((x, y, w, h) => {
    expect([x, w]).toEqual([0, width]);
    return new ImageData(input.slice(y * width * 4, (y + h) * width * 4), w, h);
  });
  const write = vi.spyOn(layer.ctx, 'putImageData').mockImplementation((image, x, y) => {
    painted.set(image.data, (x + y * width) * 4);
  });
  return { layer, input, painted, read, write };
}

function attachMask(layer: Layer, alpha: number[], enabled = true) {
  const data = Uint8ClampedArray.from(alpha.flatMap(value => [0, 0, 0, value]));
  const mask = raster(layer.width, layer.height, data);
  layer.mask = mask.layer.canvas;
  layer.maskCtx = mask.layer.ctx;
  layer.maskEnabled = enabled;
  return mask;
}

function plan(transform: (value: number) => number) {
  return createPsdAdjustmentPlan((pixels, at) => {
    for (let channel = at; channel < at + 3; channel++) pixels[channel] = transform(pixels[channel]);
  });
}

describe('consecutive clipped PSD adjustment snapshots', () => {
  it('combines only previous opacity and mask coverage and hands base alpha to the renderer', () => {
    const source = [40, 100, 180, 128, 20, 30, 40, 255, 3, 4, 5, 0, 100, 120, 140, 100];
    const base = raster(4, 1, Uint8ClampedArray.from(source));
    const baseMask = attachMask(base.layer, [128, 128, 255, 0]);
    const first = raster(4, 1);
    first.layer.opacity = 0.5;
    const firstMask = attachMask(first.layer, [128, 0, 255, 255]);
    const second = raster(4, 1);
    second.layer.opacity = 0.5;
    const secondMask = attachMask(second.layer, [0, 255, 0, 128]);
    const last = raster(4, 1);
    const lastMask = attachMask(last.layer, [0, 0, 0, 0]);

    drawPsdAdjustmentStack(base.layer, [
      { paint: first.layer, plan: plan(value => value + 40) },
      { paint: second.layer, plan: plan(value => value * 2) },
      { paint: last.layer, plan: plan(value => 255 - value) },
    ]);

    expect([...first.painted]).toEqual([80, 140, 220, 255, 60, 70, 80, 255, 0, 0, 0, 0, 140, 160, 180, 255]);
    expect([...second.painted]).toEqual([100, 220, 255, 255, 40, 60, 80, 255, 0, 0, 0, 0, 240, 255, 255, 255]);
    expect([...last.painted]).toEqual([205, 145, 65, 255, 225, 210, 195, 255, 0, 0, 0, 0, 105, 86, 71, 255]);
    expect([...base.input]).toEqual(source);
    expect(base.write).not.toHaveBeenCalled();
    expect(baseMask.read).not.toHaveBeenCalled();
    expect(firstMask.read).toHaveBeenCalledOnce();
    expect(secondMask.read).toHaveBeenCalledOnce();
    expect(lastMask.read).not.toHaveBeenCalled();
  });

  it('keeps hidden and zero-opacity snapshots editable without feeding them to the next adjustment', () => {
    const base = raster(1, 1, Uint8ClampedArray.of(10, 20, 30, 128));
    const hidden = raster(1, 1);
    hidden.layer.visible = false;
    const hiddenMask = attachMask(hidden.layer, [255]);
    const clear = raster(1, 1);
    clear.layer.opacity = 0;
    const clearMask = attachMask(clear.layer, [255]);
    const masked = raster(1, 1);
    masked.layer.opacity = 0.25;
    const disabledMask = attachMask(masked.layer, [0], false);
    const last = raster(1, 1);

    drawPsdAdjustmentStack(base.layer, [
      { paint: hidden.layer, plan: plan(value => value + 48) },
      { paint: clear.layer, plan: plan(value => value + 32) },
      { paint: masked.layer, plan: plan(value => value + 20) },
      { paint: last.layer, plan: plan(value => value + 40) },
    ]);

    expect([...hidden.painted]).toEqual([58, 68, 78, 255]);
    expect([...clear.painted]).toEqual([42, 52, 62, 255]);
    expect([...masked.painted]).toEqual([30, 40, 50, 255]);
    expect([...last.painted]).toEqual([55, 65, 75, 255]);
    expect(hiddenMask.read).not.toHaveBeenCalled();
    expect(clearMask.read).not.toHaveBeenCalled();
    expect(disabledMask.read).not.toHaveBeenCalled();
  });

  it('uses only 256 KiB strips and reads the base once per strip across all clips', () => {
    const width = 1024;
    const height = 66;
    const base = raster(width, height);
    base.input.set([50, 60, 70, 180], base.input.length - 4);
    const first = raster(width, height);
    const second = raster(width, height);
    const mask = attachMask(first.layer, Array(width * height).fill(255));

    drawPsdAdjustmentStack(base.layer, [
      { paint: first.layer, plan: plan(value => value + 10) },
      { paint: second.layer, plan: plan(value => value + 20) },
    ]);

    const expectedRead = [[0, 0, width, 64], [0, 64, width, 2]];
    expect(base.read.mock.calls).toEqual(expectedRead);
    expect(mask.read.mock.calls).toEqual(expectedRead);
    const writtenStrips = (layer: typeof first) => layer.write.mock.calls.map(([image, x, y]) => [x, y, image.width, image.height]);
    expect(writtenStrips(first)).toEqual(expectedRead);
    expect(writtenStrips(second)).toEqual(expectedRead);
    expect([...second.painted.slice(-4)]).toEqual([80, 90, 100, 255]);
  });

  it('validates paint surfaces and enabled mask sizes before painting any layer', () => {
    const base = raster(2, 1);
    const first = raster(2, 1);
    const wrongPaint = raster(1, 1);
    const identity = plan(value => value);
    const run = (paint: Layer) => drawPsdAdjustmentStack(base.layer, [{ paint: first.layer, plan: identity }, { paint, plan: identity }]);
    expect(() => run(wrongPaint.layer)).toThrow(/paint must match/);
    expect(() => run(first.layer)).toThrow(/own canvas/);

    const wrongMask = raster(2, 1);
    attachMask(wrongMask.layer, [255, 255]);
    wrongMask.layer.mask!.height = 2;
    expect(() => run(wrongMask.layer)).toThrow(/mask must match/);
    expect(base.read).not.toHaveBeenCalled();
    expect(first.write).not.toHaveBeenCalled();
  });
});
