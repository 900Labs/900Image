import { describe, it, expect, beforeAll } from 'vitest';
import { applyAdjustments } from '../filters/adjustments';
import type { AdjustmentValues } from '../types';

beforeAll(() => {
  if (typeof globalThis.ImageData === 'undefined') {
    (globalThis as any).ImageData = class ImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      colorSpace: string;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height ?? (data.length / (width * 4));
        this.colorSpace = 'srgb';
      }
    };
  }
});

function makeImageData(w: number, h: number, r: number, g: number, b: number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
}

describe('applyAdjustments', () => {
  const defaults: AdjustmentValues = {
    brightness: 0, contrast: 0, saturation: 0,
    hue: 0, temperature: 0, vibrance: 0,
    exposure: 0, highlights: 0, shadows: 0,
  };

  it('returns original with zero adjustments', () => {
    const img = makeImageData(2, 2, 100, 150, 200);
    const result = applyAdjustments(img, defaults);
    expect(result.data[0]).toBe(100);
    expect(result.data[1]).toBe(150);
    expect(result.data[2]).toBe(200);
  });

  it('increases brightness', () => {
    const img = makeImageData(1, 1, 100, 100, 100);
    const result = applyAdjustments(img, { ...defaults, brightness: 50 });
    expect(result.data[0]).toBeGreaterThan(100);
  });

  it('decreases brightness', () => {
    const img = makeImageData(1, 1, 100, 100, 100);
    const result = applyAdjustments(img, { ...defaults, brightness: -50 });
    expect(result.data[0]).toBeLessThan(100);
  });

  it('clamps to 255 on extreme brightness', () => {
    const img = makeImageData(1, 1, 200, 200, 200);
    const result = applyAdjustments(img, { ...defaults, brightness: 200 });
    expect(result.data[0]).toBe(255);
  });

  it('clamps to 0 on extreme negative brightness', () => {
    const img = makeImageData(1, 1, 50, 50, 50);
    const result = applyAdjustments(img, { ...defaults, brightness: -200 });
    expect(result.data[0]).toBe(0);
  });

  it('preserves alpha channel', () => {
    const img = makeImageData(1, 1, 100, 100, 100);
    img.data[3] = 128;
    const result = applyAdjustments(img, { ...defaults, brightness: 50 });
    expect(result.data[3]).toBe(128);
  });
});
