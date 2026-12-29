import type { Color, Layer as PsdLayer, LayerEffectShadow, LayerEffectSolidFill, LayerEffectStroke, PixelData, Psd, UnitsValue } from 'ag-psd';
import { BLEND_MODES, type BlendMode, type Layer, type Rect } from '../types';
import { LIMITS } from './limits';
import { planStrokeGradient, type PsdStrokeGradientPlan } from './psd-gradient';
import { matchesStrokePattern, planStrokePattern, type PsdStrokePatternPlan } from './psd-pattern';
import { COMPOUND_WORK, planCompoundContour } from './psd-compound';
import { planPsdVector, readVectorPath, type PsdVectorPlan } from './psd-vector';

const STRIP_PIXELS = 65_536;
const MAX_STYLES = 64;
const MAX_STROKE_WORK_PIXELS = 48_000_000;
const FADING_STROKE_SIZE = 3;
// Ignore small alpha variations from rounding or resampling.
const MIN_FADE_RANGE = 16;
export const MAX_LAYER_EFFECT_WORK_PIXELS = LIMITS.maxAdjustmentWorkPixels * 3;

export interface PsdEffectPlan extends Rect {
  suffix: ' / Shadow' | ' / Stroke' | ' / Color Overlay' | ' / Vector Stroke';
  opacity: number;
  blendMode: BlendMode;
  /** Less expensive stroke if this enhanced style set cannot fit. */
  fallback?: PsdEffectPlan;
  /** Same stroke canvas as the fallback, with more work for a fading raster. */
  fadingRaster?: true;
  /** Thin compound vector outline checked against its separately imported paint. */
  compoundContour?: true;
  /** Optional stroke paints are admitted after the original styles. */
  sampledStroke?: { rampBytes: number; gradient?: PsdStrokeGradientPlan; patternFrame?: Rect;
    verify?(reference: PixelData): boolean };
  /** Paint extends inside the base edge and sits above the base. */
  above?: true;
  /** Color changes within the base coverage without adding coverage of its own. */
  clipToBase?: true;
  /** Peak working bytes, excluding the existing base and retained effect canvas. */
  transientBytes: number;
  workPixels: number;
  /** Upper bound on raster alpha over this document-space region, before effect opacity. */
  maxAlphaIn?(rect: Rect): number;
  /** Verify the expected stored paint before admitting the effect. */
  validate?(base: Layer): boolean;
  /** Return false before writing when the original outline is needed. */
  draw(ctx: CanvasRenderingContext2D, base: Layer): void | false;
}

interface StrokePlan extends PsdEffectPlan {
  position: 'inside' | 'center' | 'outside';
  field: Rect;
  radius: number;
  padding: number;
  antialias: boolean;
  spreadWorkPixels: number;
  clip?: 'source' | 'shared';
}

function isValidBounds({ x, y, width, height }: Rect): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && Math.abs(x) < 2 ** 32 && Math.abs(y) < 2 ** 32 &&
    Number.isInteger(width) && width > 0 && width <= LIMITS.maxCanvasDimension &&
    Number.isInteger(height) && height > 0 && height <= LIMITS.maxCanvasDimension &&
    width * height <= LIMITS.maxCanvasPixels;
}

function pixels(units: UnitsValue | undefined, scale: number): number {
  if (!units) return 0;
  if (units.units !== 'Pixels' || !Number.isFinite(units.value) || units.value < 0) return NaN;
  const value = units.value * scale;
  return value <= LIMITS.maxCanvasDimension ? value : NaN;
}

function readPaint(effect: LayerEffectShadow | LayerEffectSolidFill | LayerEffectStroke, fallbackMode: 'normal' | 'multiply') {
  const { color, opacity = 1 } = effect;
  const mode = effect.blendMode?.replaceAll(' ', '-') ?? fallbackMode;
  if (!Number.isFinite(opacity) || opacity <= 0 || opacity > 1 || !(BLEND_MODES as readonly string[]).includes(mode)) return;
  const rgb = readRgb(color);
  if (rgb) return { rgb, opacity, blendMode: mode as BlendMode };
}

function readRgb(color: Color | undefined): [number, number, number] | undefined {
  if (!color || !('r' in color) || 'a' in color) return;
  const { r, g, b } = color;
  if ([r, g, b].every(value => Number.isFinite(value) && value >= 0 && value <= 255)) return [r, g, b];
}

