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

export interface PsdMaskProjection {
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
// much of the lower layer. Original paint stays put.
export function balanceGroupMask(layers: Layer[], group: PsdMaskProjection, groupOpacity = 1): void {
  const { pixels, x, y } = group;
  const { width, height } = pixels;
  if (layers.length < 2 || group.maxValue !== 255 || groupOpacity <= 0 ||
      (groupOpacity < 1 && group.defaultAlpha !== 0)) return;
  // Two RGBA readbacks plus one float strip, below the scratch cost of
  // applyPsdMaskIntersection. Black and white defaults need no outside pass.
  const rows = Math.max(1, Math.floor(65_536 / width));
  const transmission = new Float32Array(width * Math.min(height, rows));
  for (let row = 0; row < height; row += rows) {
    transmission.fill(1);
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const childOpacity = layer.opacity / groupOpacity;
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
          if (value === 0 || (value === 255 && groupOpacity === 1)) continue;
          const offset = (dy * w + dx) * 4 + 3;
          const coverage = mask.data[offset];
          const alpha = paint[offset] * childOpacity / 255;
          if (!coverage || !alpha) continue;
          const through = transmission[index];
          // Use the original child opacity to track transmission. The flattened
          // stack transmits 1 - g + g*t, with g = mask coverage * group opacity.
          if (through < 1) {
            const groupAlpha = value * groupOpacity / 255;
            mask.data[offset] = coverage * through / (1 - groupAlpha * (1 - through));
            changed = true;
          }
          transmission[index] = through * (1 - alpha * coverage / value);
        }
      }
      if (changed) layer.maskCtx.putImageData(mask, left - layer.x, top - layer.y);
    }
  }
}

interface NestedMaskSpan {
  layer: Layer;
  mask: CanvasRenderingContext2D;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Apply a group after its inner groups, starting with the leaves' own masks.
// The importer supplies complete normal source-over subtrees without clips.
export function applyNestedGroupMask(layers: Layer[], group: PsdMaskProjection): void {
  if (group.maxValue !== 255 || (group.defaultAlpha !== 0 && group.defaultAlpha !== 1) ||
      layers.some(layer => !layer.maskEnabled || !layer.maskCtx || layer.clipped || layer.isAdjustment || layer.blendMode !== 'normal')) return;

  const { pixels, x, y } = group;
  const spans: NestedMaskSpan[] = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    const mask = layer.maskCtx!;
    const left = Math.max(x, layer.x);
    const top = Math.max(y, layer.y);
    const right = Math.min(x + pixels.width, layer.x + layer.width);
    const bottom = Math.min(y + pixels.height, layer.y + layer.height);
    if (right <= left || bottom <= top) {
      if (group.defaultAlpha === 0) mask.clearRect(0, 0, layer.width, layer.height);
      continue;
    }
    if (group.defaultAlpha === 0) clearMaskOutside(layer, mask, left, top, right, bottom);
    spans.push({ layer, mask, left, top, right, bottom });
  }
  if (!spans.length) return;

  // The y bands and merged x ranges restrict both readback and initialization
  // to occupied space, even with distant siblings under a very large mask.
  const edges = [...new Set(spans.flatMap(span => [span.top, span.bottom]))].sort((a, b) => a - b);
  const transmission = new Float32Array(Math.min(65_536, pixels.width * pixels.height));
  for (let band = 1; band < edges.length; band++) {
    const top = edges[band - 1];
    const bottom = edges[band];
    const active = spans.filter(span => span.top <= top && span.bottom >= bottom);
    const ranges: { left: number; right: number }[] = [];
    for (const span of [...active].sort((a, b) => a.left - b.left)) {
      const last = ranges.at(-1);
      if (last && span.left <= last.right) last.right = Math.max(last.right, span.right);
      else ranges.push({ left: span.left, right: span.right });
    }
    for (const { left, right } of ranges) {
      const width = right - left;
      const strip = Math.max(1, Math.floor(transmission.length / width));
      for (let row = top; row < bottom; row += strip) {
        const height = Math.min(strip, bottom - row);
        transmission.fill(1, 0, width * height);
        for (const span of active) {
          const start = Math.max(left, span.left);
          const end = Math.min(right, span.right);
          if (end > start) applyNestedGroupStrip(span, group, transmission, left, width, row, height, start, end);
        }
      }
    }
  }
}

function clearMaskOutside(layer: Layer, mask: CanvasRenderingContext2D, left: number, top: number, right: number, bottom: number): void {
  const x = left - layer.x;
  const y = top - layer.y;
  const width = right - left;
  const height = bottom - top;
  if (y > 0) mask.clearRect(0, 0, layer.width, y);
  if (y + height < layer.height) mask.clearRect(0, y + height, layer.width, layer.height - y - height);
  if (x > 0) mask.clearRect(0, y, x, height);
  if (x + width < layer.width) mask.clearRect(x + width, y, layer.width - x - width, height);
}

function applyNestedGroupStrip(
  { layer, mask }: NestedMaskSpan, group: PsdMaskProjection, transmission: Float32Array,
  stripLeft: number, stripWidth: number, y: number, height: number, left: number, right: number,
): void {
  const width = right - left;
  const localX = left - layer.x;
  const localY = y - layer.y;
  const coverage = mask.getImageData(localX, localY, width, height);
  const paint = layer.visible && layer.opacity > 0 ? layer.ctx.getImageData(localX, localY, width, height).data : undefined;
  let changed = false;
  for (let row = 0; row < height; row++) {
    let throughIndex = row * stripWidth + left - stripLeft;
    let groupIndex = ((y + row - group.y) * group.pixels.width + left - group.x) * 4;
    let offset = row * width * 4 + 3;
    for (let col = 0; col < width; col++, throughIndex++, groupIndex += 4, offset += 4) {
      const groupAlpha = group.pixels.data[groupIndex] / 255;
      const original = coverage.data[offset];
      if (groupAlpha === 1 || original === 0) continue;
      let adjusted = original * groupAlpha;
      if (groupAlpha > 0 && paint && paint[offset] > 0) {
        const through = transmission[throughIndex];
        adjusted *= through / (1 - groupAlpha + groupAlpha * through);
        transmission[throughIndex] = through * (1 - paint[offset] * layer.opacity * original / (255 * 255));
      }
      coverage.data[offset] = adjusted;
      changed ||= coverage.data[offset] !== original;
    }
  }
  if (changed) mask.putImageData(coverage, localX, localY);
}
