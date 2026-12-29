import type { Layer as PsdLayer, LayerEffectShadow, LayerEffectStroke } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Layer, Rect } from '../types';
import { LIMITS } from '../utils/limits';
import { planPsdClippedInset, planPsdClippedStrokes, planPsdEffects, type PsdEffectPlan } from '../utils/psd-effects';

const px = (value: number) => ({ units: 'Pixels' as const, value });

function shadow(overrides: Partial<LayerEffectShadow> = {}): LayerEffectShadow {
  return {
    enabled: true, angle: 90, distance: px(3), size: px(0), opacity: 0.5,
    color: { r: 0, g: 0, b: 0 }, blendMode: 'multiply', ...overrides,
  };
}

function stroke(overrides: Partial<LayerEffectStroke> = {}): LayerEffectStroke {
  return {
    enabled: true, size: px(1), opacity: 1, position: 'outside', fillType: 'color',
    color: { r: 25, g: 125, b: 225 }, ...overrides,
  };
}

function bounds(width: number, height: number, x = 0, y = 0): Rect {
  return { width, height, x, y };
}

function gradientShape(): PsdLayer {
  return {
    vectorFill: {
      type: 'solid', name: 'Fading fill', smoothness: 1,
      colorStops: [
        { color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
        { color: { r: 255, g: 0, b: 0 }, location: 1, midpoint: 0.5 },
      ],
      opacityStops: [
        { opacity: 1, location: 0, midpoint: 0.5 },
        { opacity: 0, location: 1, midpoint: 0.5 },
      ],
    },
    vectorMask: { paths: [{
      open: false, operation: 'combine', fillRule: 'even-odd',
      knots: [[6, 6], [9, 6], [9, 9], [6, 9]].map(([x, y]) => ({
        linked: false, points: [x, y, x, y, x, y],
      })),
    }] },
    effects: { stroke: [stroke({ position: 'center' })] },
  };
}

function clippedStrokePair(): PsdLayer {
  return {
    clipping: true,
    vectorStroke: { strokeEnabled: true, lineWidth: px(1), resolution: 150 },
    effects: { scale: 150 / 72, stroke: [
      stroke({ color: { r: 255, g: 0, b: 0 } }),
      stroke({ position: 'inside', color: { r: 0, g: 0, b: 255 } }),
    ] },
  };
}

function render(
  plan: PsdEffectPlan, sourceWidth: number, sourceHeight: number,
  sourceAlpha: readonly number[], mask?: readonly number[], maskEnabled = true, opacity = 1,
) {
  function getImageData(alphas: readonly number[]) {
    return vi.fn((x: number, y: number, width: number, height: number) => {
      const image = new ImageData(width, height);
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          image.data[(row * width + col) * 4 + 3] = alphas[(row + y) * sourceWidth + col + x];
        }
      }
      return image;
    });
  }
  const sourceRead = getImageData(sourceAlpha);
  const maskRead = mask && getImageData(mask);
  const layer = {
    width: sourceWidth, height: sourceHeight, opacity,
    ctx: { getImageData: sourceRead }, mask: mask && {}, maskCtx: { getImageData: maskRead }, maskEnabled,
  } as unknown as Layer;
  const rgba = new Uint8ClampedArray(plan.width * plan.height * 4);
  const createImageData = vi.fn((width: number, height: number) => new ImageData(width, height));
  const putImageData = vi.fn((strip: ImageData, x: number, y: number, _sx: number, _sy: number, width: number, height: number) => {
    rgba.set(strip.data.subarray(0, width * height * 4), (y * plan.width + x) * 4);
  });
  plan.draw({ createImageData, putImageData } as unknown as CanvasRenderingContext2D, layer);
  return {
    sourceRead, maskRead, createImageData, putImageData,
    at(x: number, y: number) {
      const i = ((y - plan.y) * plan.width + x - plan.x) * 4;
      return [...rgba.subarray(i, i + 4)];
    },
  };
}

