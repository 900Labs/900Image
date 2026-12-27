import { writePsd, type Layer as PsdLayer } from 'ag-psd';
import * as psd from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import { LIMITS } from '../utils/limits';
import * as renderer from '../canvas/renderer';
import * as psdMasks from '../utils/psd-mask';
import * as effects from '../utils/psd-effects';
import { importPsdFromBuffer } from '../utils/psd-import';
import { flatTextBackdrop } from '../utils/psd-text-backdrop';

function white() {
  const image = new ImageData(2, 1);
  image.data.fill(255);
  return image;
}

function brighten(options: Partial<PsdLayer> = {}): PsdLayer {
  return {
    name: 'Brighten', clipping: true,
    adjustment: { type: 'brightness/contrast', brightness: 14, contrast: 0, useLegacy: false },
    ...options,
  };
}

const px = (value: number) => ({ units: 'Pixels' as const, value });

function styled(): PsdLayer {
  return {
    name: 'Card', imageData: white(),
    effects: {
      dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 90, size: px(0), distance: px(2), opacity: 0.5 }],
      stroke: [{ enabled: true, opacity: 1, fillType: 'color', position: 'outside', size: px(1), color: { r: 5, g: 0, b: 0 } }],
    },
  };
}

function load(children: PsdLayer[]) {
  return importPsdFromBuffer(writePsd({ width: 8, height: 6, children }));
}

