import type { BrightnessAdjustment, Layer as PsdLayer } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Layer } from '../types';
import { planPsdBrightness, type PsdAdjustmentPlan } from '../utils/psd-brightness';

function layer(adjustment: Partial<BrightnessAdjustment> = {}, options: Partial<PsdLayer> = {}): PsdLayer {
  return { clipping: true, adjustment: { type: 'brightness/contrast', ...adjustment }, ...options };
}

function render(plan: PsdAdjustmentPlan, rgba: Uint8ClampedArray, width = rgba.length / 4, height = 1) {
  const output = new Uint8ClampedArray(rgba.length);
  const getImageData = vi.fn((_x: number, y: number, w: number, h: number) => {
    return new ImageData(rgba.slice(y * width * 4, (y + h) * width * 4), w, h);
  });
  const putImageData = vi.fn((pixels: ImageData, x: number, y: number) => {
    output.set(pixels.data, (x + y * width) * 4);
  });
  plan.draw({ putImageData } as unknown as CanvasRenderingContext2D, { width, height, ctx: { getImageData } } as unknown as Layer);
  return { output, getImageData, putImageData };
}

describe('clipped PSD brightness and contrast', () => {
  it('approximates modern +14 brightness using the saved pink rectangle color', () => {
    const plan = planPsdBrightness(layer({ brightness: 14, contrast: 0, meanValue: 127, useLegacy: false }))!;
    const original = Uint8ClampedArray.of(255, 204, 204, 255, 0, 128, 255, 255);
    expect([...render(plan, original).output]).toEqual([255, 219, 219, 255, 0, 146, 255, 255]);
    expect([...original]).toEqual([255, 204, 204, 255, 0, 128, 255, 255]);
  });

  it('darkens modern brightness without changing endpoints', () => {
    const plan = planPsdBrightness(layer({ brightness: -14 }))!;
    const { output } = render(plan, Uint8ClampedArray.of(0, 128, 255, 255, 16, 204, 245, 255));
    expect([...output]).toEqual([0, 116, 255, 255, 11, 198, 244, 255]);
  });

  it('increases and decreases modern contrast in the expected direction', () => {
    const original = Uint8ClampedArray.of(64, 128, 192, 255);
    const low = render(planPsdBrightness(layer({ brightness: 23, contrast: -50 }))!, original).output;
    const neutral = render(planPsdBrightness(layer({ brightness: 23 }))!, original).output;
    const high = render(planPsdBrightness(layer({ brightness: 23, contrast: 70 }))!, original).output;
    expect([...high]).toEqual([69, 160, 229, 255]);
    expect(high[0]).toBeLessThan(neutral[0]);
    expect(low[0]).toBeGreaterThan(neutral[0]);
    expect(high[2]).toBeGreaterThan(neutral[2]);
    expect(low[2]).toBeLessThan(neutral[2]);
  });

  it('maps all tones in order across the full modern brightness and contrast ranges', () => {
    const ramp = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < 256; i++) ramp.set([i, i, i, 255], i * 4);
    for (const brightness of [-150, 0, 150]) {
      for (const contrast of [-50, 0, 100]) {
        if (brightness === 0 && contrast === 0) continue;
        const { output } = render(planPsdBrightness(layer({ brightness, contrast }))!, ramp);
        expect(output.every((value, i) => i < 4 || i % 4 === 3 || value >= output[i - 4])).toBe(true);
        expect([output[0], output[255 * 4]]).toEqual([0, 255]);
      }
    }
  });

  it('skips neutral adjustments so they produce no duplicate paint layer', () => {
    expect(planPsdBrightness(layer())).toBeUndefined();
    expect(planPsdBrightness(layer({ brightness: 0, contrast: 0, useLegacy: true }))).toBeUndefined();
  });

  it('applies legacy brightness before contrast around the recorded mean', () => {
    const plan = planPsdBrightness(layer({ useLegacy: true, brightness: 20, contrast: 50, meanValue: 100 }))!;
    expect([...render(plan, Uint8ClampedArray.of(40, 100, 200, 255)).output]).toEqual([20, 140, 255, 255]);
    const lowContrast = planPsdBrightness(layer({ useLegacy: true, brightness: -20, contrast: -50, meanValue: 128 }))!;
    expect([...render(lowContrast, Uint8ClampedArray.of(0, 128, 255, 255)).output]).toEqual([54, 118, 181, 255]);
    const sample = planPsdBrightness(layer({ useLegacy: true, brightness: 20, contrast: 57, meanValue: 127 }))!;
    const savedRgb = [9, 101, 250, 255];
    const { output } = render(sample, Uint8ClampedArray.of(56, 96, 160, 255));
    expect(output.every((value, i) => Math.abs(value - savedRgb[i]) <= 1)).toBe(true);
  });

  it('leaves transparent pixels empty and hands off opaque paint to the clipping renderer', () => {
    const plan = planPsdBrightness(layer({ brightness: 14 }))!;
    const { output } = render(plan, Uint8ClampedArray.of(255, 204, 204, 6, 0, 0, 0, 0));
    expect([...output]).toEqual([255, 219, 219, 255, 0, 0, 0, 0]);
  });

  it.each<Partial<BrightnessAdjustment>>([
    { auto: true }, { labColorOnly: true }, { contrast: -51 }, { contrast: 101 }, { brightness: NaN }, { brightness: 151 },
    { brightness: 101, useLegacy: true }, { contrast: -101, useLegacy: true }, { meanValue: Infinity },
    { meanValue: -1 }, { brightness: 2.5 },
  ])('skips unsupported adjustment metadata %#', adjustment => {
    expect(planPsdBrightness(layer(adjustment))).toBeUndefined();
  });

  it('skips other adjustment types, unclipped layers and non-normal blend modes', () => {
    expect(planPsdBrightness({ clipping: true, adjustment: { type: 'curves' } })).toBeUndefined();
    expect(planPsdBrightness(layer({}, { clipping: false }))).toBeUndefined();
    expect(planPsdBrightness(layer({}, { blendMode: 'multiply' }))).toBeUndefined();
  });

  it('reads and paints bounded strips at the original layer-local positions', () => {
    const width = 1024;
    const height = 66;
    const original = new Uint8ClampedArray(width * height * 4);
    original.set([255, 204, 204, 128], original.length - 4);
    const { output, getImageData, putImageData } = render(planPsdBrightness(layer({ brightness: 14 }))!, original, width, height);
    expect(getImageData.mock.calls).toEqual([[0, 0, width, 64], [0, 64, width, 2]]);
    expect(putImageData.mock.calls.map(([image, x, y]) => [image.width, image.height, x, y])).toEqual([
      [width, 64, 0, 0], [width, 2, 0, 64],
    ]);
    expect([...output.slice(-4)]).toEqual([255, 219, 219, 255]);
  });
});
