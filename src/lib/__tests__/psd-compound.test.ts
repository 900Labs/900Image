import { writePsd, type BezierPath, type Layer as PsdLayer, type LayerEffectStroke } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import type { Layer, Rect } from '../types';
import { planCompoundContour } from '../utils/psd-compound';
import { planPsdEffects } from '../utils/psd-effects';
import { importPsdFromBuffer } from '../utils/psd-import';

const page = { width: 24, height: 20 };
const frame = { x: 4, y: 4, width: 12, height: 10 };
const contours = [
  { x: 5, y: 5, width: 10, height: 8 },
  { x: 7, y: 7, width: 2, height: 3 },
  { x: 11, y: 7, width: 2, height: 3 },
];
const black = { r: 0, g: 0, b: 0 };

function rectPath(rect: Rect, shift: number, operation?: BezierPath['operation']): BezierPath {
  const x = rect.x + shift;
  const { y, width, height } = rect;
  return {
    open: false, fillRule: 'even-odd', operation,
    knots: [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]) =>
      ({ linked: false, points: [x, y, x, y, x, y] })),
  };
}

function compound(position: LayerEffectStroke['position'] = 'inside', shift = 0): PsdLayer {
  return {
    name: 'Compound',
    left: frame.x + shift, top: frame.y, right: frame.x + frame.width + shift, bottom: frame.y + frame.height,
    vectorFill: {
      type: 'solid', style: 'linear', name: 'Fading fill', smoothness: 1,
      colorStops: [0, 1].map(location => ({ color: { r: 210, g: 22, b: 13 }, location, midpoint: 0.5 })),
      opacityStops: [0, 1].map(location => ({ opacity: 1 - location, location, midpoint: 0.5 })),
    },
    vectorMask: { paths: contours.map((rect, i) => rectPath(rect, shift, i === 0 ? 'combine' : undefined)) },
    rawData: { colorMode: 3, bitsPerChannel: 8, large: false, channels: [
      { id: -1, compression: 0, data: Uint8Array.of(128) },
    ] },
    effects: { stroke: [{
      position, enabled: true, opacity: 1, blendMode: 'normal', fillType: 'color',
      color: black, size: { units: 'Pixels', value: 1 },
    }] },
  };
}

function plan(source: PsdLayer, siblings: PsdLayer[] = [], bounds = frame) {
  return planPsdEffects(source, bounds, undefined, { ...page, children: [source, ...siblings] });
}

function hasCoverage(x: number, y: number) {
  return contours.filter(({ x: left, y: top, width, height }) =>
    x >= left && x < left + width && y >= top && y < top + height).length % 2 === 1;
}

// The test canvas lacks drawImage and returns a fresh context on each call.
function mockCanvasCopy() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement, type: string, ...args: unknown[]
  ) {
    const existing = contexts.get(this);
    if (existing && type === '2d') return existing;
    const ctx = Reflect.apply(getContext, this, [type, ...args]) as CanvasRenderingContext2D | null;
    if (type !== '2d' || !ctx) return ctx;
    contexts.set(this, ctx);
    ctx.drawImage = (image: CanvasImageSource, ...args: number[]) => {
      // Preserve the imported raster when it is copied to its editor layer.
      if (!(image instanceof HTMLCanvasElement) || args.length !== 2) return;
      const source = contexts.get(image);
      if (source) ctx.putImageData(source.getImageData(0, 0, image.width, image.height), args[0], args[1]);
    };
    return ctx;
  });
}

// The canvas mock stores complete writes and cannot crop a one-pixel read.
function strokeAlpha(stroke: Layer, x: number, y: number) {
  const { width, height } = stroke.canvas;
  const pixels = stroke.ctx.getImageData(0, 0, width, height);
  return pixels.data[((y - stroke.y) * width + x - stroke.x) * 4 + 3];
}

function bakedPaint(mismatch: boolean) {
  const pixels = new ImageData(frame.width, frame.height);
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const covered = hasCoverage(frame.x + x, frame.y + y);
      pixels.data.set([210, 22, 13, covered ? 40 + x * 14 : 0], (y * frame.width + x) * 4);
    }
  }
  // Strong paint inside a declared hole violates the vector silhouette.
  if (mismatch) pixels.data[(4 * frame.width + 3) * 4 + 3] = 220;
  return pixels;
}

