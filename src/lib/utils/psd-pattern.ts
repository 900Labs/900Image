import type { EffectPattern, LayerEffectStroke, PatternInfo, PixelData } from 'ag-psd';
import type { Rect } from '../types';
import { LIMITS } from './limits';

const MAX_PATTERNS = 64;
const MAX_PATTERN_PIXELS = 1_048_576;

type PatternPlacement = EffectPattern & {
  linked?: unknown;
  phase?: { x?: unknown; y?: unknown };
  scale?: unknown;
};

export interface PsdStrokePatternPlan {
  // ag-psd normalizes decoded tiles to RGBA but omits their source alpha and
  // the stroke's pattern scale. The importer keeps its approximation notice.
  approximate: true;
  sample(x: number, y: number, target: Uint8ClampedArray, index: number): void;
}

// Render the linked, zero-phase form at intrinsic tile size. ag-psd exposes
// the pattern origin as the source layer's reference point in document space.
// The caller handles stroke coverage, opacity, color mode and document limits.
export function planStrokePattern(
  effect: LayerEffectStroke,
  bounds: Rect,
  patterns: readonly PatternInfo[] | undefined,
  referencePoint: { x: number; y: number } | undefined,
): PsdStrokePatternPlan | undefined {
  if (effect.enabled !== true || effect.present === false || effect.position !== 'outside' ||
      effect.fillType !== 'pattern' || effect.overprint ||
      !patterns?.length || patterns.length > MAX_PATTERNS || !referencePoint ||
      !validOffset(referencePoint.x) || !validOffset(referencePoint.y) ||
      !validOffset(bounds.x) || !validOffset(bounds.y) ||
      !validSize(bounds.width, bounds.height, LIMITS.maxCanvasPixels)) return;

  const placement: PatternPlacement | undefined = effect.pattern;
  if (placement?.linked !== true || !isZeroPhase(placement.phase?.x) || !isZeroPhase(placement.phase?.y) ||
      (placement.scale !== undefined && placement.scale !== 1 && !isPercent(placement.scale, 100)) ||
      typeof placement.id !== 'string' || !placement.id.length || placement.id.length > 255) return;

  let tile: PatternInfo | undefined;
  for (const candidate of patterns) {
    if (candidate.id !== placement.id) continue;
    if (tile) return; // A duplicate identifier has no unambiguous placement.
    tile = candidate;
  }
  if (!tile) return;

  const { bounds: { x, y, w: width, h: height }, data } = tile;
  if (x !== 0 || y !== 0 || tile.x !== width || tile.y !== height ||
      !validSize(width, height, MAX_PATTERN_PIXELS) ||
      !(data instanceof Uint8Array) || data.byteLength !== width * height * 4) return;

  const originX = wrap(referencePoint.x, width);
  const originY = wrap(referencePoint.y, height);
  return {
    approximate: true,
    sample(x, y, target, index) {
      const source = (wrap(y - originY, height) * width + wrap(x - originX, width)) * 4;
      target[index] = data[source];
      target[index + 1] = data[source + 1];
      target[index + 2] = data[source + 2];
      target[index + 3] = data[source + 3];
    },
  };
}

function isZeroPhase(value: unknown): boolean {
  return value === 0 || isPercent(value, 0);
}

function isPercent(value: unknown, percent: number): boolean {
  return typeof value === 'object' && value !== null &&
    'units' in value && value.units === 'Percent' && 'value' in value && value.value === percent;
}

function validOffset(value: number): boolean {
  return Number.isInteger(value) && Math.abs(value) < 2 ** 32;
}

function validSize(width: number, height: number, maxPixels: number): boolean {
  return Number.isInteger(width) && width > 0 && width <= LIMITS.maxCanvasDimension &&
    Number.isInteger(height) && height > 0 && height <= LIMITS.maxCanvasDimension && width * height <= maxPixels;
}

function wrap(value: number, period: number): number {
  const remainder = value % period;
  return remainder < 0 ? remainder + period : remainder;
}

// The descriptor reader drops scale and the original tile's alpha. Require
// independent evidence of both opacity and placement on all four straight
// sides. Corners are antialiased. No reference pixels are copied to the layer.
export function matchesStrokePattern(
  plan: PsdStrokePatternPlan, rect: Rect, radius: number, reference: PixelData,
): boolean {
  const { x, y, width, height } = rect;
  const right = x + width, bottom = y + height;
  if (!(reference.data instanceof Uint8ClampedArray) || x < radius || y < radius ||
      right + radius > reference.width || bottom + radius > reference.height) return false;
  const pixel = new Uint8ClampedArray(4);
  function matches(px: number, py: number) {
    const i = (px + py * reference.width) * 4;
    plan.sample(px, py, pixel, 0);
    return pixel[3] === 255 && reference.data[i + 3] === 255 &&
      pixel[0] === reference.data[i] && pixel[1] === reference.data[i + 1] && pixel[2] === reference.data[i + 2];
  }
  for (let d = 0; d < radius; d++) {
    for (let px = x; px < right; px++) if (!matches(px, y - 1 - d) || !matches(px, bottom + d)) return false;
    for (let py = y; py < bottom; py++) if (!matches(x - 1 - d, py) || !matches(right + d, py)) return false;
  }
  return true;
}
