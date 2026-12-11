import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import BatchDialog from '../components/BatchDialog.svelte';
import { defaultBatchOptions, processImageFile, type BatchOptions, type BatchFormat } from '../utils/batch';
import { WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
import * as image from '../utils/image';
import { bytesToDataUrl, fixtureFile, RASTER_FIXTURES } from './binary-fixtures';

const png = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/png')!;
const webp = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/webp')!;

afterEach(() => vi.restoreAllMocks());

describe('batch processing', () => {
  it('defaultBatchOptions has sensible defaults', () => {
    expect(defaultBatchOptions.resizeEnabled).toBe(false);
    expect(defaultBatchOptions.resizeWidth).toBe(800);
    expect(defaultBatchOptions.resizeHeight).toBe(600);
    expect(defaultBatchOptions.format).toBe('jpeg');
    expect(defaultBatchOptions.quality).toBe(90);
    expect(defaultBatchOptions.maintainAspect).toBe(true);
    expect(defaultBatchOptions.adjustmentsEnabled).toBe(false);
    expect(defaultBatchOptions.brightness).toBe(0);
    expect(defaultBatchOptions.contrast).toBe(0);
    expect(defaultBatchOptions.saturation).toBe(0);
  });

  it('BatchOptions interface accepts all valid formats', () => {
    const png: BatchFormat = 'png';
    const jpeg: BatchFormat = 'jpeg';
    const webp: BatchFormat = 'webp';
    expect(png).toBe('png');
    expect(jpeg).toBe('jpeg');
    expect(webp).toBe('webp');
  });

  it('BatchOptions can be cloned from defaults', () => {
    const opts: BatchOptions = { ...defaultBatchOptions, resizeEnabled: true, resizeWidth: 100 };
    expect(opts.resizeEnabled).toBe(true);
    expect(opts.resizeWidth).toBe(100);
    expect(defaultBatchOptions.resizeEnabled).toBe(false);
  });

  it('BatchResult success and error shapes', () => {
    const success = { filename: 'test.png', blob: new Blob([]), success: true };
    const failure = { filename: 'bad.png', blob: new Blob([]), success: false, error: 'some error' };
    expect(success.success).toBe(true);
    expect(failure.success).toBe(false);
    expect(failure.error).toBeDefined();
  });

  it('rejects spoofed image contents before batch decoding', async () => {
    const file = new File([new Uint8Array([0x3c, 0x73, 0x76, 0x67])], 'spoof.png', { type: 'image/png' });

    const result = await processImageFile(file, defaultBatchOptions);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/supported format/);
  });

  it('disables only the WebP option when the canvas probe falls back to PNG', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(bytesToDataUrl(png.bytes, png.mimeType));
    render(BatchDialog, { onclose: vi.fn() });

    expect(screen.getByRole('option', { name: 'WebP' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'PNG' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'JPEG' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Format' })).toHaveAccessibleDescription(WEBP_UNAVAILABLE_MESSAGE);
  });

  it('allows WebP when the canvas probe returns that MIME type', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(bytesToDataUrl(webp.bytes, webp.mimeType));
    render(BatchDialog, { onclose: vi.fn() });

    expect(screen.getByRole('option', { name: 'WebP' })).toBeEnabled();
    expect(screen.queryByText(WEBP_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
  });

  it('returns a failed result without a downloadable blob when WebP is substituted with PNG', async () => {
    const img = new Image(2, 2);
    vi.spyOn(image, 'loadImageFromFile').mockResolvedValue(img);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(fixtureFile(png));
    });

    const result = await processImageFile(fixtureFile(png), { ...defaultBatchOptions, format: 'webp' });

    expect(toBlob.mock.calls[0][1]).toBe('image/webp');
    expect(result.success).toBe(false);
    expect(result.blob.size).toBe(0);
    expect(result.filename).toBe(png.name);
    expect(result.error).toBe(WEBP_UNAVAILABLE_MESSAGE);
  });
});
