import type { AdjustmentLayer, ExposureAdjustment, HueSaturationAdjustmentChannel, Layer as PsdLayer } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Layer } from '../types';
import type { PsdAdjustmentPlan } from '../utils/psd-brightness';
import { planPsdColorAdjustment } from '../utils/psd-color-adjustments';

function plan(adjustment: AdjustmentLayer, options: Partial<PsdLayer> = {}) {
  return planPsdColorAdjustment({ clipping: true, adjustment, ...options });
}

function render(plan: PsdAdjustmentPlan, source: number[], width = source.length / 4, height = 1) {
  const original = Uint8ClampedArray.from(source);
  const output = new Uint8ClampedArray(original.length);
  const getImageData = vi.fn((_x: number, y: number, w: number, h: number) => {
    return new ImageData(original.slice(y * width * 4, (y + h) * width * 4), w, h);
  });
  const putImageData = vi.fn((pixels: ImageData, x: number, y: number) => {
    output.set(pixels.data, (x + y * width) * 4);
  });
  plan.draw({ putImageData } as unknown as CanvasRenderingContext2D, { width, height, ctx: { getImageData } } as unknown as Layer);
  return { output: [...output], getImageData, putImageData };
}

function hueChannel(overrides: Partial<HueSaturationAdjustmentChannel> = {}): HueSaturationAdjustmentChannel {
  return { a: 0, b: 0, c: 0, d: 0, hue: 0, saturation: 0, lightness: 0, ...overrides };
}

const RED_RANGE = { a: 315, b: 345, c: 15, d: 45 };
const BLUE_RANGE = { a: 195, b: 225, c: 255, d: 285 };

describe('clipped PSD Curves transfers', () => {
  it('uses a natural spline, constant extension, and the channel curve before the master curve', () => {
    const curves = plan({
      type: 'curves',
      rgb: [{ input: 26, output: 3 }, { input: 55, output: 84 }, { input: 171, output: 170 }, { input: 255, output: 255 }],
      blue: [{ input: 0, output: 0 }, { input: 167, output: 110 }, { input: 255, output: 166 }],
    })!;
    const { output } = render(curves, [24, 50, 59, 255, 113, 134, 159, 128, 64, 51, 58, 255]);
    expect(output).toEqual([3, 72, 42, 255, 153, 159, 150, 255, 103, 74, 42, 255]);
  });

  it('honors descending authored outputs and clamps spline overshoot', () => {
    const curves = plan({
      type: 'curves',
      red: [
        { input: 49, output: 60 }, { input: 94, output: 218 }, { input: 102, output: 0 },
        { input: 185, output: 229 }, { input: 195, output: 36 },
      ],
    })!;
    const { output } = render(curves, [84, 55, 60, 255, 94, 40, 100, 255, 102, 40, 100, 255, 255, 15, 23, 255]);
    expect(output).toEqual([255, 55, 60, 255, 218, 40, 100, 255, 0, 40, 100, 255, 36, 15, 23, 255]);
  });

  it.each([
    [], [{ input: 127, output: 127 }], [{ input: 2, output: 2 }, { input: 1, output: 0 }],
    [{ input: 2, output: 2 }, { input: 2, output: 0 }], [{ input: 0, output: 0 }, { input: 255, output: 256 }],
    [{ input: 0, output: 0 }, { input: NaN, output: 0 }], Array.from({ length: 257 }, () => ({ input: 0, output: 0 })),
  ].map(points => ({ points })))('rejects invalid curve nodes %#', ({ points }) => {
    expect(plan({ type: 'curves', blue: points })).toBeUndefined();
  });

  it('skips neutral curves, including mutually canceling curves', () => {
    const reverse = [{ input: 0, output: 255 }, { input: 255, output: 0 }];
    expect(plan({ type: 'curves' })).toBeUndefined();
    expect(plan({ type: 'curves', rgb: reverse, red: reverse, green: reverse, blue: reverse })).toBeUndefined();
  });
});

