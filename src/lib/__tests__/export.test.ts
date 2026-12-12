import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createLayer } from '../canvas/layer';
import ExportDialog from '../components/ExportDialog.svelte';
import { editor } from '../stores/editor.svelte';
import { WEBP_UNAVAILABLE_MESSAGE } from '../utils/canvas-encoder';
import * as imageExport from '../utils/export';
import { i18n } from '../utils/i18n.svelte';
import { LIMITS } from '../utils/limits';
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
  vi.unstubAllGlobals();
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

  it('encodes the selected layer when flattening is disabled and the composite when there is no selection', async () => {
    const layer = createLayer(2, 2);
    const output = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    const encoded: { canvas: HTMLCanvasElement; width: number; height: number }[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      encoded.push({ canvas: this, width: this.width, height: this.height });
      callback(output);
    });
    const options = { ...exportOptions, format: 'png', flatten: false } as const;

    await expect(imageExport.exportImage([layer], 10, 8, { ...options, activeLayer: layer })).resolves.toBe(output);
    expect(encoded[0].canvas).toBe(layer.canvas);
    expect([layer.canvas.width, layer.canvas.height]).toEqual([2, 2]);
    await expect(imageExport.exportImage([layer], 10, 8, options)).resolves.toBe(output);
    expect(encoded[1].canvas).not.toBe(layer.canvas);
    expect([encoded[1].width, encoded[1].height]).toEqual([10, 8]);
    expect([encoded[1].canvas.width, encoded[1].canvas.height]).toEqual([0, 0]);
  });

  it('releases temporary export surfaces on encoder failure without clearing the active layer', async () => {
    const layer = createLayer(4, 3);
    let finish!: BlobCallback;
    let encoded!: HTMLCanvasElement;
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      encoded = this;
      finish = callback;
    });
    const options = { ...exportOptions, format: 'png', activeLayer: layer } as const;
    const pending = imageExport.exportImage([layer], 4, 3, { ...options, resizeWidth: 2, resizeHeight: 2 });
    expect([encoded.width, encoded.height]).toEqual([2, 2]);
    finish(null);
    await expect(pending).rejects.toThrow('could not encode');
    expect([encoded.width, encoded.height]).toEqual([0, 0]);

    const direct = imageExport.exportImage([layer], 4, 3, { ...options, flatten: false });
    expect(encoded).toBe(layer.canvas);
    finish(null);
    await expect(direct).rejects.toThrow('could not encode');
    expect([layer.canvas.width, layer.canvas.height]).toEqual([4, 3]);
  });

  it('resizes the selected layer on a separate canvas before calling the encoder', async () => {
    const layer = createLayer(4, 3);
    const output = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      expect(this).not.toBe(layer.canvas);
      expect([this.width, this.height]).toEqual([2, 2]);
      callback(output);
    });

    await expect(imageExport.exportImage([layer], 12, 9, {
      ...exportOptions, format: 'png', flatten: false, activeLayer: layer, resizeWidth: 2, resizeHeight: 2,
    })).resolves.toBe(output);
    expect(encode).toHaveBeenCalledOnce();
    expect([layer.canvas.width, layer.canvas.height]).toEqual([4, 3]);
  });

  it.each([[2, null], [null, 2], [0, 2], [2, 0]])('rejects an incomplete or zero resize of %s × %s', async (resizeWidth, resizeHeight) => {
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
    await expect(imageExport.exportImage([], 2, 2, { ...exportOptions, format: 'png', resizeWidth, resizeHeight }))
      .rejects.toThrow('Export resize dimensions are invalid.');
    expect(encode).not.toHaveBeenCalled();
  });

  it('rejects a resize over the canvas limit without calling the encoder', async () => {
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
    await expect(imageExport.exportImage([], 2, 2, {
      ...exportOptions, format: 'png', resizeWidth: LIMITS.maxCanvasDimension + 1, resizeHeight: 2,
    })).rejects.toThrow(/^Export resize is too large/);
    expect(encode).not.toHaveBeenCalled();
  });

  it('downloads the encoded blob and releases its temporary URL after the click', () => {
    const blob = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    const createUrl = vi.fn(() => 'blob:exported-image');
    const revokeUrl = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe('blob:exported-image');
      expect(this.download).toBe('export.png');
      expect(revokeUrl).not.toHaveBeenCalled();
    });

    imageExport.downloadBlob(blob, `export.${imageExport.getExtension('png')}`);

    expect(createUrl).toHaveBeenCalledExactlyOnceWith(blob);
    expect(click).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:exported-image');
  });

  it('downloads already encoded JPEG data with the .jpg extension', () => {
    const jpeg = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/jpeg')!;
    const url = bytesToDataUrl(jpeg.bytes, jpeg.mimeType);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe(url);
      expect(this.download).toBe('export.jpg');
    });
    imageExport.downloadDataUrl(url, `export.${imageExport.getExtension('jpeg')}`);
    expect(click).toHaveBeenCalledOnce();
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