describe('PSD shadow and outside stroke', () => {
  it('uses fixed-point mask coverage at a crisp two-pixel inset', () => {
    const inset = stroke({ position: 'inside', size: px(2) });
    const plan = planPsdClippedInset(inset, bounds(12, 12))!;
    const paint = Array(144).fill(255);
    const mask = paint.slice();
    mask[5 * 12 + 4] = 0;
    mask[5 * 12 + 5] = 32;
    const band = render(plan, 12, 12, paint, mask);
    expect(band.at(4, 5)[3]).toBe(0);
    expect(band.at(5, 5)[3]).toBe(255);
    expect(band.at(6, 6)[3]).toBe(255);
    // At distance sqrt(5), 223 levels of inverse coverage lose 59.
    expect(band.at(7, 6)[3]).toBe(164);
    expect(band.at(8, 6)[3]).toBe(0);
  });

  it('keeps the ordinary inset for a slight dip or a soft mask', () => {
    const inset = stroke({ position: 'inside', size: px(2) });
    const rect = bounds(12, 12);
    const plan = planPsdClippedInset(inset, rect)!;
    const [ordinary] = planPsdEffects({ effects: { stroke: [inset] } }, rect);
    const paint = Array(144).fill(255);
    const dip = paint.slice();
    dip[65] = 254;
    const diagonal = dip.slice();
    diagonal[52] = 0;
    for (const mask of [dip, diagonal, paint.map((_, i) => Math.min(255, (i % 12) * 32))]) {
      const actual = render(plan, 12, 12, paint, mask);
      const expected = render(ordinary, 12, 12, paint, mask);
      for (let i = 0; i < 144; i++) {
        const x = i % 12, y = Math.floor(i / 12);
        expect(actual.at(x, y)).toEqual(expected.at(x, y));
      }
    }
  });

  it('places a clipped double stroke around the baked raster at its stored pixel width', () => {
    const source = clippedStrokePair();
    const frame = bounds(5, 5, 3, 2);
    const [exterior, interior] = planPsdClippedStrokes(source, frame);
    expect(exterior).toMatchObject({
      x: 2, y: 1, width: 7, height: 7, clipToBase: true, blendMode: 'normal', opacity: 1,
    });
    expect(exterior.above).toBeUndefined();
    expect(interior).toMatchObject({ ...frame, above: true, clipToBase: true });

    const alpha = Array.from({ length: 25 }, (_, i) =>
      i % 5 > 0 && i % 5 < 4 && Math.floor(i / 5) > 0 && Math.floor(i / 5) < 4 ? 255 : 0);
    const red = render(exterior, 5, 5, alpha);
    const blue = render(interior, 5, 5, alpha);
    expect(red.at(3, 2)).toEqual([255, 0, 0, 150]);
    expect(red.at(4, 2)).toEqual([255, 0, 0, 255]);
    expect(red.at(4, 3)[3]).toBe(0);
    expect(red.at(4, 1)[3]).toBe(0);
    expect(blue.at(4, 3)).toEqual([0, 0, 255, 255]);
    expect(blue.at(5, 4)[3]).toBe(0);

    expect(planPsdEffects(source, frame)).toEqual([]);
    const [ordinaryExterior] = planPsdEffects({ ...source, clipping: false }, frame);
    expect(ordinaryExterior).toMatchObject({ x: 1, y: 0, width: 9, height: 9 });
    expect(ordinaryExterior.clipToBase).toBeUndefined();
  });

  it('uses the raw inside-band alpha when the sibling clips to a shared base', () => {
    const source = clippedStrokePair();
    const [_, plan] = planPsdClippedStrokes(source, bounds(1, 1));
    expect(render(plan, 1, 1, [128]).at(0, 0)).toEqual([0, 0, 255, 128]);
    const [, ordinary] = planPsdEffects({
      ...source, clipping: false, effects: { ...source.effects, scale: 1 },
    }, bounds(1, 1));
    expect(render(ordinary, 1, 1, [128]).at(0, 0)).toEqual([0, 0, 255, 255]);
  });

  it('declines clipped pairs with ambiguous widths, masks, blending, or competing effects', () => {
    const source = clippedStrokePair();
    const frame = bounds(8, 8);
    const invalid: PsdLayer[] = [
      { ...source, clipping: false }, { ...source, mask: { defaultColor: 255 } },
      { ...source, blendMode: 'multiply' }, { ...source, blendClippendElements: false },
      { ...source, opacity: 0.5 }, { ...source, fillOpacity: 0.5 },
      { ...source, knockout: true }, { ...source, blendInteriorElements: true },
      { ...source, effects: { ...source.effects, scale: 2 } },
      { ...source, effects: { ...source.effects, dropShadow: [shadow()] } },
      { ...source, effects: { stroke: [stroke({ position: 'inside', opacity: 0.5 }), stroke()] } },
      { ...source, effects: { stroke: [stroke({ position: 'inside', size: px(1.5) }), stroke()] } },
      { ...source, effects: { stroke: [stroke(), stroke()] } },
      { ...source, blendingRanges: {
        compositeGrayBlendSource: [0, 0, 200, 255], compositeGraphBlendDestinationRange: [0, 0, 255, 255], ranges: [],
      } },
    ];
    for (const layer of invalid) expect(planPsdClippedStrokes(layer, frame)).toEqual([]);
    expect(planPsdClippedStrokes(source, bounds(LIMITS.maxCanvasDimension, 1))).toEqual([]);
    expect(planPsdClippedStrokes({
      ...source, vectorStroke: undefined, effects: { ...source.effects, scale: 1 },
    }, frame)).toHaveLength(2);
  });

  it('moves a hard shadow away from the light and multiplies mask and source alpha once', () => {
    const [plan] = planPsdEffects({ effects: { dropShadow: [shadow()] } }, bounds(2, 1, -3, 5));
    expect(plan).toMatchObject({
      x: -3, y: 8, width: 2, height: 1, opacity: 0.5, blendMode: 'multiply', suffix: ' / Shadow',
    });
    const masked = render(plan, 2, 1, [255, 128], [0, 128]);
    expect(masked.at(-3, 8)).toEqual([0, 0, 0, 0]);
    expect(masked.at(-2, 8)).toEqual([0, 0, 0, 64]);
    const disabled = render(plan, 2, 1, [255, 128], [0, 128], false);
    expect(disabled.at(-2, 8)).toEqual([0, 0, 0, 128]);
    expect(disabled.maskRead).not.toHaveBeenCalled();
  });

  it('accepts the round-tripped empty contour for a default hard shadow', () => {
    const [plan] = planPsdEffects({
      effects: { dropShadow: [shadow({ contour: { name: '', curve: [] } })] },
    }, bounds(1, 1));
    expect(plan).toMatchObject({ y: 3, suffix: ' / Shadow' });
    expect(render(plan, 1, 1, [255]).at(0, 3)).toEqual([0, 0, 0, 255]);
  });

  it('preserves fractional offsets and uses the PSD global angle only when enabled', () => {
    const [global] = planPsdEffects({
      effects: { dropShadow: [shadow({ useGlobalLight: true, distance: px(1.5), size: px(0.1) })] },
    }, bounds(1, 1, 9, 9), 0);
    expect(global).toMatchObject({ x: 7, y: 9, width: 2, height: 1 });
    const shifted = render(global, 1, 1, [255]);
    expect(shifted.at(7, 9)[3]).toBe(128);
    expect(shifted.at(8, 9)[3]).toBe(128);
    const [local] = planPsdEffects({
      effects: { dropShadow: [shadow({ useGlobalLight: false, distance: px(4) })] },
    }, bounds(1, 1), 0);
    expect(local).toMatchObject({ x: 0, y: 4, width: 1, height: 1 });
  });

  it('rounds a diagonal hard shadow onto the pixel grid', () => {
    const [plan] = planPsdEffects({
      effects: { dropShadow: [shadow({ angle: 45, distance: px(20) })] },
    }, bounds(1, 1));
    expect(plan).toMatchObject({ x: -14, y: 14, width: 1, height: 1 });
    expect(render(plan, 1, 1, [255]).at(-14, 14)[3]).toBe(255);
  });

  it('conceals the shadow under the unshifted masked shape only when configured', () => {
    const [concealed, unconfined] = planPsdEffects({
      effects: { dropShadow: [
        shadow({ layerConceals: false, distance: px(1) }),
        shadow({ layerConceals: true, distance: px(1) }),
      ] },
    }, bounds(1, 2));
    expect(render(concealed, 1, 2, [255, 255], [255, 128]).at(0, 1)[3]).toBe(127);
    expect(render(unconfined, 1, 2, [255, 255], [255, 128]).at(0, 1)[3]).toBe(255);
  });

  it('conceals the shadow under the outside stroke silhouette independently of stroke opacity', () => {
    const [concealed, unconfined] = planPsdEffects({
      effects: {
        stroke: [stroke({ opacity: 0.1 })],
        dropShadow: [
          shadow({ angle: 180, distance: px(2), layerConceals: false }),
          shadow({ angle: 180, distance: px(2), layerConceals: true }),
        ],
      },
    }, bounds(2, 1));
    const drawn = render(concealed, 2, 1, [255, 255]);
    expect(drawn.at(2, 0)[3]).toBe(0);
    expect(drawn.at(3, 0)[3]).toBe(255);
    expect(render(unconfined, 2, 1, [255, 255]).at(2, 0)[3]).toBe(255);
    expect(concealed.transientBytes).toBeGreaterThan(unconfined.transientBytes);
  });

  it('lets an unbounded solid fill cast through its default-white mask at a canvas edge', () => {
    const fill: PsdLayer = {
      vectorFill: { type: 'color', color: { r: 255, g: 0, b: 0 } },
      mask: { defaultColor: 255, left: 0, top: 0, right: 3, bottom: 1 },
      rawData: { colorMode: 3, bitsPerChannel: 8, large: false, channels: [
        { id: -2, compression: 0, data: Uint8Array.of(255, 0, 0) },
      ] },
      effects: { dropShadow: [shadow({ angle: 0, distance: px(2) })] },
    };
    const frame = bounds(3, 1);
    const [plan] = planPsdEffects(fill, frame, undefined, frame);
    expect(plan).toMatchObject({ ...frame, workPixels: 9 });
    const edge = render(plan, 3, 1, [255, 255, 255], [255, 0, 0]);
    expect([0, 1, 2].map(x => edge.at(x, 0)[3])).toEqual([0, 255, 255]);

    const [withoutDocument] = planPsdEffects(fill, frame);
    const [blackDefault] = planPsdEffects({ ...fill, mask: { ...fill.mask, defaultColor: 0 } }, frame, undefined, frame);
    const [withoutFill] = planPsdEffects({ ...fill, vectorFill: undefined }, frame, undefined, frame);
    const [noMaskData] = planPsdEffects({ ...fill, rawData: undefined }, frame, undefined, frame);
    const [beyondRight] = planPsdEffects({ ...fill, mask: { ...fill.mask, right: 4 } }, frame, undefined, frame);
    const [negative] = planPsdEffects({ ...fill, mask: { ...fill.mask, left: -1, positionRelativeToLayer: true } }, frame, undefined, frame);
    for (const finite of [withoutDocument, blackDefault, withoutFill, noMaskData, beyondRight, negative]) {
      expect(finite).toMatchObject({ x: -2, y: 0, width: 3, height: 1 });
    }
  });

  it('creates a fading shadow with room for its blur on each edge', () => {
    const [plan] = planPsdEffects({
      effects: { dropShadow: [shadow({ size: px(8), distance: px(0), layerConceals: false })] },
    }, bounds(40, 40));
    const result = render(plan, 40, 40, Array(1600).fill(255));
    expect(result.at(20, 20)[3]).toBe(255);
    expect(result.at(20, -1)[3]).toBeGreaterThan(result.at(20, -5)[3]);
    expect(result.at(20, -5)[3]).toBeGreaterThan(0);
    expect(result.at(20, -5)).toEqual(result.at(20, 44));
    expect(result.at(20, -5)).toEqual(result.at(-5, 20));
  });

  it('conservatively bounds a thin soft shadow and returns zero outside its footprint', () => {
    const [plan] = planPsdEffects({
      effects: { dropShadow: [shadow({ size: px(100), distance: px(2) })] },
    }, bounds(811, 133, -107, -31));
    expect(plan.maxAlphaIn?.(bounds(250, 39, 194, 188))).toBe(4);
    expect(plan.maxAlphaIn?.(bounds(20, 10, 0, 60))).toBeGreaterThan(200);
    expect(plan.maxAlphaIn?.(bounds(5, 5, 1000, 1000))).toBe(0);
    const [hard] = planPsdEffects({ effects: { dropShadow: [shadow()] } }, bounds(4, 4));
    expect(hard.maxAlphaIn).toBeUndefined();
  });

  it('paints a circular one-pixel outside outline without painting the source interior', () => {
    const [plan] = planPsdEffects({ effects: { stroke: [stroke()] } }, bounds(1, 1, 3, 4));
    expect(plan).toMatchObject({ x: 2, y: 3, width: 3, height: 3, blendMode: 'normal', suffix: ' / Stroke' });
    const result = render(plan, 1, 1, [255], [128]);
    expect(result.at(3, 4)[3]).toBe(0);
    expect(result.at(3, 3)).toEqual([25, 125, 225, 128]);
    expect(result.at(3, 5)).toEqual([25, 125, 225, 128]);
    expect(result.at(4, 4)).toEqual([25, 125, 225, 128]);
    expect(result.at(2, 3)[3]).toBe(44);
    expect(result.at(2, 5)[3]).toBe(44);
  });

  it('fills only the missing coverage under a semitransparent edge', () => {
    const [plan] = planPsdEffects({ effects: { stroke: [stroke()] } }, bounds(2, 1));
    const result = render(plan, 2, 1, [128, 255]);
    expect(result.at(-1, 0)[3]).toBe(128);
    expect(result.at(0, 0)[3]).toBe(255);
    expect(result.at(1, 0)[3]).toBe(0);
  });

  function fadingRaster(): PsdLayer {
    return {
      left: 5, top: 5, right: 12, bottom: 12,
      rawData: { colorMode: 3, bitsPerChannel: 8, large: false, channels: [
        { id: -1, compression: 0, data: Uint8Array.of(178) },
      ] },
      effects: { stroke: [stroke({ size: px(3) })] },
    };
  }

  const fadingRasterFrame = bounds(7, 7, 5, 5);

  it('uses the three-pixel fade kernel for isolated varying raster alpha', () => {
    const source = fadingRaster();
    const [plan] = planPsdEffects(source, fadingRasterFrame, undefined, { width: 20, height: 20, children: [source] });
    const alpha = Array.from({ length: 49 }, (_, i) => [178, 186, 212, 188, 144, 122, 91][i % 7]);
    const result = render(plan, 7, 7, alpha);
    expect(result.at(5, 2)[3]).toBe(178);
    expect(result.at(4, 2)[3]).toBe(118);
    expect(result.at(3, 2)[3]).toBe(13);
    expect(result.at(2, 4)[3]).toBe(118);
    expect(result.at(2, 3)[3]).toBe(13);
    expect(result.at(5, 3)[3]).toBe(255);
    expect(result.at(6, 6)[3]).toBe(255);
    expect(plan.workPixels).toBeGreaterThan(plan.fallback!.workPixels);
    expect(plan.transientBytes).toBe(plan.fallback!.transientBytes);
    expect(render(plan.fallback!, 7, 7, alpha).at(5, 3)[3]).toBeLessThan(255);
  });

  it('uses the additive half-width and complement for a three-pixel centered fade', () => {
    const source = fadingRaster();
    source.effects = { stroke: [stroke({ position: 'center', size: px(3) })] };
    const [plan] = planPsdEffects(source, fadingRasterFrame, undefined, { width: 20, height: 20, children: [source] });
    const alpha = Array.from({ length: 49 }, (_, i) => [212, 206, 190, 170, 145, 124, 91][i % 7]);
    const result = render(plan, 7, 7, alpha);
    expect(plan).toMatchObject({ x: 3, y: 3, width: 11, height: 11, above: true, fadingRaster: true });
    expect(plan.fallback).toMatchObject({ x: 3, y: 3, width: 11, height: 11, above: true });
    expect(result.at(5, 3)[3]).toBe(85);
    expect(result.at(4, 3)[3]).toBe(25);
    expect(result.at(3, 4)[3]).toBe(25);
    expect(result.at(3, 3)[3]).toBe(0);
    expect(result.at(8, 8)).toEqual([25, 125, 225, 255]);
    expect(plan.workPixels).toBeGreaterThan(plan.fallback!.workPixels);
    expect(plan.transientBytes).toBe(plan.fallback!.transientBytes);
    expect(render(plan.fallback!, 7, 7, alpha).at(8, 8)[3]).toBeLessThan(255);
    const plateau = Array.from({ length: 49 }, (_, i) => [255, 255, 255, 145, 124, 91, 62][i % 7]);
    expect(render(plan, 7, 7, plateau).at(7, 8)[3]).toBe(238);
  });

  it.each(['horizontal', 'vertical'])('leaves a %s fade with a distant opacity dip on the ordinary path', axis => {
    const source = { ...fadingRaster(), right: 20, bottom: 20 };
    source.effects = { stroke: [stroke({ position: 'center', size: px(3) })] };
    const [plan] = planPsdEffects(source, bounds(15, 15, 5, 5), undefined, { width: 25, height: 25, children: [source] });
    const alpha = Array.from({ length: 225 }, (_, i) => {
      const offset = axis === 'horizontal' ? i % 15 : Math.floor(i / 15);
      return Math.min(255, 80 + 30 * offset);
    });
    expect(render(plan, 15, 15, alpha).at(8, 8)[3]).toBe(255);
    // A one-level dip must not acquire an opaque spot or a halo.
    alpha[10 * 15 + 10] = 254;
    const result = render(plan, 15, 15, alpha);
    const baseline = render(plan.fallback!, 15, 15, alpha);
    expect(result.at(15, 15)[3]).toBe(1);
    expect(result.at(8, 8)).toEqual(baseline.at(8, 8));
    // A stripe reverses direction on only one axis.
    for (let i = 0; i < 15; i++) alpha[axis === 'horizontal' ? i * 15 + 10 : 10 * 15 + i] = 254;
    expect(render(plan, 15, 15, alpha).at(15, 15)[3]).toBe(1);
  });

  it('retains the binary three-pixel centered stroke even with explicit raster alpha', () => {
    const source = fadingRaster();
    source.effects = { stroke: [stroke({ position: 'center', size: px(3) })] };
    const [plan] = planPsdEffects(source, fadingRasterFrame, undefined, { width: 20, height: 20, children: [source] });
    const alpha = Array<number>(49).fill(255);
    const result = render(plan, 7, 7, alpha);
    const baseline = render(plan.fallback!, 7, 7, alpha);
    for (let y = plan.y; y < plan.y + plan.height; y++) {
      for (let x = plan.x; x < plan.x + plan.width; x++) expect(result.at(x, y)).toEqual(baseline.at(x, y));
    }
  });

  it.each([1, 2, 5, 7])('keeps the previous centered kernel at width %i', size => {
    const source = fadingRaster();
    source.effects = { stroke: [stroke({ position: 'center', size: px(size) })] };
    const [plan] = planPsdEffects(source, fadingRasterFrame, undefined, { width: 20, height: 20, children: [source] });
    expect(plan.fadingRaster).toBeUndefined();
    expect(plan.fallback).toBeUndefined();
  });

  it.each([
    { name: 'binary', alpha: Array<number>(49).fill(255) },
    { name: 'near-uniform', alpha: Array.from({ length: 49 }, (_, i) => 127 + i % 2) },
    { name: 'separated paint', alpha: Array.from({ length: 49 }, (_, i) =>
      i === 5 || i === 12 || i === 13 ? 0 : 1 + 5 * i) },
    { name: 'gap between rows', alpha: Array.from({ length: 49 }, (_, i) => i >= 42 ? 0 : 3 + 5 * i) },
    { name: 'two-pixel edge', alpha: Array.from({ length: 49 }, (_, i) =>
      [40, 150, 255, 255, 255, 200, 60][i % 7]) },
    { name: 'faint side tip', alpha: Array.from({ length: 49 }, (_, i) =>
      i === 6 ? 1 : [178, 186, 212, 188, 144, 122, 0][i % 7]) },
    { name: 'faint top tip', alpha: Array.from({ length: 49 }, (_, i) =>
      i < 7 ? (i === 3 ? 1 : 0) : 50 + 4 * i) },
    { name: 'uniform', alpha: Array<number>(49).fill(128) },
    { name: 'edge-only', alpha: Array.from({ length: 49 }, (_, i) => i % 7 === 0 ? 40 + i : 255) },
  ])('keeps the previous stroke for $name opacity', ({ alpha }) => {
    const source = fadingRaster();
    const [plan] = planPsdEffects(source, fadingRasterFrame, undefined, { width: 20, height: 20, children: [source] });
    const result = render(plan, 7, 7, alpha);
    const baseline = render(plan.fallback!, 7, 7, alpha);
    for (let y = plan.y; y < plan.y + plan.height; y++) {
      for (let x = plan.x; x < plan.x + plan.width; x++) expect(result.at(x, y)).toEqual(baseline.at(x, y));
    }
  });

  it('falls back before scanning an oversized fade or one with ambiguous alpha', () => {
    const source = fadingRaster();
    const large = { ...source, right: 1005, bottom: 1005 };
    const repeated = { ...source, rawData: { ...source.rawData!, channels: [
      ...source.rawData!.channels, ...source.rawData!.channels,
    ] } };
    for (const layer of [large, repeated, { ...source, rawData: undefined }]) {
      const area = layer === large ? bounds(1000, 1000, 5, 5) : fadingRasterFrame;
      const [plan] = planPsdEffects(layer, area, undefined, { width: 1024, height: 1024, children: [layer] });
      expect(plan.suffix).toBe(' / Stroke');
      expect(plan.fadingRaster).toBeUndefined();
      expect(plan.fallback).toBeUndefined();
    }
  });

  it('keeps the legacy plan with a mask, another stroke width or paint near the outer edge', () => {
    const source = fadingRaster();
    const nearby: PsdLayer = { left: 2, top: 5, right: 3, bottom: 6 };
    const masked = { ...source, mask: { defaultColor: 255 } };
    const wide = { ...source, effects: { stroke: [stroke({ size: px(4) })] } };
    for (const [layer, children] of [[source, [source, nearby]], [masked, [masked]], [wide, [wide]]] as const) {
      const [plan] = planPsdEffects(layer, fadingRasterFrame, undefined, { width: 20, height: 20, children: [...children] });
      expect(plan.fallback).toBeUndefined();
    }
  });

  it('centers odd widths with even fractional coverage on both sides of the edge', () => {
    const [plan] = planPsdEffects({
      effects: { stroke: [stroke({ position: 'center', size: px(3), opacity: 0.6, blendMode: 'multiply' })] },
    }, bounds(8, 8, 10, 20));
    expect(plan).toMatchObject({
      x: 8, y: 18, width: 12, height: 12,
      suffix: ' / Stroke', above: true, opacity: 0.6, blendMode: 'multiply',
    });
    const result = render(plan, 8, 8, Array(64).fill(255));
    expect([8, 9, 10, 11, 12, 13].map(x => result.at(x, 24)[3])).toEqual([128, 255, 255, 128, 0, 0]);
    expect(result.at(8, 19)[3]).toBe(67);
    expect(result.at(9, 18)[3]).toBe(67);
    expect(result.at(14, 24)[3]).toBe(0);
  });

  it('uses the enabled mask as a centered contour around a hole', () => {
    const [plan] = planPsdEffects({
      effects: { stroke: [stroke({ position: 'center' })] },
    }, bounds(5, 5));
    const mask = Array(25).fill(255);
    mask[12] = 0;
    const result = render(plan, 5, 5, Array(25).fill(255), mask);
    expect(result.at(2, 2)[3]).toBe(128);
    expect(result.at(2, 3)[3]).toBe(128);
    expect(result.at(2, 0)[3]).toBe(128);
    expect(render(plan, 5, 5, Array(25).fill(255), mask, false).at(2, 2)[3]).toBe(0);
  });

  it.each(['center', 'inside', 'outside'] as const)('uses the opaque vector contour for an isolated gradient with a %s stroke', position => {
    const shape = gradientShape();
    shape.effects = { stroke: [stroke({ position })] };
    const frame = bounds(5, 5, 5, 5);
    const [plan] = planPsdEffects(shape, frame, undefined, { width: 20, height: 20 });
    const [raster] = planPsdEffects(shape, frame);
    const scratchContext = {
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
      bezierCurveTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
        const image = new ImageData(width, height);
        for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
        return image;
      }),
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(scratchContext as unknown as CanvasRenderingContext2D);
    try {
      const outside = position === 'outside';
      const alpha = Array(25).fill(0);
      if (outside) alpha[0] = 128;
      const result = render(plan, 5, 5, alpha);
      expect(scratchContext.bezierCurveTo).toHaveBeenCalledTimes(4);
      expect(scratchContext.fill).toHaveBeenCalledWith('evenodd');
      expect(scratchContext.getImageData).toHaveBeenCalledWith(0, 0, 3, 3);
      expect(getContext.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
      expect(result.sourceRead).toHaveBeenCalledTimes(outside ? 1 : 0);
      expect(plan.clipToBase).toBeUndefined();
      const edge = position === 'center' ? 128 : outside ? 255 : 0;
      expect(result.at(5, 7)[3]).toBe(edge);
      expect(result.at(9, 7)[3]).toBe(edge);
      expect(result.at(6, 7)[3]).toBe(position === 'center' ? 128 : outside ? 0 : 255);
      expect(result.at(7, 7)[3]).toBe(0);
      // The diagonal corner contributes 88 levels over transparency, so it
      // needs alpha 177 behind a raster pixel that already covers half the area.
      if (outside) expect(result.at(5, 5)[3]).toBe(177);
      const rasterPixels = outside ? plan.width * plan.height : 0;
      expect(plan.transientBytes).toBe(raster.transientBytes + 4 * 3 * 3 + rasterPixels);
      expect(plan.workPixels).toBe(raster.workPixels + 2 * 3 * 3 + rasterPixels);
    } finally {
      getContext.mockRestore();
    }
  });

  it.each([1, 2, 3, 5, 7])('paints exactly %i inside pixels on a solid square', size => {
    const frame = bounds(16, 16, 2, 5);
    const [plan] = planPsdEffects({ effects: { stroke: [stroke({ position: 'inside', size: px(size) })] } }, frame);
    expect(plan).toMatchObject({ ...frame, above: true, clipToBase: true });
    const canvas = render(plan, 16, 16, Array(256).fill(255));
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        expect(canvas.at(x + frame.x, y + frame.y)[3]).toBe(Math.min(x, y, 15 - x, 15 - y) < size ? 255 : 0);
      }
    }
  });

  it('normalizes an inside stroke to raster coverage and leaves a masked hole untouched', () => {
    const frame = bounds(5, 5);
    const source: PsdLayer = { effects: { stroke: [stroke({ position: 'inside' })] } };
    const [plan] = planPsdEffects(source, frame);
    const mask = Array(25).fill(128);
    mask[12] = 0;
    const result = render(plan, 5, 5, Array(25).fill(128), mask);
    expect(plan.clipToBase).toBe(true);
    expect(result.at(2, 2)[3]).toBe(0);
    expect(result.at(2, 3)[3]).toBe(255);
    expect(result.at(2, 0)[3]).toBe(255);
    expect(result.at(1, 1)[3]).toBeLessThan(255);

    const [noFill] = planPsdEffects({ ...source, fillOpacity: 0 }, frame);
    expect(noFill.above).toBe(true);
    expect(noFill.clipToBase).toBeUndefined();
    expect(render(noFill, 5, 5, Array(25).fill(128), mask, true, 0).at(2, 0)[3]).toBe(64);
  });

  it('preserves independent inside paint over a Multiply base', () => {
    const [plan] = planPsdEffects({
      blendMode: 'multiply', effects: { stroke: [stroke({ position: 'inside', blendMode: 'normal' })] },
    }, { x: 0, y: 0, width: 8, height: 8 });
    expect(plan.above).toBe(true);
    expect(plan.clipToBase).toBeFalsy();
    expect(plan.blendMode).toBe('normal');
    const edge = render(plan, 8, 8, [128, ...Array(63).fill(255)]);
    expect(edge.at(0, 0)[3]).toBe(0);
    expect(edge.at(1, 0)[3]).toBe(255);
  });

  it('keeps mixed strokes ordered and leaves the shadow outside an inside stroke', () => {
    const frame = bounds(2, 1);
    const inset = stroke({ position: 'inside', size: px(3) });
    const outset = stroke({ size: px(1), opacity: 0.6 });
    const shadowAndInset = planPsdEffects({
      effects: { stroke: [inset], dropShadow: [shadow({ angle: 180, distance: px(1) })] },
    }, frame);
    const [drop, inside] = shadowAndInset;
    expect(shadowAndInset).toHaveLength(2);
    expect(drop.suffix).toBe(' / Shadow');
    expect(inside.clipToBase).toBe(true);
    expect(render(drop, 2, 1, [255, 255]).at(2, 0)[3]).toBe(255);

    const mixed = planPsdEffects({ effects: { stroke: [inset, outset] } }, frame);
    expect(mixed.map(plan => [plan.above, plan.clipToBase, plan.opacity])).toEqual([
      [undefined, undefined, 0.6], [true, true, 1],
    ]);
    const centers = planPsdEffects({
      effects: { stroke: [inset, stroke({ position: 'center', opacity: 0.8 })] },
    }, frame);
    expect(centers.map(plan => [plan.above, plan.clipToBase, plan.opacity])).toEqual([
      [true, undefined, 0.8], [true, undefined, 1],
    ]);
  });

  it('uses the source coverage for a solid stroke pair at reduced layer opacity', () => {
    const opacity = 128 / 255;
    const frame = bounds(5, 5);
    const source: PsdLayer = { opacity, effects: { stroke: [
      stroke({ color: { r: 0, g: 0, b: 255 } }),
      stroke({ position: 'inside', color: { r: 0, g: 255, b: 0 } }),
    ] } };
    const [outside, inside] = planPsdEffects(source, frame);
    expect(outside.clipToBase).toBeUndefined();
    expect(inside).toMatchObject({ above: true, clipToBase: true, opacity: 1 });
    const alpha = Array.from({ length: 25 }, (_, i) => i % 5 === 0 ? 128 : 255);
    const blue = render(outside, 5, 5, alpha, undefined, true, opacity);
    const green = render(inside, 5, 5, alpha, undefined, true, opacity);
    expect(blue.at(0, 2)).toEqual([0, 0, 255, 170]);
    expect(green.at(0, 2)).toEqual([0, 255, 0, 255]);
    expect(green.at(2, 2)[3]).toBe(0);

    const [outerDefinition, innerDefinition] = source.effects!.stroke!;
    const excluded: PsdLayer[] = [
      { ...source, clipping: true },
      { ...source, mask: { defaultColor: 255 } },
      { ...source, blendMode: 'multiply' },
      { ...source, fillOpacity: 0.5 },
      { ...source, effects: { stroke: [outerDefinition, { ...innerDefinition, blendMode: 'multiply' }] } },
      { ...source, effects: { stroke: [outerDefinition, innerDefinition, stroke({ position: 'center' })] } },
      { ...source, effects: { stroke: [outerDefinition, innerDefinition], dropShadow: [shadow()] } },
      { ...source, effects: { stroke: [{ ...outerDefinition, size: px(0) }, innerDefinition] } },
    ];
    for (const layer of excluded) expect(planPsdEffects(layer, frame).some(plan => plan.above)).toBe(false);
    expect(planPsdEffects(source, frame, undefined, undefined, opacity / 2).some(plan => plan.above)).toBe(false);
  });

  it.each(['center', 'outside'] as const)('keeps raster coverage for a %s stroke with a competing style, mask, or misaligned contour', position => {
    const shape = gradientShape();
    shape.effects = { stroke: [stroke({ position })] };
    const frame = bounds(5, 5, 5, 5);
    const page = { width: 20, height: 20 };
    const [raster] = planPsdEffects(shape, frame);
    const masked = planPsdEffects({ ...shape, mask: { defaultColor: 255 } }, frame, undefined, page);
    const competing = planPsdEffects({
      ...shape, effects: { ...shape.effects, innerShadow: [shadow()] },
    }, frame, undefined, page);
    const displaced = planPsdEffects(shape, bounds(5, 5, 7, 5), undefined, page);
    for (const [plan] of [masked, competing, displaced]) expect(plan.transientBytes).toBe(raster.transientBytes);
    expect(render(masked[0], 5, 5, Array(25).fill(0)).sourceRead).toHaveBeenCalled();
  });

  it('keeps raster coverage for a non-Normal or partially opaque outside style', () => {
    const shape = gradientShape();
    const frame = bounds(5, 5, 5, 5);
    const page = { width: 20, height: 20 };
    const outside = stroke();
    for (const layer of [
      { ...shape, opacity: 0.5, effects: { stroke: [outside] } },
      { ...shape, effects: { stroke: [{ ...outside, opacity: 0.5 }] } },
      { ...shape, effects: { stroke: [{ ...outside, blendMode: 'multiply' as const }] } },
    ]) {
      const [plan] = planPsdEffects(layer, frame, undefined, page);
      const [raster] = planPsdEffects(layer, frame);
      expect(plan.transientBytes).toBe(raster.transientBytes);
    }
  });

  it('skips centered paint and its shadow knockout below full effective opacity with a visible fill', () => {
    const source: PsdLayer = { effects: {
      stroke: [stroke({ position: 'center', size: px(3) })],
      dropShadow: [shadow({ angle: 180, distance: px(2) })],
    } };
    const frame = bounds(2, 1);
    const local = planPsdEffects({ ...source, opacity: 0.5 }, frame);
    const inherited = planPsdEffects(source, frame, undefined, undefined, 0.5);
    for (const plans of [local, inherited]) {
      expect(plans.map(plan => plan.suffix)).toEqual([' / Shadow']);
      expect(render(plans[0], 2, 1, [255, 255]).at(2, 0)[3]).toBe(255);
    }
    const empty = { opacity: 0.5, fillOpacity: 0 };
    const centered = stroke({ position: 'center' });
    expect(planPsdEffects({ ...source, ...empty }, frame).some(plan => plan.above)).toBe(false);
    expect(planPsdEffects({ ...empty, effects: { stroke: [centered, centered] } }, frame)).toHaveLength(0);
    expect(planPsdEffects({ ...empty, effects: { stroke: [centered] } }, frame)).toHaveLength(1);
    expect(planPsdEffects({ ...source, opacity: 0.5, effects: { stroke: [stroke()] } }, frame)).toHaveLength(1);
  });

  it('gives centered strokes an erosion budget and only uses their outer coverage for shadow knockout', () => {
    const [concealed, unconfined, centered] = planPsdEffects({
      effects: {
        stroke: [stroke({ position: 'center', size: px(3) })],
        dropShadow: [
          shadow({ angle: 180, distance: px(2), layerConceals: false }),
          shadow({ angle: 180, distance: px(2), layerConceals: true }),
        ],
      },
    }, bounds(2, 1));
    const drawn = render(concealed, 2, 1, [255, 255]);
    expect(drawn.at(2, 0)[3]).toBe(0);
    expect(drawn.at(3, 0)[3]).toBe(127);
    expect(render(unconfined, 2, 1, [255, 255]).at(3, 0)[3]).toBe(255);
    const [outside, shifted] = planPsdEffects({
      effects: { stroke: [stroke({ position: 'center', size: px(2) }), stroke()] },
    }, bounds(2, 1));
    expect(outside.above).toBeUndefined();
    expect(shifted.above).toBe(true);
    expect(centered.above).toBe(true);
    expect(shifted.transientBytes).toBe(outside.transientBytes + outside.width * outside.height);
    expect(shifted.workPixels).toBeGreaterThan(outside.workPixels);
  });

  it('retains the hard outline when antialiasing would exceed the stroke work limit', () => {
    const [plan] = planPsdEffects({ effects: { stroke: [stroke({ size: px(10) })] } }, bounds(1000, 1000));
    expect(plan.workPixels).toBe(1020 * 1020 * 23);
  });

  it('keeps the expanded edge at the effective layer opacity when composited', () => {
    const [plan] = planPsdEffects({ effects: { stroke: [stroke()] } }, bounds(2, 1));
    const result = render(plan, 2, 1, [128, 255], undefined, true, 0.5);
    const baseAlpha = 128 / 255 * 0.5;
    const outlineAlpha = result.at(0, 0)[3] / 255 * 0.5;
    expect(baseAlpha + outlineAlpha * (1 - baseAlpha)).toBeCloseTo(0.5, 2);
  });

  it('returns enabled effects in bottom-to-top order with strokes nearest the base', () => {
    const plans = planPsdEffects({
      effects: {
        dropShadow: [shadow(), shadow({ enabled: false }), shadow({ opacity: 0.25, blendMode: 'darken' })],
        stroke: [stroke({ opacity: 0.75 }), stroke({ opacity: 0.2 })],
      },
    }, bounds(2, 1));
    expect(plans.map(effect => [effect.suffix, effect.opacity, effect.blendMode])).toEqual([
      [' / Shadow', 0.25, 'darken'], [' / Shadow', 0.5, 'multiply'],
      [' / Stroke', 0.2, 'normal'], [' / Stroke', 0.75, 'normal'],
    ]);
  });

  it('skips unsupported modes, styles, group masks, and geometry without allocating image data', () => {
    const styles: PsdLayer = { effects: {
      dropShadow: [
        shadow({ choke: px(4) }),
        shadow({ blendMode: 'dissolve' }),
        shadow({ opacity: NaN }),
        shadow({ present: false }),
        shadow({ contour: { name: 'Curve', curve: [{ x: 0, y: 0 }, { x: 10, y: 50 }, { x: 255, y: 255 }] } }),
      ],
      stroke: [stroke({ overprint: true }), stroke({ fillType: 'gradient' }), stroke({ size: { units: 'Points', value: 5 } })],
    } };
    expect(planPsdEffects(styles, bounds(10, 10))).toEqual([]);
    const normal = { effects: { dropShadow: [shadow()], stroke: [stroke()] } };
    expect(planPsdEffects({ ...normal, clipping: true }, bounds(10, 10))).toEqual([]);
    expect(planPsdEffects({ ...normal, layerMaskAsGlobalMask: true }, bounds(10, 10))).toEqual([]);
    expect(planPsdEffects({ effects: { ...normal.effects, disabled: true } }, bounds(10, 10))).toEqual([]);
    expect(planPsdEffects(normal, bounds(LIMITS.maxCanvasDimension + 1, 1))).toEqual([]);
    expect(planPsdEffects({ effects: { stroke: [stroke()] } }, bounds(LIMITS.maxCanvasDimension, 1))).toEqual([]);
    expect(planPsdEffects({ effects: { stroke: [stroke({ size: px(100) })] } }, bounds(1000, 1000))).toEqual([]);
    expect(planPsdEffects({ effects: { dropShadow: Array(64).fill(shadow()) } }, bounds(2000, 1000))).toEqual([]);
  });

  it('bounds mask readback and pixel writes to strips and declares a working-memory estimate', () => {
    const width = 300;
    const height = 250;
    const [plan] = planPsdEffects({ effects: { dropShadow: [shadow()] } }, bounds(width, height));
    const result = render(plan, width, height, Array(width * height).fill(200), Array(width * height).fill(255));
    expect(result.sourceRead.mock.calls.length).toBeGreaterThan(2);
    expect(result.sourceRead.mock.calls.every(([, , cols, rows]) => cols * rows <= 65_536)).toBe(true);
    expect(result.maskRead?.mock.calls.every(([, , cols, rows]) => cols * rows <= 65_536)).toBe(true);
    expect(result.createImageData.mock.calls.every(([cols, rows]) => cols * rows <= 65_536)).toBe(true);
    expect(result.putImageData).toHaveBeenCalledTimes(2);
    expect(plan.transientBytes).toBe(width * height * 2 + 512 * 1024);
    expect(result.at(20, 249)[3]).toBe(43);
    expect(result.at(20, 252)[3]).toBe(200);
  });
});