function containsPixel(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function planBakedVectorBorder(source: PsdLayer, bounds: Rect, docWidth: number, docHeight: number) {
  const { vectorStroke: stroke, vectorFill: fill, vectorMask: mask } = source;
  if (!isValidBounds(bounds) || !Number.isSafeInteger(docWidth) || !Number.isSafeInteger(docHeight) ||
      docWidth < 1 || docWidth > LIMITS.maxCanvasDimension || docHeight < 1 || docHeight > LIMITS.maxCanvasDimension ||
      stroke?.strokeEnabled !== true || stroke.fillEnabled === false ||
      stroke.lineAlignment !== 'inside' || (stroke.lineJoinType ?? 'miter') !== 'miter' ||
      (stroke.lineCapType ?? 'butt') !== 'butt' || stroke.lineDashSet?.length ||
      (stroke.lineDashOffset?.value ?? 0) !== 0 || stroke.strokeAdjust || stroke.scaleLock ||
      !Number.isFinite(stroke.miterLimit ?? 4) || (stroke.miterLimit ?? 4) < Math.SQRT2 ||
      (stroke.opacity ?? 1) !== 1 || (stroke.blendMode ?? 'normal') !== 'normal' ||
      (stroke.resolution ?? 72) !== 72 || (source.effects?.scale ?? 1) !== 1 ||
      (source.opacity ?? 1) !== 1 || (source.fillOpacity ?? 1) !== 1 || (source.blendMode ?? 'normal') !== 'normal' ||
      source.layerMaskAsGlobalMask || source.knockout || source.blendInteriorElements || source.adjustment ||
      source.text || source.placedLayer || source.filterMask || source.filterEffectsMasks?.length || source.children?.length ||
      source.blendClippendElements === false || source.transparencyShapesLayer === false ||
      !hasDefaultBlendRanges(source.blendingRanges) ||
      fill?.type !== 'color' || stroke.content?.type !== 'color' ||
      !mask || mask.disable || mask.invert || mask.fillStartsWithAllPixels || mask.paths.length !== 1) return;
  const size = pixels(stroke.lineWidth, 1);
  const rgb = readRgb(stroke.content.color);
  const fillRgb = readRgb(fill.color);
  if (!Number.isInteger(size) || size < 1 || !rgb || !fillRgb) return;

  const [path] = mask.paths;
  if (path.open || (path.operation !== undefined && path.operation !== 'combine') || path.knots.length !== 4) return;
  const parsed = readVectorPath(path, docWidth, docHeight);
  if (!parsed) return;
  const { knots } = parsed;
  const left = Math.min(...knots.map(knot => knot.anchor.x));
  const top = Math.min(...knots.map(knot => knot.anchor.y));
  const right = Math.max(...knots.map(knot => knot.anchor.x));
  const bottom = Math.max(...knots.map(knot => knot.anchor.y));
  if (![left, top, right, bottom].every(Number.isInteger) ||
      left < bounds.x || top < bounds.y || right > bounds.x + bounds.width || bottom > bounds.y + bounds.height ||
      right - left <= 2 * size || bottom - top <= 2 * size) return;
  const corners = new Set<number>();
  for (const [i, { incoming, anchor, outgoing }] of knots.entries()) {
    const { x, y } = anchor;
    const next = knots[(i + 1) % 4].anchor;
    if ((x !== left && x !== right) || (y !== top && y !== bottom) ||
        incoming.x !== x || incoming.y !== y || outgoing.x !== x || outgoing.y !== y ||
        (x !== next.x && y !== next.y)) return;
    corners.add((x === left ? 0 : 1) + (y === top ? 0 : 2));
  }
  if (corners.size !== 4) return;

  // Keep the authored rectangle in raster-local coordinates. The stored paint
  // can extend beyond the document, where it is still checked in full.
  const { width, height } = bounds;
  const outer = { x: left - bounds.x, y: top - bounds.y, width: right - left, height: bottom - top };
  const inner = { x: outer.x + size, y: outer.y + size, width: outer.width - 2 * size, height: outer.height - 2 * size };
  const borderColor: [number, number, number] = [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
  const fillColor = fillRgb.map(Math.round);
  return {
    outer, inner, borderColor,
    validate(base: Layer): boolean {
      if (base.x !== bounds.x || base.y !== bounds.y || base.width !== width || base.height !== height) return false;
      const stripHeight = Math.floor(STRIP_PIXELS / width);
      for (let top = 0; top < height; top += stripHeight) {
        const rows = Math.min(stripHeight, height - top);
        const { data } = base.ctx.getImageData(0, top, width, rows);
        let at = 0;
        for (let y = top; y < top + rows; y++) {
          for (let x = 0; x < width; x++, at += 4) {
            if (!containsPixel(outer, x, y)) {
              if (data[at + 3] !== 0) return false;
              continue;
            }
            const color = containsPixel(inner, x, y) ? fillColor : borderColor;
            if (data[at + 3] !== 255 || data[at] !== color[0] || data[at + 1] !== color[1] ||
                data[at + 2] !== color[2]) return false;
          }
        }
      }
      return true;
    },
  };
}

export function planPsdVectorBorder(
  source: PsdLayer, bounds: Rect, docWidth: number, docHeight: number,
): PsdEffectPlan | undefined {
  const border = planBakedVectorBorder(source, bounds, docWidth, docHeight);
  if (!border) return;
  const { width, height } = bounds;
  const area = width * height;
  return {
    x: bounds.x, y: bounds.y, width, height,
    suffix: ' / Vector Stroke',
    above: true,
    clipToBase: true,
    blendMode: 'normal',
    opacity: 1,
    transientBytes: Math.min(area, STRIP_PIXELS) * 4,
    workPixels: 2 * area,
    validate: border.validate,
    draw(ctx) {
      writeEffect(ctx, width, height, border.borderColor, (x, y) =>
        containsPixel(border.outer, x, y) && !containsPixel(border.inner, x, y) ? 255 : 0);
    },
  };
}

// The importer verifies the direct clipping base and binary raster alpha.
// The overlay and stroke then share the source's clipping run as editable paint.
export function planPsdClippedColor(source: PsdLayer, bounds: Rect, docWidth: number, docHeight: number): PsdEffectPlan[] {
  const styles = source.effects;
  if (!source.clipping || source.hidden || !styles || !isValidBounds(bounds) ||
      source.mask || source.realMask || source.layerMaskAsGlobalMask || source.adjustment ||
      source.text || source.placedLayer || source.filterMask || source.filterEffectsMasks?.length ||
      source.children?.length || source.transparencyShapesLayer === false ||
      source.blendClippendElements === false || source.blendInteriorElements || source.knockout ||
      (source.opacity ?? 1) !== 1 || (source.fillOpacity ?? 1) !== 1 || (source.blendMode ?? 'normal') !== 'normal' ||
      !hasDefaultBlendRanges(source.blendingRanges)) return [];

  const { solidFill, stroke = [], scale = 1, disabled, ...otherStyles } = styles;
  if (disabled || scale !== 1 || !solidFill || solidFill.length + stroke.length > MAX_STYLES ||
      Object.values(otherStyles).some(style =>
        Array.isArray(style) ? style.some(mayPaintStyle) : mayPaintStyle(style))) return [];
  const overlays = solidFill.filter(mayPaintStyle);
  const strokes = stroke.filter(mayPaintStyle);
  if (overlays.length !== 1 || overlays[0].enabled !== true || strokes.length > 1) return [];
  const paint = readPaint(overlays[0], 'normal');
  if (!paint || paint.blendMode !== 'normal') return [];

  const border = source.vectorStroke?.strokeEnabled ? planBakedVectorBorder(source, bounds, docWidth, docHeight) : undefined;
  if (source.vectorStroke?.strokeEnabled && !border) return [];
  const { width, height } = bounds;
  const area = width * height;
  const overlay: PsdEffectPlan = {
    x: bounds.x, y: bounds.y, width, height,
    suffix: ' / Color Overlay',
    above: true,
    clipToBase: true,
    blendMode: 'normal',
    opacity: paint.opacity,
    transientBytes: border ? Math.min(area, STRIP_PIXELS) * 4 : area + 2 * Math.min(area, STRIP_PIXELS) * 4,
    // Both paths validate and write; an ordinary overlay also reads raw alpha.
    workPixels: (border ? 2 : 3) * area,
    validate: border?.validate,
    draw(ctx, base) {
      if (border) {
        writeEffect(ctx, width, height, paint.rgb, (x, y) => containsPixel(border.inner, x, y) ? 255 : 0);
        return;
      }
      const alpha = new Uint8Array(area);
      readAlpha({ ctx: base.ctx, width, height }, alpha, width, height, 0, 0);
      writeEffect(ctx, width, height, paint.rgb, (_x, _y, index) => alpha[index]);
    },
  };
  const [inside] = strokes;
  if (!inside) return [overlay];
  if (inside.enabled !== true || inside.position !== 'inside' || (inside.opacity ?? 1) !== 1 ||
      (inside.blendMode ?? 'normal') !== 'normal' || !Number.isInteger(inside.size?.value)) return [];
  const inset = planStroke(inside, bounds, 1, undefined, 'shared');
  if (!inset || overlay.workPixels + inset.workPixels > MAX_LAYER_EFFECT_WORK_PIXELS) return [];
  return [overlay, inset];
}

// The importer verifies that the admitted source still has its original
// clipping base. The paints are siblings of that source in the same run.
export function planPsdClippedStrokes(source: PsdLayer, bounds: Rect): PsdEffectPlan[] {
  const styles = source.effects;
  const definitions = styles?.stroke;
  if (!source.clipping || !styles || styles.disabled || !isValidBounds(bounds) ||
      !definitions || definitions.length > MAX_STYLES ||
      source.mask || source.realMask || source.layerMaskAsGlobalMask || source.adjustment ||
      source.children?.length || source.transparencyShapesLayer === false ||
      source.blendClippendElements === false || source.blendInteriorElements || source.knockout ||
      (source.opacity ?? 1) !== 1 || (source.fillOpacity ?? 1) !== 1 || (source.blendMode ?? 'normal') !== 'normal' ||
      !hasDefaultBlendRanges(source.blendingRanges) || !onlyStrokes(styles, 2)) return [];

  const scale = styles.scale ?? 1;
  const vector = source.vectorStroke;
  // The baked vector stroke and its effects already share pixel units when
  // the style scale follows the shape's stored resolution relative to 72 ppi.
  if (!Number.isFinite(scale) || scale <= 0) return [];
  if (scale !== 1 && (!vector?.strokeEnabled || vector.lineWidth?.units !== 'Pixels' ||
      typeof vector.resolution !== 'number' || !Number.isFinite(vector.resolution) ||
      Math.abs(scale - vector.resolution / 72) > 1e-8)) return [];

  return planSolidStrokePair(definitions, bounds, 1, 'shared');
}

function planSolidStrokePair(
  definitions: LayerEffectStroke[], bounds: Rect, scale: number, clip: 'source' | 'shared',
): PsdEffectPlan[] {
  const strokes = definitions.filter(mayPaintStyle);
  if (strokes.some(stroke => stroke.enabled !== true || (stroke.opacity ?? 1) !== 1 ||
      (stroke.blendMode ?? 'normal') !== 'normal' || !Number.isInteger(stroke.size?.value))) return [];
  const outside = strokes.find(stroke => stroke.position === 'outside');
  const inside = strokes.find(stroke => stroke.position === 'inside');
  if (!outside || !inside) return [];
  const behind = planStroke(outside, bounds, scale, undefined, clip === 'shared' ? 'shared' : undefined);
  const front = planStroke(inside, bounds, scale, undefined, clip);
  if (!behind || !front || behind.workPixels + front.workPixels > MAX_LAYER_EFFECT_WORK_PIXELS) return [];
  return clip === 'source' ? [{ ...behind, fallback: behind }, front] : [behind, front];
}

export function hasDefaultBlendRanges(ranges: PsdLayer['blendingRanges']): boolean {
  if (!ranges) return true;
  const isDefault = (values: number[]) =>
    values.length === 4 && values[0] === 0 && values[1] === 0 && values[2] === 255 && values[3] === 255;
  return isDefault(ranges.compositeGrayBlendSource) && isDefault(ranges.compositeGraphBlendDestinationRange) &&
    ranges.ranges.every(range => isDefault(range.sourceRange) && isDefault(range.destRange));
}

export function planPsdEffects(
  source: PsdLayer, bounds: Rect, globalAngle?: number, documentBounds?: Pick<Psd, 'width' | 'height' | 'patterns' | 'children'>,
  layerOpacity = source.opacity ?? 1,
): PsdEffectPlan[] {
  const styles = source.effects;
  if (!styles || styles.disabled || source.clipping || source.children?.length || !isValidBounds(bounds) ||
      source.layerMaskAsGlobalMask || source.transparencyShapesLayer === false) return [];
  const shadows = styles.dropShadow ?? [];
  const strokes = styles.stroke ?? [];
  const scale = styles.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0 || shadows.length + strokes.length > MAX_STYLES) return [];
  const fill = source.fillOpacity ?? 1;
  const canClipInside = fill === 1 && (source.blendMode ?? 'normal') === 'normal' &&
    !strokes.some(stroke => stroke.position === 'center' && mayPaintStyle(stroke));
  if (layerOpacity > 0 && layerOpacity < 1 && layerOpacity === source.opacity && canClipInside &&
      onlyStrokes(styles, 2) && !source.mask && !source.realMask && !source.vectorMask &&
      !source.vectorFill && !source.vectorStroke && !source.adjustment && !source.blendInteriorElements &&
      source.blendClippendElements !== false && !source.knockout && hasDefaultBlendRanges(source.blendingRanges)) {
    // Clip the inside color to the paint before applying layer opacity. The
    // outside stroke compensates for that same effective paint coverage.
    const pair = planSolidStrokePair(strokes, bounds, scale, 'source');
    if (pair.length) return pair;
  }

  const strokePlans: StrokePlan[] = [];
  let widestStroke: StrokePlan | undefined;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const effect = strokes[i];
    if (effect.enabled !== true || effect.present === false) continue;
    // Independent paint layers would apply the overall opacity twice where
    // a stroke above the base overlaps a visible fill or another style.
    const above = effect.position === 'center' || effect.position === 'inside';
    if (above && layerOpacity < 1 && (fill !== 0 || !onlyStrokes(styles))) continue;
    const plainStroke = layerOpacity === 1 && fill === 1 &&
      (effect.opacity ?? 1) === 1 && (effect.blendMode ?? 'normal') === 'normal' &&
      (source.blendMode ?? 'normal') === 'normal' && !source.blendInteriorElements &&
      !source.knockout && hasDefaultBlendRanges(source.blendingRanges);
    const plainOutset = effect.position === 'outside' && plainStroke;
    const contour = above || plainOutset ? planStrokeContour(source, bounds, documentBounds) : undefined;
    const clipToBase = effect.position === 'inside' && canClipInside && !contour;
    const sampler = plainOutset && contour && scale === 1 && effect.fillType !== 'color'
      ? planStrokeFill(effect, contour, source, documentBounds?.patterns) : undefined;
    const fadingRaster = plainStroke && (effect.position === 'outside' || effect.position === 'center') &&
      !contour && canPlanFadingRasterStroke(source, effect, bounds, scale, documentBounds?.children);
    const ordinary = planStroke(effect, bounds, scale, contour, clipToBase ? 'source' : undefined, sampler, fadingRaster);
    if (!ordinary) continue;
    if (plainOutset && contour && !sampler) ordinary.fallback = planStroke(effect, bounds, scale);
    const plan = plainStroke && !contour && scale === 1 && effect.size?.value === 1 && effect.fillType === 'color'
      ? planCompoundStroke(source, bounds, ordinary, effect, documentBounds) ?? ordinary : ordinary;
    strokePlans.push(plan);
    if (plan.position !== 'inside' && (!widestStroke || plan.radius > widestStroke.radius ||
        (plan.radius === widestStroke.radius && plan.above && !widestStroke.above))) {
      widestStroke = plan;
    }
  }
  const shadowPlans: PsdEffectPlan[] = [];
  const extendsCanvas = !widestStroke && isUnboundedMaskedFill(source, bounds, documentBounds);
  // The effects panels list the frontmost instance first. Outside strokes
  // sit above drop shadows. Inside and centered strokes sit above the source pixels.
  for (let i = shadows.length - 1; i >= 0; i--) {
    const effect = shadows[i];
    if (effect.enabled !== true || effect.present === false) continue;
    const plan = planShadow(effect, bounds, scale, extendsCanvas, globalAngle, widestStroke);
    if (plan) shadowPlans.push(plan);
  }
  const plans = [...shadowPlans, ...strokePlans.filter(plan => !plan.above), ...strokePlans.filter(plan => plan.above)];
  if (plans.reduce((work, plan) => work + plan.workPixels, 0) > MAX_LAYER_EFFECT_WORK_PIXELS) {
    const fallback = plans[0]?.fallback;
    return fallback && fallback.workPixels <= MAX_LAYER_EFFECT_WORK_PIXELS ? [fallback] : [];
  }
  return plans;
}

