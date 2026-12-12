import { getLayerMaskImageData, readPsd, writePsd, type Layer as PsdLayer, type LayerMaskData } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import type { Layer } from '../types';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer, validatePsdStructure } from '../utils/psd-import';
import { decodeZipMask } from '../utils/psd-mask';

describe('PSD 8-bit ZIP mask channels', () => {
  const samples = [120, 10, 250, 17, 255, 1];
  const unpredicted = Uint8Array.of(120, 156, 171, 224, 250, 37, 248, 159, 17, 0, 9, 34, 2, 142);
  const predicted = Uint8Array.of(120, 156, 171, 152, 244, 65, 240, 29, 19, 0, 11, 129, 2, 252);

  it.each([[false, unpredicted], [true, predicted]] as const)('restores raster samples with prediction=%s', async (prediction, channel) => {
    const result = await decodeZipMask(channel, 3, 2, prediction);
    expect(result).toMatchObject({ width: 3, height: 2 });
    expect([...result.data]).toEqual(samples.flatMap(sample => [sample, sample, sample, 255]));
  });

  it.each([2, 4])('rejects inflated sizes different from the declared %i-by-2 bounds', async (width) => {
    await expect(decodeZipMask(unpredicted, width, 2, false)).rejects.toThrow(/size does not match/);
  });

  it('rejects a truncated ZIP stream even when the expected pixels were produced', async () => {
    await expect(decodeZipMask(unpredicted.subarray(0, -2), 3, 2, false)).rejects.toThrow();
  });
});

function pixels(width: number, height: number, gray?: number[]): ImageData {
  const image = new ImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const value = gray?.[i] ?? 255;
    image.data.set([value, value, value, 255], i * 4);
  }
  return image;
}

function rowMask(gray: number[], settings: LayerMaskData = {}): LayerMaskData {
  return { ...settings, imageData: pixels(gray.length, 1, gray) };
}

function alphas(layer: Layer): number[] {
  const { data } = layer.maskCtx!.getImageData(0, 0, layer.width, layer.height);
  return [...data].filter((_, i) => i % 4 === 3);
}

describe('PSD group masks', () => {
  it('decodes an actual group channel and projects its document bounds and default to an editable leaf', async () => {
    const bytes = writePsd({ width: 10, height: 10, children: [{
      name: 'Group', left: 7, top: 8, blendMode: 'pass through',
      mask: rowMask([0, 96], { left: 4, top: 3, defaultColor: 255 }),
      children: [{ name: 'Leaf', left: 3, top: 3, imageData: pixels(4, 2) }],
    }] });
    const group = readPsd(bytes, { useRawData: true }).children![0];
    expect(group.rawData!.channels.some(channel => channel.id === -2 && channel.data?.length)).toBe(true);
    expect([...getLayerMaskImageData(group)!.data]).toEqual([0, 0, 0, 255, 96, 96, 96, 255]);

    const { layers: [leaf], notice } = await importPsdFromBuffer(bytes);
    expect(leaf).toMatchObject({ name: 'Group/Leaf', x: 3, y: 3, width: 4, height: 2, maskEnabled: true });
    expect(alphas(leaf)).toEqual([255, 0, 96, 255, 255, 255, 255, 255]);
    expect(notice).toBeUndefined();
  });

  it('intersects nested relative group masks with an enabled leaf mask at the leaf position', async () => {
    const bytes = writePsd({ width: 10, height: 10, children: [{
      name: 'Outer', left: 2, top: 2, blendMode: 'pass through',
      mask: rowMask([0, 128, 255, 128], { left: -1, positionRelativeToLayer: true }),
      children: [{
        name: 'Inner', left: 4, top: 4, hidden: true, blendMode: 'pass through',
        mask: rowMask([128, 0], { left: -2, top: -2, defaultColor: 255, positionRelativeToLayer: true }),
        children: [{
          name: 'Leaf', left: 2, top: 2, imageData: pixels(3, 1),
          mask: rowMask([128, 128, 204], { positionRelativeToLayer: true }),
        }],
      }],
    }] });
    const { layers: [leaf] } = await importPsdFromBuffer(bytes);
    expect(leaf).toMatchObject({ visible: false, maskEnabled: true });
    expect(alphas(leaf)).toEqual([32, 0, 102]);
  });

  it('skips disabled groups and uses only active coverage when the leaf mask is disabled', async () => {
    const mask = rowMask([80, 140]);
    const disabled = rowMask([0, 128], { disabled: true });
    const bytes = writePsd({ width: 2, height: 1, children: [
      { name: 'Disabled group', blendMode: 'pass through', mask: disabled, realMask: mask,
        children: [{ imageData: pixels(2, 1), mask: disabled }] },
      { name: 'Active group', blendMode: 'pass through', mask,
        children: [{ imageData: pixels(2, 1), mask: disabled }] },
    ] });
    const { layers: [unaffected, inherited] } = await importPsdFromBuffer(bytes);
    expect(unaffected.maskEnabled).toBe(false);
    expect(alphas(unaffected)).toEqual([0, 128]);
    expect(inherited.maskEnabled).toBe(true);
    expect(alphas(inherited)).toEqual([80, 140]);
  });

  it.each([false, true])('uses a lone real channel only when the vector mask is disabled (%s)', async (disable) => {
    const bytes = writePsd({ width: 2, height: 1, children: [{
      name: 'Group', blendMode: 'pass through', vectorMask: { paths: [], disable },
      realMask: rowMask([0, 200]), children: [{ imageData: pixels(2, 1) }],
    }] });
    const { layers: [leaf] } = await importPsdFromBuffer(bytes);
    expect(leaf.maskEnabled).toBe(disable);
    if (disable) expect(alphas(leaf)).toEqual([0, 200]);
    else expect(leaf.mask).toBeNull();
  });

  it('applies shared group alpha on the base and keeps unique subgroup alpha on external clips', async () => {
    const bytes = writePsd({ width: 2, height: 1, children: [{
      name: 'Outer', blendMode: 'pass through', mask: rowMask([128, 96]), children: [
        { name: 'Base', imageData: pixels(2, 1), mask: rowMask([128, 255]) },
        { name: 'Clip', clipping: true, imageData: pixels(2, 1) },
        { name: 'Subgroup', blendMode: 'pass through', clipping: true, mask: rowMask([0, 140]),
          children: [{ name: 'Unique clip', imageData: pixels(2, 1) }] },
      ],
    }] });
    const { layers: [base, clip, subgroup] } = await importPsdFromBuffer(bytes);
    expect(base.clipped).toBe(false);
    expect(alphas(base)).toEqual([64, 96]);
    expect(clip).toMatchObject({ clipped: true, mask: null });
    expect(subgroup.clipped).toBe(true);
    expect(alphas(subgroup)).toEqual([0, 140]);
  });

  it.each([
    { soft: true, overlap: true, notice: 'approximate' },
    { soft: true, overlap: false, notice: undefined },
    { soft: false, overlap: true, notice: undefined },
  ])('intersects layers independently and reports overlap only with soft coverage ($soft, $overlap)', async ({ soft, overlap, notice }) => {
    const middle = soft ? 128 : 255;
    const bytes = writePsd({ width: 4, height: 1, children: [{
      name: 'Group', blendMode: 'pass through', mask: rowMask([255, middle, 0, 255]), children: [
        { name: 'Base one', imageData: pixels(2, 1) },
        { name: 'Base two', left: overlap ? 1 : 2, imageData: pixels(2, 1) },
      ],
    }] });
    const result = await importPsdFromBuffer(bytes);
    expect(result.notice).toBe(notice);
    expect(result.layers.map(alphas)).toEqual([[255, middle], overlap ? [middle, 0] : [0, 255]]);
  });
});

