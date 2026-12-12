import type { Color, Layer as PsdLayer, LayerEffectShadow, LayerEffectStroke, UnitsValue } from 'ag-psd';
import { BLEND_MODES, type BlendMode, type Layer, type Rect } from '../types';
import { LIMITS } from './limits';

const STRIP_PIXELS = 65_536;
const MAX_STYLES = 64;
const MAX_STROKE_WORK_PIXELS = 48_000_000;
export const MAX_LAYER_EFFECT_WORK_PIXELS = LIMITS.maxAdjustmentWorkPixels * 3;

export interface PsdEffectPlan extends Rect {
  suffix: ' / Shadow' | ' / Stroke';
  opacity: number;
  blendMode: BlendMode;
  /** Peak working bytes, excluding the existing base and retained effect canvas. */
  transientBytes: number;
  workPixels: number;
  /** Upper bound on raster alpha over this document-space region, before effect opacity. */
  maxAlphaIn?(rect: Rect): number;
  draw(ctx: CanvasRenderingContext2D, base: Layer): void;
}

interface StrokePlan extends PsdEffectPlan {
  radius: number;
  antialias: boolean;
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

function readPaint(effect: LayerEffectShadow | LayerEffectStroke, fallbackMode: 'normal' | 'multiply') {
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

export function planPsdEffects(
  source: PsdLayer, bounds: Rect, globalAngle?: number, documentBounds?: Pick<Rect, 'width' | 'height'>,
): PsdEffectPlan[] {
  const styles = source.effects;
  if (!styles || styles.disabled || source.clipping || source.children?.length || !isValidBounds(bounds) ||
      source.layerMaskAsGlobalMask || source.transparencyShapesLayer === false) return [];
  const shadows = styles.dropShadow ?? [];
  const strokes = styles.stroke ?? [];
  const scale = styles.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0 || shadows.length + strokes.length > MAX_STYLES) return [];

  const strokePlans: StrokePlan[] = [];
  let widestStroke: StrokePlan | undefined;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const effect = strokes[i];
    if (effect.enabled !== true || effect.present === false) continue;
    const plan = planStroke(effect, bounds, scale);
    if (!plan) continue;
    strokePlans.push(plan);
    if (!widestStroke || plan.radius > widestStroke.radius) widestStroke = plan;
  }
  const shadowPlans: PsdEffectPlan[] = [];
  const extendsCanvas = !widestStroke && isUnboundedMaskedFill(source, bounds, documentBounds);
  // The effects panels list the frontmost instance first. Outside strokes
  // sit above drop shadows, and both are behind the original pixels.
  for (let i = shadows.length - 1; i >= 0; i--) {
    const effect = shadows[i];
    if (effect.enabled !== true || effect.present === false) continue;
    const plan = planShadow(effect, bounds, scale, extendsCanvas, globalAngle, widestStroke);
    if (plan) shadowPlans.push(plan);
  }
  const plans = [...shadowPlans, ...strokePlans];
  if (plans.reduce((work, plan) => work + plan.workPixels, 0) > MAX_LAYER_EFFECT_WORK_PIXELS) return [];
  return plans;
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
    workPixels: area * (3 + 2 * radii.filter(radius => radius > 0).length) + (knockout?.workPixels ?? 0),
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
      const strokeAlpha = knockout ? readStrokeAlpha(base, knockout).expanded : undefined;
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

function planStroke(effect: LayerEffectStroke, source: Rect, scale: number): StrokePlan | undefined {
  if (effect.position !== 'outside' || effect.fillType !== 'color' || effect.overprint) return;
  const radius = Math.round(pixels(effect.size, scale));
  if (!Number.isInteger(radius) || radius <= 0) return;
  const paint = readPaint(effect, 'normal');
  if (!paint) return;
  const bounds = {
    x: source.x - radius, y: source.y - radius,
    width: source.width + radius * 2, height: source.height + radius * 2,
  };
  const { width, height } = bounds;
  const area = width * height;
  const hardWork = area * (radius * 2 + 1);
  if (!isValidBounds(bounds) || hardWork > MAX_STROKE_WORK_PIXELS) return;
  let fringeTaps = 0;
  for (let dy = -radius; dy <= radius; dy++) {
    fringeTaps += 2 * (diskFringe(radius, dy) - diskCore(radius, dy));
  }
  const softWork = hardWork + fringeTaps * area;
  const antialias = softWork <= MAX_STROKE_WORK_PIXELS;
  const plan: StrokePlan = {
    ...bounds,
    radius,
    antialias,
    suffix: ' / Stroke',
    opacity: paint.opacity,
    blendMode: paint.blendMode,
    transientBytes: strokeAlphaBytes(bounds) + 2 * STRIP_PIXELS * 4,
    workPixels: (antialias ? softWork : hardWork) + 2 * area,
    draw(ctx, base) {
      const { alpha, expanded } = readStrokeAlpha(base, plan);
      writeEffect(ctx, width, height, paint.rgb, (_x, _y, index) => {
        const baseAlpha = alpha[index];
        // The source is composited above the stroke. Fill the missing share
        // of coverage under partial edge pixels without dimming the stroke twice.
        // The parent opacity is also applied when the paint layers are drawn.
        // Only the effective base alpha blocks the stroke behind it.
        return baseAlpha === 255 ? 0 : (expanded[index] - baseAlpha) * 255 / (255 - baseAlpha * base.opacity);
      });
    },
  };
  return plan;
}

function strokeAlphaBytes({ width, height }: Rect): number {
  return 2 * width * height + 5 * width;
}

function readStrokeAlpha(base: Layer, { width, height, radius, antialias }: StrokePlan) {
  const alpha = new Uint8Array(width * height);
  const expanded = new Uint8Array(width * height);
  readBaseAlpha(base, alpha, width, height, radius, radius);
  expandDisk(alpha, expanded, width, height, radius, antialias);
  return { alpha, expanded };
}

function diskCore(radius: number, dy: number): number {
  return Math.floor(Math.sqrt(radius * radius - dy * dy));
}

function diskFringe(radius: number, dy: number): number {
  // The footprint beyond the full disk is limited to one pixel of radial reach.
  return Math.min(radius, Math.ceil(Math.sqrt((radius + 1) ** 2 - dy * dy)) - 1);
}

function expandDisk(
  input: Uint8Array, output: Uint8Array, width: number, height: number, radius: number, antialias: boolean,
): void {
  // For each disk chord, a monotonic queue finds the row maximum in O(width).
  const queue = new Int32Array(width);
  const fringe = new Uint8Array(radius + 1);
  for (let dy = -radius; dy <= radius; dy++) {
    const halfWidth = diskCore(radius, dy);
    const outer = antialias ? diskFringe(radius, dy) : halfWidth;
    for (let dx = halfWidth + 1; dx <= outer; dx++) {
      const reach = radius + 1 - Math.hypot(dx, dy);
      // The fringe approximates the area of partial corner coverage.
      fringe[dx] = Math.round(reach * reach * 255);
    }
    for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y++) {
      const srcRow = y * width;
      const dstRow = (y + dy) * width;
      let head = 0, tail = 0, next = 0;
      for (let x = 0; x < width; x++) {
        while (next < width && next <= x + halfWidth) {
          while (tail > head && input[srcRow + queue[tail - 1]] <= input[srcRow + next]) tail--;
          queue[tail++] = next++;
        }
        while (queue[head] < x - halfWidth) head++;
        const index = dstRow + x;
        let alpha = Math.max(input[srcRow + queue[head]], output[index]);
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
  const left = Math.max(0, -x);
  const top = Math.max(0, -y);
  const cols = Math.min(base.width, width - x) - left;
  const bottom = Math.min(base.height, height - y);
  if (cols <= 0 || bottom <= top) return;
  const mask = base.maskEnabled && base.mask ? base.maskCtx ?? base.mask.getContext('2d') : null;
  const stripHeight = Math.floor(STRIP_PIXELS / cols);
  for (let row = top; row < bottom; row += stripHeight) {
    const rows = Math.min(stripHeight, bottom - row);
    const source = base.ctx.getImageData(left, row, cols, rows).data;
    const coverage = mask?.getImageData(left, row, cols, rows).data;
    for (let dy = 0; dy < rows; dy++) {
      let write = (row + y + dy) * width + left + x;
      let read = dy * cols * 4 + 3;
      for (let column = 0; column < cols; column++, read += 4) {
        out[write++] = coverage ? Math.round(source[read] * coverage[read] / 255) : source[read];
      }
    }
  }
}

function writeEffect(
  ctx: CanvasRenderingContext2D, width: number, height: number, [r, g, b]: [number, number, number],
  alphaAtPixel: (x: number, y: number, index: number) => number,
): void {
  const stripHeight = Math.min(height, Math.floor(STRIP_PIXELS / width));
  const strip = ctx.createImageData(width, stripHeight);
  for (let top = 0; top < height; top += stripHeight) {
    const rows = Math.min(stripHeight, height - top);
    let write = 0;
    for (let y = top; y < top + rows; y++) {
      for (let x = 0; x < width; x++) {
        strip.data[write++] = r;
        strip.data[write++] = g;
        strip.data[write++] = b;
        strip.data[write++] = alphaAtPixel(x, y, y * width + x);
      }
    }
    ctx.putImageData(strip, 0, top, 0, 0, width, rows);
  }
}
