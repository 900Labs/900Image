import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyAdjustments } from '../filters/adjustments';
import { FILTER_PRESETS, blur } from '../filters/presets';
import type { AdjustmentValues } from '../types';

const neutral: AdjustmentValues = {
  brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0,
  vibrance: 0, exposure: 0, highlights: 0, shadows: 0,
};

function expectAdjustment(overrides: Partial<AdjustmentValues>, source: number[], expected: number[]) {
  const image = new ImageData(new Uint8ClampedArray(source), source.length / 4, 1);
  const result = applyAdjustments(image, { ...neutral, ...overrides });
  expect(result).toMatchObject({ width: image.width, height: image.height });
  expect(result.data).not.toBe(image.data);
  expect([...result.data]).toEqual(expected);
  expect([...image.data]).toEqual(source);
}

describe('adjustment output', () => {
  it('copies all channels at neutral settings, including fully transparent pixels', () => {
    const source = [20, 120, 230, 93, 34, 56, 78, 0];
    expectAdjustment({}, source, source);
  });

  it.each<[keyof AdjustmentValues, number, number[]]>([
    ['contrast', 100, [0, 110, 255, 93]],
    ['saturation', -100, [103, 103, 103, 93]],
    ['hue', 180, [193, 93, 0, 93]],
    ['temperature', 100, [60, 120, 190, 93]],
    ['temperature', -100, [0, 120, 255, 93]],
    ['exposure', 100, [40, 240, 255, 93]],
    ['exposure', -100, [10, 60, 115, 93]],
  ])('applies %s at %i without changing alpha', (key, value, expected) => {
    expectAdjustment({ [key]: value }, [20, 120, 230, 93], expected);
  });

  it('keeps achromatic pixels neutral when adjusting vibrance', () => {
    const source = [100, 100, 100, 81, 50, 50, 50, 0];
    expectAdjustment({ vibrance: 100 }, source, source);
  });

  it('adjusts highlights and shadows independently', () => {
    const source = [64, 64, 64, 73, 192, 192, 192, 31];
    expectAdjustment({ highlights: 100 }, source, [64, 64, 64, 73, 240, 240, 240, 31]);
    expectAdjustment({ shadows: 100 }, source, [112, 112, 112, 73, 192, 192, 192, 31]);
  });
});

function applyPreset(id: string, pixels: Uint8ClampedArray, width: number, height: number) {
  FILTER_PRESETS.find((preset) => preset.id === id)!.apply(pixels, width, height);
}

const convolutionSource = [
  20, 40, 60, 80, 20, 40, 60, 81, 40, 60, 80, 82,
  20, 40, 60, 83, 35, 30, 200, 43, 40, 60, 80, 85,
  20, 40, 60, 86, 20, 40, 60, 87, 40, 60, 80, 88,
];

