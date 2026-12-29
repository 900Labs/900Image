import { writePsd, type Layer as PsdLayer, type LayerEffectStroke } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import * as effects from '../utils/psd-effects';
import type { Layer } from '../types';
import { LIMITS } from '../utils/limits';
import { importPsdFromBuffer } from '../utils/psd-import';
import { mockCanvasCopy } from './mock-canvas-copy';

const page = { width: 18, height: 18 };
const paintSize = 11;
const paintRgb = [37, 121, 206] as const;
const overlayRgb = { r: 233, g: 45, b: 80 };
const strokeRgb = { r: 17, g: 224, b: 92 };
const stroke: LayerEffectStroke = {
  enabled: true, opacity: 1, blendMode: 'normal', fillType: 'color',
  position: 'inside', size: { units: 'Pixels', value: 2 }, color: strokeRgb,
};

function image(width: number, height: number, pixel: (x: number, y: number) => readonly number[]) {
  const data = new ImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.data.set(pixel(x, y), (y * width + x) * 4);
  }
  return data;
}

function host(masked = false): PsdLayer {
  const imageData = image(16, 16, () => [77, 102, 137, 255]);
  const mask = masked
    ? { imageData: image(16, 16, x => x >= 5 ? [255, 255, 255, 255] : [0, 0, 0, 255]), defaultColor: 0 }
    : undefined;
  return { name: 'Host', blendMode: 'normal', imageData, mask };
}

function child(strokeWidth = 0): PsdLayer {
  const effects: NonNullable<PsdLayer['effects']> = {
    solidFill: [{ enabled: true, opacity: 0.4, blendMode: 'normal', color: overlayRgb }],
  };
  if (strokeWidth > 0) effects.stroke = [{ ...stroke, size: { units: 'Pixels', value: strokeWidth } }];
  return {
    name: 'Child', left: 3, top: 4, clipping: true, blendMode: 'normal',
    imageData: image(paintSize, paintSize, (x, y) => [...paintRgb,
      x > 0 && x < paintSize - 1 && y > 0 && y < paintSize - 1 ? 255 : 0]),
    effects,
  };
}

function plain(name: string, clipping = false): PsdLayer {
  return { name, clipping, left: 6, top: 6, imageData: image(2, 2, () => [220, 220, 220, 255]) };
}

function bordered(source: PsdLayer, top: number, width: number): PsdLayer {
  const left = -2, height = 10, borderWidth = 2;
  return {
    ...source, left: left - 1, top: top - 1,
    imageData: image(width + 2, height + 2, (x, y) => {
      const edge = Math.min(x - 1, y - 1, width - x, height - y);
      if (edge < 0) return [0, 0, 0, 0];
      return [...(edge < borderWidth ? [strokeRgb.r, strokeRgb.g, strokeRgb.b] : paintRgb), 255];
    }),
    vectorFill: { type: 'color', color: { r: paintRgb[0], g: paintRgb[1], b: paintRgb[2] } },
    vectorStroke: {
      strokeEnabled: true, fillEnabled: true, lineAlignment: 'inside',
      lineWidth: { units: 'Pixels', value: borderWidth }, content: { type: 'color', color: strokeRgb },
    },
    vectorMask: { paths: [{
      open: false, fillRule: 'even-odd', operation: 'combine',
      knots: [[left, top], [left + width, top], [left + width, top + height], [left, top + height]]
        .map(([x, y]) => ({ linked: false, points: [x, y, x, y, x, y] })),
    }] },
  };
}

function changePixel(layer: PsdLayer, x: number, y: number, channel: number, value: number) {
  const image = layer.imageData!;
  const i = ((y - layer.top!) * image.width + x - layer.left!) * 4;
  image.data[i + channel] = value;
}

function rgbaAt(layer: Layer, x: number, y: number) {
  const localX = x - layer.x;
  const localY = y - layer.y;
  if (localX < 0 || localX >= layer.width || localY < 0 || localY >= layer.height) return [0, 0, 0, 0];
  const i = (localY * layer.width + localX) * 4;
  return Array.from(layer.ctx.getImageData(0, 0, layer.width, layer.height).data.subarray(i, i + 4));
}

async function load(children: PsdLayer[]) {
  const canvas = mockCanvasCopy();
  try {
    return await importPsdFromBuffer(writePsd({ ...page, children }));
  } finally {
    canvas.mockRestore();
  }
}

