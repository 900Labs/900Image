import { getLayerMaskImageData, readPsd, writePsd, type Layer as PsdLayer, type LayerMaskData } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Layer } from '../types';
import { createLayer } from '../canvas/layer';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer, validatePsdStructure } from '../utils/psd-import';
import { balanceGroupMask, decodeZipMask, projectPsdMask, validPsdMaskRle } from '../utils/psd-mask';

describe('PSD 8-bit PackBits mask channels', () => {
  it.each([false, true])('validates ag-psd channels with the parsed PSB flag %s', (large) => {
    const bytes = writePsd({ width: 3, height: 2, children: [{
      imageData: pixels(3, 2), mask: { imageData: pixels(3, 2, [0, 0, 0, 42, 84, 126]) },
    }] }, { psb: large });
    const layer = readPsd(bytes, { useRawData: true }).children![0];
    const { large: parsedLarge, channels } = layer.rawData!;
    const mask = channels.find(channel => channel.id === -2)!;
    expect(parsedLarge).toBe(large);
    expect(mask.compression).toBe(1);
    expect(validPsdMaskRle(mask.data!, 3, 2, parsedLarge)).toBe(true);
    expect(validPsdMaskRle(mask.data!, 3, 2, !parsedLarge)).toBe(false);
  });

  it('accepts no-op packets and reads only the selected channel view', () => {
    const backing = Uint8Array.of(255, 0, 5, 0, 4, 128, 1, 25, 50, 128, 255, 90, 128, 128, 255);
    expect(validPsdMaskRle(backing.subarray(1, -1), 2, 2, false)).toBe(true);
    expect(validPsdMaskRle(backing, 2, 2, false)).toBe(false);
  });

  it.each([
    ['truncated row table', [0, 2, 0], 2],
    ['row outside the channel', [0, 3, 255, 90], 1],
    ['literal crossing its row boundary', [0, 2, 0, 2, 1, 25, 255, 90], 2],
    ['run without a value', [0, 1, 255], 1],
    ['row decoding too long', [0, 2, 254, 90], 1],
    ['row decoding too short', [0, 2, 0, 90], 1],
    ['trailing channel bytes', [0, 2, 255, 90, 128], 1],
  ] as const)('rejects %s', (_label, payload, rows) => {
    expect(validPsdMaskRle(Uint8Array.from(payload), 2, rows, false)).toBe(false);
  });

  it('rejects a PSB row length with its high bit set and invalid dimensions', () => {
    const oversized = Uint8Array.of(128, 0, 0, 2, 255, 90);
    expect(validPsdMaskRle(oversized, 2, 1, true)).toBe(false);
    expect(validPsdMaskRle(Uint8Array.of(0, 0), 0, 1, false)).toBe(false);
    expect(validPsdMaskRle(Uint8Array.of(0, 0), LIMITS.maxCanvasDimension, LIMITS.maxCanvasDimension, false)).toBe(false);
  });
});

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

  it.each([
    { name: 'Normal', blendMode: 'normal', balances: true },
    { name: 'Pass Through', blendMode: 'pass through', balances: true },
    { name: 'Normal with a binary mask', blendMode: 'normal', binary: true, balances: true },
    { name: 'Screen', blendMode: 'screen', balances: false },
    { name: 'Pass Through with Multiply paint', blendMode: 'pass through', childMode: 'multiply', balances: false },
    { name: 'Normal with a white default', blendMode: 'normal', defaultColor: 255, balances: false },
  ] as const)('handles overlapping coverage and opacity in $name', async (testCase) => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement, type: string, options?: unknown,
    ) {
      if (type !== '2d') return getContext.call(this, type, options);
      const existing = contexts.get(this);
      if (existing) return existing;
      const ctx = getContext.call(this, type, options) as CanvasRenderingContext2D;
      ctx.drawImage = ((source: HTMLCanvasElement, ...args: number[]) => {
        if (args.length === 2) {
          ctx.putImageData(source.getContext('2d')!.getImageData(0, 0, source.width, source.height), args[0], args[1]);
        }
      }) as typeof ctx.drawImage;
      contexts.set(this, ctx);
      return ctx;
    } as typeof getContext);
    try {
      const red = new ImageData(Uint8ClampedArray.of(255, 0, 0, 255, 255, 0, 0, 255), 2, 1);
      const green = new ImageData(Uint8ClampedArray.of(0, 255, 0, 255, 0, 255, 0, 255), 2, 1);
      const { blendMode, balances } = testCase;
      const binary = 'binary' in testCase;
      const defaultColor = 'defaultColor' in testCase ? testCase.defaultColor : 0;
      const childMode = 'childMode' in testCase ? testCase.childMode : 'normal';
      const bytes = writePsd({ width: 2, height: 1, children: [{
        name: 'Group', blendMode, opacity: 128 / 255, mask: rowMask([binary ? 0 : 128, 255], { defaultColor }), children: [
          { name: 'Bottom', imageData: red },
          { name: 'Top', blendMode: childMode, imageData: green, mask: rowMask([128, 128]) },
        ],
      }] });
      const { layers, notice } = await importPsdFromBuffer(bytes);
      expect(notice).toBe('approximate');
      expect(layers.map(layer => [layer.name, layer.opacity, layer.maskEnabled])).toEqual([
        ['Group/Bottom', 128 / 255, true], ['Group/Top', 128 / 255, true],
      ]);
      const topCoverage = alphas(layers[1]);
      expect(topCoverage).toEqual([binary ? 0 : 64, 128]);
      if (!balances) {
        expect(alphas(layers[0])).toEqual([128, 255]);
        return;
      }
      const [bottom, top] = layers;
      expect(bottom.ctx.getImageData(0, 0, 2, 1).data).toEqual(red.data);
      expect(top.ctx.getImageData(0, 0, 2, 1).data).toEqual(green.data);
      const composite = alphas(bottom).map((coverage, index) => {
        const upperAlpha = top.opacity * topCoverage[index] / 255;
        const lowerAlpha = bottom.opacity * coverage / 255 * (1 - upperAlpha);
        return [lowerAlpha, upperAlpha, 0, lowerAlpha + upperAlpha].map(value => Math.round(value * 255));
      });
      expect(composite).toEqual([binary ? [0, 0, 0, 0] : [32, 32, 0, 64], [64, 64, 0, 128]]);
    } finally {
      canvas.mockRestore();
    }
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
  ])('reports only soft overlap and preserves masks on empty paint ($soft, $overlap)', async ({ soft, overlap, notice }) => {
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

describe('shared soft group coverage', () => {
  function member(alpha: number[], mask: number[], opacity = 1): Layer {
    const layer = createLayer(alpha.length, 1, 'Child', -2, 1);
    layer.opacity = opacity;
    layer.maskCtx = createLayer(alpha.length, 1).ctx;
    const data = pixels(alpha.length, 1);
    alpha.forEach((value, i) => { data.data[4 * i + 3] = value; });
    layer.ctx.putImageData(data, 0, 0);
    const coverage = pixels(alpha.length, 1);
    mask.forEach((value, i) => { coverage.data[i * 4 + 3] = value; });
    layer.maskCtx.putImageData(coverage, 0, 0);
    return layer;
  }

  function projection(values: number[]) {
    return projectPsdMask({ x: 0, y: 0 }, -3, 0, {
      left: 1, top: 1, positionRelativeToLayer: true,
    }, pixels(values.length, 1, values));
  }

  it('changes only the lower mask behind overlapping paint on a partial group pixel', () => {
    const mask = [0, 255, 128, 128, 128];
    const bottom = member([255, 255, 255, 255, 255], mask);
    const top = member([255, 255, 0, 255, 128], mask);
    balanceGroupMask([bottom, top], projection(mask));
    expect(alphas(bottom)).toEqual([0, 255, 128, 0, 85]);
    expect(alphas(top)).toEqual(mask);
    expect(bottom.ctx.getImageData(0, 0, 5, 1).data[15]).toBe(255);
  });

  it('tracks original transmission across three siblings, including opacity and a child mask', () => {
    const bottom = member([255], [128]);
    const middle = member([255], [64]);
    const top = member([255], [128], 0.5);
    balanceGroupMask([bottom, middle, top], projection([128]));
    expect([bottom, middle, top].map(alphas)).toEqual([[51], [43], [128]]);
    const alpha = [bottom, middle, top].reduce((a, layer) => {
      const current = alphas(layer)[0] * layer.opacity / 255;
      return current + a * (1 - current);
    }, 0);
    expect(alpha).toBeCloseTo(128 / 255, 2);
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
