import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { addMask, createLayer } from '../canvas/layer';
import ExportDialog from '../components/ExportDialog.svelte';
import { editor } from '../stores/editor.svelte';
import type { Layer } from '../types';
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
    const layer = createLayer(2, 2);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      expect(this).toBe(layer.canvas);
      callback(new Blob([bytesToArrayBuffer(png.bytes)], { type }));
    });

    await expect(imageExport.exportImage([layer], 2, 2, { ...exportOptions, format: 'webp' }))
      .rejects.toThrow(WEBP_UNAVAILABLE_MESSAGE);
    expect([layer.canvas.width, layer.canvas.height]).toEqual([2, 2]);
  });

  it('encodes the current painted pixels of a lone full-document raster without a new canvas', async () => {
    const layer = createLayer(2, 1);
    const painted = new ImageData(new Uint8ClampedArray([78, 159, 240, 128, 0, 0, 0, 0]), 2, 1);
    layer.ctx.putImageData(painted, 0, 0);
    layer.revision++;
    const create = vi.spyOn(document, 'createElement');
    const output = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      expect(this).toBe(layer.canvas);
      expect(layer.ctx.getImageData(0, 0, 2, 1).data).toEqual(painted.data);
      callback(output);
    });

    await expect(imageExport.exportImage([layer], 2, 1, { ...exportOptions, format: 'png' })).resolves.toBe(output);
    expect(encode).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalledWith('canvas');
    expect([layer.canvas.width, layer.canvas.height]).toEqual([2, 1]);
  });

  const composites: [string, (layer: Layer) => void][] = [
    ['hidden', layer => { layer.visible = false; }],
    ['partially opaque', layer => { layer.opacity = 0.5; }],
    ['blended', layer => { layer.blendMode = 'multiply'; }],
    ['masked', layer => { addMask(layer); }],
    ['masked with the mask disabled', layer => { addMask(layer); layer.maskEnabled = false; }],
    ['clipped', layer => { layer.clipped = true; }],
    ['a pass-through clipping base', layer => { layer.clippingPassThrough = true; }],
    ['an adjustment', layer => { layer.isAdjustment = true; }],
    ['offset', layer => { layer.x = 1; }],
    ['smaller in its metadata', layer => { layer.width = 3; }],
    ['smaller in its backing canvas', layer => { layer.canvas.height = 2; }],
    ['in a non-sRGB color space', layer => {
      layer.ctx.getContextAttributes = () => ({ colorSpace: 'display-p3' });
    }],
  ];

  it.each(composites)('uses the compositor for a lone raster that is %s', async (_label, configure) => {
    const layer = createLayer(4, 3);
    configure(layer);
    const originalSize = [layer.canvas.width, layer.canvas.height];
    let flattened!: HTMLCanvasElement;
    const output = new Blob([bytesToArrayBuffer(png.bytes)], { type: png.mimeType });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback) {
      flattened = this;
      expect(this).not.toBe(layer.canvas);
      expect([this.width, this.height]).toEqual([4, 3]);
      callback(output);
    });

    await expect(imageExport.exportImage([layer], 4, 3, { ...exportOptions, format: 'png' })).resolves.toBe(output);
    expect([flattened.width, flattened.height]).toEqual([0, 0]);
    expect([layer.canvas.width, layer.canvas.height]).toEqual(originalSize);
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
    const create = vi.spyOn(document, 'createElement');
    const pending = imageExport.exportImage([layer], 4, 3, { ...options, resizeWidth: 2, resizeHeight: 2 });
    expect(create.mock.calls).toEqual([['canvas'], ['canvas']]);
    const flattened = create.mock.results[0].value;
    expect([flattened.width, flattened.height]).toEqual([0, 0]);
    expect([encoded.width, encoded.height]).toEqual([2, 2]);
    finish(null);
    await expect(pending).rejects.toThrow('could not encode');
    expect([encoded.width, encoded.height]).toEqual([0, 0]);
    expect([layer.canvas.width, layer.canvas.height]).toEqual([4, 3]);

    const borrowed = imageExport.exportImage([layer], 4, 3, options);
    expect(encoded).toBe(layer.canvas);
    finish(null);
    await expect(borrowed).rejects.toThrow('could not encode');
    expect([layer.canvas.width, layer.canvas.height]).toEqual([4, 3]);

    // A multi-layer composite owns its canvas even when the encoder fails.
    const other = createLayer(4, 3);
    other.visible = false;
    const composite = imageExport.exportImage([layer, other], 4, 3, options);
    expect(encoded).not.toBe(layer.canvas);
    expect([encoded.width, encoded.height]).toEqual([4, 3]);
    finish(null);
    await expect(composite).rejects.toThrow('could not encode');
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

  it('cancels a waiting export without closing a replacement dialog', async () => {
    editor.newCanvas(2, 2);
    vi.spyOn(imageExport, 'exportImage').mockResolvedValue(new Blob(['image']));
    const close = vi.fn();
    const download = vi.spyOn(imageExport, 'downloadBlob').mockImplementation((_blob, _name, signal) =>
      new Promise<void>((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
      }));
    const first = render(ExportDialog, { onclose: close });
    await fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    const signal = download.mock.calls[0][2]!;
    expect(signal.aborted).toBe(false);
    first.unmount();
    render(ExportDialog, { onclose: close });
    await waitFor(() => expect(signal.aborted).toBe(true));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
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
    await waitFor(() => expect(download).toHaveBeenCalledWith(blob, 'export.png', expect.any(AbortSignal)));
  });
});
