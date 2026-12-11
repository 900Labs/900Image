import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ExportDialog from '../components/ExportDialog.svelte';
import { editor } from '../stores/editor.svelte';
import { WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
import * as imageExport from '../utils/export';
import { i18n } from '../utils/i18n.svelte';
import { bytesToArrayBuffer, bytesToDataUrl, RASTER_FIXTURES } from './binary-fixtures';

const png = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/png')!;
const exportOptions = {
  quality: 85,
  flatten: true,
  activeLayer: null,
  resizeWidth: null,
  resizeHeight: null,
};

afterEach(() => {
  i18n.setLocale('en');
  vi.restoreAllMocks();
});

describe('image export', () => {
  it.each(['png', 'jpeg', 'webp'] satisfies imageExport.ExportFormat[])('requests browser encoding for %s', async (format) => {
    const fixture = RASTER_FIXTURES.find(({ mimeType }) => mimeType === `image/${format}`)!;
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(new Blob([bytesToArrayBuffer(fixture.bytes)], { type: fixture.mimeType }));
    });

    const blob = await imageExport.exportImage([], 2, 2, {
      ...exportOptions,
      format,
    });

    expect(blob.type).toBe(`image/${format}`);
    expect(toBlob).toHaveBeenCalledOnce();
    expect(toBlob.mock.calls[0][1]).toBe(`image/${format}`);
    expect(toBlob.mock.calls[0][2]).toBe(format === 'png' ? undefined : 0.85);
  });

  it.each(['image/png', 'image/webp'])('rejects PNG bytes returned for WebP with MIME type %s', async (type) => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(new Blob([bytesToArrayBuffer(png.bytes)], { type }));
    });

    await expect(imageExport.exportImage([], 2, 2, { ...exportOptions, format: 'webp' }))
      .rejects.toThrow(WEBP_UNAVAILABLE_MESSAGE);
  });

  it('disables WebP and explains the alternatives when the probe returns PNG', async () => {
    const probe = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      expect([this.width, this.height]).toEqual([1, 1]);
      return bytesToDataUrl(png.bytes, png.mimeType);
    });

    render(ExportDialog);
    expect(probe).toHaveBeenCalledWith('image/webp');
    const webp = screen.getByRole('button', { name: 'WEBP' });
    expect(webp).toBeDisabled();
    expect(webp).toHaveAccessibleDescription(WEBP_UNAVAILABLE_MESSAGE);
    expect(screen.getByRole('button', { name: 'PNG' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'JPEG' })).toBeEnabled();

    i18n.setLocale('fr');
    await waitFor(() => {
      expect(webp).toHaveAccessibleDescription('Ce navigateur n’a pas pu exporter en WebP. Choisissez PNG ou JPEG.');
    });
  });

  it('names the download using the format selected when encoding started', async () => {
    let finishEncoding: BlobCallback | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      finishEncoding = callback;
    });
    const download = vi.spyOn(imageExport, 'downloadBlob').mockImplementation(() => {});
    editor.newCanvas(2, 2);
    render(ExportDialog);
    await fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await fireEvent.click(screen.getByRole('button', { name: 'JPEG' }));

    const blob = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    finishEncoding!(blob);
    await waitFor(() => expect(download).toHaveBeenCalledWith(blob, 'export.png'));
  });
});
