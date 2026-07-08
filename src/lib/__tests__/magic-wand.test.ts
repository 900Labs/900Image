import { describe, it, expect } from 'vitest';
import { magicWandSelect } from '../canvas/magic-wand';

function makeImageData(width: number, height: number, color: [number, number, number, number]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = color[0];
    data[i * 4 + 1] = color[1];
    data[i * 4 + 2] = color[2];
    data[i * 4 + 3] = color[3];
  }
  return new ImageData(data, width, height);
}

describe('magicWandSelect', () => {
  it('selects entire uniform image', () => {
    const img = makeImageData(10, 10, [255, 0, 0, 255]);
    const result = magicWandSelect(img, 5, 5, 32);
    expect(result.bounds).not.toBeNull();
    expect(result.bounds!.x).toBe(0);
    expect(result.bounds!.y).toBe(0);
    expect(result.bounds!.w).toBe(10);
    expect(result.bounds!.h).toBe(10);
    let count = 0;
    for (let i = 0; i < result.mask.length; i++) if (result.mask[i]) count++;
    expect(count).toBe(100);
  });

  it('selects only matching color region with low tolerance', () => {
    const img = makeImageData(10, 10, [255, 0, 0, 255]);
    img.data[0] = 0;
    img.data[1] = 255;
    img.data[2] = 0;
    const result = magicWandSelect(img, 5, 5, 0);
    expect(result.bounds).not.toBeNull();
    let count = 0;
    for (let i = 0; i < result.mask.length; i++) if (result.mask[i]) count++;
    expect(count).toBe(99);
    expect(result.mask[0]).toBe(0);
  });

  it('returns null bounds for out-of-bounds start', () => {
    const img = makeImageData(10, 10, [255, 0, 0, 255]);
    const result = magicWandSelect(img, -1, -1, 32);
    expect(result.bounds).toBeNull();
  });

  it('computes correct bounding box for partial selection', () => {
    const img = makeImageData(10, 10, [255, 255, 255, 255]);
    for (let y = 3; y <= 6; y++) {
      for (let x = 2; x <= 7; x++) {
        const idx = (y * 10 + x) * 4;
        img.data[idx] = 255;
        img.data[idx + 1] = 0;
        img.data[idx + 2] = 0;
      }
    }
    const result = magicWandSelect(img, 5, 5, 32);
    expect(result.bounds).not.toBeNull();
    expect(result.bounds!.x).toBe(2);
    expect(result.bounds!.y).toBe(3);
    expect(result.bounds!.w).toBe(6);
    expect(result.bounds!.h).toBe(4);
  });

  it('handles high tolerance to select similar colors', () => {
    const img = makeImageData(5, 5, [200, 200, 200, 255]);
    img.data[0] = 210;
    img.data[1] = 210;
    img.data[2] = 210;
    const result = magicWandSelect(img, 0, 0, 50);
    expect(result.bounds).not.toBeNull();
  });
});
