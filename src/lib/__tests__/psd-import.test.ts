import { writePsd, type Layer as PsdLayer, type Psd } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer, importPsdFromFile, readPsdBlendMode, validatePsdStructure } from '../utils/psd-import';
import { bytesToArrayBuffer, layeredPsdFile, minimalFlatPsd, RASTER_FIXTURES } from './binary-fixtures';

function rasterLayer(index: number): PsdLayer {
  return {
    name: `Layer ${index}`,
    left: 0,
    top: 0,
    right: 4_000,
    bottom: 4_000,
    rawData: {
      colorMode: 3,
      bitsPerChannel: 8,
      channels: [],
      large: false,
    },
  };
}

describe('PSD import admission', () => {
  it('imports a complete flat RGB PSD binary through the buffer path', async () => {
    const fixture = minimalFlatPsd();
    const result = await importPsdFromBuffer(bytesToArrayBuffer(fixture));

    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.layers).toHaveLength(1);
    expect(result.layers[0].name).toBe('Background');
  });

  it('imports a complete flat RGB PSD file after header admission', async () => {
    const fixture = minimalFlatPsd();
    const file = new File([bytesToArrayBuffer(fixture)], 'red-2x2.psd', { type: 'image/vnd.adobe.photoshop' });

    await expect(importPsdFromFile(file)).resolves.toMatchObject({ width: 2, height: 2 });
  });

  it('rejects an incomplete header and non-PSD bytes before reading the file body', async () => {
    const truncated = new File([bytesToArrayBuffer(minimalFlatPsd().slice(0, 25))], 'incomplete.psd');
    const png = RASTER_FIXTURES.find(({ mimeType }) => mimeType === 'image/png')!;
    const wrongFormat = new File([bytesToArrayBuffer(png.bytes)], 'different-format.psd');
    const readTruncated = vi.spyOn(truncated, 'arrayBuffer');
    const readWrongFormat = vi.spyOn(wrongFormat, 'arrayBuffer');

    await expect(importPsdFromFile(truncated)).rejects.toThrow('PSD file is incomplete.');
    await expect(importPsdFromFile(wrongFormat)).rejects.toThrow('File is not a valid PSD.');
    expect(readTruncated).not.toHaveBeenCalled();
    expect(readWrongFormat).not.toHaveBeenCalled();
  });

  it('rejects oversized canvas dimensions during header admission', async () => {
    const bytes = bytesToArrayBuffer(minimalFlatPsd());
    new DataView(bytes).setUint32(18, LIMITS.maxCanvasDimension + 1);
    const file = new File([bytes], 'wide.psd');
    const read = vi.spyOn(file, 'arrayBuffer');

    await expect(importPsdFromFile(file)).rejects.toThrow(/^PSD canvas is too large/);
    expect(read).not.toHaveBeenCalled();
  });

  it('imports a layered PSD with stacking order, positioned layers, opacity, and raster mask alpha', async () => {
    const result = await importPsdFromFile(layeredPsdFile());

    expect(result.width).toBe(12);
    expect(result.height).toBe(10);
    expect(result.layers).toMatchObject([
      { name: 'Red base', x: 0, y: 0, width: 12, height: 10, visible: true, opacity: 1, blendMode: 'normal', mask: null },
      { name: 'Blue overlay', x: 3, y: 2, width: 6, height: 5, visible: true, opacity: 128 / 255, blendMode: 'normal', maskEnabled: true },
      { name: 'Hidden marker', x: 8, y: 1, width: 2, height: 2, visible: false, opacity: 192 / 255, blendMode: 'screen', mask: null },
    ]);
    const overlay = result.layers[1];
    expect(overlay.mask).toMatchObject({ width: 6, height: 5 });
    const mask = overlay.maskCtx!.getImageData(0, 0, 6, 5).data;
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 6; x++) expect(mask[(y * 6 + x) * 4 + 3]).toBe(x < 3 ? 255 : 0);
    }
  });

  it('preserves a nested layer name and clips a disabled layer-relative mask to the layer bounds', async () => {
    const imageData = new ImageData(4, 3);
    imageData.data.fill(255);
    const mask = new ImageData(4, 3);
    for (let i = 0; i < 12; i++) {
      const grayscale = (i + 1) * 8;
      mask.data.set([grayscale, grayscale, grayscale, 255], i * 4);
    }
    const fixture = writePsd({ width: 8, height: 8, children: [{ name: 'Group', children: [
      { name: 'Empty layer' },
      {
        left: 3, top: 2, imageData,
        mask: { left: -1, top: -1, positionRelativeToLayer: true, disabled: true, defaultColor: 255, imageData: mask },
      },
    ] }] });

    const { layers } = await importPsdFromBuffer(fixture);

    expect(layers).toMatchObject([{ name: 'Group/Layer', x: 3, y: 2, width: 4, height: 3, maskEnabled: false }]);
    expect(layers[0].mask).toMatchObject({ width: 4, height: 3 });
    const strip = layers[0].maskCtx!.getImageData(0, 0, 3, 2).data;
    expect([...strip].filter((_, index) => index % 4 === 3)).toEqual([48, 56, 64, 80, 88, 96]);
  });

  it('allows supported blend modes', () => {
    expect(readPsdBlendMode('multiply')).toBe('multiply');
    expect(readPsdBlendMode('screen')).toBe('screen');
  });

  it('falls back to normal for unknown blend modes', () => {
    expect(readPsdBlendMode('__proto__')).toBe('normal');
    expect(readPsdBlendMode('linear-burn')).toBe('normal');
    expect(readPsdBlendMode(undefined)).toBe('normal');
  });

  it('accepts decoded layer pixels at the document budget boundary', () => {
    const psd = {
      width: 4_000,
      height: 4_000,
      children: Array.from({ length: 4 }, (_, index) => rasterLayer(index)),
    } as unknown as Psd;

    expect(() => validatePsdStructure(psd)).not.toThrow();
  });

  it('does not charge the budget for layers without pixels or masks without pixels', () => {
    const layers = Array.from({ length: 4 }, (_, index) => ({ ...rasterLayer(index), mask: {} }));
    const { rawData } = rasterLayer(0);
    const psd: Psd = { width: 4_000, height: 4_000, children: [
      { name: 'Layer without channels', left: 0, top: 0, right: 4_000, bottom: 4_000 },
      { name: 'Layer without bounds', rawData },
      { name: 'Layer without height', left: 0, top: 0, right: 4_000, bottom: 0, rawData },
      ...layers,
    ] };

    expect(() => validatePsdStructure(psd)).not.toThrow();
  });

  it('rejects decoded layer pixels beyond the document budget', () => {
    const psd = {
      width: 4_000,
      height: 4_000,
      children: Array.from({ length: 5 }, (_, index) => rasterLayer(index)),
    } as unknown as Psd;

    expect(() => validatePsdStructure(psd)).toThrow(/decoded image memory/);
  });

  it('counts the layer-sized retained mask even when the PSD mask bounds are small', () => {
    const children = Array.from({ length: 4 }, (_, index) => rasterLayer(index));
    const psd = {
      width: 4_000,
      height: 4_000,
      children: [{ ...children[0], mask: { left: 0, top: 0, right: 1, bottom: 1 } }, ...children.slice(1)],
    } as unknown as Psd;

    expect(() => validatePsdStructure(psd)).toThrow(/decoded image memory/);
  });

  it('charges a real PSD mask to the decoded-memory budget', () => {
    const children = Array.from({ length: 4 }, (_, index) => rasterLayer(index));
    children[3].realMask = { left: 0, top: 0, right: 4_000, bottom: 4_000 };

    expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children }))
      .toThrow(/^PSD real mask "Layer 3" needs too much decoded image memory/);
  });

  it('rejects excessive group nesting before bitmap decode', () => {
    let child: unknown = rasterLayer(0);
    for (let depth = 0; depth < 22; depth++) {
      child = { name: `Group ${depth}`, children: [child] };
    }
    const psd = {
      width: 100,
      height: 100,
      children: [child],
    } as unknown as Psd;

    expect(() => validatePsdStructure(psd)).toThrow(/nesting is too deep/);
  });
});
