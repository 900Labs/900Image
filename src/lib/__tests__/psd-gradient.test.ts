import type { Layer, LayerEffectGradientOverlay } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Rect } from '../types';
import { LIMITS } from '../utils/limits';
import { planPsdGradient } from '../utils/psd-gradient';

const plainGradient = {
  type: 'solid', name: 'Test gradient', smoothness: 0,
  colorStops: [
    { location: 0, midpoint: 0.5, color: { r: 255, g: 0, b: 0 } },
    { location: 1, midpoint: 0.5, color: { r: 0, g: 0, b: 255 } },
  ],
  opacityStops: [],
} as const;

function overlay(overrides: Partial<LayerEffectGradientOverlay> = {}): LayerEffectGradientOverlay {
  return {
    enabled: true, type: 'linear', gradient: {
      ...plainGradient, colorStops: [...plainGradient.colorStops], opacityStops: [],
    },
    ...overrides,
  };
}

function plan(effect: LayerEffectGradientOverlay, width: number, height: number) {
  return planPsdGradient({ effects: { gradientOverlay: [effect] } }, width, height, { x: 0, y: 0, width, height });
}

function render(gradient: NonNullable<ReturnType<typeof planPsdGradient>>, width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const createImageData = vi.fn((w: number, h: number) => new ImageData(w, h));
  const putImageData = vi.fn((strip: ImageData, x: number, y: number, _sx: number, _sy: number, w: number, h: number) => {
    rgba.set(strip.data.subarray(0, w * h * 4), (x + y * width) * 4);
  });
  gradient.draw({ createImageData, putImageData } as unknown as CanvasRenderingContext2D);
  return {
    createImageData, putImageData,
    at(x: number, y: number) {
      const start = (x + y * width) * 4;
      return [...rgba.subarray(start, start + 4)];
    },
  };
}

