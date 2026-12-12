import type { LayerMaskData, PixelData } from 'ag-psd';
import type { Layer } from '../types';
import { LIMITS, validateCanvasSize } from './limits';

const ZIP_FEED_BYTES = 16 * 1024;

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
  layer: Layer, ownerX: number, ownerY: number, mask: LayerMaskData, pixels: PixelData,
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
