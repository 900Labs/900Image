import type { Layer as PsdLayer } from 'ag-psd';
import type { Layer } from '../types';
import { clamp } from './math';

const MODERN_BRIGHTNESS_LIMIT = 150;
const MODERN_MIN_CONTRAST = -50;
const LEGACY_SLIDER_LIMIT = 100;
const STRIP_PIXELS = 65_536;

export interface PsdAdjustmentPlan {
  passes: number;
  transfer: PsdAdjustmentTransfer;
  draw(ctx: CanvasRenderingContext2D, base: Layer): void;
}

export type PsdAdjustmentTransfer = (pixels: Uint8ClampedArray, index: number) => void;

// Approximate the RGB transfer function separately from PSD compositing. The
// importer validates the source mask, effects, bit depth and clipping stack.
export function planPsdBrightness(source: PsdLayer): PsdAdjustmentPlan | undefined {
  const adjustment = source.adjustment;
  if (adjustment?.type !== 'brightness/contrast' || !source.clipping ||
      (source.blendMode ?? 'normal') !== 'normal' || adjustment.auto || adjustment.labColorOnly) return;

  const { brightness = 0, contrast = 0, meanValue = 127, useLegacy = false } = adjustment;
  const brightnessLimit = useLegacy ? LEGACY_SLIDER_LIMIT : MODERN_BRIGHTNESS_LIMIT;
  const minContrast = useLegacy ? -LEGACY_SLIDER_LIMIT : MODERN_MIN_CONTRAST;
  if (!inIntegerRange(brightness, -brightnessLimit, brightnessLimit) ||
      !inIntegerRange(contrast, minContrast, 100) || !inIntegerRange(meanValue, 0, 255)) return;

  const transfer = new Uint8Array(256);
  const contrastBytes = Math.round(Math.abs(contrast) * 255 / LEGACY_SLIDER_LIMIT);
  const legacyGain = contrast < 0 ? (255 - contrastBytes) / 255 : 255 / Math.max(1, 255 - contrastBytes);
  // Split a pivot-centered contrast curve around the brightness correction.
  // The powers approximate the measured slider response and keep both endpoints fixed.
  const contrastPower = 2 ** (contrast / (contrast < 0 ? 100 : 400));
  const brightnessPower = 1 + Math.abs(brightness) / (brightness < 0 ? 100 : 64);
  for (let input = 0; input < transfer.length; input++) {
    if (useLegacy) {
      transfer[input] = Math.round(clamp(meanValue + (input + brightness - meanValue) * legacyGain, 0, 255));
    } else {
      const tone = contrastCurve(input / 255, contrastPower);
      const corrected = brightness < 0 ? tone ** brightnessPower : 1 - (1 - tone) ** brightnessPower;
      transfer[input] = Math.round(255 * contrastCurve(corrected, contrastPower));
    }
  }
  if (transfer.every((output, input) => output === input)) return;

  return createPsdAdjustmentPlan((data, i) => {
    data[i] = transfer[data[i]];
    data[i + 1] = transfer[data[i + 1]];
    data[i + 2] = transfer[data[i + 2]];
  });
}

export function createPsdAdjustmentPlan(transfer: PsdAdjustmentTransfer, passes = 1): PsdAdjustmentPlan {
  return {
    passes,
    transfer,
    draw(ctx, base) {
      const { width, height } = base;
      const stripHeight = Math.max(1, Math.floor(STRIP_PIXELS / width));
      for (let y = 0; y < height; y += stripHeight) {
        const pixels = base.ctx.getImageData(0, y, width, Math.min(stripHeight, height - y));
        const { data } = pixels;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 0) continue;
          transfer(data, i);
          // The normal clipping stack applies the base coverage to this layer.
          // Leaving the paint opaque avoids attenuating antialiased edges twice.
          data[i + 3] = 255;
        }
        ctx.putImageData(pixels, 0, y);
      }
    },
  };
}

function inIntegerRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function contrastCurve(tone: number, power: number): number {
  const light = tone ** power;
  return light / (light + (1 - tone) ** power);
}
