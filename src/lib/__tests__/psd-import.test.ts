import type { Psd } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { importPsdFromBuffer, importPsdFromFile, readPsdBlendMode, validatePsdStructure } from '../utils/psd-import';
import { bytesToArrayBuffer, layeredPsdFile, minimalFlatPsd } from './binary-fixtures';

function rasterLayer(index: number) {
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