function mayPaintStyle(style: { enabled?: boolean; present?: boolean } | undefined): boolean {
  return style !== undefined && style.enabled !== false && style.present !== false;
}

function onlyStrokes(effects: NonNullable<PsdLayer['effects']>, count = 1): boolean {
  const { stroke, disabled: _disabled, scale: _scale, ...otherStyles } = effects;
  return stroke?.filter(mayPaintStyle).length === count && !Object.values(otherStyles).some(style =>
    Array.isArray(style) ? style.some(mayPaintStyle) : mayPaintStyle(style));
}

// Inspect the authored tree, including styles the importer might omit.
// A nearby effect needs separate color evidence if its bounds overlap.
export function isolatedStrokeFrame(
  layers: PsdLayer[], source: PsdLayer, frame: Rect,
  distinctBehind?: (layer: PsdLayer) => boolean,
): boolean {
  for (const layer of layers) {
    if (layer.hidden || layer.opacity === 0) continue;
    if (layer.adjustment || layer.clipping || layer.knockout) return false;
    const styles = layer.effects?.disabled ? undefined : layer.effects;
    if (layer.children?.length) {
      if (styles || layer.mask || layer.realMask || layer.vectorMask || (layer.opacity ?? 1) !== 1 ||
          (layer.fillOpacity ?? 1) !== 1 || !['normal', 'pass through'].includes(layer.blendMode ?? 'normal') ||
          !isolatedStrokeFrame(layer.children, source, frame, distinctBehind)) return false;
      continue;
    }
    if (layer === source) continue;
    let padding = 0;
    if (styles) {
      if ((styles.stroke?.length ?? 0) > MAX_STYLES || !onlyStrokes(styles)) return false;
      const stroke = styles.stroke?.find(mayPaintStyle);
      if (!stroke?.size) return false;
      padding = Math.ceil(pixels(stroke.size, styles.scale ?? 1));
      if (!Number.isFinite(padding)) return false;
    }
    if (layer.vectorStroke?.strokeEnabled) {
      const width = pixels(layer.vectorStroke.lineWidth, 1);
      if (!Number.isFinite(width)) return false;
      padding += Math.ceil(width);
    }
    const { left = 0, top = 0, right = 0, bottom = 0 } = layer;
    const touches = (pad: number) => left - pad < frame.x + frame.width && right + pad > frame.x &&
      top - pad < frame.y + frame.height && bottom + pad > frame.y;
    if (right <= left || bottom <= top || touches(0)) return false;
    if (touches(padding) && !distinctBehind?.(layer)) return false;
  }
  return !source.hidden && (source.opacity ?? 1) === 1;
}