describe('one-pixel PSD compound vector strokes', () => {
  it.each(['inside', 'outside'] as const)('admits a plain %s stroke with an ordinary fallback', position => {
    const [effect] = plan(compound(position));
    expect(effect.fallback).toBeDefined();
    expect(Boolean(effect.above)).toBe(position === 'inside');
    expect(Boolean(effect.clipToBase)).toBe(false);
    expect(Boolean(effect.fallback?.clipToBase)).toBe(position === 'inside');
    expect(effect).toMatchObject({
      x: effect.fallback?.x, y: effect.fallback?.y, width: effect.fallback?.width, height: effect.fallback?.height,
    });
  });

  it('keeps the original clipped inset for ambiguous paths and unsupported style settings', () => {
    const cases: [string, (source: PsdLayer) => void][] = [
      ['explicit boolean operation', source => { source.vectorMask!.paths[1].operation = 'subtract'; }],
      ['different fill rule', source => { source.vectorMask!.paths[1].fillRule = 'non-zero'; }],
      ['constant fill', source => { if (source.vectorFill?.type === 'solid') source.vectorFill.opacityStops[0].opacity = 0; }],
      ['excessive paths', source => { source.vectorMask!.paths.push(...source.vectorMask!.paths.slice(1)); }],
      ['invalid coordinate', source => { source.vectorMask!.paths[0].knots[0].points[0] = NaN; }],
      ['open path', source => { source.vectorMask!.paths[1].open = true; }],
      ['multiple styles', source => { source.effects!.stroke!.push({ ...source.effects!.stroke![0], position: 'outside' }); }],
      ['wider stroke', source => { source.effects!.stroke![0].size!.value = 2; }],
      ['non-Normal stroke', source => { source.effects!.stroke![0].blendMode = 'multiply'; }],
      ['raster mask', source => { source.mask = { defaultColor: 255 }; }],
    ];
    for (const [label, change] of cases) {
      const source = compound();
      change(source);
      const effects = plan(source);
      expect(effects.some(effect => effect.fallback), label).toBe(false);
      expect(effects.some(effect => effect.above && effect.clipToBase), label).toBe(true);
    }
  });

  it('integrates partial coverage and holes without a canvas or a saved composite', () => {
    const source = compound();
    const [rim, hole] = source.vectorMask!.paths;
    rim.knots = rectPath({ ...contours[0], x: 4.5, width: 10.5 }, 0).knots;
    hole.knots = rectPath({ ...contours[1], y: 7.25, height: 2.75 }, 0).knots;
    const mask = planCompoundContour(source, frame, frame, page.width, page.height)!.coverage()!;
    const alpha = (x: number, y: number) => mask[(y - frame.y) * frame.width + x - frame.x];
    expect([alpha(4, 6), alpha(5, 6), alpha(7, 7), alpha(7, 8), alpha(11, 8)]).toEqual([128, 255, 64, 0, 0]);
  });

  it('integrates a curved rim instead of joining only its anchors', () => {
    const source = compound();
    const [left, right] = source.vectorMask!.paths[0].knots;
    left.points[4] = 5 + 10 / 3;
    left.points[5] = 6;
    right.points[0] = 15 - 10 / 3;
    right.points[1] = 6;
    const mask = planCompoundContour(source, frame, frame, page.width, page.height)!.coverage()!;
    // At x = 5 + 10t the top is y = 5 + 3t(1-t). The first row
    // contains five square pixels of paint, within scanline rounding.
    const row = mask.slice(frame.width + 1, 2 * frame.width - 1);
    expect(Math.abs(row.reduce((total, alpha) => total + alpha, 0) - 5 * 255)).toBeLessThan(16);
    expect(row[4]).toBeLessThan(row[0]);
    expect([...row]).toEqual([...row].reverse());
  });

  it('limits total knots and scanline area before rasterizing', () => {
    const source = compound();
    expect(planCompoundContour(source, frame, { ...frame, width: 129, height: 128 }, page.width, page.height)).toBeUndefined();
    const path = source.vectorMask!.paths[1];
    path.knots = Array.from({ length: 25 }, (_, i) => path.knots[i % 4]);
    expect(plan(source)[0].fallback).toBeUndefined();
  });

  it('accepts controls on the document edge and declines a control beyond it', () => {
    const edgeFrame = { ...frame, x: -1 };
    const source = compound('outside', -5);
    expect(plan(source, [], edgeFrame)[0].fallback).toBeDefined();
    source.vectorMask!.paths[0].knots[0].points[0] = -0.25;
    expect(plan(source, [], edgeFrame)[0].fallback).toBeUndefined();
  });

  it('declines genuine sibling overlap and a sibling in the exterior stroke band', () => {
    const overlap = { left: 13, right: 15, top: 8, bottom: 10 };
    const exteriorBand = { left: 15, right: 16, top: 8, bottom: 10 };
    const separated = { left: 19, right: 20, top: 8, bottom: 10 };
    expect(plan(compound(), [overlap])[0]).toMatchObject({ clipToBase: true });
    expect(plan(compound('outside'), [exteriorBand])[0].fallback).toBeUndefined();
    expect(plan(compound('outside'), [separated])[0].fallback).toBeDefined();
  });

  it.each(['inside', 'outside'] as const)('leaves an unpainted continuation clear for %s strokes', async position => {
    const copy = mockCanvasCopy();
    try {
      const { rawData: _rawData, ...source } = compound(position);
      const left = { ...contours[0], width: 4 };
      const right = { ...left, x: 11 };
      source.vectorMask!.paths = [rectPath(left, 0, 'combine'), rectPath(right, 0)];
      const imageData = new ImageData(frame.width, frame.height);
      for (let y = 1; y <= left.height; y++) {
        for (let x = 1; x <= left.width; x++) imageData.data[(y * frame.width + x) * 4 + 3] = 100 + x * 10;
      }
      const { layers } = await importPsdFromBuffer(writePsd({ ...page, children: [{ ...source, imageData }] }));
      const stroke = layers.find(layer => layer.name === 'Compound / Stroke')!;
      expect(Boolean(stroke.clipped)).toBe(position === 'inside');
      const x = position === 'inside' ? right.x : right.x - 1;
      expect(strokeAlpha(stroke, x, 8)).toBe(0);
      expect(strokeAlpha(stroke, position === 'inside' ? left.x : left.x - 1, 8)).toBeGreaterThan(0);
    } finally {
      copy.mockRestore();
    }
  });

  it('does not turn a faint empty island next to a diagonal corner into an opaque stroke', async () => {
    const copy = mockCanvasCopy();
    try {
      const { rawData: _rawData, ...source } = compound('outside');
      const paint = { ...contours[0], width: 9, height: 7 };
      const island = { x: 14.1, y: 12.1, width: 0.2, height: 0.2 };
      source.vectorMask!.paths = [rectPath(paint, 0, 'combine'), rectPath(island, 0)];
      const imageData = new ImageData(frame.width, frame.height);
      for (let y = 1; y <= paint.height; y++) {
        for (let x = 1; x <= paint.width; x++) imageData.data[(y * frame.width + x) * 4 + 3] = 100 + x * 5;
      }
      const { layers } = await importPsdFromBuffer(writePsd({ ...page, children: [{ ...source, imageData }] }));
      const stroke = layers.find(layer => layer.name === 'Compound / Stroke')!;
      const corner = strokeAlpha(stroke, 14, 12);
      expect(corner).toBeGreaterThan(0);
      expect(corner).toBeLessThan(150);
    } finally {
      copy.mockRestore();
    }
  });

  it.each([false, true])('preserves editable base pixels and restores clipping on alpha mismatch = %s', async mismatch => {
    const copy = mockCanvasCopy();
    try {
      const { rawData: _rawData, ...source } = compound();
      const imageData = bakedPaint(mismatch);
      const buffer = writePsd({ ...page, children: [{ ...source, imageData }] });
      const { layers } = await importPsdFromBuffer(buffer);
      expect(layers.map(layer => layer.name)).toEqual(['Compound', 'Compound / Stroke']);
      expect(Boolean(layers[1].clipped)).toBe(mismatch);
      const restored = layers[0].ctx.getImageData(0, 0, frame.width, frame.height).data;
      expect(restored.filter((_, i) => i % 4 === 3 || imageData.data[i - i % 4 + 3] > 0))
        .toEqual(imageData.data.filter((_, i) => i % 4 === 3 || imageData.data[i - i % 4 + 3] > 0));
    } finally {
      copy.mockRestore();
    }
  });
});
