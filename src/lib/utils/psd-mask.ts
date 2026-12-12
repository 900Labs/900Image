import type { LayerMaskData, PixelData } from 'ag-psd';
import type { Layer } from '../types';
import { LIMITS, validateCanvasSize } from './limits';

const ZIP_FEED_BYTES = 16 * 1024;

// Validate the selected 8-bit PackBits payload without expanding any pixels.
export function validPsdMaskRle(data: Uint8Array, width: number, height: number, large: boolean): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width > LIMITS.maxCanvasDimension || height > LIMITS.maxCanvasDimension ||
      width * height > LIMITS.maxCanvasPixels || data.length > LIMITS.maxPsdFileBytes) return false;

  const countBytes = large ? 4 : 2;
  const tableEnd = height * countBytes;
  if (tableEnd > data.length) return false;
  let offset = tableEnd;
  for (let entry = 0; entry < tableEnd; entry += countBytes) {
    let length = data[entry] * 256 + data[entry + 1];
    if (large) length = length * 65_536 + data[entry + 2] * 256 + data[entry + 3];
    const end = offset + length;
    if (end > data.length) return false;
    let decoded = 0;
    while (offset < end) {
      const code = data[offset++];
      if (code === 128) continue;
      const literal = code < 128;
      decoded += literal ? code + 1 : 257 - code;
      offset += literal ? code + 1 : 1;
      if (offset > end || decoded > width) return false;
    }
    if (decoded !== width) return false;
  }
  return offset === data.length;
}

export async function decodeZipMask(data: Uint8Array, width: number, height: number, prediction: boolean): Promise<PixelData> {
  validateCanvasSize(width, height, 'PSD mask');
  if (!data.byteLength || data.byteLength > LIMITS.maxPsdFileBytes || typeof DecompressionStream !== 'function') {
    throw new Error('Unable to decode the PSD mask ZIP channel.');
  }

  let offset = 0;
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + ZIP_FEED_BYTES, data.byteLength);
      controller.enqueue(data.slice(offset, end));
      offset = end;
    },
  });
  const count = width * height;
  const pixels = new Uint8ClampedArray(count * 4);
  const reader = input.pipeThrough(new DecompressionStream('deflate')).getReader();
  let written = 0;
  let x = 0;
  let previous = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > count - written) throw new Error('PSD mask ZIP channel size does not match its bounds.');
      for (const byte of value) {
        const sample = prediction && x > 0 ? (previous + byte) & 0xff : byte;
        const at = written++ * 4;
        pixels[at] = pixels[at + 1] = pixels[at + 2] = sample;
        pixels[at + 3] = 255;
        previous = sample;
        if (++x === width) x = 0;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (written !== count) throw new Error('PSD mask ZIP channel size does not match its bounds.');
  return { data: pixels, width, height };
}

interface PsdMaskProjection {
  x: number;
  y: number;
  pixels: PixelData;
  maxValue: number;
  defaultAlpha: number;
}

function maxSample(pixels: PixelData): number {
  return pixels.data instanceof Float32Array ? 1 : pixels.data instanceof Uint16Array ? 65535 : 255;
}

export function projectPsdMask(
  layer: Pick<Layer, 'x' | 'y'>, ownerX: number, ownerY: number, mask: LayerMaskData, pixels: PixelData,
): PsdMaskProjection {
  const x = (mask.left ?? 0) + (mask.positionRelativeToLayer ? ownerX : 0) - layer.x;
  const y = (mask.top ?? 0) + (mask.positionRelativeToLayer ? ownerY : 0) - layer.y;
  return { x, y, pixels, maxValue: maxSample(pixels), defaultAlpha: (mask.defaultColor ?? 0) / 255 };
}

export function hasSoftPsdMask(mask: LayerMaskData, pixels: PixelData): boolean {
  const outside = mask.defaultColor ?? 0;
  if (outside > 0 && outside < 255) return true;
  const maxValue = maxSample(pixels);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const value = pixels.data[i];
    if (value > 0 && value < maxValue) return true;
  }
  return false;
}

