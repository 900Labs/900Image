import { describe, expect, it } from 'vitest';
import { detectSupportedImageMimeType, validateImageFileSignature } from '../utils/image';
import { isSupportedImageFile } from '../utils/limits';
import { fixtureFile, RASTER_FIXTURES } from './binary-fixtures';

describe('image validation', () => {
  it('detects supported raster signatures', () => {
    expect(detectSupportedImageMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(detectSupportedImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectSupportedImageMimeType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('image/gif');
    expect(detectSupportedImageMimeType(new Uint8Array([0x42, 0x4d, 0, 0]))).toBe('image/bmp');
    expect(detectSupportedImageMimeType(new Uint8Array([
      0x52, 0x49, 0x46, 0x46,
      0, 0, 0, 0,
      0x57, 0x45, 0x42, 0x50,
    ]))).toBe('image/webp');
  });

  it('uses an explicit raster allowlist', () => {
    expect(isSupportedImageFile(new File([], 'photo.png', { type: 'image/png' }))).toBe(true);
    expect(isSupportedImageFile(new File([], 'photo.png', { type: 'application/octet-stream' }))).toBe(true);
    expect(isSupportedImageFile(new File([], 'vector.svg', { type: 'image/svg+xml' }))).toBe(false);
    expect(isSupportedImageFile(new File([], 'photo.tiff', { type: '' }))).toBe(false);
  });

  it('rejects unsupported file contents even with an allowed extension', async () => {
    const file = new File([new Uint8Array([0x3c, 0x73, 0x76, 0x67])], 'spoof.png', { type: 'image/png' });

    await expect(validateImageFileSignature(file)).rejects.toThrow(/supported format/);
  });

  it.each(RASTER_FIXTURES)('admits the complete binary fixture $name', async (fixture) => {
    await expect(validateImageFileSignature(fixtureFile(fixture))).resolves.toBe(fixture.mimeType);
  });
});
