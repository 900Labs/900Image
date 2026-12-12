import type {
  CurvesAdjustment, CurvesAdjustmentChannel, HueSaturationAdjustment, HueSaturationAdjustmentChannel, Layer,
} from 'ag-psd';
import { clamp } from './math';
import { createPsdAdjustmentPlan, type PsdAdjustmentPlan, type PsdAdjustmentTransfer } from './psd-brightness';

const HUE_CHANNELS = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const;

// Paint one direct, normal RGB clip. The importer admits the document bit
// depth and controlling masks, and applies the base coverage to this paint.
export function planPsdColorAdjustment(source: Layer): PsdAdjustmentPlan | undefined {
  if (!source.clipping || (source.blendMode ?? 'normal') !== 'normal') return;
  const adjustment = source.adjustment;
  const transfer = adjustment?.type === 'curves' ? planCurves(adjustment)
    : adjustment?.type === 'hue/saturation' ? planHueSaturation(adjustment) : undefined;
  if (!transfer) return;
  // Charge one pixel visit for the transfer and one for each possible hue range comparison.
  const active = adjustment?.type === 'hue/saturation'
    ? HUE_CHANNELS.filter(key => adjustment[key] && hasHueChange(adjustment[key])).length : 0;
  return createPsdAdjustmentPlan(transfer, 1 + active);
}

function planCurves(adjustment: CurvesAdjustment): PsdAdjustmentTransfer | undefined {
  const { rgb, red, green, blue } = adjustment;
  const master = rgb && curveTable(rgb);
  const r = red && curveTable(red);
  const g = green && curveTable(green);
  const b = blue && curveTable(blue);
  if ((rgb && !master) || (red && !r) || (green && !g) || (blue && !b)) return;

  const channels = [r, g, b].map(channel => {
    // Photoshop applies and rounds the individual channel before the master curve.
    return Uint8Array.from({ length: 256 }, (_, value) => {
      const color = channel?.[value] ?? value;
      return master?.[color] ?? color;
    });
  });
  if (channels.every(channel => channel.every((color, value) => color === value))) return;
  return (pixels, i) => {
    pixels[i] = channels[0][pixels[i]];
    pixels[i + 1] = channels[1][pixels[i + 1]];
    pixels[i + 2] = channels[2][pixels[i + 2]];
  };
}

function curveTable(points: CurvesAdjustmentChannel): Uint8Array | undefined {
  const n = points.length;
  if (n < 2 || n > 256) return;
  for (let i = 0; i < n; i++) {
    const { input, output } = points[i];
    if (!integerIn(input, 0, 255) || !integerIn(output, 0, 255) || (i > 0 && input <= points[i - 1].input)) return;
  }

  // Solve the tridiagonal system for a natural cubic spline. The endpoints
  // have zero second derivatives. Evaluate on the byte grid and clamp overshoot.
  const slope = new Float64Array(n);
  const rhs = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const l = points[i].input - points[i - 1].input;
    const r = points[i + 1].input - points[i].input;
    const leftGradient = (points[i].output - points[i - 1].output) / l;
    const rightGradient = (points[i + 1].output - points[i].output) / r;
    const pivot = 2 * (l + r) + l * slope[i - 1];
    slope[i] = -r / pivot;
    rhs[i] = (6 * (rightGradient - leftGradient) - l * rhs[i - 1]) / pivot;
  }
  for (let i = n - 2; i > 0; i--) slope[i] = slope[i] * slope[i + 1] + rhs[i];

  const table = new Uint8Array(256);
  table.fill(points[0].output, 0, points[0].input);
  for (let i = 0; i < n - 1; i++) {
    const left = points[i];
    const right = points[i + 1];
    const span = right.input - left.input;
    for (let x = left.input; x < right.input; x++) {
      const b = (x - left.input) / span;
      const a = 1 - b;
      const correction = ((a ** 3 - a) * slope[i] + (b ** 3 - b) * slope[i + 1]) * span * span / 6;
      table[x] = Math.round(clamp(a * left.output + b * right.output + correction, 0, 255));
    }
  }
  table.fill(points[n - 1].output, points[n - 1].input);
  return table;
}