function markedRaster(width: number, height: number, bitsPerChannel = 8): PsdLayer {
  return {
    right: width, bottom: height,
    rawData: { colorMode: 3, large: false, bitsPerChannel, channels: [{ id: 0, compression: 0, data: Uint8Array.of(255) }] },
  };
}

function markedGroup(children: PsdLayer[], width: number, height: number, bitsPerChannel = 8): PsdLayer {
  return {
    children, mask: { right: width, bottom: height },
    rawData: { colorMode: 3, large: false, bitsPerChannel, channels: [{ id: -2, compression: 0, data: Uint8Array.of(255) }] },
  };
}

describe('PSD group mask admission', () => {
  it('decodes only the admitted channel when a group repeats a mask ID', async () => {
    const group = markedGroup([{ imageData: pixels(1, 1) }], 1, 1);
    group.rawData!.channels.push({ id: -2, compression: 0, data: Uint8Array.of(32) });
    const bytes = writePsd({ width: 1, height: 1, children: [group] });
    const { layers: [leaf] } = await importPsdFromBuffer(bytes);
    expect(alphas(leaf)).toEqual([255]);
  });

  it('charges a shared decoded channel once, with its source bit depth', () => {
    const leaves = [markedRaster(4000, 2000, 16), markedRaster(4000, 2000, 16)];
    const group = markedGroup(leaves, 4000, 4000, 16);
    const psd = { width: 4000, height: 4000, children: [group] };
    expect(() => validatePsdStructure(psd)).not.toThrow();
    leaves.push(markedRaster(2000, 2000, 16));
    expect(() => validatePsdStructure(psd)).toThrow(/decoded image memory/);
  });

  it('charges per-base retained masks and counts shared clipping coverage only on the base', () => {
    const leaves = Array.from({ length: 3 }, () => markedRaster(4000, 4000));
    const psd = { width: 4000, height: 4000, children: [markedGroup(leaves, 1, 1)] };
    expect(() => validatePsdStructure(psd)).toThrow(/decoded image memory/);
    leaves[1].clipping = leaves[2].clipping = true;
    expect(() => validatePsdStructure(psd)).not.toThrow();
  });

  it('rejects oversized active group mask bounds and ignores those of disabled masks', () => {
    const group = markedGroup([markedRaster(1, 1)], LIMITS.maxCanvasDimension + 1, 1);
    const psd = { width: 2, height: 2, children: [group] };
    expect(() => validatePsdStructure(psd)).toThrow(/PSD mask .* too large/);
    group.mask!.disabled = true;
    expect(() => validatePsdStructure(psd)).not.toThrow();
  });
});