function canPlanFadingRasterStroke(
  source: PsdLayer, effect: LayerEffectStroke, bounds: Rect, scale: number, siblings?: PsdLayer[],
): boolean {
  if (!siblings?.length || !source.effects || !onlyStrokes(source.effects) ||
      effect.fillType !== 'color' || scale !== 1 || pixels(effect.size, scale) !== FADING_STROKE_SIZE ||
      source.mask || source.realMask || source.vectorMask || source.vectorFill || source.vectorStroke ||
      source.text || source.adjustment || source.placedLayer || source.filterMask || source.filterEffectsMasks?.length ||
      source.blendClippendElements === false || bounds.width < 5 || bounds.height < 5) return false;
  const { rawData } = source;
  if (rawData?.colorMode !== 3 || rawData.bitsPerChannel !== 8) return false;
  const transparency = rawData.channels.filter(channel => channel.id === -1);
  if (transparency.length !== 1 || !transparency[0].data?.byteLength) return false;

  const radius = effect.position === 'center' ? Math.ceil(FADING_STROKE_SIZE / 2) : FADING_STROKE_SIZE;
  return isolatedStrokeFrame(siblings, source, {
    x: bounds.x - radius, y: bounds.y - radius,
    width: bounds.width + 2 * radius, height: bounds.height + 2 * radius,
  });
}

function planStrokeContour(
  source: PsdLayer, bounds: Rect, documentBounds: Pick<Rect, 'width' | 'height'> | undefined,
): PsdVectorPlan | undefined {
  const { vectorFill, effects } = source;
  if (!documentBounds || !effects || source.mask || source.realMask || vectorFill?.type !== 'solid' ||
      !vectorFill.opacityStops.some(stop => Number.isFinite(stop.opacity) && stop.opacity >= 0 && stop.opacity < 1)) return;
  if (!onlyStrokes(effects)) return;

  // The raster pixels still provide the original gradient. The vector fill
  // here provides opaque coverage only, so the gradient cannot move the edge.
  const contour = planPsdVector({
    ...source, vectorFill: { type: 'color', color: { r: 255, g: 255, b: 255 } },
  }, documentBounds.width, documentBounds.height);
  if (!contour || !isValidBounds(contour)) return;
  const right = contour.x + contour.width;
  const bottom = contour.y + contour.height;
  if (contour.x <= 0 || contour.y <= 0 || right >= documentBounds.width || bottom >= documentBounds.height) return;
  const pads = [
    contour.x - bounds.x, contour.y - bounds.y, bounds.x + bounds.width - right, bounds.y + bounds.height - bottom,
  ];
  if (pads.every(padding => padding >= 0 && padding <= 1)) return contour;
}

function planCompoundStroke(
  source: PsdLayer, bounds: Rect, fallback: StrokePlan, effect: LayerEffectStroke,
  doc: Pick<Psd, 'width' | 'height' | 'children'> | undefined,
): StrokePlan | undefined {
  const { field, position } = fallback;
  const raw = source.rawData;
  const fill = source.vectorFill;
  if (position === 'center' || !doc?.children?.length || !source.effects || !onlyStrokes(source.effects) ||
      source.mask || source.realMask || !source.vectorMask || source.vectorMask.paths.length < 2 ||
      fill?.type !== 'solid' || fill.style !== 'linear' || fill.opacityStops.length < 2 || fill.opacityStops.length > 64 ||
      source.text || source.adjustment || source.placedLayer || source.filterMask || source.filterEffectsMasks?.length ||
      source.blendClippendElements === false || raw?.colorMode !== 3 || raw.bitsPerChannel !== 8) return;
  const stops = fill.opacityStops.map(stop => stop.opacity);
  const low = Math.min(...stops), high = Math.max(...stops);
  if (!(0 <= low && low < high && high <= 1)) return;
  const transparency = raw.channels.filter(channel => channel.id === -1);
  if (transparency.length !== 1 || !transparency[0].data?.byteLength) return;
  const contour = planCompoundContour(source, bounds, field, doc.width, doc.height);
  const rgb = readRgb(effect.color);
  if (!contour || !rgb) return;
  const pad = position === 'outside' ? 1 : 0;
  if (!isolatedStrokeFrame(doc.children, source, {
    x: contour.x - pad, y: contour.y - pad, width: contour.width + 2 * pad, height: contour.height + 2 * pad,
  })) return;
  const area = field.width * field.height;
  const workPixels = fallback.workPixels + 20 * area + COMPOUND_WORK;
  if (workPixels > MAX_STROKE_WORK_PIXELS) return;
  return {
    ...fallback, fallback, compoundContour: true, clipToBase: undefined, clip: undefined,
    // One extra alpha plane plus bounded scanline, edge and subdivision storage.
    workPixels, transientBytes: fallback.transientBytes + area + 128 * 1024,
    draw(ctx, base) {
      if (base.opacity !== 1 || (base.maskEnabled && base.mask)) return false;
      const shape = contour.coverage();
      if (!shape) return false;
      const raster = readStrokeAlpha(base, fallback);
      let fades = false;
      for (let i = 0; i < area; i++) {
        // Check the gradient range both ways, allowing two levels for rounding
        // and dithering. A zero-opacity stop must not admit an unpainted island.
        const alpha = raster[i], coverage = shape[i];
        if (alpha > coverage * high + 2 || alpha < coverage * low - 2) return false;
        if (!alpha && coverage && (coverage >= MIN_FADE_RANGE || !hasEdgeSupport(raster, field.width, i))) return false;
        fades ||= alpha > 0 && alpha + MIN_FADE_RANGE <= coverage;
      }
      if (!fades) return false;
      const inside = position === 'inside';
      const inset = inside ? fallback.padding : 0;
      writeEffect(ctx, fallback.width, fallback.height, rgb, (x, y) => {
        const px = x + inset;
        const py = y + inset;
        const index = py * field.width + px;
        const alpha = raster[index];
        const coverage = shape[index];
        const spread = spreadThinContour(shape, field.width, field.height, px, py, inside);
        // The complement of the spread gives the eroded contour. Its
        // difference from the original contour is the editable inset band.
        if (inside) {
          if (!coverage) return 0;
          const band = spread + coverage - 255;
          // The original paint and stroke share subpixel coverage in the PSD.
          // An independent Normal layer cannot match both alpha and color
          // there. Balance excess alpha against the loss of stroke coverage.
          const a = Math.min(coverage, alpha) / 255;
          const c = coverage / 255;
          return band * (1 - (1 - c) * a / (c * (2 - a)));
        }
        // The exterior band and paint occupy disjoint parts of the pixel.
        // Compensate for blending the standalone stroke behind the paint.
        return alpha === 255 ? 0 : (spread - coverage) * 255 / (255 - alpha);
      });
    },
  };
}

// Only interior pixels of the padded field can have vector coverage. A
// diagonal neighbor alone might belong to a separate painted component.
function hasEdgeSupport(raster: Uint8Array, width: number, i: number): boolean {
  return !!(raster[i - 1] || raster[i + 1]) && !!(raster[i - width] || raster[i + width]);
}

const THIN_DIAGONAL_COST = 255 - fixedPointStrokeCoverage(2 - Math.SQRT2);
function spreadThinContour(alpha: Uint8Array, width: number, height: number, x: number, y: number, inside: boolean): number {
  // The center has a full pixel of reach. An empty sample contributes
  // nothing, even when the remaining reach is positive.
  const center = alpha[y * width + x];
  if (inside ? center < 255 : center > 0) return 255;
  let spread = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const sample = samplePixel(alpha, width, height, x + dx, y + dy, 0);
      const value = (inside ? 255 - sample : sample) - (dx && dy ? THIN_DIAGONAL_COST : 0);
      spread = Math.max(spread, value);
      if (spread === 255) return 255;
    }
  }
  return spread;
}

