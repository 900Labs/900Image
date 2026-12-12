import type { ExposureAdjustment } from 'ag-psd';
import { clamp } from './math';
import type { PsdAdjustmentTransfer } from './psd-brightness';

const RGB_EXPONENT = 2.2;
// PSD stores these settings as Float32. Keep the decoded lower endpoint.
const MIN_GAMMA = Math.fround(0.01);

function inRange(value: number | undefined, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

export function planPsdExposure({ exposure, offset, gamma }: ExposureAdjustment): PsdAdjustmentTransfer | undefined {
  if (!inRange(exposure, -20, 20) || !inRange(offset, -0.5, 0.5) || !inRange(gamma, MIN_GAMMA, 9.99)) return;
  if (exposure === 0 && offset === 0 && gamma === 1) return;

  const gain = 2 ** exposure;
  const gammaCorrection = 1 / gamma;
  const table = Uint8Array.from({ length: 256 }, (_, value) => {
    const linear = clamp((value / 255) ** RGB_EXPONENT * gain + offset, 0, 1);
    const corrected = linear ** gammaCorrection;
    return Math.round(255 * corrected ** (1 / RGB_EXPONENT));
  });
  if (table.every((value, input) => value === input)) return;

  return (pixels, i) => {
    pixels[i] = table[pixels[i]];
    pixels[i + 1] = table[pixels[i + 1]];
    pixels[i + 2] = table[pixels[i + 2]];
  };
}
