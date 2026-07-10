import type { Psd } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { readPsdBlendMode, validatePsdStructure } from '../utils/psd-import';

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