function isUnboundedMaskedFill(
  source: PsdLayer, bounds: Rect, documentBounds: Pick<Rect, 'width' | 'height'> | undefined,
): boolean {
  const { mask, vectorFill } = source;
  // Both relative and document coordinates start at (0, 0) on this base.
  // An off-canvas mask may contain paint where the default would be white.
  if (!mask) return false;
  const { left = 0, top = 0, right = 0, bottom = 0 } = mask;
  if (left < 0 || top < 0 || right <= left || bottom <= top || right > bounds.width || bottom > bounds.height ||
      !source.rawData?.channels.some(channel => channel.id === -2 && channel.data?.length)) return false;
  return documentBounds !== undefined && bounds.x === 0 && bounds.y === 0 &&
    bounds.width === documentBounds.width && bounds.height === documentBounds.height &&
    vectorFill?.type === 'color' && readRgb(vectorFill.color) !== undefined &&
    !source.vectorMask && !source.realMask && (source.blendMode ?? 'normal') === 'normal' &&
    mask.defaultColor === 255 && !mask.disabled && !mask.fromVectorData &&
    (mask.userMaskDensity ?? 1) === 1 && (mask.userMaskFeather ?? 0) === 0;
}

function planShadow(
  effect: LayerEffectShadow, source: Rect, scale: number, extendsCanvas: boolean, globalAngle?: number, stroke?: StrokePlan,
): PsdEffectPlan | undefined {
  const size = pixels(effect.size, scale);
  const distance = pixels(effect.distance, scale);
  const angle = (effect.useGlobalLight ? globalAngle ?? effect.angle : effect.angle) ?? 120;
  const noise = 'noise' in effect ? effect.noise : undefined;
  if (!Number.isFinite(size) || !Number.isFinite(distance) || !Number.isFinite(angle) ||
      pixels(effect.choke, scale) !== 0 || (noise !== undefined && noise !== 0) ||
      !hasLinearContour(effect.contour)) return;
  const paint = readPaint(effect, 'multiply');
  if (!paint) return;

  // Photoshop's angle points toward the light, so the shadow moves away.
  const radians = (angle % 360) * Math.PI / 180;
  const dx = shadowOffset(-Math.cos(radians) * distance, size === 0);
  const dy = shadowOffset(Math.sin(radians) * distance, size === 0);
  const hideUnderBase = effect.layerConceals !== false;
  if (extendsCanvas && size === 0) return planCanvasFillShadow(source, paint, dx, dy, hideUnderBase);
  const wholeX = Math.floor(dx);
  const wholeY = Math.floor(dy);
  const fx = dx - wholeX;
  const fy = dy - wholeY;
  const radii = gaussianBoxRadii(size * 0.4);
  const padding = radii.reduce((sum, radius) => sum + radius, 0);
  const bounds = {
    x: source.x + wholeX - padding,
    y: source.y + wholeY - padding,
    width: source.width + 2 * padding + Number(fx !== 0),
    height: source.height + 2 * padding + Number(fy !== 0),
  };
  if (!isValidBounds(bounds)) return;

  const area = bounds.width * bounds.height;
  const knockout = hideUnderBase && stroke && overlaps(bounds, stroke) ? stroke : undefined;
  const needsScratch = padding > 0 || (hideUnderBase && !knockout);
  const knockoutBytes = knockout ? strokeAlphaBytes(knockout) : 0;
  let verticalEnvelope: Uint8Array | undefined;
  return {
    ...bounds,
    suffix: ' / Shadow',
    opacity: paint.opacity,
    blendMode: paint.blendMode,
    transientBytes: area * (needsScratch ? 2 : 1) + knockoutBytes + 2 * STRIP_PIXELS * 4,
    workPixels: area * (3 + 2 * radii.filter(radius => radius > 0).length) + (knockout?.spreadWorkPixels ?? 0),
    ...(padding > 0 ? {
      maxAlphaIn(rect: Rect) {
        if (!overlaps(bounds, rect)) return 0;
        if (!verticalEnvelope) {
          // Horizontal passes cannot increase a row maximum. Repeat the
          // vertical passes with an opaque upper bound on the source rows.
          let alpha = new Uint8Array(bounds.height);
          let scratch = new Uint8Array(bounds.height);
          alpha.fill(255, padding, padding + source.height);
          for (const radius of radii) {
            if (radius === 0) continue;
            boxBlur(alpha, scratch, bounds.height, 1, radius);
            [alpha, scratch] = [scratch, alpha];
          }
          verticalEnvelope = alpha;
        }
        let maximum = 0;
        const top = Math.max(0, Math.floor(rect.y - bounds.y));
        const bottom = Math.min(bounds.height, Math.ceil(rect.y + rect.height - bounds.y));
        for (let y = top; y < bottom; y++) {
          maximum = Math.max(maximum, sampleAlpha(verticalEnvelope, 1, bounds.height, 0, y - fy));
        }
        return Math.ceil(maximum);
      },
    } : {}),
    draw(ctx, base) {
      const { width, height } = bounds;
      const alpha = new Uint8Array(area);
      readBaseAlpha(base, alpha, width, height, padding, padding);

      const scratch = needsScratch ? new Uint8Array(area) : undefined;
      if (scratch) {
        for (const radius of radii) {
          if (radius === 0) continue;
          boxBlur(alpha, scratch, width, height, radius);
          boxBlur(scratch, alpha, height, width, radius);
        }
        if (hideUnderBase && !knockout) {
          scratch.fill(0);
          readBaseAlpha(base, scratch, width, height, source.x - bounds.x, source.y - bounds.y);
        }
      }

      // Photoshop also conceals this shadow beneath the outside stroke's
      // silhouette, even when the stroke itself is drawn at reduced opacity.
      const strokeAlpha = knockout ? spreadStroke(readStrokeAlpha(base, knockout), knockout) : undefined;
      writeEffect(ctx, width, height, paint.rgb, (x, y, index) => {
        const opacity = fx || fy ? sampleAlpha(alpha, width, height, x - fx, y - fy) : alpha[index];
        if (knockout && strokeAlpha) {
          const sx = x + bounds.x - knockout.x;
          const sy = y + bounds.y - knockout.y;
          if (sx >= 0 && sx < knockout.width && sy >= 0 && sy < knockout.height) {
            return opacity * (1 - strokeAlpha[sy * knockout.width + sx] / 255);
          }
          return opacity;
        }
        return hideUnderBase && scratch ? opacity * (1 - scratch[index] / 255) : opacity;
      });
    },
  };
}