interface HueRange {
  start: number;
  fadeIn: number;
  solidEnd: number;
  length: number;
  channel: HueSaturationAdjustmentChannel;
}

function planHueSaturation(adjustment: HueSaturationAdjustment): PsdAdjustmentTransfer | undefined {
  const master = adjustment.master;
  // The first word of the ag-psd master record contains the Colorize flag.
  if (master && (master.a !== 0 || !validHueChannel(master))) return;
  const ranges: HueRange[] = [];
  for (const key of HUE_CHANNELS) {
    const channel = adjustment[key];
    if (!channel) continue;
    if (!validHueChannel(channel)) return;
    if (!hasHueChange(channel)) continue;
    const { a, b, c, d } = channel;
    if (![a, b, c, d].every(angle => integerIn(angle, 0, 360))) return;
    const fadeIn = wrapHue(b - a);
    const solidEnd = fadeIn + wrapHue(c - b);
    const length = solidEnd + wrapHue(d - c);
    const start = wrapHue(a);
    if (length === 0 || length >= 360 || ranges.some(range => {
      const offset = wrapHue(start - range.start);
      return offset < range.length || 360 - offset < length;
    })) return;
    ranges.push({ start, fadeIn, solidEnd, length, channel });
  }
  if (ranges.length === 0 && (!master || !hasHueChange(master))) return;

  const masterHue = master?.hue ?? 0;
  const masterSat = (master?.saturation ?? 0) / 100;
  const masterLight = (master?.lightness ?? 0) / 100;
  return (pixels, i) => {
    const r = pixels[i] / 255;
    const g = pixels[i + 1] / 255;
    const b = pixels[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    let light = (max + min) / 2;
    if (chroma === 0) {
      const gray = Math.round(255 * adjustLightness(light, masterLight));
      pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
      return;
    }

    let hue = wrapHue(60 * (max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma));
    let sat = chroma / (1 - Math.abs(2 * light - 1));
    for (const range of ranges) {
      const offset = wrapHue(hue - range.start);
      if (offset >= range.length) continue;
      const weight = offset < range.fadeIn ? offset / range.fadeIn
        : offset <= range.solidEnd ? 1 : (range.length - offset) / (range.length - range.solidEnd);
      hue += weight * range.channel.hue;
      sat = adjustSaturation(sat, weight * range.channel.saturation / 100);
      light = adjustLightness(light, weight * range.channel.lightness / 100);
      break;
    }
    hue = wrapHue(hue + masterHue) / 30;
    sat = adjustSaturation(sat, masterSat);
    light = adjustLightness(light, masterLight);
    const amplitude = sat * Math.min(light, 1 - light);
    pixels[i] = hslChannel(hue, light, amplitude);
    pixels[i + 1] = hslChannel(hue + 8, light, amplitude);
    pixels[i + 2] = hslChannel(hue + 4, light, amplitude);
  };
}

function validHueChannel(channel: HueSaturationAdjustmentChannel): boolean {
  return integerIn(channel.hue, -180, 180) && integerIn(channel.saturation, -100, 100) && integerIn(channel.lightness, -100, 100);
}

function hasHueChange(channel: HueSaturationAdjustmentChannel): boolean {
  return channel.hue !== 0 || channel.saturation !== 0 || channel.lightness !== 0;
}

function integerIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function wrapHue(angle: number): number {
  return ((angle % 360) + 360) % 360;
}

function adjustSaturation(saturation: number, amount: number): number {
  if (amount <= 0) return saturation * (1 + amount);
  return saturation === 0 ? 0 : Math.min(1, saturation / (1 - amount));
}

function adjustLightness(light: number, amount: number): number {
  return light + amount * (amount < 0 ? light : 1 - light);
}

function hslChannel(hue: number, light: number, amplitude: number): number {
  const k = hue % 12;
  return Math.round(255 * (light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
}