describe('PSD style admission and placement', () => {
  const base = () => ({ name: 'Base', imageData: white() });
  const clip = () => ({ name: 'Clip', imageData: white(), clipping: true, opacity: 0.5 });
  const isolated = (options: Partial<PsdLayer> = {}): PsdLayer => ({
    name: 'Group', blendMode: 'normal', children: [base(), brighten({ clipping: false, ...options }), clip()],
  });

  it('keeps an isolated adjustment and its following clips on the same raster base', async () => {
    const { layers } = await load([base(), isolated()]);
    expect(layers).toMatchObject([
      { name: 'Base' }, { name: 'Group/Base', clipped: false },
      { name: 'Group/Brighten', clipped: true, visible: true },
      { name: 'Group/Clip', clipped: true, visible: true },
    ]);
    expect(layers[3].opacity).toBeCloseTo(0.5);
  });

  it('never promotes orphan clips when isolated paint is unsafe or over budget', async () => {
    const full = Array.from({ length: LIMITS.maxLayers - 2 }, base);
    for (const group of [
      [isolated({ mask: { imageData: white() } })], [isolated({ hidden: true })],
      [isolated({ blendMode: 'multiply' })], [isolated(), ...full],
    ]) {
      const { layers } = await load(group);
      expect(layers[1]).toMatchObject({ name: 'Group/Clip', visible: false, clipped: false });
    }
  });

  function opaqueComposite() {
    return vi.spyOn(renderer, 'renderComposite').mockImplementation((ctx, _layers, width, height) => {
      const pixels = new ImageData(width, height);
      pixels.data.fill(255);
      vi.spyOn(ctx, 'getImageData').mockReturnValue(pixels);
    });
  }

  it('renders only the preceding layers and inserts before foreground shadows', async () => {
    const render = opaqueComposite();
    try {
      const { layers } = await load([base(), brighten({ clipping: false }), styled(), brighten({ clipping: false })]);
      const first = ['Base', 'Brighten', 'Card / Shadow', 'Card / Stroke', 'Card'];
      expect(layers.map(l => l.name)).toEqual([...first, 'Brighten']);
      expect(render.mock.calls.map(call => call[1].map(l => l.name))).toEqual([['Base'], first]);
    } finally {
      render.mockRestore();
    }
  });

  it('accounts for the previous full-size masked snapshot in the next rendering peak', async () => {
    const render = opaqueComposite();
    const original = LIMITS.maxDecodedDocumentBytes;
    try {
      // The originals use 16 bytes. Each snapshot uses 192 bytes per plane.
      // Keep space for the first masked snapshot but not two more full scratch planes.
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: 6 * 1024 * 1024 + 900 });
      const { layers } = await load([
        base(), brighten({ clipping: false, mask: { imageData: white() } }), base(), brighten({ clipping: false }),
      ]);
      expect(layers.map(l => l.name)).toEqual(['Base', 'Brighten', 'Base']);
      expect(render).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: original });
      render.mockRestore();
    }
  });

  it('keeps external clips on the folder content and avoids uncertain document scopes', async () => {
    const render = opaqueComposite();
    try {
      const folder: PsdLayer = { name: 'Folder', blendMode: 'pass through', children: [base(), brighten({ clipping: false })] };
      const { layers } = await load([base(), folder, clip()]);
      expect(layers).toMatchObject([
        { name: 'Base' }, { name: 'Folder/Base' }, { name: 'Clip', clipped: true, visible: true },
      ]);
      await load([base(), { ...folder, opacity: 0.5 }, { ...folder, mask: { imageData: white() } }]);
      expect(render).not.toHaveBeenCalled();
    } finally {
      render.mockRestore();
    }
  });

  it('avoids nested balancing if any active group mask was skipped', async () => {
    const original = psd.readPsd;
    const read = vi.spyOn(psd, 'readPsd').mockImplementation((...args) => {
      const parsed = original(...args);
      const inner = parsed.children![0].children![1].children![0];
      inner.rawData!.channels = inner.rawData!.channels.filter(c => c.id !== -2);
      return parsed;
    });
    const nested = vi.spyOn(psdMasks, 'applyNestedGroupMask');
    const mask = () => ({ imageData: white() });
    try {
      await load([{ mask: mask(), children: [base(), { mask: mask(), children: [
        { mask: mask(), children: [base()] },
      ] }] }]);
      expect(nested).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      nested.mockRestore();
    }
  });

  it('keeps the first adjustment before later clips and applies ancestor opacity to the base alone', async () => {
    const { layers } = await load([{ name: 'Group', opacity: 0.5, children: [
      { name: 'Base', imageData: white(), left: 3, top: 2, mask: { imageData: white() } },
      brighten({ opacity: 0.4, hidden: true }),
      { name: 'Paint', imageData: white(), clipping: true },
    ] }]);
    expect(layers).toMatchObject([
      { name: 'Group/Base', clipped: false, maskEnabled: true },
      { name: 'Group/Brighten', clipped: true, x: 3, y: 2, visible: false, mask: null },
      { name: 'Group/Paint', clipped: true, visible: true },
    ]);
    expect(layers[0].opacity).toBeCloseTo(0.5);
    expect(layers[1].opacity).toBeCloseTo(0.4);
  });

  it('admits a masked adjustment but never attaches across intervening paint or group boundaries', async () => {
    const { layers, notice } = await load([
      { name: 'Base', imageData: white() }, brighten({ mask: { imageData: white() } }),
      { name: 'Paint', imageData: white(), clipping: true }, brighten(),
      { name: 'Next', imageData: white() }, { name: 'Missing pixels' }, brighten(),
      { name: 'Group', children: [brighten()] },
    ]);
    expect(layers.map(l => l.name)).toEqual(['Base', 'Brighten', 'Paint', 'Next']);
    expect(layers[1]).toMatchObject({ maskEnabled: true, clipped: true });
    expect(notice).toBe('approximate');
  });

  it('keeps disabled masks and stops a stack at an unsupported adjustment', async () => {
    const { layers } = await load([
      { name: 'Base', imageData: white(), left: 3, top: 2 },
      brighten({ mask: { disabled: true, imageData: white(), left: 3, top: 2 } }),
      brighten({ name: 'Next', hidden: true, opacity: 0.4 }),
      brighten({ blendMode: 'multiply' }), brighten(),
    ]);
    expect(layers).toMatchObject([
      { name: 'Base', clipped: false },
      { name: 'Brighten', x: 3, y: 2, clipped: true, maskEnabled: false, mask: { width: 2, height: 1 } },
      { name: 'Next', x: 3, y: 2, clipped: true, visible: false },
    ]);
    expect(layers[2].opacity).toBeCloseTo(0.4);
  });

  it('keeps the original paint when a masked stack would exceed the layer limit', async () => {
    const plain = Array.from({ length: LIMITS.maxLayers - 2 }, () => ({ imageData: white() }));
    const { layers } = await load([
      { name: 'Base', imageData: white() }, brighten({ mask: { imageData: white() } }), brighten(), ...plain,
    ]);
    expect(layers).toHaveLength(LIMITS.maxLayers - 1);
    expect(layers.every(layer => !layer.clipped)).toBe(true);
  });

  it('allows a later clip after neutral adjustments without making duplicate layers', async () => {
    const { layers } = await load([
      { name: 'Base', imageData: white() },
      brighten({ adjustment: { type: 'brightness/contrast', brightness: 0, contrast: 0 } }),
      brighten({ adjustment: { type: 'exposure', exposure: 0, offset: 0, gamma: 1 } }),
      brighten({ adjustment: { type: 'curves', rgb: [{ input: 0, output: 0 }, { input: 255, output: 255 }] } }),
      brighten({ adjustment: { type: 'hue/saturation', master: {
        a: 0, b: 0, c: 0, d: 0, hue: 0, saturation: 0, lightness: 0,
      } } }),
      brighten(),
    ]);
    expect(layers.map(l => l.name)).toEqual(['Base', 'Brighten']);
  });

  it('omits a centered stroke when the parent opacity would apply twice', async () => {
    const card = styled();
    card.effects!.stroke![0].position = 'center';
    const { layers } = await load([{ name: 'Group', opacity: 0.5, children: [card] }]);
    expect(layers.map(l => l.name)).toEqual(['Group/Card / Shadow', 'Group/Card']);
  });

  it('counts projected masks, decoded pixels and temporary coverage when reserving paint', async () => {
    const original = LIMITS.maxDecodedDocumentBytes;
    try {
      // Base, paint, mask and decoded mask need 32 bytes, plus 24 for the coverage strip.
      for (const limit of [55, 56]) {
        Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: limit });
        const { layers } = await load([{ imageData: white() }, brighten({ mask: { imageData: white() } })]);
        expect(layers).toHaveLength(limit === 55 ? 1 : 2);
        const inactive = await load([{ imageData: white() }, brighten({ mask: { imageData: white(), disabled: true } })]);
        expect(inactive.layers).toHaveLength(2);
        expect(!!inactive.layers[1].mask).toBe(limit === 56);
      }
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: original });
    }
  });

  it.each([true, false])('stops at a damaged mask only when enabled (disabled=%s)', async disabled => {
    const decoder = vi.spyOn(psd, 'getLayerMaskImageData').mockImplementation(() => { throw new Error('mask failure'); });
    try {
      const { layers } = await load([
        { name: 'Base', imageData: white() }, brighten({ mask: { disabled, imageData: white() } }),
        brighten({ name: 'Later' }),
      ]);
      expect(decoder).toHaveBeenCalledOnce();
      expect(layers.map(l => l.name)).toEqual(disabled ? ['Base', 'Brighten', 'Later'] : ['Base']);
      expect(layers.every(layer => !layer.mask)).toBe(true);
    } finally {
      decoder.mockRestore();
    }
  });

  it('keeps ordinary layers, following effects and a hidden stack in order', async () => {
    const { layers } = await load([
      { name: 'First', imageData: white() }, brighten(),
      { name: 'Group', hidden: true, opacity: 0.5, children: [styled()] },
    ]);
    expect(layers.map(l => l.name)).toEqual([
      'First', 'Brighten', 'Group/Card / Shadow', 'Group/Card / Stroke', 'Group/Card',
    ]);
    expect(layers.slice(2).every(l => !l.visible && !l.clipped)).toBe(true);
    expect(layers[2].opacity).toBeCloseTo(0.25);
    expect(layers[3].opacity).toBeCloseTo(0.5);
  });

  it('does not expand a shadow through an inherited mask or split an existing run', async () => {
    const { layers } = await load([
      { name: 'Group', mask: { imageData: white() }, children: [styled()] },
      styled(), { name: 'Paint', imageData: white(), clipping: true },
    ]);
    expect(layers.map(l => l.name)).toEqual(['Group/Card', 'Card', 'Paint']);
    expect(layers[2].clipped).toBe(true);
  });

  it('gives a later original stroke the last slot before an optional gradient fill', async () => {
    const card = styled();
    delete card.effects!.dropShadow;
    const [outline] = effects.planPsdEffects(card, { x: 0, y: 0, width: 2, height: 1 });
    const planner = vi.spyOn(effects, 'planPsdEffects').mockReturnValueOnce([
      { ...outline, sampledStroke: { rampBytes: 16_388 } },
    ]);
    try {
      const { layers } = await load([
        { ...card, name: 'First' }, ...Array.from({ length: LIMITS.maxLayers - 3 }, base), card,
      ]);
      expect(layers).toHaveLength(LIMITS.maxLayers);
      expect(layers[0].name).toBe('First');
      expect(layers.slice(-2).map(layer => layer.name)).toEqual(['Card / Stroke', 'Card']);
    } finally {
      planner.mockRestore();
    }
  });

  it('keeps the existing outside stroke when a reduced-opacity pair needs one layer too many', async () => {
    const outside = styled().effects!.stroke![0];
    const card: PsdLayer = {
      name: 'Card', imageData: white(), opacity: 0.5,
      effects: { stroke: [outside, { ...outside, position: 'inside' }] },
    };
    expect((await load([card])).layers.map(l => l.name)).toEqual(['Card / Stroke', 'Card', 'Card / Stroke']);
    const { layers } = await load([card, ...Array.from({ length: LIMITS.maxLayers - 2 }, base)]);
    expect(layers).toHaveLength(LIMITS.maxLayers);
    expect(layers.slice(0, 2).map(l => l.name)).toEqual(['Card / Stroke', 'Card']);
  });

  it.each(['workPixels', 'transientBytes'] as const)('rechecks the cheaper outline against the %s limit', async limit => {
    const card = styled();
    delete card.effects!.dropShadow;
    const [outline] = effects.planPsdEffects(card, { x: 0, y: 0, width: 2, height: 1 });
    const planner = vi.spyOn(effects, 'planPsdEffects').mockReturnValue([
      { ...outline, [limit]: Number.MAX_SAFE_INTEGER, fallback: outline },
    ]);
    try {
      const { layers } = await load([card]);
      expect(layers.map(l => l.name)).toEqual(['Card / Stroke', 'Card']);
    } finally {
      planner.mockRestore();
    }
  });

  it('reserves the original stack and skips combined effects when only one slot remains', async () => {
    const plain = Array.from({ length: LIMITS.maxLayers - 2 }, () => ({ imageData: white() }));
    const { layers, notice } = await load([styled(), ...plain]);
    expect(layers).toHaveLength(LIMITS.maxLayers - 1);
    expect(layers[0].name).toBe('Card');
    expect(notice).toBe('approximate');
  });

  it('includes temporary paint buffers in the budget', async () => {
    const saved = LIMITS.maxDecodedDocumentBytes;
    try {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: 16 });
      const { layers, notice } = await load([{ name: 'Base', imageData: white() }, brighten()]);
      expect(layers.map(l => l.name)).toEqual(['Base']);
      expect(notice).toBe('approximate');
    } finally {
      Object.defineProperty(LIMITS, 'maxDecodedDocumentBytes', { value: saved });
    }
  });

  it.each([0, 1, 2])('reserves the fill, then raster and compound upgrades with %i visits left', async spare => {
    const card = styled();
    delete card.effects!.dropShadow;
    const [outline] = effects.planPsdEffects(card, { x: 0, y: 0, width: 2, height: 1 });
    const simple = { ...outline, draw: vi.fn() };
    const fade = { ...outline, workPixels: outline.workPixels + 1, draw: vi.fn(),
      fadingRaster: true as const, fallback: simple };
    const compound = { ...outline, workPixels: outline.workPixels + 1, draw: vi.fn(),
      compoundContour: true as const, fallback: simple };
    const fill = { ...outline, draw: vi.fn(), sampledStroke: { rampBytes: 16_388 },
      workPixels: effects.MAX_LAYER_EFFECT_WORK_PIXELS - 2 * simple.workPixels - spare };
    const planner = vi.spyOn(effects, 'planPsdEffects')
      .mockReturnValueOnce([compound]).mockReturnValueOnce([fade]).mockReturnValueOnce([fill]);
    try {
      const { layers } = await load([card, { ...card, name: 'Fade' }, { ...card, name: 'Final' }]);
      expect(layers.map(l => l.name)).toEqual(['Card / Stroke', 'Card', 'Fade / Stroke', 'Fade', 'Final / Stroke', 'Final']);
      expect(fill.draw).toHaveBeenCalledOnce();
      expect(simple.draw).toHaveBeenCalledTimes(2 - spare);
      expect(fade.draw).toHaveBeenCalledTimes(spare >= 1 ? 1 : 0);
      expect(compound.draw).toHaveBeenCalledTimes(spare === 2 ? 1 : 0);
    } finally {
      planner.mockRestore();
    }
  });

  it('charges the cumulative rendering work across independent bases', async () => {
    // Keep the fixture tiny while simulating two costly, individually valid shadows.
    const plan = effects.planPsdEffects(styled(), { x: 0, y: 0, width: 2, height: 1 })[0];
    const heavy = { ...plan, workPixels: effects.MAX_LAYER_EFFECT_WORK_PIXELS / 2 + 1 };
    const planner = vi.spyOn(effects, 'planPsdEffects').mockReturnValue([heavy]);
    try {
      const { layers, notice } = await load([styled(), { ...styled(), name: 'Final' }]);
      expect(layers.map(l => l.name)).toEqual(['Card / Shadow', 'Card', 'Final']);
      expect(notice).toBe('approximate');
    } finally {
      planner.mockRestore();
    }
  });

  it('counts earlier effects before adding a clipped color transfer', async () => {
    const plan = effects.planPsdEffects(styled(), { x: 0, y: 0, width: 2, height: 1 })[0];
    const planner = vi.spyOn(effects, 'planPsdEffects').mockReturnValue([
      { ...plan, workPixels: effects.MAX_LAYER_EFFECT_WORK_PIXELS - 1 },
    ]);
    try {
      const { layers, notice } = await load([styled(), { name: 'Image', imageData: white() }, {
        clipping: true, adjustment: { type: 'curves', rgb: [{ input: 0, output: 255 }, { input: 255, output: 0 }] },
      }]);
      expect(layers.map(l => l.name)).toEqual(['Card / Shadow', 'Card', 'Image']);
      expect(notice).toBe('approximate');
    } finally {
      planner.mockRestore();
    }
  });
});

