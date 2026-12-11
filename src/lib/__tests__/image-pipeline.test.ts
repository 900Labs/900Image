import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBatchOptions, processImageFile } from '../utils/batch';
import { applyEXIFOrientation, getEXIFOrientation, loadImageFromFile } from '../utils/image';
import { LIMITS } from '../utils/limits';
import { bytesToArrayBuffer, fixtureFile, RASTER_FIXTURES } from './binary-fixtures';

const png = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/png')!;
const jpeg = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/jpeg')!;
const objectUrl = 'blob:local-raster-fixture';

function stubBrowserImage({ fails = false, naturalWidth = 4 } = {}) {
  const create = vi.fn(() => objectUrl);
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal('Image', class {
    width = 4;
    height = 2;
    naturalWidth = naturalWidth;
    naturalHeight = 2;
    onload?: () => void;
    onerror?: () => void;
    set src(_url: string) {
      queueMicrotask(() => (fails ? this.onerror : this.onload)?.());
    }
  });
  return { create, revoke };
}

function jpegWithOrientation(orientation: number, littleEndian: boolean): File {
  // Insert the EXIF APP1 segment after the fixture's JFIF APP0 segment.
  const bytes = bytesToArrayBuffer(jpeg.bytes);
  const appendAt = 4 + new DataView(bytes).getUint16(4);
  const app1 = new Uint8Array(36);
  app1.set([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  const tiff = new DataView(app1.buffer, 10);
  tiff.setUint16(0, littleEndian ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, littleEndian);
  tiff.setUint32(4, 8, littleEndian);
  tiff.setUint16(8, 1, littleEndian);
  tiff.setUint16(10, 0x0112, littleEndian);
  tiff.setUint16(12, 3, littleEndian);
  tiff.setUint32(14, 1, littleEndian);
  tiff.setUint16(18, orientation, littleEndian);
  return new File([bytes.slice(0, appendAt), app1, bytes.slice(appendAt)], 'oriented.jpg', { type: jpeg.mimeType });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('image admission and EXIF metadata', () => {
  it.each([[6, true], [8, false]] as const)('reads JPEG orientation %i from a valid EXIF segment', async (orientation, littleEndian) => {
    await expect(getEXIFOrientation(jpegWithOrientation(orientation, littleEndian))).resolves.toBe(orientation);
  });

  it('uses the default orientation for untagged JPEG and PNG files', async () => {
    await expect(getEXIFOrientation(fixtureFile(jpeg))).resolves.toBe(1);
    await expect(getEXIFOrientation(fixtureFile(png))).resolves.toBe(1);
  });

  it.each([
    [1, 'ABC/DEF'], [2, 'CBA/FED'], [3, 'FED/CBA'], [4, 'DEF/ABC'],
    [5, 'AD/BE/CF'], [6, 'DA/EB/FC'], [7, 'FC/EB/DA'], [8, 'CF/BE/AD'],
  ])('places every pixel in bounds for EXIF orientation %i', (orientation, expected) => {
    const context = document.createElement('canvas').getContext('2d')!;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const transforms: ((point: [number, number]) => [number, number])[] = [];
    vi.spyOn(context, 'translate').mockImplementation((dx, dy) => { transforms.push(([x, y]) => [x + dx, y + dy]); });
    vi.spyOn(context, 'scale').mockImplementation((sx, sy) => { transforms.push(([x, y]) => [x * sx, y * sy]); });
    vi.spyOn(context, 'rotate').mockImplementation(angle => {
      const sin = Math.sin(angle), cos = Math.cos(angle);
      transforms.push(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
    });
    const canvas = applyEXIFOrientation(new Image(3, 2), orientation);
    const rows = expected.split('/');
    expect([canvas.width, canvas.height]).toEqual([rows[0].length, rows.length]);
    const pixels = Array<string>(6).fill('-');
    for (const [index, pixel] of [...'ABCDEF'].entries()) {
      // Canvas appends transforms, so apply them in reverse order to the pixel's center.
      const origin: [number, number] = [index % 3 + 0.5, Math.floor(index / 3) + 0.5];
      const [x, y] = transforms.reduceRight((point, transform) => transform(point), origin);
      expect(x > 0 && x < canvas.width && y > 0 && y < canvas.height, `pixel ${pixel} at ${x}, ${y}`).toBe(true);
      pixels[Math.floor(y) * canvas.width + Math.floor(x)] = pixel;
    }
    expect(pixels.join('')).toBe(rows.join(''));
  });

  it('does not allocate an object URL for unsupported files or file contents', async () => {
    const { create, revoke } = stubBrowserImage();
    await expect(loadImageFromFile(new File(['hello'], 'notes.txt', { type: 'text/plain' }))).rejects.toThrow(/unsupported image file type/i);
    await expect(loadImageFromFile(new File(['hello'], 'renamed.png', { type: 'image/png' }))).rejects.toThrow(/supported format/);
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('admits a valid raster and releases the temporary object URL', async () => {
    const input = fixtureFile(png);
    const { create, revoke } = stubBrowserImage();
    await expect(loadImageFromFile(input)).resolves.toMatchObject({ width: 4, height: 2 });
    expect(create).toHaveBeenCalledExactlyOnceWith(input);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('rejects excessive natural dimensions before admitting the image', async () => {
    const { revoke } = stubBrowserImage({ naturalWidth: LIMITS.maxCanvasDimension + 1 });
    await expect(loadImageFromFile(fixtureFile(png))).rejects.toThrow(/Maximum dimension/);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('releases the temporary object URL when browser decoding fails', async () => {
    const { revoke } = stubBrowserImage({ fails: true });
    await expect(loadImageFromFile(fixtureFile(png))).rejects.toThrow('Unable to load image file.');
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });
});

describe('batch processing pipeline', () => {
  it.each([
    [6, 5, true, 6, 3], [10, 4, true, 8, 4], [5, 5, false, 5, 5],
  ])('encodes a %i × %i resize with maintainAspect=%s', async (width, height, maintainAspect, outputWidth, outputHeight) => {
    const { revoke } = stubBrowserImage();
    const output = fixtureFile(jpeg);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      expect([this.width, this.height]).toEqual([outputWidth, outputHeight]);
      callback(output);
    });
    const result = await processImageFile(fixtureFile(png), {
      ...defaultBatchOptions, resizeEnabled: true, resizeWidth: width, resizeHeight: height, maintainAspect, quality: 81,
    });
    expect(result).toEqual({ filename: png.name.replace(/\.png$/, '.jpeg'), blob: output, success: true });
    expect(encode).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/jpeg', 0.81);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('applies brightness, contrast and desaturation without changing alpha', async () => {
    stubBrowserImage();
    const context = document.createElement('canvas').getContext('2d')!;
    const imageData = new ImageData(4, 2);
    imageData.data.set([250, 80, 40, 77]);
    vi.spyOn(context, 'getImageData').mockReturnValue(imageData);
    const write = vi.spyOn(context, 'putImageData');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(fixtureFile(png)));

    const result = await processImageFile(fixtureFile(png), {
      ...defaultBatchOptions, format: 'png', adjustmentsEnabled: true, brightness: 10, contrast: 50, saturation: -100,
    });
    expect(result.success).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(imageData, 0, 0);
    expect([...imageData.data.slice(0, 4)]).toEqual([136, 136, 136, 77]);
  });

  it('returns an empty result for invalid resize dimensions without invoking the encoder', async () => {
    const { revoke } = stubBrowserImage();
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
    const result = await processImageFile(fixtureFile(png), { ...defaultBatchOptions, resizeEnabled: true, resizeWidth: 0 });
    expect(result).toMatchObject({ success: false, filename: png.name, error: expect.stringMatching(/positive whole number/) });
    expect(result.blob.size).toBe(0);
    expect(encode).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });

  it('returns an empty result and preserves the source filename if the browser cannot encode', async () => {
    const { revoke } = stubBrowserImage();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(null));
    const result = await processImageFile(fixtureFile(png), defaultBatchOptions);
    expect(result).toMatchObject({ success: false, filename: png.name, error: 'The browser could not encode this image.' });
    expect(result.blob.size).toBe(0);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(objectUrl);
  });
});
