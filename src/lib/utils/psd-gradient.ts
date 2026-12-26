import type { EffectSolidGradient, Layer, LayerEffectStroke } from 'ag-psd';
import type { Rect } from '../types';
import { LIMITS } from './limits';
import { clamp, lerp } from './math';

const MAX_STOPS = 64;
const RAMP_STEPS = 4096;
const MAX_OVERLAYS = 64;
const MAX_SCALE = 100;
const MAX_OFFSET = 100;
const STRIP_PIXELS = 65_536;

interface RampStop {
  location: number;
  midpoint: number;
  values: number[];
}

export interface PsdGradientPlan {
  opacity: number;
  draw(ctx: CanvasRenderingContext2D): void;
}

export interface PsdStrokeGradientPlan {
  rampBytes: number;
  /** Write straight RGBA at a document-space pixel without allocating. */
  sample(x: number, y: number, target: Uint8ClampedArray, index: number): void;
}

/** The frame is the vector contour bounds expanded by the stroke radius. */
export function planStrokeGradient(effect: LayerEffectStroke, frame: Rect): PsdStrokeGradientPlan | undefined {
  const { gradient } = effect;
  if (effect.fillType !== 'gradient' || effect.position !== 'outside' || effect.overprint ||
      (effect.blendMode ?? 'normal') !== 'normal' || (effect.opacity ?? 1) !== 1 ||
      gradient?.type !== 'solid' || (gradient.style ?? 'linear') !== 'linear' ||
      (gradient.interpolationMethod ?? 'classic') !== 'classic' || gradient.align === false || gradient.dither ||
      (gradient.offset?.x ?? 0) !== 0 || (gradient.offset?.y ?? 0) !== 0) return;
  if (!fitsCanvas(frame.width, frame.height) || !isLayerOffset(frame.x) || !isLayerOffset(frame.y)) return;
  const scale = gradient.scale ?? 1;
  const angle = gradient.angle ?? 0;
  const quarterTurn = angle / 90;
  if (!Number.isSafeInteger(quarterTurn) || !Number.isFinite(scale) || scale <= 0 || scale > MAX_SCALE) return;
  const smoothness = gradient.smoothness ?? 1;
  if (smoothness !== 0 && smoothness !== 1) return;
  if (gradient.opacityStops.length > MAX_STOPS || gradient.opacityStops.some(stop =>
    stop.opacity !== 1 || !isValidStop(stop.location, stop.midpoint ?? 0.5))) return;
  const stops = readColorStops(gradient);
  if (!stops || stops.some(stop => stop.midpoint !== 0.5)) return;
  stops.sort((a, b) => a.location - b.location);
  const spacing = (stops.at(-1)!.location - stops[0].location) / Math.max(1, stops.length - 1);
  // The classic cubic below uses equally spaced control points. Allow one
  // representable PSD stop step for rounding the stored stop locations.
  if (stops.length > 1 && (spacing < 1 / RAMP_STEPS || stops.some((stop, i) =>
    i > 0 && (stop.location <= stops[i - 1].location ||
      Math.abs(stop.location - stops[0].location - i * spacing) > 1 / RAMP_STEPS)))) return;

  const ramp = new Uint8ClampedArray((RAMP_STEPS + 1) * 4);
  writeRamp(ramp, stops, 0, 0, smoothness === 1);
  const direction = ((quarterTurn % 4) + 4) % 4;
  const horizontal = direction % 2 === 0;
  const sign = (direction === 0 || direction === 3 ? 1 : -1) * (gradient.reverse ? -1 : 1);
  const extent = horizontal ? frame.width : frame.height;
  const center = (horizontal ? frame.x : frame.y) + extent / 2;
  const span = extent * scale;
  if (!Number.isFinite(span) || span < Number.EPSILON) return;
  return {
    rampBytes: ramp.byteLength,
    sample(x, y, target, index) {
      // Stroke gradients use the pixel coordinate in the expanded contour
      // frame. Their midpoint is on the integer center of an even frame.
      const t = 0.5 + sign * ((horizontal ? x : y) - center) / span;
      const color = Math.round(clamp(t, 0, 1) * RAMP_STEPS) * 4;
      target[index] = ramp[color];
      target[index + 1] = ramp[color + 1];
      target[index + 2] = ramp[color + 2];
      target[index + 3] = 255;
    },
  };
}