export function applyPsdMaskIntersection(layer: Layer, masks: PsdMaskProjection[]): void {
  const mask = document.createElement('canvas');
  mask.width = layer.width;
  mask.height = layer.height;
  const ctx = mask.getContext('2d')!;
  // Quantize only once and allocate a strip instead of one canvas per ancestor.
  const stripHeight = Math.max(1, Math.floor(128 * 1024 / layer.width));
  const coverage = new Float64Array(layer.width * Math.min(stripHeight, layer.height));
  for (let row = 0; row < layer.height; row += stripHeight) {
    const strip = ctx.createImageData(layer.width, Math.min(stripHeight, layer.height - row));
    coverage.fill(255);
    for (const { x, y, pixels, maxValue, defaultAlpha } of masks) {
      const left = Math.max(0, x);
      const right = Math.min(strip.width, x + pixels.width);
      for (let dy = 0; dy < strip.height; dy++) {
        const target = dy * strip.width;
        const sy = row + dy - y;
        if (sy < 0 || sy >= pixels.height || right <= left) {
          applyDefaultCoverage(coverage, target, target + strip.width, defaultAlpha);
          continue;
        }
        applyDefaultCoverage(coverage, target, target + left, defaultAlpha);
        applyDefaultCoverage(coverage, target + right, target + strip.width, defaultAlpha);
        let source = (sy * pixels.width + left - x) * 4;
        for (let i = target + left; i < target + right; i++, source += 4) {
          coverage[i] *= Math.max(0, Math.min(1, pixels.data[source] / maxValue));
        }
      }
    }
    for (let i = 0; i < strip.width * strip.height; i++) strip.data[i * 4 + 3] = coverage[i];
    ctx.putImageData(strip, 0, row);
  }
  layer.mask = mask;
  layer.maskCtx = ctx;
  layer.maskEnabled = true;
}

function applyDefaultCoverage(coverage: Float64Array, from: number, to: number, alpha: number): void {
  // White defaults leave every out-of-bounds pixel unchanged. Black defaults can clear the span at once.
  if (alpha === 1) return;
  if (alpha === 0) coverage.fill(0, from, to);
  else for (let i = from; i < to; i++) coverage[i] *= alpha;
}

// For source-over siblings, the group mask should attenuate their composite
// just once. The existing editable masks already contain group * child mask.
// Lower their coverage where separately masked upper paint would expose too
// much of the lower layer. Original paint and fully black/white masks stay put.
export function balanceGroupMask(layers: Layer[], group: PsdMaskProjection): void {
  const { pixels, x, y } = group;
  const { width, height } = pixels;
  if (layers.length < 2 || group.maxValue !== 255) return;
  // Two RGBA readbacks plus one float strip, below the scratch cost of
  // applyPsdMaskIntersection. Black and white defaults need no outside pass.
  const rows = Math.max(1, Math.floor(65_536 / width));
  const transmission = new Float32Array(width * Math.min(height, rows));
  for (let row = 0; row < height; row += rows) {
    transmission.fill(1);
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const left = Math.max(x, layer.x);
      const top = Math.max(y + row, layer.y);
      const w = Math.min(x + width, layer.x + layer.width) - left;
      const h = Math.min(y + Math.min(row + rows, height), layer.y + layer.height) - top;
      if (w <= 0 || h <= 0 || !layer.maskCtx) continue;
      const mask = layer.maskCtx.getImageData(left - layer.x, top - layer.y, w, h);
      const paint = layer.ctx.getImageData(left - layer.x, top - layer.y, w, h).data;
      let changed = false;
      for (let dy = 0; dy < h; dy++) {
        let index = (top - y - row + dy) * width + left - x;
        for (let dx = 0; dx < w; dx++, index++) {
          const value = pixels.data[(row * width + index) * 4];
          if (value === 0 || value === 255) continue;
          const offset = (dy * w + dx) * 4 + 3;
          const coverage = mask.data[offset];
          const alpha = paint[offset] * layer.opacity / 255;
          if (!coverage || !alpha) continue;
          const through = transmission[index];
          // With g = group coverage and t = original transmission from above,
          // the masked stack transmits 1 - g + g*t. Preserve the desired
          // contribution (coverage * t) through that partially opaque stack.
          if (through < 1) {
            mask.data[offset] = coverage * through / (1 - (value / 255) * (1 - through));
            changed = true;
          }
          transmission[index] = through * (1 - alpha * coverage / value);
        }
      }
      if (changed) layer.maskCtx.putImageData(mask, left - layer.x, top - layer.y);
    }
  }
}