function planCanvasFillShadow(
  bounds: Rect, paint: NonNullable<ReturnType<typeof readPaint>>, dx: number, dy: number, hideUnderBase: boolean,
): PsdEffectPlan {
  const { width, height } = bounds;
  const area = width * height;
  return {
    ...bounds,
    suffix: ' / Shadow',
    opacity: paint.opacity,
    blendMode: paint.blendMode,
    transientBytes: area + 2 * STRIP_PIXELS * 4,
    workPixels: area * 3,
    draw(ctx, base) {
      const alpha = new Uint8Array(area);
      readBaseAlpha(base, alpha, width, height, 0, 0);
      // The solid fill itself is unbounded. Only its white-default mask
      // limits coverage, so off-canvas pixels can cast into a visible hole.
      const outside = base.maskEnabled && base.mask ? 255 : 0;
      writeEffect(ctx, width, height, paint.rgb, (x, y, index) => {
        const opacity = sampleAlpha(alpha, width, height, x - dx, y - dy, outside);
        return hideUnderBase ? opacity * (1 - alpha[index] / 255) : opacity;
      });
    },
  };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function hasLinearContour(contour: LayerEffectShadow['contour']): boolean {
  if (!contour) return true;
  const points = contour.curve;
  if (contour.name === '' && points.length === 0) return true;
  if (points.length < 2 || points.length > 64 || points[0].x !== 0 || points[points.length - 1].x !== 255) return false;
  return points.every(({ x, y }, i) => x === y && (i === 0 || x > points[i - 1].x));
}

function shadowOffset(offset: number, hard: boolean): number {
  // Photoshop places hard shifts on the raster pixel grid.
  if (hard) return Math.sign(offset) * Math.round(Math.abs(offset));
  // Avoid a phantom pixel at cardinal angles due to sine/cosine rounding.
  return Math.round(offset * 1_000_000) / 1_000_000;
}

function gaussianBoxRadii(sigma: number): number[] {
  // Three equal-area box passes approximate a Gaussian in linear time.
  const idealWidth = Math.sqrt(4 * sigma * sigma + 1);
  const floorWidth = Math.floor(idealWidth);
  const lowerWidth = floorWidth % 2 === 0 ? floorWidth - 1 : floorWidth;
  const lowerCount = Math.round((12 * sigma * sigma - 3 * lowerWidth ** 2 - 12 * lowerWidth - 9) / (-4 * lowerWidth - 4));
  const radius = (lowerWidth - 1) / 2;
  return [0, 1, 2].map(pass => pass < lowerCount ? radius : radius + 1);
}

function boxBlur(input: Uint8Array, output: Uint8Array, width: number, height: number, radius: number): void {
  // Transpose each pass so both passes scan the input in sequential rows.
  const diameter = 2 * radius + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let i = 0; i < Math.min(radius, width); i++) sum += input[row + i];
    for (let x = 0; x < width; x++) {
      if (x + radius < width) sum += input[row + x + radius];
      if (x > radius) sum -= input[row + x - radius - 1];
      output[x * height + y] = Math.round(sum / diameter);
    }
  }
}

function sampleAlpha(alpha: Uint8Array, width: number, height: number, x: number, y: number, outside = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const top = samplePixel(alpha, width, height, x0, y0, outside);
  if (fx === 0 && fy === 0) return top;
  const right = samplePixel(alpha, width, height, x0 + 1, y0, outside);
  const bottom = samplePixel(alpha, width, height, x0, y0 + 1, outside);
  const diagonal = samplePixel(alpha, width, height, x0 + 1, y0 + 1, outside);
  return (top * (1 - fx) + right * fx) * (1 - fy) + (bottom * (1 - fx) + diagonal * fx) * fy;
}

function samplePixel(alpha: Uint8Array, width: number, height: number, x: number, y: number, outside: number): number {
  return x < 0 || x >= width || y < 0 || y >= height ? outside : alpha[y * width + x];
}

type StrokeSampler = PsdStrokeGradientPlan | PsdStrokePatternPlan;

function planStrokeFill(
  effect: LayerEffectStroke, contour: PsdVectorPlan, source: PsdLayer, patterns: Psd['patterns'],
): StrokeSampler | undefined {
  const radius = pixels(effect.size, 1);
  if (!Number.isInteger(radius) || radius < 1) return;
  if (effect.fillType === 'gradient') {
    return planStrokeGradient(effect, {
      x: contour.x - radius, y: contour.y - radius,
      width: contour.width + 2 * radius, height: contour.height + 2 * radius,
    });
  }
  if (effect.fillType === 'pattern' && contour.rectangle) {
    return planStrokePattern(effect, contour, patterns, source.referencePoint);
  }
}

function planStroke(
  effect: LayerEffectStroke, source: Rect, scale: number, contour?: PsdVectorPlan, clip?: StrokePlan['clip'],
  sampler?: StrokeSampler, fadingRaster = false,
): StrokePlan | undefined {
  const { position } = effect;
  if ((position !== 'inside' && position !== 'center' && position !== 'outside') ||
      (effect.fillType !== 'color' && !sampler) || effect.overprint) return;
  const centered = position === 'center';
  const inside = position === 'inside';
  const size = pixels(effect.size, scale);
  const radius = centered ? size / 2 : Math.round(size);
  if (!Number.isFinite(radius) || radius <= 0) return;
  const padding = Math.ceil(radius);
  const paint = sampler ? undefined : readPaint(effect, 'normal');
  if (!paint && !sampler) return;
  const field = {
    x: source.x - padding, y: source.y - padding,
    width: source.width + padding * 2, height: source.height + padding * 2,
  };
  const output = inside ? source : field;
  const area = field.width * field.height;
  if (!isValidBounds(field)) return;
  const passes = centered ? 2 : 1;
  const hardWork = diskWork(radius, padding, false) * area;
  if (hardWork * passes > MAX_STROKE_WORK_PIXELS) return;
  const softWork = diskWork(radius, padding, true) * area;
  const antialias = softWork * passes <= MAX_STROKE_WORK_PIXELS;
  const diskPixels = antialias ? softWork : hardWork;
  // Classifying a fade costs at most 15 alpha reads per pixel. A centered
  // stroke checks both the source and its complement at each disk tap.
  const fadeWork = fadingRaster ? 15 * area + (centered
    ? Math.max(diskPixels * passes, 2 * fadingCenteredDisk.length * area)
    : (1 + fadingDisk.length) * area) : 0;
  const admitFade = fadeWork > 0 && fadeWork <= MAX_STROKE_WORK_PIXELS;
  const contourArea = contour ? contour.width * contour.height : 0;
  const rasterOutset = position === 'outside' && contour ? area : 0;
  const plan: StrokePlan = {
    x: output.x, y: output.y, width: output.width, height: output.height,
    position,
    field,
    radius,
    padding,
    antialias,
    clip,
    ...(position !== 'outside' ? { above: true as const } : {}),
    ...(clip ? { clipToBase: true as const } : {}),
    suffix: ' / Stroke',
    opacity: paint?.opacity ?? 1,
    blendMode: paint?.blendMode ?? 'normal',
    transientBytes: strokeAlphaBytes(field) + (centered ? area : 0) + 4 * contourArea + rasterOutset + 2 * STRIP_PIXELS * 4,
    workPixels: Math.max(diskPixels * passes, admitFade ? fadeWork : 0) +
      (position === 'outside' ? 2 : 3) * area + 2 * contourArea + rasterOutset + (sampler ? area : 0),
    spreadWorkPixels: diskPixels + 2 * area,
    draw(ctx, base) {
      const alpha = readStrokeAlpha(base, plan, contour);
      if (inside && paint) {
        drawInsideStroke(ctx, alpha, plan, paint.rgb, !contour && !clip && base.opacity > 0);
        return;
      }
      const fade = admitFade && !(base.maskEnabled && base.mask) && base.opacity === 1 &&
        hasFadingInterior(alpha, field.width, field.height, padding, centered);
      if (centered && paint) {
        if (fade) {
          writeEffect(ctx, plan.width, plan.height, paint.rgb, (x, y) =>
            fadingCenteredAlpha(alpha, field.width, field.height, x, y));
          return;
        }
        // The contour band spans dilated coverage minus eroded coverage.
        const expanded = spreadStroke(alpha, plan);
        const inverse = erodeStroke(alpha, plan);
        writeEffect(ctx, plan.width, plan.height, paint.rgb, (_x, _y, index) => expanded[index] + inverse[index] - 255);
        return;
      }
      const expanded = fade ? expandFadingStroke(alpha, field.width, field.height) : spreadStroke(alpha, plan);
      // The vector silhouette defines the stroke band. The actual, possibly
      // fading raster paint above it determines how much of the band shows.
      const raster = contour ? readStrokeAlpha(base, plan) : alpha;
      const color: EffectColor = sampler
        ? (x, y, data, offset) => sampler.sample(plan.x + x, plan.y + y, data, offset)
        : paint!.rgb;
      writeEffect(ctx, plan.width, plan.height, color, (_x, _y, index) => {
        const baseAlpha = raster[index];
        // The source is composited above the stroke. Fill the missing share
        // of coverage under partial edge pixels without dimming the stroke twice.
        // The parent opacity is also applied when the paint layers are drawn.
        // Only the effective base alpha blocks the stroke behind it.
        return baseAlpha === 255 ? 0 : (expanded[index] - alpha[index]) * 255 / (255 - baseAlpha * base.opacity);
      });
    },
  };
  if (admitFade) {
    plan.fadingRaster = true;
    plan.fallback = planStroke(effect, source, scale);
  }
  if (sampler && contour) {
    plan.sampledStroke = 'rampBytes' in sampler ? { rampBytes: sampler.rampBytes, gradient: sampler } : {
      rampBytes: 0,
      patternFrame: { x: contour.x - radius, y: contour.y - radius,
        width: contour.width + 2 * radius, height: contour.height + 2 * radius },
      verify: reference => matchesStrokePattern(sampler, contour, radius, reference),
    };
  }
  return plan;
}