describe('clipped Photoshop color effects', () => {
  it.each([
    { width: 0, style: 'without a stroke' },
    { width: 2, style: 'with a 2-pixel stroke' },
    { width: 3, style: 'with a 3-pixel stroke' },
  ])('imports a color overlay $style in the same clipping run', async ({ width }) => {
    const paired = width > 0;
    const { layers } = await load([host(true), child(width), plain('Next clip', true), plain('Foreground')]);
    expect(layers.map(layer => layer.name)).toEqual([
      'Host', 'Child', 'Child / Color Overlay', ...(paired ? ['Child / Stroke'] : []), 'Next clip', 'Foreground',
    ]);
    expect(layers.map(layer => !!layer.clipped)).toEqual([
      false, true, true, ...(paired ? [true] : []), true, false,
    ]);
    const [base, original, overlay] = layers;
    expect(base.maskEnabled).toBe(true);
    const mask = base.maskCtx!.getImageData(0, 0, base.width, base.height).data;
    expect([mask[3], mask[5 * 4 + 3]]).toEqual([0, 255]);
    expect(original).toMatchObject({ x: 3, y: 4, width: paintSize, height: paintSize, opacity: 1 });
    expect(rgbaAt(original, 4, 8)).toEqual([...paintRgb, 255]);
    expect(rgbaAt(original, 3, 8)[3]).toBe(0);
    expect(overlay).toMatchObject({ visible: true, blendMode: 'normal', mask: null });
    expect(overlay.opacity).toBeCloseTo(0.4);
    expect(rgbaAt(overlay, 4, 8)).toEqual([overlayRgb.r, overlayRgb.g, overlayRgb.b, 255]);
    expect(rgbaAt(overlay, 3, 8)[3]).toBe(0);

    if (paired) {
      const inner = layers[3];
      expect(inner).toMatchObject({ visible: true, opacity: 1, blendMode: 'normal', mask: null });
      expect(rgbaAt(inner, 4, 8)).toEqual([strokeRgb.r, strokeRgb.g, strokeRgb.b, 255]);
      expect(rgbaAt(inner, 5, 8)[3]).toBe(255);
      expect(rgbaAt(inner, 6, 8)[3]).toBe(width === 3 ? 255 : 0);
      expect(rgbaAt(inner, 7, 8)[3]).toBe(0);
      expect(rgbaAt(inner, 3, 8)[3]).toBe(0);
    }
  });

  it.each([
    ['one partial pixel', (source: PsdLayer) => { source.imageData!.data[(5 * paintSize + 5) * 4 + 3] = 128; }],
    ['active child mask', (source: PsdLayer) => { source.mask = { imageData: image(paintSize, paintSize, () => [110, 110, 110, 255]) }; }],
    ['child blend mode', (source: PsdLayer) => { source.blendMode = 'multiply'; }],
    ['effect blend mode', (source: PsdLayer) => { source.effects!.solidFill![0].blendMode = 'multiply'; }],
    ['second overlay', (source: PsdLayer) => { source.effects!.solidFill!.push({ ...source.effects!.solidFill![0] }); }],
    ['extra effect', (source: PsdLayer) => { source.effects!.dropShadow = [{ enabled: true, color: strokeRgb,
      size: { units: 'Pixels', value: 1 }, distance: { units: 'Pixels', value: 2 }, opacity: 0.5 }]; }],
    ['fractional stroke width', (source: PsdLayer) => { source.effects!.stroke![0].size!.value = 2.5; }],
    ['outside stroke', (source: PsdLayer) => { source.effects!.stroke![0].position = 'outside'; }],
    ['partial stroke opacity', (source: PsdLayer) => { source.effects!.stroke![0].opacity = 0.5; }],
    ['child opacity', (source: PsdLayer) => { source.opacity = 0.5; }],
    ['child fill', (source: PsdLayer) => { source.fillOpacity = 0.5; }],
    ['hidden child', (source: PsdLayer) => { source.hidden = true; }],
  ] as const)('leaves the existing clipped layers for %s', async (_label, change) => {
    const source = child(2);
    change(source);
    const { layers } = await load([host(), source, plain('Next clip', true)]);
    expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child', 'Next clip']);
    expect(layers.slice(1).every(layer => layer.clipped)).toBe(true);
  });

  it('keeps existing layers when the child lacks an eligible visible host', async () => {
    const bases: Partial<PsdLayer>[] = [{ hidden: true }, { opacity: 0.5 }, { fillOpacity: 0.5 }, { blendMode: 'multiply' }];
    for (const base of bases) {
      const { layers } = await load([{ ...host(), ...base }, child()]);
      expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child']);
    }
    const withoutHost = await load([child()]);
    expect(withoutHost.layers.map(layer => layer.name)).toEqual(['Child']);
    expect(withoutHost.layers[0]).toMatchObject({ clipped: false, visible: false });
  });

  it('keeps a partially transparent child without an overlay when there is no stroke', async () => {
    const source = child();
    source.imageData!.data[(5 * paintSize + 5) * 4 + 3] = 128;
    const { layers } = await load([host(), source]);
    expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child']);
    expect(rgbaAt(layers[1], 8, 9)).toEqual([...paintRgb, 128]);
  });

  it.each([2, 1])('keeps both new effects together with %i available layer slots', async (slots) => {
    const extras = Array.from({ length: LIMITS.maxLayers - slots - 2 }, (_, index) => plain(`Original ${index}`));
    const { layers } = await load([host(), child(2), ...extras]);
    const effects = slots === 2 ? ['Child / Color Overlay', 'Child / Stroke'] : [];
    expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child', ...effects, ...extras.map(layer => layer.name)]);
  });

  it('preserves a later supported stroke before spending spare slots on the new pair', async () => {
    const extras = Array.from({ length: LIMITS.maxLayers - 5 }, (_, index) => plain(`Original ${index}`));
    const last = {
      ...plain('Existing'),
      effects: { stroke: [{ ...stroke, position: 'outside' as const }] },
    };
    const { layers } = await load([host(), child(2), ...extras, last]);
    expect(layers.map(layer => layer.name)).toEqual([
      'Host', 'Child', ...extras.map(layer => layer.name), 'Existing / Stroke', 'Existing',
    ]);
  });

  it('leaves a host border alone if a requested child overlay is unsupported', async () => {
    const source = child();
    source.effects!.solidFill![0].blendMode = 'multiply';
    const { layers } = await load([bordered(host(), 5, 14), source]);
    expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child']);
  });

  it('keeps both clipping runs when only the optional mask refinement exceeds the work limit', async () => {
    const base = bordered(host(true), 5, 14);
    base.effects = { stroke: [stroke] };
    const plan = effects.planPsdClippedInset(stroke, { x: -3, y: 4, width: 16, height: 12 })!;
    const ordinary = { ...plan.fallback!, draw: vi.fn() };
    const refined = {
      ...plan, fallback: ordinary, draw: vi.fn(),
      // Enough room for the first border and overlay, but not a second overlay.
      workPixels: effects.MAX_LAYER_EFFECT_WORK_PIXELS - 2 * 16 * 12 - 3 * paintSize ** 2,
    };
    const spy = vi.spyOn(effects, 'planPsdClippedInset').mockReturnValue(refined);
    try {
      const { layers } = await load([base, child(), host(), { ...child(), name: 'Later' }]);
      expect(layers.map(layer => layer.name)).toEqual([
        'Host', 'Child', 'Child / Color Overlay', 'Host / Vector Stroke', 'Host / Stroke',
        'Host', 'Later', 'Later / Color Overlay',
      ]);
      expect(ordinary.draw).toHaveBeenCalledOnce();
      expect(refined.draw).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps verified vector borders in order and restricts the child overlay to its fill', async () => {
    const sources = [bordered(host(), 5, 14), bordered(child(), 3, 11), plain('Next clip', true), plain('Foreground')];
    const { layers } = await load(sources);
    expect(layers.map(layer => layer.name)).toEqual([
      'Host', 'Child', 'Child / Color Overlay', 'Next clip', 'Host / Vector Stroke', 'Foreground',
    ]);
    expect(layers.map(layer => !!layer.clipped)).toEqual([false, true, true, true, true, false]);
    const [, original, overlay, , border] = layers;
    expect(rgbaAt(original, 8, 7)).toEqual([strokeRgb.r, strokeRgb.g, strokeRgb.b, 255]);
    expect(rgbaAt(overlay, 8, 7)[3]).toBe(0);
    expect(rgbaAt(overlay, 0, 7)).toEqual([overlayRgb.r, overlayRgb.g, overlayRgb.b, 255]);
    expect(rgbaAt(border, 3, 5)).toEqual([strokeRgb.r, strokeRgb.g, strokeRgb.b, 255]);
    expect(rgbaAt(border, 3, 8)[3]).toBe(0);
  });

  it.each([
    ['off-document host border alpha', 0, -1, 7, 3, 190],
    ['off-document child border color', 1, -1, 7, 0, 222],
    ['visible child fill color', 1, 2, 7, 0, 222],
  ] as const)('leaves the baked stack when the %s is stale', async (_label, target, x, y, channel, value) => {
    const sources = [bordered(host(), 5, 14), bordered(child(), 3, 11)];
    changePixel(sources[target], x, y, channel, value);
    const { layers } = await load(sources);
    expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child']);
    expect(rgbaAt(layers[target], x, y)[channel]).toBe(value);
  });

  it('leaves baked outside, dashed and non-Normal vector borders on the original layers', async () => {
    const unsupported: PsdLayer['vectorStroke'][] = [
      { lineAlignment: 'outside' }, { lineDashSet: [{ units: 'Points', value: 1 }] }, { blendMode: 'multiply' },
    ];
    for (const style of unsupported) {
      const source = bordered(child(), 3, 11);
      Object.assign(source.vectorStroke!, style);
      const { layers } = await load([host(), source]);
      expect(layers.map(layer => layer.name)).toEqual(['Host', 'Child']);
    }
  });

  it.each([false, true])('assigns the last layer slot to a verified overlay with stray alpha = %s', async (stray) => {
    const first = bordered({ ...child(), name: 'First' }, 3, 11);
    if (stray) changePixel(first, -3, 7, 3, 255); // Outside the rectangle and document.
    const later = { ...child(), name: 'Later' };
    const extras = Array.from({ length: LIMITS.maxLayers - 5 }, (_, i) => plain(`Original ${i}`));
    const { layers } = await load([host(), first, ...extras, { ...host(), name: 'Later host' }, later]);
    expect(layers.map(layer => layer.name)).toEqual([
      'Host', 'First', ...(stray ? [] : ['First / Color Overlay']), ...extras.map(layer => layer.name),
      'Later host', 'Later', ...(stray ? ['Later / Color Overlay'] : []),
    ]);
    expect(layers.find(layer => layer.name.endsWith(' / Color Overlay'))?.clipped).toBe(true);
  });
});
