import type { Layer as PsdLayer } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import { canCheckVectorCoverage, matchesVectorCoverage } from '../utils/psd-vector-coverage';

function shape(overrides: Partial<PsdLayer> = {}): PsdLayer {
  return {
    rawData: { colorMode: 3, bitsPerChannel: 8, channels: [], large: false },
    vectorFill: { type: 'color', color: { r: 200, g: 0, b: 0 } },
    vectorMask: { paths: [{ open: false, knots: [], fillRule: 'even-odd' }] },
    mask: { fromVectorData: true },
    ...overrides,
  };
}

function pixels(width: number, height: number, values: number[], channel: 0 | 3): ImageData {
  const image = new ImageData(width, height);
  values.forEach((value, i) => { image.data[i * 4 + channel] = value; });
  return image;
}

describe('PSD duplicate vector coverage', () => {
  it('matches projected document and layer-relative masks including their outside defaults', () => {
    const layer = createLayer(3, 3, 'Shape', 10, 20);
    layer.ctx.putImageData(pixels(3, 3, [0, 0, 0, 0, 128, 200, 0, 32, 255], 3), 0, 0);
    const source = shape({
      left: 10, top: 20,
      mask: { fromVectorData: true, left: 11, top: 21, defaultColor: 0 },
      realMask: { left: 1, top: 0, positionRelativeToLayer: true, defaultColor: 255 },
    });
    const primary = pixels(2, 2, [64, 200, 32, 255], 0);
    const real = pixels(1, 2, [7, 127], 0);

    expect(matchesVectorCoverage(layer, source, primary, real)).toBe(true);
    expect(matchesVectorCoverage(layer, source, primary)).toBe(false);
    primary.data[12] = 254;
    expect(matchesVectorCoverage(layer, source, primary, real)).toBe(false);
  });

  it('requires a duplicate partial edge with or without a disabled user mask', () => {
    const layer = createLayer(2, 1);
    layer.ctx.putImageData(pixels(2, 1, [255, 128], 3), 0, 0);
    const primary = pixels(2, 1, [255, 128], 0);
    expect(matchesVectorCoverage(layer, shape(), primary)).toBe(true);
    expect(matchesVectorCoverage(layer, shape({ realMask: { disabled: true } }), primary)).toBe(true);

    layer.ctx.putImageData(pixels(2, 1, [255, 0], 3), 0, 0);
    expect(matchesVectorCoverage(layer, shape(), pixels(2, 1, [255, 0], 0))).toBe(false);
  });

  it('rejects unsupported or inactive shape metadata', () => {
    expect(canCheckVectorCoverage(shape())).toBe(true);
    expect(canCheckVectorCoverage(shape({ mask: { fromVectorData: false } }))).toBe(false);
    expect(canCheckVectorCoverage(shape({ realMask: { fromVectorData: true } }))).toBe(false);
    expect(canCheckVectorCoverage(shape({ realMask: { userMaskFeather: 1 } }))).toBe(false);
    expect(canCheckVectorCoverage(shape({ vectorStroke: { strokeEnabled: true } }))).toBe(false);
    expect(canCheckVectorCoverage(shape({ rawData: { ...shape().rawData!, bitsPerChannel: 16 } }))).toBe(false);
  });

  it('ignores a feather on an empty white user mask only for exact vector coverage', () => {
    const layer = createLayer(2, 1);
    layer.ctx.putImageData(pixels(2, 1, [64, 128], 3), 0, 0);
    const realMask = { defaultColor: 255, left: 0, top: 0, right: 0, bottom: 0 };
    const source = shape({ mask: { fromVectorData: true, userMaskFeather: 2 }, realMask });
    const primary = pixels(2, 1, [64, 128], 0);
    expect(matchesVectorCoverage(layer, source, primary)).toBe(true);
    expect(matchesVectorCoverage(layer, source, pixels(2, 1, [64, 127], 0))).toBe(false);
    expect(canCheckVectorCoverage({ ...source, realMask: { ...realMask, defaultColor: 0 } })).toBe(false);
    expect(canCheckVectorCoverage({ ...source, mask: { ...source.mask, vectorMaskFeather: 1 } })).toBe(false);
    source.rawData!.channels.push({ id: -3, compression: 0, data: Uint8Array.of(255) });
    expect(canCheckVectorCoverage(source)).toBe(false);
  });

  it('verifies a compound shape with effects only when there is no active user mask', () => {
    const [path] = shape().vectorMask!.paths;
    const compound = shape({ effects: {}, vectorMask: { paths: [path, path] } });
    const layer = createLayer(2, 1);
    layer.ctx.putImageData(pixels(2, 1, [64, 128], 3), 0, 0);
    expect(matchesVectorCoverage(layer, compound, pixels(2, 1, [64, 128], 0))).toBe(true);
    expect(matchesVectorCoverage(layer, compound, pixels(2, 1, [64, 127], 0))).toBe(false);
    expect(canCheckVectorCoverage({ ...compound, realMask: {} })).toBe(false);
  });

  it('uses bounded reads and rejects mismatches beyond the first strip', () => {
    const layer = createLayer(1024, 130);
    const read = vi.spyOn(layer.ctx, 'getImageData').mockImplementation((_x, y, width, height) => {
      const strip = new ImageData(width, height);
      strip.data[3] = y === 0 ? 128 : 255;
      return strip;
    });

    expect(matchesVectorCoverage(layer, shape(), pixels(1, 1, [128], 0))).toBe(false);
    expect(read.mock.calls).toEqual([[0, 0, 1024, 128], [0, 128, 1024, 2]]);
  });
});