function drawInsideStroke(
  ctx: CanvasRenderingContext2D, alpha: Uint8Array, plan: StrokePlan, rgb: [number, number, number],
  opaqueOnly: boolean,
): void {
  const inverse = erodeStroke(alpha, plan);
  const { width, height, field, padding, clip } = plan;
  writeEffect(ctx, width, height, rgb, (x, y) => {
    const index = (y + padding) * field.width + x + padding;
    const coverage = 255 - alpha[index];
    // A separate raster stroke over a visible fill cannot add color to
    // partially covered pixels without also increasing their opacity.
    if (coverage === 0 || (opaqueOnly && coverage !== 255)) return 0;
    // Normalize only if the renderer clips against this same coverage.
    // A sibling in a shared run already needs the raw inside band.
    const band = inverse[index] - alpha[index];
    return clip === 'source' ? band * 255 / coverage : band;
  });
}

function erodeStroke(alpha: Uint8Array, plan: StrokePlan): Uint8Array {
  // The spread of the inverted plane is the complement of erosion.
  for (let i = 0; i < alpha.length; i++) alpha[i] = 255 - alpha[i];
  return spreadStroke(alpha, plan);
}

function spreadStroke(alpha: Uint8Array, plan: StrokePlan): Uint8Array {
  const expanded = new Uint8Array(alpha.length);
  expandDisk(alpha, expanded, plan.field.width, plan.field.height, plan);
  return expanded;
}

function strokeAlphaBytes({ width, height }: Rect): number {
  return 2 * width * height + 5 * width;
}

// Require one connected span per row. Separated brush marks or a stray
// low-alpha pixel must not gain an opaque outline from a fade elsewhere.
// A fully surrounded, varying interior distinguishes a fade from edge AA.
function hasFadingInterior(alpha: Uint8Array, width: number, height: number, pad: number, centered: boolean): boolean {
  let xDirection = 0, yDirection = 0;
  let previousLeft = pad, previousRight = width - pad;
  let low = 255, high = 0;
  for (let y = pad; y < height - pad; y++) {
    let left = width, right = -1;
    for (let x = pad; x < width - pad; x++) {
      const i = y * width + x;
      const value = alpha[i];
      if (!value) continue;
      if (right < 0) left = x;
      else if (right !== x - 1) return false;
      right = x;
      // A faint one-pixel protrusion can otherwise grow an opaque spur.
      // Keep smooth tips such as the ends of the ellipse's axes.
      const west = alpha[i - 1], north = alpha[i - width];
      const horizontal = Math.max(west, alpha[i + 1]);
      const vertical = Math.max(north, alpha[i + width]);
      if ((!horizontal || !vertical) && Math.max(horizontal, vertical) - value >= MIN_FADE_RANGE) return false;
      // A centered stroke covers partially transparent paint. An isolated
      // dip in a solid region would turn into a spot of solid stroke color.
      // Require a consistent fade direction on each axis within the paint.
      if (centered) {
        const dx = west ? Math.sign(value - west) : 0;
        const dy = north ? Math.sign(value - north) : 0;
        if ((dx && xDirection && dx !== xDirection) || (dy && yDirection && dy !== yDirection)) return false;
        xDirection ||= dx;
        yDirection ||= dy;
      }
      if (value === 255) continue;
      // All occupied rows must be contiguous, so their two endpoints
      // suffice to prove that a 5 × 5 neighborhood lies inside the paint.
      let inside = true;
      for (let dy = -2; dy <= 2; dy++) {
        if (!alpha[i + dy * width - 2] || !alpha[i + dy * width + 2]) {
          inside = false;
          break;
        }
      }
      if (inside) {
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    if (left > previousRight || right < previousLeft) return false;
    previousLeft = left;
    previousRight = right;
  }
  return high - low >= MIN_FADE_RANGE;
}

function makeFadingDisk(radius: number, fringeCoverage: (dx: number, dy: number, reach: number) => number) {
  const padding = Math.ceil(radius);
  return Array.from({ length: 2 * padding + 1 }, (_, row) => {
    const dy = row - padding;
    const half = diskFringe(radius, padding, dy, -1, true);
    return Array.from({ length: half * 2 + 1 }, (_, column) => {
      const dx = column - half;
      const distance = Math.hypot(dx, dy);
      const offset = distance > radius ? fringeCoverage(dx, dy, radius + 1 - distance) - 255
        : Math.round((radius - distance) * 255);
      return { dx, dy, offset };
    });
  }).flat();
}

// The saved three-pixel exterior corners over opaque source coverage measure
// 195 and 90 for an outside stroke. The centered half-width uses the same
// fixed-point edge coverage as the clipped stroke pair.
const fadingDisk = makeFadingDisk(FADING_STROKE_SIZE, (dx, dy) => Math.min(Math.abs(dx), Math.abs(dy)) === 1 ? 195 : 90);
const fadingCenteredDisk = makeFadingDisk(FADING_STROKE_SIZE / 2, (_dx, _dy, reach) => fixedPointStrokeCoverage(reach));
const maskedInsetDisk = makeFadingDisk(2, (_dx, _dy, reach) => fixedPointStrokeCoverage(reach));

// Only a narrow antialiased edge can justify expanding partial mask samples.
// Soft fades or a small opacity dip in otherwise solid paint use the ordinary inset.
function hasCrispMaskEdge(alpha: Uint8Array, width: number, height: number) {
  let partial = false;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      if (alpha[i] === 0 || alpha[i] === 255) continue;
      partial = true;
      let clear = false, opaque = false;
      let low = 255, high = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const value = alpha[i + dy * width + dx];
          clear ||= value === 0;
          opaque ||= value === 255;
          if (!dx || !dy) {
            low = Math.min(low, value);
            high = Math.max(high, value);
          }
        }
      }
      // A diagonal hole alone can sit beside a one-level dip in solid paint.
      if (!clear || !opaque || low >= alpha[i] || high <= alpha[i] || high - low < 128) return false;
    }
  }
  return partial;
}

// Called only for a host with a verified baked border. Erode its masked
// coverage, then normalize the inset for the renderer's source-atop pass.
export function planPsdClippedInset(effect: LayerEffectStroke, bounds: Rect): PsdEffectPlan | undefined {
  if (effect.enabled !== true || effect.position !== 'inside' || effect.fillType !== 'color' ||
      (effect.blendMode ?? 'normal') !== 'normal' || (effect.opacity ?? 1) !== 1 ||
      !Number.isInteger(effect.size?.value)) return;
  const plan = planStroke(effect, bounds, 1, undefined, 'source');
  if (!plan || plan.radius !== 2) return plan;
  const { width, height } = plan.field;
  const workPixels = plan.workPixels + (10 + maskedInsetDisk.length) * width * height;
  if (workPixels > MAX_STROKE_WORK_PIXELS) return plan;
  const rgb = readRgb(effect.color)!;
  return {
    ...plan, workPixels, fallback: plan,
    draw(ctx, base) {
      const alpha = readStrokeAlpha(base, plan);
      if (!base.maskEnabled || !base.mask || !hasCrispMaskEdge(alpha, width, height)) {
        drawInsideStroke(ctx, alpha, plan, rgb, false);
        return;
      }
      writeEffect(ctx, plan.width, plan.height, rgb, (x, y) => {
        const i = (y + 2) * width + x + 2;
        const coverage = alpha[i];
        if (!coverage) return 0;
        let inverse = 0;
        for (const { dx, dy, offset } of maskedInsetDisk) {
          const value = alpha[i + dy * width + dx];
          if (value === 255) continue;
          inverse = Math.max(inverse, 255 - value + offset);
          if (inverse >= 255) return 255;
        }
        return (coverage + inverse - 255) * 255 / coverage;
      });
    },
  };
}

