import { describe, expect, it } from 'vitest';
import { floodFill } from '../canvas/floodfill';

describe('floodFill', () => {
  it('fills a uniform image using a bounded pixel queue', () => {
    const data = new Uint8ClampedArray(100 * 100 * 4);
    data.fill(255);
    const image = new ImageData(data, 100, 100);

    floodFill(image, 50, 50, [0, 0, 0, 255], 0);

    for (let i = 0; i < image.data.length; i += 4) {
      expect(Array.from(image.data.slice(i, i + 4))).toEqual([0, 0, 0, 255]);
    }
  });

  it('ignores an out-of-bounds starting point', () => {
    const image = new ImageData(new Uint8ClampedArray(4 * 4 * 4), 4, 4);
    const before = image.data.slice();

    floodFill(image, -1, 0, [255, 0, 0, 255]);

    expect(image.data).toEqual(before);
  });
});
