import { describe, expect, it } from 'vitest';
import { blendColorPixels } from '../canvas/color-blend';

describe('Lighter Color and Darker Color', () => {
  const first = [220, 30, 10, 255];
  const second = [10, 135, 125, 255];

  it('selects one whole RGB color by the total channel value', () => {
    const lighter = new Uint8ClampedArray(first);
    const darker = new Uint8ClampedArray(first);
    const source = new Uint8ClampedArray(second);
    blendColorPixels(lighter, source, 'lighter-color', 1);
    blendColorPixels(darker, source, 'darker-color', 1);
    expect([...lighter]).toEqual(second);
    expect([...darker]).toEqual(first);
  });

  it('chooses the source for equal totals', () => {
    const backdrop = new Uint8ClampedArray([255, 0, 0, 255]);
    const source = new Uint8ClampedArray([0, 255, 0, 255]);
    blendColorPixels(backdrop, source, 'lighter-color', 1);
    expect([...backdrop]).toEqual([...source]);
  });

  it('blends opacity across partially covered overlap and preserves source-only pixels', () => {
    const backdrop = new Uint8ClampedArray([0, 255, 255, 128, 0, 0, 0, 0, ...first]);
    const source = new Uint8ClampedArray([255, 0, 0, 128, 255, 0, 0, 128, 0, 255, 0, 0]);
    blendColorPixels(backdrop, source, 'lighter-color', 0.5);
    expect([...backdrop]).toEqual([51, 204, 204, 160, 255, 0, 0, 64, ...first]);
  });

  it('replaces its share of a pass-through result without applying coverage twice', () => {
    const backdrop = new Uint8ClampedArray([
      0, 255, 255, 255, // Exclusion over white
      255, 0, 0, 64,   // No lower backdrop
      255, 0, 0, 255,  // Opaque lower backdrop
      255, 0, 0, 255,  // No base coverage
    ]);
    const source = new Uint8ClampedArray(Array.from({ length: 4 }, () => [0, 255, 0, 255]).flat());
    const coverage = new Uint8ClampedArray([0, 0, 0, 128, 0, 0, 0, 128, 0, 0, 0, 128, 0, 0, 0, 0]);
    blendColorPixels(backdrop, source, 'lighter-color', 1, coverage, 0.5);
    expect([...backdrop]).toEqual([
      0, 255, 255, 255,
      0, 255, 0, 64,
      191, 64, 0, 255,
      255, 0, 0, 255,
    ]);
  });
});
