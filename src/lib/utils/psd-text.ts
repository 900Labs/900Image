import type { PixelData } from 'ag-psd';

type Rgb = readonly [number, number, number];

// Test Photoshop's documented default first, then a fixed one-decimal grid.
const TEXT_GAMMAS = [1.45, ...Array.from({ length: 26 }, (_, index) => (index + 5) / 10)];

// The caller must independently verify a flat opaque backing and an unobstructed
// text layer. Use the genuine merged image to identify the blend curve, never
// as layer pixels. Approximate it with source-over while keeping the glyph RGB.
export function correctPsdTextAlpha(source: PixelData, merged: PixelData, x: number, y: number, backdrop: Rgb): boolean {
  if (!isRgba8(source) || !isRgba8(merged) || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 ||
      x + source.width > merged.width || y + source.height > merged.height ||
      !backdrop.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) return false;

  const backdropRgb = (backdrop[0] << 16) | (backdrop[1] << 8) | backdrop[2];
  const observations = new Int32Array(256).fill(-1);
  let paintRgb = -1;
  let partialLevels = 0;
  for (let row = 0; row < source.height; row++) {
    let at = row * source.width * 4;
    let target = ((y + row) * merged.width + x) * 4;
    for (let col = 0; col < source.width; col++, at += 4, target += 4) {
      if (merged.data[target + 3] !== 255) return false;
      const alpha = source.data[at + 3];
      const observed = packedRgb(merged.data, target);
      if (alpha === 0) {
        if (observed !== backdropRgb) return false;
      } else {
        const paint = packedRgb(source.data, at);
        if (paintRgb === -1) paintRgb = paint;
        if (paint !== paintRgb || (alpha === 255 && observed !== paintRgb)) return false;
      }
      if (observations[alpha] === -1) {
        observations[alpha] = observed;
        if (alpha > 0 && alpha < 255) partialLevels++;
      } else if (observations[alpha] !== observed) return false;
    }
  }
  if (observations[0] === -1 || observations[255] === -1 || partialLevels < 3 || paintRgb === backdropRgb) return false;

  const paint = unpackedRgb(paintRgb);
  const delta = paint.map((value, i) => value - backdrop[i]);
  const contrast = delta.reduce((sum, value) => sum + value * value, 0);
  const partials = [];
  let mismatch = false;
  for (let level = 1; level < 255; level++) {
    if (observations[level] === -1) continue;
    const alpha = level / 255;
    const observed = unpackedRgb(observations[level]);
    mismatch ||= observed.some((value, i) => Math.abs(value - Math.round(backdrop[i] + alpha * delta[i])) > 2);
    partials.push({ level, alpha, observed });
  }
  if (!mismatch) return false;

  const linearPaint = paint.map(srgbToLinear);
  const linearBackdrop = backdrop.map(srgbToLinear);
  const remap = new Uint8Array(256);
  for (const gamma of TEXT_GAMMAS) {
    const gammaPaint = linearPaint.map(value => value ** (1 / gamma));
    const gammaBackdrop = linearBackdrop.map(value => value ** (1 / gamma));
    const matches = partials.every(({ level, alpha, observed }) => {
      let projected = 0;
      for (let channel = 0; channel < 3; channel++) {
        const mixed = alpha * gammaPaint[channel] + (1 - alpha) * gammaBackdrop[channel];
        const fitted = linearToSrgb(mixed ** gamma);
        if (fitted !== observed[channel]) return false;
        projected += (fitted - backdrop[channel]) * delta[channel];
      }
      // Orthogonal projection onto the RGB line between the backing and glyph.
      remap[level] = Math.round(Math.max(0, Math.min(1, projected / contrast)) * 255);
      return true;
    });
    if (!matches) continue;
    let changed = false;
    for (let at = 3; at < source.data.length; at += 4) {
      const alpha = source.data[at];
      if (alpha === 0 || alpha === 255 || remap[alpha] === alpha) continue;
      source.data[at] = remap[alpha];
      changed = true;
    }
    return changed;
  }
  return false;
}

function isRgba8(pixels: PixelData): boolean {
  return (pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray) &&
    Number.isInteger(pixels.width) && pixels.width > 0 && Number.isInteger(pixels.height) && pixels.height > 0 &&
    pixels.data.length === pixels.width * pixels.height * 4;
}

function packedRgb(data: PixelData['data'], offset: number): number {
  return (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2];
}

function unpackedRgb(rgb: number): Rgb {
  return [rgb >>> 16, (rgb >>> 8) & 255, rgb & 255];
}

function srgbToLinear(byte: number): number {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value: number): number {
  const encoded = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}