describe('flat text backing', () => {
  it('requires complete coverage inside an opaque, constant-color rectangle', () => {
    const base = createLayer(4, 3, 'Base', -1, 2);
    const text = { x: 0, y: 3, width: 2, height: 1 };
    const pixels = white();
    base.ctx.putImageData(pixels, 1, 1);
    expect(flatTextBackdrop(base, text)).toEqual([255, 255, 255]);
    pixels.data[4] = 220;
    expect(flatTextBackdrop(base, text)).toBeUndefined();
    pixels.data[4] = 255;
    pixels.data[3] = 254;
    expect(flatTextBackdrop(base, text)).toBeUndefined();
    pixels.data[3] = 255;
    base.maskEnabled = true;
    base.maskCtx = createLayer(4, 3).ctx;
    expect(flatTextBackdrop(base, text)).toBeUndefined();
    base.maskCtx.putImageData(white(), 1, 1);
    expect(flatTextBackdrop(base, text)).toEqual([255, 255, 255]);
    expect(flatTextBackdrop(base, { ...text, x: -2 })).toBeUndefined();
    base.opacity = 0.99;
    expect(flatTextBackdrop(base, text)).toBeUndefined();
  });

  it('checks beyond the first readback strip', () => {
    const base = createLayer(1024, 65);
    const read = vi.spyOn(base.ctx, 'getImageData').mockImplementation((_x, y, w, h) => {
      const pixels = new ImageData(w, h);
      pixels.data.fill(255);
      if (y > 0) pixels.data[0] = 0;
      return pixels;
    });
    expect(flatTextBackdrop(base, base)).toBeUndefined();
    expect(read.mock.calls).toEqual([[0, 0, 1024, 64], [0, 64, 1024, 1]]);
  });
});
