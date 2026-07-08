import type { AdjustmentValues } from '../types';

export type FilterFn = (data: Uint8ClampedArray, width: number, height: number) => void;

export function applyBrightness(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const delta = (value / 100) * 255;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clamp(data[i] + delta);
    data[i + 1] = clamp(data[i + 1] + delta);
    data[i + 2] = clamp(data[i + 2] + delta);
  }
}

export function applyContrast(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const factor = (259 * (value + 255)) / (255 * (259 - value));
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clamp(factor * (data[i] - 128) + 128);
    data[i + 1] = clamp(factor * (data[i + 1] - 128) + 128);
    data[i + 2] = clamp(factor * (data[i + 2] - 128) + 128);
  }
}

export function applySaturation(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const sat = 1 + value / 100;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    data[i] = clamp(gray + (data[i] - gray) * sat);
    data[i + 1] = clamp(gray + (data[i + 1] - gray) * sat);
    data[i + 2] = clamp(gray + (data[i + 2] - gray) * sat);
  }
}

export function applyHue(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const angle = (value / 360) * Math.PI * 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const matrix = [
    0.213 + cos * 0.787 - sin * 0.213,
    0.715 - cos * 0.715 - sin * 0.715,
    0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143,
    0.715 + cos * 0.285 + sin * 0.140,
    0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787,
    0.715 - cos * 0.715 + sin * 0.715,
    0.072 + cos * 0.928 + sin * 0.072,
  ];
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    data[i] = clamp(r * matrix[0] + g * matrix[1] + b * matrix[2]);
    data[i + 1] = clamp(r * matrix[3] + g * matrix[4] + b * matrix[5]);
    data[i + 2] = clamp(r * matrix[6] + g * matrix[7] + b * matrix[8]);
  }
}

export function applyTemperature(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const delta = (value / 100) * 40;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clamp(data[i] + delta);
    data[i + 2] = clamp(data[i + 2] - delta);
  }
}

export function applyVibrance(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const vib = value / 100;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b);
    const avg = (r + g + b) / 3;
    const amt = ((Math.abs(max - avg) * 2 / 255) * vib) / 100;
    data[i] = clamp(r + (max - r) * amt);
    data[i + 1] = clamp(g + (max - g) * amt);
    data[i + 2] = clamp(b + (max - b) * amt);
  }
}

export function applyExposure(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const factor = Math.pow(2, value / 100);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clamp(data[i] * factor);
    data[i + 1] = clamp(data[i + 1] * factor);
    data[i + 2] = clamp(data[i + 2] * factor);
  }
}

export function applyHighlights(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const factor = 1 + value / 200;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum > 128) {
      const strength = ((lum - 128) / 128) * factor;
      data[i] = clamp(data[i] + (data[i] - 128) * strength);
      data[i + 1] = clamp(data[i + 1] + (data[i + 1] - 128) * strength);
      data[i + 2] = clamp(data[i + 2] + (data[i + 2] - 128) * strength);
    }
  }
}

export function applyShadows(data: Uint8ClampedArray, _w: number, _h: number, value: number): void {
  const factor = 1 + value / 200;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum < 128) {
      const strength = ((128 - lum) / 128) * factor;
      data[i] = clamp(data[i] + (128 - data[i]) * strength);
      data[i + 1] = clamp(data[i + 1] + (128 - data[i + 1]) * strength);
      data[i + 2] = clamp(data[i + 2] + (128 - data[i + 2]) * strength);
    }
  }
}

export function applyAdjustments(
  imageData: ImageData,
  adjustments: AdjustmentValues,
): ImageData {
  const data = new Uint8ClampedArray(imageData.data);
  if (adjustments.brightness !== 0) applyBrightness(data, imageData.width, imageData.height, adjustments.brightness);
  if (adjustments.contrast !== 0) applyContrast(data, imageData.width, imageData.height, adjustments.contrast);
  if (adjustments.saturation !== 0) applySaturation(data, imageData.width, imageData.height, adjustments.saturation);
  if (adjustments.hue !== 0) applyHue(data, imageData.width, imageData.height, adjustments.hue);
  if (adjustments.temperature !== 0) applyTemperature(data, imageData.width, imageData.height, adjustments.temperature);
  if (adjustments.vibrance !== 0) applyVibrance(data, imageData.width, imageData.height, adjustments.vibrance);
  if (adjustments.exposure !== 0) applyExposure(data, imageData.width, imageData.height, adjustments.exposure);
  if (adjustments.highlights !== 0) applyHighlights(data, imageData.width, imageData.height, adjustments.highlights);
  if (adjustments.shadows !== 0) applyShadows(data, imageData.width, imageData.height, adjustments.shadows);
  return new ImageData(data, imageData.width, imageData.height);
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
