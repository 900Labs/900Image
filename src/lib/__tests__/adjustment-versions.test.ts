import { describe, expect, it } from 'vitest';
import { applyAdjustments, applyHighlights, applyShadows, applyVibrance } from '../filters/adjustments';
import type { AdjustmentValues, AdjustmentVersion } from '../types';

const neutral: AdjustmentValues = {
  brightness: 0, contrast: 0, saturation: 0, hue: 0, exposure: 0, temperature: 0,
  vibrance: 0, highlights: 0, shadows: 0,
};

function render(source: number[], settings: Partial<AdjustmentValues>, version?: AdjustmentVersion) {
  const image = new ImageData(new Uint8ClampedArray(source), source.length / 4, 1);
  return [...applyAdjustments(image, { ...neutral, ...settings }, version).data];
}

describe('saved adjustment rendering', () => {
  it('reproduces the original layer output and filter order from db372294', () => {
    const source = [200, 50, 50, 255, 194, 225, 182, 17, 48, 83, 100, 66, 100, 100, 100, 127];
    const settings = {
      brightness: 13, contrast: -24, saturation: 33, hue: 3, temperature: -20,
      vibrance: 75, exposure: -33, highlights: 12, shadows: -62,
    };
    expect(render(source, settings, 1)).toEqual([
      177, 74, 74, 255, 167, 213, 174, 17, 75, 102, 121, 66, 103, 108, 113, 127,
    ]);
  });

  it('reproduces the three legacy slider values only on version 1 layers', () => {
    const tones = [64, 64, 64, 57, 192, 192, 192, 211];
    const settings = { shadows: -1, highlights: -1 };
    expect(render(tones, settings, 1)).toEqual([96, 96, 96, 57, 224, 224, 224, 211]);
    expect(render(tones, settings)).toEqual(tones);
    expect(render([200, 50, 50, 70], { vibrance: 100 }, 1)).toEqual([200, 51, 51, 70]);
    expect(render([200, 50, 50, 70], { vibrance: 100 }, 2)).toEqual([243, 32, 32, 70]);
  });
});

describe('current adjustment controls', () => {
  it.each([applyHighlights, applyShadows, applyVibrance])('%s is an identity at zero', (apply) => {
    const source = [61, 93, 4, 72, 196, 198, 250, 13];
    const pixels = new Uint8ClampedArray(source);
    apply(pixels, 2, 1, 0);
    expect([...pixels]).toEqual(source);
  });

  it.each(['highlights', 'shadows'] as const)('%s keeps a gray ramp ordered in both directions', (key) => {
    const ramp = Array.from({ length: 256 }, (_, i) => [i, i, i, 255 - i]).flat();
    for (const amount of [-100, -50, -1, 1, 50, 100]) {
      const pixels = render(ramp, { [key]: amount });
      for (let i = 0; i <= 255; i++) {
        const output = pixels[i * 4];
        expect(pixels.slice(i * 4, i * 4 + 4)).toEqual([output, output, output, 255 - i]);
        if (i > 0) expect(output).toBeGreaterThanOrEqual(pixels[i * 4 - 4]);
        if (key === 'highlights' ? i <= 128 : i >= 128) expect(output).toBe(i);
        expect((output - i) * amount).toBeGreaterThanOrEqual(0);
        if (Math.abs(amount) === 1) expect(Math.abs(output - i)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('lightens or darkens just the intended half of the tonal range', () => {
    const source = [64, 64, 64, 43, 192, 192, 192, 78];
    expect(render(source, { shadows: 50, highlights: -50 })).toEqual([88, 88, 88, 43, 168, 168, 168, 78]);
    expect(render(source, { shadows: -50, highlights: 50 })).toEqual([40, 40, 40, 43, 216, 216, 216, 78]);
  });

  it('boosts muted colors proportionally more and leaves fully saturated colors intact', () => {
    const source = [130, 120, 110, 63, 180, 120, 60, 75, 255, 24, 0, 3];
    const result = render(source, { vibrance: 100 });
    const mutedGain = (result[0] - result[2]) / 20;
    const colorfulGain = (result[4] - result[6]) / 120;
    expect(mutedGain).toBeGreaterThan(colorfulGain);
    expect(colorfulGain).toBeGreaterThan(1);
    expect(result.slice(8)).toEqual(source.slice(8));
    expect(render(source.slice(0, 4), { vibrance: -100 })).toEqual([122, 122, 122, 63]);
  });
});
