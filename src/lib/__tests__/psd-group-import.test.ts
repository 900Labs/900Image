import * as psd from 'ag-psd';
import type { Layer as PsdLayer } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer } from '../utils/psd-import';

function pixels() {
  const data = new ImageData(2, 2);
  data.data.fill(255);
  return data;
}

const paint = (name = 'Paint'): PsdLayer => ({ name, imageData: pixels() });
const invert = (): PsdLayer => ({ name: 'Invert', adjustment: { type: 'invert' } });
function group(name = 'Art'): PsdLayer {
  return { name, blendMode: 'screen', children: [
    { name: 'Inner', blendMode: 'normal', children: [paint('Under'), invert()] },
    paint('Over'), invert(),
  ] };
}

const load = (...children: PsdLayer[]) => importPsdFromBuffer(psd.writePsd({ width: 4, height: 4, children }));

function pair(): PsdLayer {
  return {
    ...paint('Rectangle'), clipping: true, effects: { stroke: (['inside', 'outside'] as const).map(position => ({
      enabled: true, fillType: 'color', position, size: { units: 'Pixels', value: 1 },
      opacity: 1, blendMode: 'normal', color: { r: 0, g: 0, b: 255 },
    })) },
  };
}

describe('isolated PSD group import', () => {
  it('keeps sibling groups independent, preserves original leaves and the foreground', async () => {
    const { layers, notice } = await load(paint('Background'), group(), group('Other'), paint('Foreground'));
    expect(notice).toBe('approximate');
    expect(layers.map(l => [l.name, l.visible, l.blendMode])).toEqual([
      ['Background', true, 'normal'], ['Art/Inner/Under', false, 'normal'], ['Art/Over', false, 'normal'],
      ['Art / Composite', true, 'screen'], ['Other/Inner/Under', false, 'normal'], ['Other/Over', false, 'normal'],
      ['Other / Composite', true, 'screen'], ['Foreground', true, 'normal'],
    ]);
    expect(layers[1]).toMatchObject({ width: 2, height: 2, opacity: 1 });
    expect(layers[3]).toMatchObject({ width: 4, height: 4 });
    expect(layers[3].clipped).toBeFalsy();
  });

  it('keeps the normal leaf fallback if any visible part of the scope is unsupported', async () => {
    const variants: PsdLayer[] = [
      { opacity: 0.6 }, { blendMode: 'multiply' }, { clipping: true },
    ];
    for (const change of variants) {
      const fixture = group();
      Object.assign(fixture.children![0], change);
      const { layers } = await load(fixture);
      expect(layers).toHaveLength(2);
      expect(layers[1]).toMatchObject({ name: 'Art/Over', visible: true });
    }
  });

  it('never promotes an outer group to a new clipping base', async () => {
    const { layers } = await load(group(), { ...paint('Follower'), clipping: true });
    expect(layers).toHaveLength(3);
    expect(layers[0].visible).toBe(true);
    expect(layers[1].visible).toBe(true);
    expect(layers[2].visible).toBe(false);
  });

  it('keeps a supported group mask separate from the local paint input', async () => {
    const fixture = group();
    const inner = fixture.children![0];
    inner.mask = { imageData: pixels() };
    const accepted = await load(fixture);
    expect(accepted.layers[0]).toMatchObject({ maskEnabled: true, visible: false });
    expect(accepted.layers[2].name).toBe('Art / Composite');

    inner.children![0].mask = { imageData: pixels() };
    const combined = await load(fixture);
    expect(combined.layers.map(l => l.visible)).toEqual([true, true]);
  });

  it('keeps a damaged adjustment mask from exposing an unmasked composite', async () => {
    const fixture = group();
    fixture.children![2].mask = { imageData: pixels() };
    const decoder = vi.spyOn(psd, 'getLayerMaskImageData').mockImplementation(() => { throw Error('unreadable mask'); });
    try {
      const { layers, notice } = await load(fixture);
      expect(decoder).toHaveBeenCalledOnce();
      expect(notice).toBe('approximate');
      expect(layers.map(l => l.visible)).toEqual([true, true]);
    } finally {
      decoder.mockRestore();
    }
  });

  it('requires room for all original layers plus a complete group copy and its strips', async () => {
    const original = LIMITS.maxDecodedDocumentBytes;
    try {
      // Two retained 2x2 rasters, a 4x4 copy and two Float32 strips with paint/mask scratch.
      const bytes = 2 * 16 + 64 + 16 * (2 * 16 + 8) + 4;
      for (const value of [bytes - 1, bytes]) {
        Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value });
        const { layers } = await load(group());
        expect(layers.map(l => l.visible)).toEqual(value === bytes ? [false, false, true] : [true, true]);
      }
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: original });
    }
  });

  it('reserves original layers ahead of group copies and both strokes together', async () => {
    const others = Array.from({ length: LIMITS.maxLayers - 2 }, () => paint());
    const full = await load(group(), ...others);
    expect(full.layers).toHaveLength(LIMITS.maxLayers);
    expect(full.layers.every(l => l.visible)).toBe(true);
    const spare = await load(paint('Base'), pair(), ...others.slice(1));
    expect(spare.layers).toHaveLength(LIMITS.maxLayers - 1);
    expect(spare.layers[1]).toMatchObject({ name: 'Rectangle', clipped: true, visible: true });
    expect(spare.layers.some(l => l.name.endsWith(' / Stroke'))).toBe(false);
  });

  it('does not attach strokes to a flattened group leaf or a base with conditional coverage', async () => {
    const indirect = await load({ name: 'Group', blendMode: 'normal', children: [paint()] }, pair());
    expect(indirect.layers).toHaveLength(2);
    const original = psd.readPsd;
    const reader = vi.spyOn(psd, 'readPsd').mockImplementation((...args) => {
      const file = original(...args);
      file.children![0].blendingRanges = {
        compositeGrayBlendSource: [0, 0, 100, 120],
        compositeGraphBlendDestinationRange: [0, 0, 255, 255],
        ranges: [],
      };
      return file;
    });
    try {
      const conditional = await load(paint(), pair());
      expect(conditional.layers).toHaveLength(2);
      expect(conditional.layers[1].clipped).toBe(true);
    } finally {
      reader.mockRestore();
    }
  });

  it('inserts the pair below subsequent clips without stealing their base', async () => {
    const { layers } = await load(paint('Base'), pair(), { ...paint('Final'), clipping: true }, paint('Next'));
    expect(layers.map(l => [l.name, l.clipped])).toEqual([
      ['Base', false], ['Rectangle / Stroke', true], ['Rectangle', true],
      ['Rectangle / Stroke', true], ['Final', true], ['Next', false],
    ]);
    expect(layers[1].width).toBe(4);
    expect(layers[3].width).toBe(2);
  });
});
