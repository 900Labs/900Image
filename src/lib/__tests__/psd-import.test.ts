import { writePsd, type Layer as PsdLayer, type LayerRawData, type Psd } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer, importPsdFromFile, readPsdBlendMode, validatePsdStructure } from '../utils/psd-import';
import { bytesToArrayBuffer, layeredPsdFile, minimalFlatPsd, RASTER_FIXTURES } from './binary-fixtures';

function rasterLayer(index: number, rawData: Partial<LayerRawData> = {}): PsdLayer {
  return {
    name: `Layer ${index}`,
    left: 0,
    top: 0,
    right: 4_000,
    bottom: 4_000,
    rawData: {
      colorMode: 3,
      bitsPerChannel: 8,
      large: false,
      ...rawData,
      // Mark a color payload for preflight without allocating the full raster.
      channels: [{ id: 0, compression: 0, data: Uint8Array.of(255) }, ...(rawData.channels ?? [])],
    },
  };
}

function opaquePixels(width: number, height: number): ImageData {
  const image = new ImageData(width, height);
  image.data.fill(255);
  return image;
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

  it('uses the saved composite when all PSD layer records have empty bounds', async () => {
    const bytes = writePsd({
      width: 3, height: 2, imageData: opaquePixels(3, 2),
      children: [{ name: 'Empty group', children: [{ name: 'Placeholder' }] }],
    });
    const { layers, notice } = await importPsdFromBuffer(bytes);
    expect(notice).toBe('composite');
    expect(layers).toMatchObject([{ name: 'Background', width: 3, height: 2, x: 0, y: 0 }]);
  });

  it('keeps clipping live without discarding either editable layer', async () => {
    const bytes = writePsd({ width: 2, height: 2, children: [
      { name: 'Base', imageData: opaquePixels(2, 2) },
      { name: 'Clipped', clipping: true, imageData: opaquePixels(2, 2) },
    ] });
    const { layers, notice } = await importPsdFromBuffer(bytes);
    expect(notice).toBe('approximate');
    expect(layers).toMatchObject([{ name: 'Base', clipped: false }, { name: 'Clipped', clipped: true }]);
  });

  it('shares an inherited opacity once and separates missing bases from unrelated layers', async () => {
    const imageData = opaquePixels(2, 2);
    const bytes = writePsd({ width: 3, height: 3, children: [
      { name: 'Underlying', imageData },
      { name: 'Group', opacity: 128 / 255, children: [
        { name: 'Base', imageData },
        { name: 'Clipped', clipping: true, imageData, opacity: 64 / 255 },
      ] },
      { name: 'Clipped above group', clipping: true, imageData },
      { name: 'Missing pixels' },
      { name: 'Unsupported clip', clipping: true, imageData },
      { name: 'Two bases', children: [{ name: 'One', imageData }, { name: 'Two', imageData }] },
      { name: 'Ambiguous clip', clipping: true, imageData },
    ] });
    const { layers } = await importPsdFromBuffer(bytes);
    expect(layers).toMatchObject([
      { name: 'Underlying', clipped: false },
      { name: 'Group/Base', opacity: 128 / 255, clipped: false },
      { name: 'Group/Clipped', clipped: true, opacity: 64 / 255 },
      { name: 'Clipped above group', clipped: true },
      { name: 'Unsupported clip', clipped: false, visible: false },
      { name: 'Two bases/One', clipped: false },
      { name: 'Two bases/Two', clipped: false },
      { name: 'Ambiguous clip', clipped: false, visible: false },
    ]);
  });

  it('keeps a clipped subgroup with an inner clipping boundary hidden instead of leaking its pixels', async () => {
    const imageData = opaquePixels(2, 2);
    const bytes = writePsd({ width: 3, height: 3, children: [
      { name: 'Outside', imageData },
      { name: 'Group', clipping: true, children: [
        { name: 'Narrow', imageData: opaquePixels(1, 1) },
        { name: 'Wide', clipping: true, imageData },
      ] },
      { name: 'Later', clipping: true, imageData },
    ] });
    const { layers, notice } = await importPsdFromBuffer(bytes);
    expect(notice).toBe('approximate');
    expect(layers).toMatchObject([
      { name: 'Outside', clipped: false, visible: true },
      { name: 'Group/Narrow', clipped: false, visible: false },
      { name: 'Group/Wide', clipped: true, visible: false },
      { name: 'Later', clipped: false, visible: false },
    ]);
  });

  it('preserves the real merged pixels of a single visible vector-only shape', async () => {
    const bytes = writePsd({
      width: 5, height: 5, imageData: opaquePixels(5, 5),
      imageResources: { versionInfo: { hasRealMergedData: true, writerName: '', readerName: '', fileVersion: 1 } },
      children: [{
        vectorFill: { type: 'color', color: { r: 0, g: 0, b: 0 } },
        vectorMask: { paths: [{
          open: false, operation: 'combine', fillRule: 'even-odd',
          knots: [[0, 0], [3, 0], [3, 3], [0, 3]].map(([x, y]) =>
            ({ linked: false, points: [x, y, x, y, x, y] })),
        }] },
      }],
    });
    const { layers, notice } = await importPsdFromBuffer(bytes);
    expect(notice).toBe('composite');
    expect(layers).toMatchObject([{ width: 5, height: 5, name: 'Background' }]);
  });

  it('checks synthesized vector surfaces against the same combined raster and layer budgets', () => {
    const shape: PsdLayer = {
      vectorFill: { type: 'color', color: { r: 1, g: 2, b: 3 } },
      vectorMask: { paths: [{
        open: false, operation: 'combine', fillRule: 'even-odd',
        knots: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]].map(([x, y]) =>
          ({ linked: false, points: [x, y, x, y, x, y] })),
      }] },
    };
    const psd: Psd = { width: 4000, height: 4000, children: [rasterLayer(0), shape, shape, shape] };
    expect(() => validatePsdStructure(psd)).not.toThrow();
    expect(() => validatePsdStructure({ ...psd, children: [...psd.children!, shape] })).toThrow(/decoded image memory/);
    expect(() => validatePsdStructure({
      width: 128, height: 128, children: Array.from({ length: LIMITS.maxLayers + 1 }, () => shape),
    })).toThrow(/layer/i);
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

    expect(result.notice).toBeUndefined();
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

  it('preserves leaf order, document offsets and blend modes while inheriting nested group opacity and visibility', async () => {
    const imageData = opaquePixels(2, 2);
    const fixture = writePsd({ width: 8, height: 8, children: [
      { name: 'Base', imageData },
      { name: 'Outer', opacity: 128 / 255, children: [
        { name: 'Offset', left: -1, top: 3, blendMode: 'multiply', opacity: 192 / 255, imageData },
        { name: 'Inner', opacity: 64 / 255, children: [
          { name: 'Nested', left: 3, top: -1, blendMode: 'screen', opacity: 160 / 255, imageData },
        ] },
        { name: 'Hidden', hidden: true, children: [{ name: 'Hidden child', imageData }] },
        { name: 'Zero opacity', opacity: 0, children: [{ name: 'Clear child', imageData }] },
      ] },
      { name: 'Top', imageData },
    ] });

    const { layers } = await importPsdFromBuffer(fixture);

    expect(layers).toMatchObject([
      { name: 'Base', opacity: 1, visible: true },
      { name: 'Outer/Offset', x: -1, y: 3, blendMode: 'multiply', opacity: (128 / 255) * (192 / 255), visible: true },
      { name: 'Outer/Inner/Nested', x: 3, y: -1, blendMode: 'screen', opacity: (128 / 255) * (64 / 255) * (160 / 255), visible: true },
      { name: 'Outer/Hidden/Hidden child', opacity: 128 / 255, visible: false },
      { name: 'Outer/Zero opacity/Clear child', opacity: 0, visible: true },
      { name: 'Top', opacity: 1, visible: true },
    ]);
  });

  it('imports a single real raster mask at its document offset when the regular mask has no pixels', async () => {
    const mask = opaquePixels(2, 2);
    mask.data.set([0, 0, 0, 255, 96, 96, 96, 255]);
    const fixture = writePsd({ width: 8, height: 8, children: [{
      name: 'Masked', left: 2, top: 3, imageData: opaquePixels(3, 3),
      realMask: { left: 3, top: 4, imageData: mask },
    }] });

    const { layers: [layer] } = await importPsdFromBuffer(fixture);

    expect(layer).toMatchObject({ name: 'Masked', x: 2, y: 3, maskEnabled: true });
    expect(layer.mask).toMatchObject({ width: 3, height: 3 });
    const localMaskPixels = layer.maskCtx!.getImageData(1, 1, 2, 2).data;
    expect([...localMaskPixels].filter((_, index) => index % 4 === 3)).toEqual([0, 96, 255, 255]);
  });

  it('uses the regular raster mask when both mask channels contain pixels', async () => {
    const mask = opaquePixels(2, 2);
    mask.data.set([64, 64, 64, 255]);
    const fixture = writePsd({ width: 4, height: 4, children: [{
      name: 'Masked', imageData: opaquePixels(2, 2),
      mask: { imageData: mask, disabled: true },
      realMask: { imageData: opaquePixels(2, 2) },
    }] });

    const { layers: [layer] } = await importPsdFromBuffer(fixture);

    expect(layer.maskEnabled).toBe(false);
    const localMaskPixels = layer.maskCtx!.getImageData(0, 0, 2, 2).data;
    expect([...localMaskPixels].filter((_, index) => index % 4 === 3)).toEqual([64, 255, 255, 255]);
  });

  it('does not use a partial raster component as a combined vector mask', async () => {
    const fixture = writePsd({ width: 4, height: 4, children: [{
      name: 'Vector masked', imageData: opaquePixels(2, 2), vectorMask: { paths: [] },
      realMask: { imageData: opaquePixels(2, 2) },
    }] });

    const { layers: [layer] } = await importPsdFromBuffer(fixture);

    expect(layer).toMatchObject({ mask: null, maskEnabled: false });
  });

  it('uses the real raster mask when the vector mask is explicitly disabled', async () => {
    const fixture = writePsd({ width: 4, height: 4, children: [{
      name: 'Raster only', imageData: opaquePixels(2, 2), vectorMask: { paths: [], disable: true },
      realMask: { imageData: opaquePixels(2, 2) },
    }] });
    const { layers: [layer] } = await importPsdFromBuffer(fixture);
    expect(layer.maskEnabled).toBe(true);
    expect(layer.mask).toMatchObject({ width: 2, height: 2 });
  });

  it('maps PSD blend names to the editor modes', () => {
    expect(readPsdBlendMode('multiply')).toBe('multiply');
    expect(readPsdBlendMode('screen')).toBe('screen');
    for (const mode of ['color burn', 'color dodge', 'hard light', 'soft light', 'darker color', 'lighter color']) {
      expect(readPsdBlendMode(mode)).toBe(mode.replace(' ', '-'));
    }
  });

  it('falls back to normal for unknown blend modes', () => {
    expect(readPsdBlendMode('__proto__')).toBe('normal');
    expect(readPsdBlendMode('linear-burn')).toBe('normal');
    expect(readPsdBlendMode(undefined)).toBe('normal');
  });

  it('counts shared pattern bytes once alongside the base or the saved background', () => {
    const pattern = {
      name: 'Tile', id: 'rgba', x: 2, y: 1, bounds: { x: 0, y: 0, w: 2, h: 1 }, data: new Uint8Array(8),
    };
    const source = { ...rasterLayer(0), right: 2, bottom: 1 };
    const doc = { width: 4, height: 1, patterns: [pattern] };
    const original = LIMITS.maxDecodedDocumentBytes;
    try {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: 24 });
      expect(() => validatePsdStructure({ ...doc, children: [source, source] })).not.toThrow();
      expect(() => validatePsdStructure(doc)).not.toThrow();
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: 23 });
      expect(() => validatePsdStructure({ ...doc, children: [source, source] })).toThrow(/decoded image memory/);
      expect(() => validatePsdStructure(doc)).toThrow(/decoded image memory/);
      expect(() => validatePsdStructure({
        width: 4, height: 1, children: [{ patterns: [pattern], children: [source, source] }],
      })).toThrow(/decoded image memory/);
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: original });
    }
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
      { ...rasterLayer(0), rawData: { ...rawData!, channels: [
        { id: 0, compression: 0, data: undefined },
        { id: -2, compression: 0, data: Uint8Array.of(255) },
        { id: 3, compression: 0, data: Uint8Array.of(255) },
      ] } },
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

  it.each([['mask', -2], ['realMask', -3]] as const)('accepts metadata-only %s bounds without matching channel data', (field, id) => {
    const mask = { left: 0, top: 0, right: 4_000, bottom: 4_000 };
    for (const channels of [[], [{ id, compression: 0, data: undefined }], [{ id: 0, compression: 0, data: Uint8Array.of(255) }]] satisfies LayerRawData['channels'][]) {
      const children = Array.from({ length: 4 }, (_, index) => rasterLayer(index));
      children[0] = { ...rasterLayer(0, { channels }), [field]: mask };
      expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children })).not.toThrow();
    }
  });

  it.each([['mask', -2], ['realMask', -3]] as const)('counts the layer-sized retained %s when its small channel has pixels', (field, id) => {
    const children = Array.from({ length: 4 }, (_, index) => rasterLayer(index));
    children[0] = {
      ...rasterLayer(0, { channels: [{ id, compression: 0, data: Uint8Array.of(255) }] }),
      [field]: { left: 0, top: 0, right: 1, bottom: 1 },
    };

    expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children })).toThrow(/decoded image memory/);
  });

  it('charges a real PSD mask to the decoded-memory budget', () => {
    const children = Array.from({ length: 4 }, (_, index) => rasterLayer(index));
    children[3] = {
      ...rasterLayer(3, { channels: [{ id: -3, compression: 0, data: Uint8Array.of(255) }] }),
      realMask: { left: 0, top: 0, right: 4_000, bottom: 4_000 },
    };

    expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children }))
      .toThrow(/^PSD real mask "Layer 3" needs too much decoded image memory/);
  });

  it('budgets only the selected raster channel for a dual-mask 32-bit layer', () => {
    const mask = { left: 0, top: 0, right: 2_500, bottom: 1_000 };
    const layer: PsdLayer = {
      ...rasterLayer(0, { bitsPerChannel: 32, channels: [
        { id: -2, compression: 0, data: Uint8Array.of(255) },
        { id: -3, compression: 0, data: Uint8Array.of(255) },
      ] }),
      right: 3_000, bottom: 2_000, mask, realMask: mask,
    };
    const base = { ...rasterLayer(1, { bitsPerChannel: 32 }), right: 3_000, bottom: 2_000 };
    const document = { width: 3_000, height: 2_000, children: [base, layer] };
    // Two 96 MB source buffers and one 40 MB mask fit. Counting the unused mask would exceed 256 MiB.
    expect(() => validatePsdStructure(document)).not.toThrow();
    layer.mask = { ...mask, bottom: 2_000 };
    expect(() => validatePsdStructure(document)).toThrow(/decoded image memory/);
  });

  it.each([
    ['16-bit RGB', { bitsPerChannel: 16, colorMode: 3 }, 2],
    ['32-bit RGB', { bitsPerChannel: 32, colorMode: 3 }, 1],
    ['8-bit CMYK', { bitsPerChannel: 8, colorMode: 4 }, 3],
  ] as const)('accounts for %s decoded layer buffers before allocating pixels', (_format, rawData, allowed) => {
    const children = Array.from({ length: allowed }, (_, index) => rasterLayer(index, rawData));

    expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children })).not.toThrow();
    children.push(rasterLayer(allowed, rawData));
    expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children })).toThrow(/decoded image memory/);
  });

  it.each([['mask', -2, 16, 2, 2_048], ['realMask', -3, 32, 1, 1_024]] as const)(
    'accounts for the larger decoded %s buffer at %i / %i-bit', (field, id, bitsPerChannel, count, maskSize) => {
      const children = Array.from({ length: count }, (_, index) => rasterLayer(index, { bitsPerChannel }));
      // Only preflight is exercised. This sample marks a channel with data without allocating a full-size raster.
      children[0] = {
        ...rasterLayer(0, { bitsPerChannel, channels: [{ id, compression: 0, data: Uint8Array.of(255) }] }),
        [field]: { left: 0, top: 0, right: maskSize, bottom: maskSize },
      };
      expect(() => validatePsdStructure({ width: 4_000, height: 4_000, children })).toThrow(/decoded image memory/);
    },
  );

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

