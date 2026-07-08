import { describe, it, expect } from 'vitest';
import { grayscale, sepia, invert } from '../filters/presets';

function makePixelData(r: number, g: number, b: number, a: number = 255): Uint8ClampedArray {
  return new Uint8ClampedArray([r, g, b, a]);
}

function makeMultiPixel(pixels: [number, number, number, number][]): Uint8ClampedArray {
  const arr = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    arr[i * 4] = pixels[i][0];
    arr[i * 4 + 1] = pixels[i][1];
    arr[i * 4 + 2] = pixels[i][2];
    arr[i * 4 + 3] = pixels[i][3];
  }
  return arr;
}

describe('grayscale', () => {
  it('converts a red pixel to gray', () => {
    const data = makePixelData(255, 0, 0);
    grayscale(data, 1, 1);
    const gray = data[0];
    expect(data[0]).toBe(gray);
    expect(data[1]).toBe(gray);
    expect(data[2]).toBe(gray);
  });

  it('preserves alpha', () => {
    const data = makePixelData(255, 0, 0, 128);
    grayscale(data, 1, 1);
    expect(data[3]).toBe(128);
  });
});

describe('sepia', () => {
  it('transforms white pixel', () => {
    const data = makePixelData(255, 255, 255);
    sepia(data, 1, 1);
    expect(data[0]).toBeGreaterThan(200);
    expect(data[1]).toBeGreaterThan(150);
    expect(data[2]).toBeGreaterThan(100);
  });

  it('preserves alpha', () => {
    const data = makePixelData(100, 100, 100, 200);
    sepia(data, 1, 1);
    expect(data[3]).toBe(200);
  });
});

describe('invert', () => {
  it('inverts pixel values', () => {
    const data = makePixelData(100, 150, 200);
    invert(data, 1, 1);
    expect(data[0]).toBe(155);
    expect(data[1]).toBe(105);
    expect(data[2]).toBe(55);
  });

  it('preserves alpha', () => {
    const data = makePixelData(100, 150, 200, 128);
    invert(data, 1, 1);
    expect(data[3]).toBe(128);
  });

  it('handles multiple pixels', () => {
    const data = makeMultiPixel([[0, 0, 0, 255], [255, 255, 255, 255]]);
    invert(data, 2, 1);
    expect(data[0]).toBe(255);
    expect(data[4]).toBe(0);
  });
});