describe('clipped PSD Hue/Saturation transfers', () => {
  it('matches the master fixture’s hue shift and partial desaturation', () => {
    const hue = plan({ type: 'hue/saturation', master: hueChannel({ hue: 60, saturation: -50 }) })!;
    const { output } = render(hue, [200, 100, 50, 128, 44, 44, 44, 255, 0, 0, 0, 0]);
    const corrected = [138, 163, 88, 255];
    expect(output.slice(0, 4).every((value, i) => Math.abs(value - corrected[i]) <= 1)).toBe(true);
    expect(output.slice(4)).toEqual([44, 44, 44, 255, 0, 0, 0, 0]);
  });

  it('combines the master with disjoint targeted ranges using original hue and a wrap through red', () => {
    const hue = plan({
      type: 'hue/saturation', master: hueChannel({ hue: 60 }),
      reds: hueChannel({ ...RED_RANGE, hue: 120 }), blues: hueChannel({ ...BLUE_RANGE, saturation: -100 }),
    })!;
    expect(render(hue, [255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255]).output).toEqual([
      0, 255, 255, 255, 128, 128, 128, 255, 0, 255, 255, 255,
    ]);
  });

  it('feathers target changes across the hue range boundaries', () => {
    const hue = plan({ type: 'hue/saturation', reds: hueChannel({ ...RED_RANGE, saturation: -100 }) })!;
    const { output } = render(hue, [255, 0, 0, 255, 255, 0, 128, 255, 0, 255, 0, 255]);
    expect(output).toEqual([128, 128, 128, 255, 192, 63, 128, 255, 0, 255, 0, 255]);
  });

  it('applies master lightness to gray while saturation alone leaves it gray', () => {
    const hue = plan({ type: 'hue/saturation', master: hueChannel({ lightness: 50, saturation: 100 }) })!;
    const { output } = render(hue, [65, 65, 65, 128, 0, 0, 0, 0]);
    expect(output).toEqual([160, 160, 160, 255, 0, 0, 0, 0]);
  });

  it('combines hue offsets across overlapping feathered ranges and limits repeated saturation changes', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ ...RED_RANGE, hue: 60, saturation: -50 }),
      yellows: hueChannel({ a: 330, b: 350, c: 10, d: 60, hue: 60, saturation: -50 }),
    })!;
    expect(render(hue, [255, 0, 0, 255, 0, 0, 255, 255]).output).toEqual([
      64, 191, 64, 255, 0, 0, 255, 255,
    ]);
  });

  it('combines opposing saturation-only edits as signed changes to the input chroma', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ ...RED_RANGE, saturation: 50 }),
      yellows: hueChannel({ a: 330, b: 350, c: 10, d: 60, saturation: -50 }),
    })!;
    expect(render(hue, [200, 80, 80, 255]).output).toEqual([230, 50, 50, 255]);
  });

  it('retains the saturation boost in a fully desaturated overlapping band', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ a: 121, b: 129, c: 175, d: 183, saturation: -100 }),
      magentas: hueChannel({ a: 318, b: 76, c: 106, d: 262, saturation: 49 }),
    })!;
    const { output } = render(hue, [8, 255, 46, 255]);
    const saved = [32, 231, 62, 255];
    expect(output.every((value, i) => Math.abs(value - saved[i]) <= 2)).toBe(true);
  });

  it('feathers the chroma gain when a range adjusts hue, saturation and lightness together', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ ...RED_RANGE, hue: 60, saturation: 50, lightness: 25 }),
    })!;
    expect(render(hue, [160, 100, 130, 255]).output).toEqual([173, 95, 95, 255]);
  });

  it('keeps the original hue in a rotated overlap when lightness rounding precedes a strong boost', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ a: 300, b: 315, c: 330, d: 340, hue: 30 }),
      magentas: hueChannel({ a: 290, b: 310, c: 335, d: 350, saturation: 99, lightness: 80 }),
    })!;
    // The overlap rotates 318° to 348°. Rounding to 330° before rotation
    // would produce a pure-red hue and drop the blue channel by 40 levels.
    expect(render(hue, [120, 110, 117, 128]).output).toEqual([219, 19, 59, 255]);
  });

  it('uses the same hue basis on either side of a zero master rotation', () => {
    const sample = (hue: number) => render(plan({
      type: 'hue/saturation', master: hueChannel({ hue }),
      reds: hueChannel({ a: 300, b: 315, c: 330, d: 340, lightness: 1 }),
      magentas: hueChannel({ a: 290, b: 310, c: 335, d: 350, saturation: 99, lightness: 79 }),
    })!, [120, 110, 117, 255]).output;
    expect(sample(0)).toEqual([219, 19, 159, 255]);
    expect(sample(1)).toEqual([219, 19, 156, 255]);
  });

  it('keeps the hue basis as a second range begins to contribute', () => {
    const sample = (start: number) => render(plan({
      type: 'hue/saturation', master: hueChannel({ hue: 1 }),
      reds: hueChannel({ a: start, b: 348, c: 358, d: 15, lightness: 1 }),
      magentas: hueChannel({ a: 290, b: 310, c: 335, d: 350, saturation: 99, lightness: 80 }),
    })!, [120, 110, 117, 255]).output;
    expect(sample(318)).toEqual([219, 19, 156, 255]);
    expect(sample(317)).toEqual([219, 19, 156, 255]);
  });

  it('matches a saved mixed-range sample with master lightness within one level', () => {
    const hue = plan({
      type: 'hue/saturation',
      master: hueChannel({ hue: -27, lightness: 10 }),
      reds: hueChannel({ a: 315, b: 345, c: 15, d: 90, hue: 19, saturation: 14, lightness: 26 }),
      yellows: hueChannel({ a: 330, b: 359, c: 29, d: 59, hue: -38, saturation: 93, lightness: 27 }),
      blues: hueChannel({ a: 222, b: 260, c: 353, d: 23, hue: 38, saturation: -78, lightness: 43 }),
      magentas: hueChannel({ a: 275, b: 311, c: 50, d: 137, hue: 36, lightness: -26 }),
    })!;
    // At (175, 152) in huesaturation_rgb.psd only this adjustment is visible.
    const { output } = render(hue, [27, 9, 7, 255]);
    const reference = [89, 27, 0, 255];
    expect(output.every((value, i) => Math.abs(value - reference[i]) <= 1)).toBe(true);
  });

  it('combines opposing saturation contributions when a master hue rotation is also active', () => {
    const hue = plan({
      type: 'hue/saturation', master: hueChannel({ hue: 60 }),
      reds: hueChannel({ ...RED_RANGE, saturation: 50 }),
      yellows: hueChannel({ a: 330, b: 350, c: 10, d: 60, saturation: -50 }),
    })!;
    expect(render(hue, [200, 80, 80, 255]).output).toEqual([230, 230, 50, 255]);
  });

  it('moves targeted lightness to either color endpoint and fades the chroma to gray', () => {
    const range = { a: 0, b: 10, c: 30, d: 60 };
    const light = plan({ type: 'hue/saturation', yellows: hueChannel({ ...range, lightness: 100 }) })!;
    const dark = plan({ type: 'hue/saturation', yellows: hueChannel({ ...range, lightness: -100 }) })!;
    expect(render(light, [255, 73, 8, 255, 252, 52, 5, 255]).output).toEqual([
      255, 255, 255, 255, 252, 252, 252, 255,
    ]);
    expect(render(dark, [255, 73, 8, 255, 252, 52, 5, 255]).output).toEqual([8, 8, 8, 255, 5, 5, 5, 255]);
  });

  it('keeps the first saturation edit for coincident ranges and applies separate lightness edits', () => {
    const hue = plan({
      type: 'hue/saturation',
      reds: hueChannel({ ...RED_RANGE, saturation: -50 }),
      yellows: hueChannel({ ...RED_RANGE, saturation: 50, lightness: 50 }),
    })!;
    const { output } = render(hue, [170, 100, 100, 255, 70, 70, 70, 255]);
    expect(output).toEqual([161, 144, 144, 255, 70, 70, 70, 255]);
  });

  it('uses the rounded lightness-adjusted source before amplifying near-gray chroma', () => {
    const hue = plan({ type: 'hue/saturation', master: hueChannel({ hue: 122, saturation: 100, lightness: -37 }) })!;
    const { output } = render(hue, [172, 170, 175, 255, 195, 195, 194, 255, 149, 147, 148, 255, 100, 100, 100, 255]);
    const reference = [217, 152, 0, 255, 58, 181, 186, 255, 29, 157, 33, 255, 63, 63, 63, 255];
    expect(output.every((value, i) => Math.abs(value - reference[i]) <= 2)).toBe(true);
  });

  it('colorizes the floored source lightness, including gray, without changing coverage', () => {
    const hue = plan({ type: 'hue/saturation', master: hueChannel({ a: 256, c: 100 }) })!;
    const { output } = render(hue, [128, 128, 128, 128, 129, 127, 126, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    expect(output).toEqual([255, 1, 1, 255, 254, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  });

  it('uses the Colorize settings in place of the other slider values', () => {
    const hue = plan({
      type: 'hue/saturation', master: hueChannel({ a: 256, b: -118, c: 45, d: 14, hue: 180, lightness: 100 }),
      reds: hueChannel({ ...RED_RANGE, saturation: -100 }),
    })!;
    const { output } = render(hue, [24, 50, 59, 255, 24, 51, 58, 255]);
    const saved = [41, 39, 101, 255, 41, 39, 101, 255];
    expect(output.every((value, i) => Math.abs(value - saved[i]) <= 1)).toBe(true);
    expect(plan({ type: 'hue/saturation', master: hueChannel({ a: 256, b: -361 }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', master: hueChannel({ a: 256, c: -1 }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', master: hueChannel({ a: 256, d: 101 }) })).toBeUndefined();
  });

  it('skips neutral or invalid targeted settings', () => {
    expect(plan({ type: 'hue/saturation', master: hueChannel() })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', master: hueChannel({ a: 512, saturation: 50 }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', master: hueChannel({ hue: Infinity }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', reds: hueChannel({ ...RED_RANGE, saturation: -101 }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', reds: hueChannel({ ...RED_RANGE, a: -1, saturation: -1 }) })).toBeUndefined();
    expect(plan({ type: 'hue/saturation', reds: hueChannel({ a: 0, b: 0, c: 0, d: 0, hue: 9 }) })).toBeUndefined();
  });
});

describe('clipped PSD Invert and Exposure transfers', () => {
  it('inverts all RGB channels and leaves coverage for the clipping stack', () => {
    const invert = plan({ type: 'invert' })!;
    const { output } = render(invert, [12, 234, 0, 123, 0, 0, 0, 0, 255, 128, 64, 255]);
    expect(output).toEqual([243, 21, 255, 255, 0, 0, 0, 0, 0, 127, 191, 255]);
    expect(plan({ type: 'invert' }, { clipping: false })).toBeUndefined();
    expect(plan({ type: 'invert' }, { blendMode: 'overlay' })).toBeUndefined();
  });

  it('matches the measured positive offset and clips highlights to white', () => {
    const exposure = plan({ type: 'exposure', exposure: 0, gamma: 1, offset: 0.1738000065088272 })!;
    expect(render(exposure, [0, 76, 128, 128, 200, 255, 0, 255]).output).toEqual([115, 134, 167, 255, 225, 255, 115, 255]);
  });

  it('darkens a negative offset, clips shadows to black and accepts the offset endpoints', () => {
    const negative = plan({ type: 'exposure', exposure: 0, gamma: 1, offset: -0.5 })!;
    const positive = plan({ type: 'exposure', exposure: 0, gamma: 1, offset: 0.5 })!;
    expect(render(negative, [76, 200, 255, 255]).output).toEqual([0, 84, 186, 255]);
    expect(render(positive, [76, 200, 255, 255]).output).toEqual([197, 255, 255, 255]);
  });

  it('plans nonzero Exposure and gamma together on the clipping path', () => {
    const exposure = plan({ type: 'exposure', exposure: Math.fround(1.68), offset: Math.fround(-0.008), gamma: Math.fround(0.82) })!;
    expect(render(exposure, [0, 24, 76, 128, 64, 128, 160, 255]).output).toEqual([0, 20, 109, 255, 87, 208, 255, 255]);
  });

  it('skips neutral offsets and offsets that quantize to identity', () => {
    expect(plan({ type: 'exposure', exposure: 0, gamma: 1, offset: 0 })).toBeUndefined();
    expect(plan({ type: 'exposure', exposure: 0, gamma: 1, offset: 1e-10 })).toBeUndefined();
  });

  it.each<Partial<ExposureAdjustment>>([
    { exposure: 21 }, { exposure: NaN }, { exposure: undefined }, { gamma: 0 }, { gamma: Infinity }, { gamma: undefined },
    { offset: 0.51 }, { offset: -0.51 }, { offset: NaN }, { offset: Infinity }, { offset: undefined },
  ])('skips unsupported or malformed Exposure settings %#', settings => {
    expect(plan({ type: 'exposure', exposure: 0, gamma: 1, offset: 0.2, ...settings })).toBeUndefined();
  });
});

it('only plans normal clipped supported adjustments, and draws bounded layer-local strips', () => {
  const adjustment = { type: 'curves', red: [{ input: 0, output: 255 }, { input: 255, output: 0 }] } as const;
  const source: AdjustmentLayer = { ...adjustment, red: [...adjustment.red] };
  expect(plan(source, { clipping: false })).toBeUndefined();
  expect(plan(source, { blendMode: 'overlay' })).toBeUndefined();
  expect(plan({ type: 'vibrance', vibrance: 50 })).toBeUndefined();
  const width = 1024;
  const height = 66;
  const { getImageData, putImageData } = render(plan(source)!, Array(width * height * 4).fill(0), width, height);
  expect(getImageData.mock.calls).toEqual([[0, 0, width, 64], [0, 64, width, 2]]);
  expect(putImageData.mock.calls.map(([image, x, y]) => [image.width, image.height, x, y])).toEqual([
    [width, 64, 0, 0], [width, 2, 0, 64],
  ]);
});