describe('PSD gradient layer effects', () => {
  it('keeps color interpolation independent of alpha stops and returns the effect opacity', () => {
    const effect = overlay({ opacity: 0.5, gradient: {
      ...plainGradient,
      colorStops: [...plainGradient.colorStops],
      opacityStops: [{ location: 0.5, midpoint: 0.5, opacity: 1 }, { location: 1, midpoint: 0.5, opacity: 0 }],
    } });
    const gradient = plan(effect, 4, 1)!;
    expect(gradient.opacity).toBe(0.5);
    const pixels = render(gradient, 4, 1);
    expect([0, 1, 2, 3].map(x => pixels.at(x, 0))).toEqual([
      [223, 0, 32, 255], [159, 0, 96, 255], [96, 0, 159, 191], [32, 0, 223, 64],
    ]);
  });

  it('samples a positive 90-degree angle from the bottom toward the top', () => {
    const pixels = render(plan(overlay({ angle: 90 }), 1, 4)!, 1, 4);
    expect(pixels.at(0, 0)).toEqual([32, 0, 223, 255]);
    expect(pixels.at(0, 3)).toEqual([223, 0, 32, 255]);
  });

  it('uses the PSD midpoint and applies classic smoothness within an interval', () => {
    const effect = overlay({ gradient: {
      ...plainGradient,
      smoothness: 1,
      colorStops: [{ ...plainGradient.colorStops[0], midpoint: 0.25 }, plainGradient.colorStops[1]],
      opacityStops: [],
    } });
    const pixels = render(plan(effect, 2, 1)!, 2, 1);
    expect(pixels.at(0, 0)).toEqual([128, 0, 128, 255]);
    expect(pixels.at(1, 0)).toEqual([31, 0, 224, 255]);
  });

  it('matches measured color ranges of a diagonal classic gradient', () => {
    const effect = overlay({ angle: 135, dither: true, gradient: {
      type: 'solid', name: 'Three color gradient', smoothness: 1,
      colorStops: [
        { location: 0, midpoint: 0.5, color: { r: 9.5759, g: 0.0039, b: 178 } },
        { location: 0.5, midpoint: 0.5, color: { r: 255, g: 0.0039, b: 0.0272 } },
        { location: 1, midpoint: 0.5, color: { r: 255, g: 251.9961, b: 0.0039 } },
      ], opacityStops: [],
    } });
    const pixels = render(plan(effect, 142, 179)!, 142, 179);
    const samples = [[6, 14, [255, 252, 0, 255]], [116, 117, [126, 0, 94, 255]], [80, 39, [255, 63, 0, 255]]] as const;
    for (const [x, y, reference] of samples) {
      expect(pixels.at(x, y).every((channel, index) => Math.abs(channel - reference[index]) <= 2)).toBe(true);
    }
  });

  it('uses the document frame for an unaligned overlay and applies scale, offset and reverse', () => {
    const effect = overlay({ align: false, scale: 0.5, offset: { x: 0.25, y: 0 }, reverse: true });
    const source: Layer = { effects: { gradientOverlay: [effect] } };
    const gradient = planPsdGradient(source, 8, 8, { x: 4, y: 3, width: 2, height: 1 })!;
    const pixels = render(gradient, 2, 1);
    expect(pixels.at(0, 0)).toEqual([32, 0, 223, 255]);
    expect(pixels.at(1, 0)).toEqual([96, 0, 159, 255]);
  });

  it('mirrors both ramps from the center of a reflected overlay', () => {
    const effect = overlay({ type: 'reflected', gradient: {
      ...plainGradient,
      colorStops: [...plainGradient.colorStops],
      opacityStops: [{ location: 0, midpoint: 0.5, opacity: 1 }, { location: 1, midpoint: 0.5, opacity: 0 }],
    } });
    const pixels = render(plan(effect, 5, 1)!, 5, 1);
    expect([0, 1, 2, 3, 4].map(x => pixels.at(x, 0))).toEqual([
      [51, 0, 204, 51], [153, 0, 102, 153], [255, 0, 0, 255], [153, 0, 102, 153], [51, 0, 204, 51],
    ]);
  });

  it('accepts a single enabled effect and skips disabled or multiple enabled overlays', () => {
    const bounds: Rect = { x: 3, y: 0, width: 4, height: 4 };
    const source: Layer = { effects: { gradientOverlay: [overlay({ enabled: false }), overlay()] } };
    expect(planPsdGradient(source, 8, 8, bounds)).toBeDefined();
    source.effects!.gradientOverlay!.push(overlay());
    expect(planPsdGradient(source, 8, 8, bounds)).toBeUndefined();
    source.effects = { disabled: true, gradientOverlay: [overlay()] };
    expect(planPsdGradient(source, 8, 8, bounds)).toBeUndefined();
  });

  it.each<Partial<LayerEffectGradientOverlay>>([
    { type: 'radial' },
    { interpolationMethod: 'perceptual' },
    { blendMode: 'multiply' },
    { opacity: NaN },
    { angle: Infinity },
    { scale: 0 },
    { scale: 1e100 },
    { offset: { x: 1e100, y: 0 } },
    { gradient: { ...plainGradient, colorStops: [], opacityStops: [] } },
    { gradient: { ...plainGradient, colorStops: Array.from({ length: 65 }, () => plainGradient.colorStops[0]), opacityStops: [] } },
    { gradient: { ...plainGradient, colorStops: [{ ...plainGradient.colorStops[0], midpoint: 0 }], opacityStops: [] } },
    { gradient: { ...plainGradient, colorStops: [{ ...plainGradient.colorStops[0], color: { k: 0 } }], opacityStops: [] } },
  ])('skips unsupported gradient metadata %#', overrides => {
    expect(plan(overlay(overrides), 8, 8)).toBeUndefined();
  });

  it('bounds admitted dimensions and writes RGBA data using one reusable strip', () => {
    expect(plan(overlay(), LIMITS.maxCanvasDimension + 1, 1)).toBeUndefined();
    const width = 1024;
    const height = 66;
    const pixels = render(plan(overlay({ angle: 90 }), width, height)!, width, height);
    expect(pixels.createImageData).toHaveBeenCalledExactlyOnceWith(width, 64);
    expect(pixels.putImageData.mock.calls.map(([, x, y, sx, sy, w, h]) => [x, y, sx, sy, w, h])).toEqual([
      [0, 0, 0, 0, width, 64], [0, 64, 0, 0, width, 2],
    ]);
    expect(pixels.at(0, height - 1)).toEqual([253, 0, 2, 255]);
  });
});