// Render the gradient independently of layer effects opacity and source alpha.
// The importer applies those when it places the result over the clipping stack.
export function planPsdGradient(
  source: Layer, documentWidth: number, documentHeight: number, bounds: Rect,
): PsdGradientPlan | undefined {
  const overlays = source.effects?.gradientOverlay;
  if (source.effects?.disabled || !overlays?.length || overlays.length > MAX_OVERLAYS) return;
  const enabled = overlays.filter(overlay => overlay.enabled === true);
  if (enabled.length !== 1) return;
  const overlay = enabled[0];
  const { gradient, opacity = 1, angle = 0, scale = 1, offset = { x: 0, y: 0 } } = overlay;
  const style = overlay.type ?? 'linear';
  if (style !== 'linear' && style !== 'reflected') return;
  if ((overlay.blendMode ?? 'normal') !== 'normal' ||
      (overlay.interpolationMethod ?? 'classic') !== 'classic' || gradient?.type !== 'solid') return;
  if (!isUnitInterval(opacity) || !Number.isFinite(angle) || !Number.isFinite(scale) || scale <= 0 || scale > MAX_SCALE ||
      !Number.isFinite(offset.x) || !Number.isFinite(offset.y) || Math.abs(offset.x) > MAX_OFFSET ||
      Math.abs(offset.y) > MAX_OFFSET) return;
  if (!fitsCanvas(documentWidth, documentHeight) || !fitsCanvas(bounds.width, bounds.height) ||
      !isLayerOffset(bounds.x) || !isLayerOffset(bounds.y)) return;

  const smoothness = gradient.smoothness ?? 1;
  if (!isUnitInterval(smoothness) || gradient.opacityStops.length > MAX_STOPS) return;
  const colorStops = readColorStops(gradient);
  if (!colorStops) return;
  const opacityStops: RampStop[] = [];
  for (const { opacity, location, midpoint = 0.5 } of gradient.opacityStops) {
    if (!isValidStop(location, midpoint) || !isUnitInterval(opacity)) return;
    opacityStops.push({ location, midpoint, values: [opacity * 255] });
  }

  const { width, height } = bounds;
  const aligned = overlay.align !== false;
  const frameWidth = aligned ? width : documentWidth;
  const frameHeight = aligned ? height : documentHeight;
  const centerX = frameWidth * (0.5 + offset.x) - (aligned ? 0 : bounds.x);
  const centerY = frameHeight * (0.5 + offset.y) - (aligned ? 0 : bounds.y);
  const radians = (angle % 360) * Math.PI / 180;
  const dx = Math.cos(radians);
  // Photoshop's positive angles rotate from the right toward the top.
  const dy = -Math.sin(radians);
  const span = Math.min(frameWidth / Math.abs(dx), frameHeight / Math.abs(dy)) * scale;
  if (!Number.isFinite(span) || span < Number.EPSILON) return;
  const stepX = dx / span;
  const stepY = dy / span;
  const firstPixel = 0.5 + (0.5 - centerX) * stepX + (0.5 - centerY) * stepY;

  const ramp = new Uint8ClampedArray((RAMP_STEPS + 1) * 4);
  writeRamp(ramp, colorStops, 0, smoothness);
  if (opacityStops.length === 0) opacityStops.push({ location: 0, midpoint: 0.5, values: [255] });
  writeRamp(ramp, opacityStops, 3, smoothness);

  const reflected = style === 'reflected';
  const reverse = overlay.reverse === true;
  return {
    opacity,
    draw(ctx) {
      // Reuse a strip to bound transient RGBA memory independently of the layer area.
      // putImageData preserves the independent RGB and alpha ramps before compositing.
      const stripHeight = Math.min(height, Math.max(1, Math.floor(STRIP_PIXELS / width)));
      const strip = ctx.createImageData(width, stripHeight);
      for (let top = 0; top < height; top += stripHeight) {
        const rows = Math.min(stripHeight, height - top);
        let pixel = 0;
        for (let y = 0; y < rows; y++) {
          let position = firstPixel + (top + y) * stepY;
          for (let x = 0; x < width; x++, position += stepX) {
            let t = reflected ? Math.abs(position - 0.5) * 2 : position;
            if (reverse) t = 1 - t;
            const index = Math.round(clamp(t, 0, 1) * RAMP_STEPS) * 4;
            strip.data[pixel++] = ramp[index];
            strip.data[pixel++] = ramp[index + 1];
            strip.data[pixel++] = ramp[index + 2];
            strip.data[pixel++] = ramp[index + 3];
          }
        }
        ctx.putImageData(strip, 0, top, 0, 0, width, rows);
      }
    },
  };
}