describe('PSD overlay placement', () => {
  function gradientLayer(overrides: Partial<PsdLayer> = {}): PsdLayer {
    return {
      name: 'Shape', imageData: opaquePixels(2, 2),
      effects: { gradientOverlay: [{
        enabled: true, opacity: 0.5, blendMode: 'normal', align: true,
        type: 'linear', angle: 0, scale: 1,
        gradient: { type: 'solid', name: 'Red to blue', smoothness: 1,
          colorStops: [
            { location: 0.25, midpoint: 0.5, color: { r: 255, g: 0, b: 0 } },
            { location: 0.75, midpoint: 0.5, color: { r: 0, g: 0, b: 255 } },
          ],
          opacityStops: [
            { location: 0, midpoint: 0.5, opacity: 1 },
            { location: 1, midpoint: 0.5, opacity: 1 },
          ],
        },
      }] },
      ...overrides,
    };
  }

  it('keeps the overlay above the full stack and below the next base', async () => {
    const imageData = opaquePixels(2, 2);
    const { layers } = await importPsdFromBuffer(writePsd({ width: 4, height: 4, children: [
      gradientLayer({ name: 'A'.repeat(120), left: 1, top: 2, opacity: 0.4 }),
      { name: 'Paint', imageData, clipping: true },
      gradientLayer({ name: 'Top', hidden: true }),
    ] }));
    expect(layers.map(l => !!l.clipped)).toEqual([false, true, true, false, true]);
    expect(layers[2]).toMatchObject({ name: 'A'.repeat(109) + ' / Gradient', x: 1, y: 2 });
    expect(layers[2].opacity).toBeCloseTo(0.5);
    expect(layers[3]).toMatchObject({ name: 'Top', visible: false });
    expect(layers[4].name).toBe('Top / Gradient');
  });

  it('renders the effect alone for a standalone zero-fill shape', async () => {
    const bytes = writePsd({ width: 2, height: 2, children: [
      { name: 'Group', opacity: 0.4, children: [gradientLayer({ fillOpacity: 0 })] },
    ] });
    const { layers } = await importPsdFromBuffer(bytes);
    expect(layers).toHaveLength(1);
    expect(layers[0].opacity).toBeCloseTo(0.2);
    expect(layers[0].clipped).toBe(false);
    expect([...layers[0].ctx.getImageData(0, 0, 2, 2).data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  });

  it('preserves every existing layer when no slot is available for an overlay', async () => {
    const children = Array.from({ length: LIMITS.maxLayers }, (_, i) =>
      i === 0 ? gradientLayer() : { name: String(i), imageData: opaquePixels(1, 1) });
    const { layers, notice } = await importPsdFromBuffer(writePsd({ width: 2, height: 2, children }));
    expect(notice).toBe('approximate');
    expect(layers).toHaveLength(LIMITS.maxLayers);
    expect(layers.every(layer => !layer.clipped)).toBe(true);
  });

  it('never reserves an optional effect ahead of source pixels or masks', async () => {
    const previous = LIMITS.maxDecodedDocumentBytes;
    Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: 32 });
    try {
      const bytes = writePsd({ width: 2, height: 2, children: [gradientLayer(), { name: 'Top', imageData: opaquePixels(2, 2) }] });
      const { layers, notice } = await importPsdFromBuffer(bytes);
      expect(layers.map(layer => layer.name)).toEqual(['Shape', 'Top']);
      expect(notice).toBe('approximate');
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: previous });
    }
  });

  it('retains the pass-through backdrop when the external clip is itself a group', async () => {
    const imageData = opaquePixels(2, 2);
    const { layers } = await importPsdFromBuffer(writePsd({ width: 2, height: 2, children: [
      { name: 'Group', blendMode: 'pass through', children: [{ name: 'Base', imageData, blendMode: 'exclusion' }] },
      { name: 'Clip', clipping: true, children: [{ name: 'Paint', imageData, blendMode: 'lighter color' }] },
    ] }));
    expect(layers).toMatchObject([
      { name: 'Group/Base', clippingPassThrough: true, clipped: false },
      { name: 'Clip/Paint', clipped: true, blendMode: 'lighter-color' },
    ]);
  });
});
