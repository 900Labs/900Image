import type {
  CurvesAdjustment, CurvesAdjustmentChannel, HueSaturationAdjustment, HueSaturationAdjustmentChannel, Layer,
} from 'ag-psd';
import { clamp } from './math';
import { createPsdAdjustmentPlan, type PsdAdjustmentPlan, type PsdAdjustmentTransfer } from './psd-brightness';
import { planPsdExposure } from './psd-exposure';

const HUE_CHANNELS = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const;
const INVERT = Uint8Array.from({ length: 256 }, (_, value) => 255 - value);

// Paint one direct, normal RGB clip. The importer admits the document bit
// depth and controlling masks, and applies the base coverage to this paint.
export function planPsdColorAdjustment(source: Layer): PsdAdjustmentPlan | undefined {
  if (!source.clipping || (source.blendMode ?? 'normal') !== 'normal') return;
  const adjustment = source.adjustment;
  let transfer: PsdAdjustmentTransfer | undefined;
  let passes = 1;
  switch (adjustment?.type) {
    case 'curves': transfer = planCurves(adjustment); break;
    case 'invert': transfer = applyLookup(INVERT); break;
    case 'exposure': transfer = planPsdExposure(adjustment); break;
    case 'hue/saturation':
      transfer = planHueSaturation(adjustment);
      // Include one pass for each possible hue range comparison.
      passes += HUE_CHANNELS.filter(key => adjustment[key] && hasHueChange(adjustment[key])).length;
      break;
  }
  return transfer && createPsdAdjustmentPlan(transfer, passes);
}

function applyLookup(table: Uint8Array): PsdAdjustmentTransfer {
  return (pixels, i) => {
    pixels[i] = table[pixels[i]];
    pixels[i + 1] = table[pixels[i + 1]];
    pixels[i + 2] = table[pixels[i + 2]];
  };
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
  hue: number;
  saturationDelta: number;
  lightness: number;
}

function planHueSaturation(adjustment: HueSaturationAdjustment): PsdAdjustmentTransfer | undefined {
  const master = adjustment.master;
  // The first word of the ag-psd master record contains the Colorize flag.
  if (master?.a === 0x0100) return planColorize(master);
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
    if (length === 0 || length >= 360) return;
    const { hue, saturation, lightness } = channel;
    const saturationDelta = saturationGain(saturation) - 1;
    const existing = ranges.find(range => range.start === start && range.fadeIn === fadeIn &&
      range.solidEnd === solidEnd && range.length === length);
    if (existing) {
      // Coincident ranges act as one band. Keep the first nonzero edit for
      // each slider in PSD channel order.
      existing.hue ||= hue;
      existing.saturationDelta ||= saturationDelta;
      existing.lightness ||= lightness;
    } else {
      ranges.push({ start, fadeIn, solidEnd, length, hue, saturationDelta, lightness });
    }
  }
  if (ranges.length === 0 && (!master || !hasHueChange(master))) return;

  const masterHue = master?.hue ?? 0;
  const masterSaturationGain = saturationGain(master?.saturation ?? 0);
  const masterLightness = master?.lightness ?? 0;
  const lightnessStep = Math.floor(Math.abs(masterLightness) * 255 / 100);
  const lightnessGain = (255 - lightnessStep) / 255;
  const lightnessOffset = masterLightness > 0 ? lightnessStep : 0;
  return (pixels, i) => {
    let r = pixels[i];
    let g = pixels[i + 1];
    let b = pixels[i + 2];
    let hueShift = masterHue;
    let targetLightness = 0;
    let desaturation = 0;
    let saturationBoost = 0;
    let inputHue = 0;
    let hueCorrectionWeight = 0;
    if (ranges.length) {
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = max - min;
      if (chroma > 0) {
        inputHue = rgbHue(r, g, b, max, chroma);
        for (const range of ranges) {
          const offset = wrapHue(inputHue - range.start);
          if (offset >= range.length) continue;
          const weight = offset < range.fadeIn ? offset / range.fadeIn
            : offset <= range.solidEnd ? 1 : (range.length - offset) / (range.length - range.solidEnd);
          hueShift += weight * range.hue;
          targetLightness += weight * range.lightness;
          // A feather interpolates the chroma gain from neutral to the full
          // adjustment. Interpolating the slider would weaken large boosts.
          const change = weight * range.saturationDelta;
          if (change < 0) desaturation = Math.min(desaturation, change);
          else saturationBoost = Math.max(saturationBoost, change);
        }

        if (targetLightness !== 0) {
          // Shift the midpoint while reducing chroma toward either lightness
          // extreme. Clipping individual RGB channels would also bend the hue.
          const amount = clamp(targetLightness, -100, 100) / 100;
          const light = (max + min) / 2;
          const amplitude = chroma / 2;
          const lightnessShift = amplitude * amount;
          const shiftedLight = light + lightnessShift;
          // A boost can amplify hue errors from rounding the lightness shift.
          // Fade the correction for a weak boost or a sub-byte shift.
          hueCorrectionWeight = Math.min(1, saturationBoost, Math.abs(lightnessShift));
          const gain = Math.min(shiftedLight, 255 - shiftedLight, amplitude * (1 - Math.abs(amount))) / amplitude;
          r = shiftedLight + (r - light) * gain;
          g = shiftedLight + (g - light) * gain;
          b = shiftedLight + (b - light) * gain;
        }
      }
    }

    // Apply lightness in the original byte domain before measuring hue and
    // chroma. Fractional components can become distinct hues at high saturation.
    r = Math.round(r * lightnessGain + lightnessOffset);
    g = Math.round(g * lightnessGain + lightnessOffset);
    b = Math.round(b * lightnessGain + lightnessOffset);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const light = (max + min) / 2;
    if (chroma === 0) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = max;
      return;
    }

    // Both signs contribute to the same chroma. A full desaturation can
    // therefore still overlap a boost when a band also sets hue or lightness.
    const targetedSaturationGain = 1 + saturationBoost + desaturation;
    const amplitude = Math.min(light, 255 - light, chroma * targetedSaturationGain * masterSaturationGain / 2);
    const roundedHue = rgbHue(r, g, b, max, chroma);
    const correction = hueCorrectionWeight > 0
      ? (wrapHue(inputHue - roundedHue + 180) - 180) * hueCorrectionWeight : 0;
    const hue = wrapHue(roundedHue + correction + hueShift) / 30;
    pixels[i] = hslChannel(hue, light, amplitude);
    pixels[i + 1] = hslChannel(hue + 8, light, amplitude);
    pixels[i + 2] = hslChannel(hue + 4, light, amplitude);
  };
}