function isUnitInterval(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function readColorStops(gradient: EffectSolidGradient): RampStop[] | undefined {
  if (gradient.colorStops.length === 0 || gradient.colorStops.length > MAX_STOPS) return;
  const stops: RampStop[] = [];
  for (const { color, location, midpoint = 0.5 } of gradient.colorStops) {
    if (!isValidStop(location, midpoint) || !('r' in color) || 'a' in color) return;
    const values = [color.r, color.g, color.b];
    if (values.some(value => !Number.isFinite(value) || value < 0 || value > 255)) return;
    stops.push({ location, midpoint, values });
  }
  return stops;
}

function isValidStop(location: number, midpoint: number): boolean {
  return isUnitInterval(location) && Number.isFinite(midpoint) && midpoint > 0 && midpoint < 1;
}

function fitsCanvas(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
    width <= LIMITS.maxCanvasDimension && height <= LIMITS.maxCanvasDimension && width * height <= LIMITS.maxCanvasPixels;
}

function isLayerOffset(value: number): boolean {
  return Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31;
}

function writeRamp(ramp: Uint8ClampedArray, stops: RampStop[], channel: number, smoothness: number, cubic = false): void {
  stops.sort((a, b) => a.location - b.location);
  let next = 0;
  for (let sample = 0; sample <= RAMP_STEPS; sample++) {
    const position = sample / RAMP_STEPS;
    while (next < stops.length && stops[next].location <= position) next++;
    const left = stops[Math.max(0, next - 1)];
    const right = stops[Math.min(stops.length - 1, next)];
    const progress = left === right ? 0 : (position - left.location) / (right.location - left.location);
    const midpoint = left.midpoint;
    const t = progress <= midpoint
      ? 0.5 * progress / midpoint
      : 0.5 + 0.5 * (progress - midpoint) / (1 - midpoint);
    // The classic renderer approximates Photoshop's easing with a blend of
    // linear and smoothstep interpolation, using half the PSD smoothness.
    const eased = lerp(t, t * t * (3 - 2 * t), smoothness / 2);
    const index = sample * 4 + channel;
    for (let component = 0; component < left.values.length; component++) {
      const a = left.values[component];
      const b = right.values[component];
      if (cubic && left !== right) {
        const previous = stops[Math.max(0, next - 2)].values[component];
        const following = stops[Math.min(stops.length - 1, next + 1)].values[component];
        // Catmull-Rom interpolation with duplicated endpoint colors.
        const slopeA = (b - previous) / 2;
        const slopeB = (following - a) / 2;
        ramp[index + component] = Math.round(a + t * (slopeA + t *
          (3 * (b - a) - 2 * slopeA - slopeB + t * (2 * (a - b) + slopeA + slopeB))));
      } else {
        ramp[index + component] = Math.round(lerp(a, b, eased));
      }
    }
  }
}
