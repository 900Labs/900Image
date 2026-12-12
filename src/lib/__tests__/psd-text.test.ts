import type { PixelData } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { correctPsdTextAlpha } from '../utils/psd-text';
import { fitsTextShadowBudget } from '../utils/psd-text-backdrop';

const backdrop = [255, 255, 255] as const;
const paint = [200, 0, 70] as const;
const sourceLevels = [0, 34, 119, 187, 255];

function raster(pixels: readonly (readonly number[])[], width = pixels.length): PixelData {
  return { width, height: pixels.length / width, data: Uint8ClampedArray.from(pixels.flat()) };
}

function textRaster(color: readonly [number, number, number] = paint): PixelData {
  return raster(sourceLevels.map(alpha => [...color, alpha]));
}

function photoshopDefaultPixels(): PixelData {
  return raster([
    [255, 255, 255, 255], [248, 233, 236, 255], [230, 170, 184, 255], [216, 107, 134, 255], [200, 0, 70, 255],
  ]);
}

describe('Photoshop text gamma inference', () => {
  it('uses the verified gamma curve at the document offset and changes only partial alpha', () => {
    const text = textRaster();
    text.data.set([9, 8, 7]); // Transparent source colors must also survive.
    const merged = raster(Array.from({ length: 14 }, () => [0, 0, 0, 0]), 7);
    merged.data.set(photoshopDefaultPixels().data, (7 + 1) * 4);
    const expected = [...text.data];
    expected[7] = 24;
    expected[11] = 90;
    expected[15] = 155;

    expect(correctPsdTextAlpha(text, merged, 1, 1, backdrop)).toBe(true);
    expect([...text.data]).toEqual(expected);
  });

  it('identifies another preset over a nonwhite flat backing', () => {
    const text = textRaster([112, 221, 31]);
    const merged = raster([
      [73, 123, 88, 255], [79, 140, 83, 255], [93, 176, 67, 255], [103, 200, 52, 255], [112, 221, 31, 255],
    ]);

    expect(correctPsdTextAlpha(text, merged, 0, 0, [73, 123, 88])).toBe(true);
    expect([...text.data].filter((_, i) => i % 4 === 3)).toEqual([0, 39, 127, 191, 255]);
  });

  it('leaves already matching source-over text alone', () => {
    const text = textRaster();
    const original = [...text.data];
    const merged = raster(sourceLevels.map(alpha => [
      ...paint.map((value, i) => Math.round(backdrop[i] + (value - backdrop[i]) * alpha / 255)), 255,
    ]));

    expect(correctPsdTextAlpha(text, merged, 0, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });

  it.each([
    ['opaque glyph mismatch', 16, 199],
    ['transparent glyph mismatch', 0, 254],
    ['translucent backing', 11, 253],
    ['coverage unrelated to any common gamma', 14, 33],
  ] as const)('leaves every pixel unchanged after detecting %s', (_label, offset, value) => {
    const text = textRaster();
    const original = [...text.data];
    const merged = photoshopDefaultPixels();
    merged.data[offset] = value;

    expect(correctPsdTextAlpha(text, merged, 0, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });

  it('rejects source RGB variation at an antialiased pixel and preserves the painted colors', () => {
    const text = textRaster();
    text.data[4] = 202;
    const original = [...text.data];
    expect(correctPsdTextAlpha(text, photoshopDefaultPixels(), 0, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });

  it('checks every glyph pixel when the same coverage occurs more than once', () => {
    const text = raster([...sourceLevels, 34].map(alpha => [...paint, alpha]));
    const original = [...text.data];
    const merged = { width: 6, height: 1, data: Uint8ClampedArray.of(...photoshopDefaultPixels().data, 248, 233, 235, 255) };

    expect(correctPsdTextAlpha(text, merged, 0, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });

  it('rejects a rectangle outside the reference bounds', () => {
    const text = textRaster();
    const original = [...text.data];
    expect(correctPsdTextAlpha(text, photoshopDefaultPixels(), 1, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });
});

describe('PSD text near a layer style', () => {
  const textBounds = { x: 3, y: 1, width: 5, height: 1 };
  const nearby = { x: 0, y: 0, width: 12, height: 2, opacity: 0.18 };

  it('allows one bounded shadow tail and still requires an exact merged fit', () => {
    const tail = { ...nearby, maxAlphaIn: () => 4 };
    expect(fitsTextShadowBudget([{ visible: true, layerOpacity: 1, effects: [tail] }], textBounds)).toBe(true);

    const text = textRaster();
    const original = [...text.data];
    const merged = photoshopDefaultPixels();
    // Even a single stale or shadow-altered sample must fail exact matching.
    merged.data[10]--;
    expect(correctPsdTextAlpha(text, merged, 0, 0, backdrop)).toBe(false);
    expect([...text.data]).toEqual(original);
  });

  it('rejects cumulative, unverified, and strong overlapping effects', () => {
    const effect = (alpha: number) => ({ ...nearby, maxAlphaIn: () => alpha });
    const layer = (effects: (typeof nearby & { maxAlphaIn?: () => number })[]) => ({ visible: true, layerOpacity: 1, effects });
    expect(fitsTextShadowBudget([layer([effect(4)]), layer([effect(4)])], textBounds)).toBe(false);
    expect(fitsTextShadowBudget([layer([nearby])], textBounds)).toBe(false);
    expect(fitsTextShadowBudget([layer([effect(6)])], textBounds)).toBe(false);
    expect(fitsTextShadowBudget([layer([effect(4), effect(0)])], textBounds)).toBe(true);
  });

  it('ignores hidden, fully transparent and out-of-bounds effects', () => {
    expect(fitsTextShadowBudget([
      { visible: false, layerOpacity: 1, effects: [nearby] },
      { visible: true, layerOpacity: 0, effects: [nearby] },
      { visible: true, layerOpacity: 1, effects: [{ ...nearby, y: 2 }] },
    ], textBounds)).toBe(true);
  });
});
