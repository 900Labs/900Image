import type { ExposureAdjustment } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { planPsdExposure } from '../utils/psd-exposure';

const neutral = { type: 'exposure', exposure: 0, offset: 0, gamma: 1 } satisfies ExposureAdjustment;

describe('PSD RGB8 Exposure transfer', () => {
  it('applies exposure and gamma separately without changing alpha', () => {
    const pixels = new Uint8ClampedArray([64, 128, 200, 17, 64, 128, 255, 91]);
    planPsdExposure({ ...neutral, exposure: 1 })!(pixels, 0);
    planPsdExposure({ ...neutral, gamma: 2 })!(pixels, 4);
    expect([...pixels]).toEqual([88, 175, 255, 17, 128, 181, 255, 91]);
  });

  it('applies gain, negative offset, clamping and gamma in order', () => {
    const adjust = planPsdExposure({
      type: 'exposure',
      exposure: Math.fround(1.68),
      offset: Math.fround(-0.008),
      gamma: Math.fround(0.82),
    })!;
    const pixels = new Uint8ClampedArray([0, 24, 76, 11, 64, 128, 160, 93]);
    adjust(pixels, 0);
    adjust(pixels, 4);
    expect([...pixels]).toEqual([0, 20, 109, 11, 87, 208, 255, 93]);
  });

  it('preserves the measured RGB8 transfer for an offset-only setting', () => {
    const adjust = planPsdExposure({ ...neutral, offset: Math.fround(0.1738) })!;
    const pixels = new Uint8ClampedArray([0, 76, 128, 35, 200, 255, 0, 127]);
    adjust(pixels, 0);
    adjust(pixels, 4);
    expect([...pixels]).toEqual([115, 134, 167, 35, 225, 255, 115, 127]);
  });

  it('accepts endpoint settings and skips neutral or byte-identity settings', () => {
    expect(planPsdExposure({ ...neutral, exposure: -20, offset: -0.5, gamma: Math.fround(0.01) })).toBeTypeOf('function');
    expect(planPsdExposure({ ...neutral, exposure: 20, offset: 0.5, gamma: 9.99 })).toBeTypeOf('function');
    expect(planPsdExposure(neutral)).toBeUndefined();
    expect(planPsdExposure({ ...neutral, offset: 1e-10 })).toBeUndefined();
  });

  it.each<Partial<ExposureAdjustment>>([
    { exposure: undefined }, { exposure: NaN }, { exposure: Infinity }, { exposure: -21 }, { exposure: 21 },
    { offset: undefined }, { offset: NaN }, { offset: Infinity }, { offset: -0.51 }, { offset: 0.51 },
    { gamma: undefined }, { gamma: NaN }, { gamma: Infinity }, { gamma: 0 }, { gamma: 0.005 }, { gamma: 10 },
  ])('skips missing or invalid values %#', settings => {
    expect(planPsdExposure({ ...neutral, exposure: 1, offset: 0.2, gamma: 1.2, ...settings })).toBeUndefined();
  });
});