describe('preset output', () => {
  it.each<[string, number[]]>([
    ['sharpen', [75, 0, 255, 43]],
    ['emboss', [223, 218, 255, 43]],
    ['edgeDetect', [80, 80, 80, 43]],
  ])('applies %s to the interior without changing the border or alpha', (id, center) => {
    const pixels = new Uint8ClampedArray(convolutionSource);
    const expected = new Uint8ClampedArray(convolutionSource);
    expected.set(center, 16);
    applyPreset(id, pixels, 3, 3);
    expect(pixels).toEqual(expected);
  });

  it('averages full-width and clipped pixelation blocks while preserving individual alpha', () => {
    const source = [
      [[20, 80, 40], [200, 0, 20]],
      [[60, 0, 80], [100, 120, 60]],
    ].flatMap(([block, edge]) => [...Array.from({ length: 8 }, () => block), edge]);
    const pixels = new Uint8ClampedArray(source.flatMap((rgb, i) => [...rgb, 10 + i]));
    applyPreset('pixelate', pixels, 9, 2);
    const expected = source.flatMap((_, i) => [...(i % 9 === 8 ? [150, 60, 40] : [40, 40, 60]), 10 + i]);
    expect([...pixels]).toEqual(expected);
  });

  it('softens an alpha edge while keeping a flat RGB color', () => {
    const pixels = new Uint8ClampedArray([200, 100, 50, 0, 200, 100, 50, 200]);
    blur(pixels, 2, 1);
    expect([...pixels]).toEqual([200, 100, 50, 60, 200, 100, 50, 140]);
  });

  it('uses one bounded noise offset per pixel without changing alpha', () => {
    const pixels = new Uint8ClampedArray([1, 100, 245, 0, 250, 100, 1, 77]);
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.75);
    try {
      applyPreset('noise', pixels, 2, 1);
      expect([...pixels]).toEqual([0, 70, 215, 0, 255, 115, 16, 77]);
    } finally {
      random.mockRestore();
    }
  });

  it('darkens all four vignette corners equally while preserving alpha', () => {
    const pixels = new Uint8ClampedArray(Array.from({ length: 16 }, () => [100, 200, 50, 72]).flat());
    applyPreset('vignette', pixels, 4, 4);
    for (const index of [0, 3, 12, 15]) {
      expect([...pixels.slice(index * 4, index * 4 + 4)]).toEqual([40, 80, 20, 72]);
    }
    expect(pixels[0]).toBeLessThan(pixels[40]);
    expect(pixels[1]).toBeLessThan(pixels[41]);
    expect(pixels[2]).toBeLessThan(pixels[42]);
    expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(new Uint8ClampedArray(16).fill(72));
  });

  it('leaves a one-pixel vignette unchanged', () => {
    const pixel = new Uint8ClampedArray([92, 60, 33, 99]);
    applyPreset('vignette', pixel, 1, 1);
    expect([...pixel]).toEqual([92, 60, 33, 99]);
  });

  it('solarizes only channels strictly above the threshold', () => {
    const pixels = new Uint8ClampedArray([127, 128, 129, 33, 255, 200, 0, 19]);
    applyPreset('solarize', pixels, 2, 1);
    expect([...pixels]).toEqual([127, 128, 126, 33, 0, 55, 0, 19]);
  });

  it('spreads glow to neighbors and clamps bright channels while retaining alpha', () => {
    const pixels = new Uint8ClampedArray([0, 0, 0, 99, 250, 100, 50, 127, 0, 0, 0, 240]);
    applyPreset('glow', pixels, 3, 1);
    expect([...pixels]).toEqual([36, 14, 7, 99, 255, 116, 58, 127, 36, 14, 7, 240]);
  });
});

describe('filter worker messages', () => {
  const worker = { onmessage: undefined as ((event: MessageEvent) => void) | undefined, postMessage: vi.fn() };

  beforeAll(async () => {
    vi.stubGlobal('self', worker);
    try {
      await import('../filters/filter.worker');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  afterEach(() => worker.postMessage.mockClear());

  it('posts the transformed pixels and transfers the same buffer', () => {
    const pixels = new Uint8ClampedArray([0, 0, 0, 255, 200, 100, 50, 255]);
    worker.onmessage!(new MessageEvent('message', { data: { id: 'blur', width: 2, height: 1, pixels: pixels.buffer } }));
    expect([...pixels]).toEqual([73, 36, 18, 255, 127, 64, 32, 255]);
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ status: 'complete', pixels: pixels.buffer }, [pixels.buffer]);
    expect(worker.postMessage.mock.calls[0][1][0]).toBe(pixels.buffer);
  });

  it('reports an unsupported filter as failed without returning pixels', () => {
    const pixels = new Uint8ClampedArray([100, 150, 200, 255]);
    worker.onmessage!(new MessageEvent('message', { data: { id: 'invert', width: 1, height: 1, pixels: pixels.buffer } }));
    expect([...pixels]).toEqual([100, 150, 200, 255]);
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ status: 'failed' });
  });
});