function fixedPointStrokeCoverage(reach: number): number {
  return Math.min(255, Math.round(reach * 256));
}

function expandFadingStroke(alpha: Uint8Array, width: number, height: number): Uint8Array {
  const expanded = new Uint8Array(alpha.length);
  const pad = FADING_STROKE_SIZE;
  // The field already has three zero rows/columns of padding on all sides.
  for (let y = pad; y < height - pad; y++) {
    for (let x = pad; x < width - pad; x++) {
      const i = y * width + x;
      const value = alpha[i];
      if (!value) continue;
      for (const { dx, dy, offset } of fadingDisk) {
        const to = i + dy * width + dx;
        expanded[to] = Math.max(expanded[to], Math.min(255, value + offset));
      }
    }
  }
  return expanded;
}

function fadingCenteredAlpha(alpha: Uint8Array, width: number, height: number, x: number, y: number): number {
  let dilated = 0;
  let inverse = 0;
  for (const { dx, dy, offset } of fadingCenteredDisk) {
    const value = samplePixel(alpha, width, height, x + dx, y + dy, 0);
    if (value > 0) dilated = Math.max(dilated, Math.min(255, value + offset));
    if (value < 255) inverse = Math.max(inverse, Math.min(255, 255 - value + offset));
    if (dilated === 255 && inverse === 255) return 255;
  }
  // Erosion is the complement of the dilated inverse. Draw the resulting
  // band above the original paint, with no intermediate coverage planes.
  return dilated + inverse - 255;
}

function readStrokeAlpha(base: Layer, plan: StrokePlan, contour?: PsdVectorPlan) {
  const { field, padding } = plan;
  const { width, height } = field;
  const alpha = new Uint8Array(width * height);
  if (!contour || (base.maskEnabled && base.mask) || !readContourAlpha(contour, alpha, field)) {
    readBaseAlpha(base, alpha, width, height, padding, padding);
  }
  return alpha;
}

function readContourAlpha(contour: PsdVectorPlan, alpha: Uint8Array, target: Rect): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = contour.width;
  canvas.height = contour.height;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    contour.draw(ctx);
    readAlpha({ ctx, width: canvas.width, height: canvas.height }, alpha,
      target.width, target.height, contour.x - target.x, contour.y - target.y);
    return true;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function diskCore(radius: number, dy: number): number {
  return Math.abs(dy) > radius ? -1 : Math.floor(Math.sqrt(radius * radius - dy * dy));
}

function diskFringe(radius: number, padding: number, dy: number, core: number, antialias: boolean): number {
  // When dropping the soft corners, keep the fractional widths on straight edges.
  if (!antialias) return dy === 0 ? padding : Math.max(0, core);
  return Math.min(padding, Math.ceil(Math.sqrt((radius + 1) ** 2 - dy * dy)) - 1);
}

function diskWork(radius: number, padding: number, antialias: boolean): number {
  let visits = 0;
  for (let dy = -padding; dy <= padding; dy++) {
    const core = diskCore(radius, dy);
    visits += 1 + 2 * (diskFringe(radius, padding, dy, core, antialias) - core);
  }
  return visits;
}

function expandDisk(
  input: Uint8Array, output: Uint8Array, width: number, height: number, plan: StrokePlan,
): void {
  const { radius, padding, antialias, above, clip } = plan;
  // For each disk chord, a monotonic queue finds the row maximum in O(width).
  const queue = new Int32Array(width);
  const fringe = new Uint8Array(padding + 1);
  for (let dy = -padding; dy <= padding; dy++) {
    const halfWidth = diskCore(radius, dy);
    const outer = diskFringe(radius, padding, dy, halfWidth, antialias);
    for (let dx = halfWidth + 1; dx <= outer; dx++) {
      const reach = radius + 1 - Math.hypot(dx, dy);
      // Above-base strokes use fractional edge coverage. Center alignment
      // retains half-covered straight edges for odd widths.
      // The clipped pair uses 8-bit fixed-point coverage on the shared base.
      fringe[dx] = clip === 'shared'
        ? fixedPointStrokeCoverage(reach)
        : Math.round((above ? reach : reach * reach) * 255);
    }
    for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y++) {
      const srcRow = y * width;
      const dstRow = (y + dy) * width;
      let head = 0, tail = 0, next = 0;
      for (let x = 0; x < width; x++) {
        const index = dstRow + x;
        let alpha = output[index];
        if (halfWidth >= 0) {
          while (next < width && next <= x + halfWidth) {
            while (tail > head && input[srcRow + queue[tail - 1]] <= input[srcRow + next]) tail--;
            queue[tail++] = next++;
          }
          while (queue[head] < x - halfWidth) head++;
          alpha = Math.max(input[srcRow + queue[head]], alpha);
        }
        for (let dx = halfWidth + 1; dx <= outer && alpha < 255; dx++) {
          const right = x + dx < width ? input[srcRow + x + dx] : 0;
          const left = x >= dx ? input[srcRow + x - dx] : 0;
          alpha = Math.max(alpha, Math.round(Math.max(left, right) * fringe[dx] / 255));
        }
        output[index] = alpha;
      }
    }
  }
}

function readBaseAlpha(base: Layer, out: Uint8Array, width: number, height: number, x: number, y: number): void {
  const mask = base.maskEnabled && base.mask ? base.maskCtx ?? base.mask.getContext('2d') : null;
  readAlpha({ ctx: base.ctx, width: base.width, height: base.height, mask }, out, width, height, x, y);
}

function readAlpha(
  base: { ctx: CanvasRenderingContext2D; width: number; height: number; mask?: CanvasRenderingContext2D | null },
  out: Uint8Array, width: number, height: number, x: number, y: number,
): void {
  const left = Math.max(0, -x);
  const top = Math.max(0, -y);
  const cols = Math.min(base.width, width - x) - left;
  const bottom = Math.min(base.height, height - y);
  if (cols <= 0 || bottom <= top) return;
  const stripHeight = Math.floor(STRIP_PIXELS / cols);
  for (let row = top; row < bottom; row += stripHeight) {
    const rows = Math.min(stripHeight, bottom - row);
    const source = base.ctx.getImageData(left, row, cols, rows).data;
    const coverage = base.mask?.getImageData(left, row, cols, rows).data;
    for (let dy = 0; dy < rows; dy++) {
      let write = (row + y + dy) * width + left + x;
      let read = dy * cols * 4 + 3;
      for (let column = 0; column < cols; column++, read += 4) {
        out[write++] = coverage ? Math.round(source[read] * coverage[read] / 255) : source[read];
      }
    }
  }
}

type EffectColor = [number, number, number] | PsdStrokeGradientPlan['sample'];

function writeEffect(
  ctx: CanvasRenderingContext2D, width: number, height: number, color: EffectColor,
  alphaAtPixel: (x: number, y: number, index: number) => number,
): void {
  const stripHeight = Math.min(height, Math.floor(STRIP_PIXELS / width));
  const strip = ctx.createImageData(width, stripHeight);
  for (let top = 0; top < height; top += stripHeight) {
    const rows = Math.min(stripHeight, height - top);
    let write = 0;
    for (let y = top; y < top + rows; y++) {
      for (let x = 0; x < width; x++) {
        const alpha = alphaAtPixel(x, y, y * width + x);
        if (typeof color === 'function') {
          color(x, y, strip.data, write);
          strip.data[write + 3] = alpha * strip.data[write + 3] / 255;
        } else {
          strip.data[write] = color[0];
          strip.data[write + 1] = color[1];
          strip.data[write + 2] = color[2];
          strip.data[write + 3] = alpha;
        }
        write += 4;
      }
    }
    ctx.putImageData(strip, 0, top, 0, 0, width, rows);
  }
}