function planColorize(master: HueSaturationAdjustmentChannel): PsdAdjustmentTransfer | undefined {
  // ag-psd exposes the Colorize-only hue, saturation and lightness as b/c/d.
  if (!integerIn(master.b, -360, 360) || !integerIn(master.c, 0, 100) || !integerIn(master.d, -100, 100)) return;
  const hue = Math.round(wrapHue(master.b) * 255 / 360) * 12 / 255;
  const saturation = Math.floor(master.c * 255 / 100) / 255;
  const step = Math.floor(Math.abs(master.d) * 255 / 100);
  const gain = (255 - step) / 255;
  const offset = master.d > 0 ? step : 0;
  const colors = new Uint8Array(256 * 3);
  for (let input = 0; input < 256; input++) {
    const light = Math.round(input * gain + offset);
    const amplitude = saturation * Math.min(light, 255 - light);
    const i = input * 3;
    colors[i] = hslChannel(hue, light, amplitude);
    colors[i + 1] = hslChannel(hue + 8, light, amplitude);
    colors[i + 2] = hslChannel(hue + 4, light, amplitude);
  }
  return (pixels, i) => {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const tone = Math.floor((Math.max(r, g, b) + Math.min(r, g, b)) / 2) * 3;
    pixels[i] = colors[tone];
    pixels[i + 1] = colors[tone + 1];
    pixels[i + 2] = colors[tone + 2];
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

function rgbHue(r: number, g: number, b: number, max: number, chroma: number): number {
  if (max === r) return 60 * (g - b) / chroma;
  if (max === g) return 120 + 60 * (b - r) / chroma;
  return 240 + 60 * (r - g) / chroma;
}

function saturationGain(percent: number): number {
  const amount = percent / 100;
  // A finite byte-domain gain preserves tiny differences at +100 saturation.
  return amount <= 0 ? 1 + amount : 1 / Math.max(1 / 128, 1 - amount);
}

function hslChannel(hue: number, light: number, amplitude: number): number {
  const k = hue % 12;
  return Math.round(light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
}
