import type { Layer, ToolType, AdjustmentValues, AdjustmentVersion, Rect, ShapeMode, Point } from '../types';
import { createLayer, duplicateLayer, releaseLayerCanvases, updateThumbnail, addMask, normalizeLayerName, removeMask, toggleMask } from '../canvas/layer';
import { renderComposite, flattenToCanvas } from '../canvas/renderer';
import { Viewport } from '../canvas/viewport';
import { applyAdjustments } from '../filters/adjustments';
import { runFilterInWorker, shouldUseFilterWorker, type WorkerFilterId } from '../filters/filter-worker';
import { FILTER_PRESETS } from '../filters/presets';
import { floodFill, hexToRgba } from '../canvas/floodfill';
import { magicWandSelect } from '../canvas/magic-wand';
import { getGradientAxis, getGradientBounds } from '../canvas/gradient';
import { loadImageFromFile } from '../utils/image';
import { importPsdFromFile } from '../utils/psd-import';
import { startProjectSave } from '../utils/project-save';
import { assertLayerContext, exportProject, importProject, downloadProject, downloadProjectBlob, loadProjectFile, type BitmapRecovery, type ProjectFile } from '../utils/project';
import { i18n } from '../utils/i18n.svelte';
import { toast } from './toast.svelte';
import {
  LIMITS,
  addDecodedPixelBytes,
  estimatePixelBytes,
  validateAdjustmentWork,
  validateCanvasSize,
  validateLayerCount,
} from '../utils/limits';

interface MaskAlphaStrip {
  readonly packed: boolean;
  readonly bytes: Uint8Array;
}

interface AlphaHistoryMask {
  readonly width: number;
  readonly height: number;
  readonly colorSpace: ImageData['colorSpace'];
  readonly alpha: readonly MaskAlphaStrip[];
  readonly rgb: 0 | 255;
}

interface PackedPaintChannel {
  readonly minimum: number;
  readonly bits: number;
  readonly bytes: Uint8Array;
}

// A byte array shorter than the strip holds one exact repeating pattern.
type PaintChannel = number | Uint8Array | PackedPaintChannel;

interface ChannelPaintStrip {
  readonly red: PaintChannel;
  readonly green: PaintChannel;
  readonly blue: PaintChannel;
}

type HistoryPaintStrip = Uint8Array | Uint8ClampedArray | ChannelPaintStrip;

interface StrippedHistoryPaint {
  readonly width: number;
  readonly height: number;
  readonly colorSpace: ImageData['colorSpace'];
  readonly strips: readonly HistoryPaintStrip[];
}

type HistoryMask = ImageData | AlphaHistoryMask;
type HistoryPaint = ImageData | StrippedHistoryPaint;

interface LayerSnapshot {
  id: string;
  name: string;
  readonly data: HistoryPaint;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
  blendMode: Layer['blendMode'];
  clipped?: boolean;
  clippingPassThrough?: boolean;
  readonly maskData: HistoryMask | null;
  maskEnabled: boolean;
  isAdjustment: boolean;
  adjustmentVersion: AdjustmentVersion;
  adjustmentValues: AdjustmentValues | null;
}

interface HistorySnapshot {
  documentId: number;
  projectReplacement: boolean;
  layers: LayerSnapshot[];
  activeLayerId: string | null;
  canvasWidth: number;
  canvasHeight: number;
}

interface LayerWithOriginal extends Layer {
  _originalImageData?: ImageData | null;
}

const PROJECT_HISTORY_MIN_PLANE_BYTES = 16 * 1024 * 1024;
const PROJECT_HISTORY_STRIP_BYTES = 512 * 1024;
const PROJECT_HISTORY_LOOKBACK = 4;
// Native RGBA byte order for a solid black mask pixel.
const MASK_ALPHA_WORD = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];

function historyStripRows(width: number): number {
  return Math.max(1, Math.floor(PROJECT_HISTORY_STRIP_BYTES / estimatePixelBytes(width, 1)));
}

function matchesMaskRgb(data: Uint8ClampedArray, byte: number, rgb: number): boolean {
  return data[byte] === rgb && data[byte + 1] === rgb && data[byte + 2] === rgb;
}

function matchesHistoryStrip(
  plane: HistoryMask | HistoryPaint,
  pixelOffset: number,
  stripIndex: number,
  data: Uint8ClampedArray,
  words: Uint32Array,
): boolean {
  if ('alpha' in plane) {
    const strip = plane.alpha[stripIndex];
    for (let i = 0; i < words.length; i++) {
      const byte = i * 4;
      const alpha = maskOpacity(strip, i);
      if (data[byte + 3] !== alpha || !matchesMaskRgb(data, byte, alpha === 0 ? 0 : plane.rgb)) return false;
    }
    return true;
  }
  const saved = 'strips' in plane ? plane.strips[stripIndex] : plane.data;
  if ('red' in saved) {
    // Reject a different starting pixel before scanning the separate channels.
    if (data[3] !== 255 || data[0] !== firstPaintChannelValue(saved.red) ||
        data[1] !== firstPaintChannelValue(saved.green) || data[2] !== firstPaintChannelValue(saved.blue)) return false;
    if (!matchesPaintChannel(data, 0, words.length, saved.red) ||
        !matchesPaintChannel(data, 1, words.length, saved.green) ||
        !matchesPaintChannel(data, 2, words.length, saved.blue)) return false;
    for (let byte = 7; byte < data.length; byte += 4) {
      if (data[byte] !== 255) return false;
    }
    return true;
  }
  if (saved instanceof Uint8Array) {
    for (let byte = 0, i = 0; byte < data.length; byte += 4, i += 3) {
      if (data[byte + 3] !== 255 || data[byte] !== saved[i] ||
          data[byte + 1] !== saved[i + 1] || data[byte + 2] !== saved[i + 2]) return false;
    }
    return true;
  }

  const offset = 'strips' in plane ? 0 : pixelOffset * 4;
  const savedWords = new Uint32Array(saved.buffer, saved.byteOffset + offset, words.length);
  for (let i = 0; i < words.length; i++) {
    if (savedWords[i] !== words[i]) return false;
  }
  return true;
}

interface HistoryPlanePrefix<T> {
  plane: T;
  rows: number;
  next: ImageData;
}

function findHistoryPlane<T extends HistoryMask | HistoryPaint>(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  recentPlanes: readonly (T | null)[],
  first?: ImageData,
): { match?: T; prefix?: HistoryPlanePrefix<T> } {
  if (recentPlanes.length === 0) return {};
  const candidates = new Set<T>();
  for (const plane of recentPlanes) {
    if (plane?.width === width && plane.height === height &&
        (!('data' in plane) || plane.data instanceof Uint8ClampedArray)) {
      candidates.add(plane);
    }
  }

  const stripRows = historyStripRows(width);
  // Read each strip once and drop mismatches before reading the next strip.
  for (let y = 0, i = 0; y < height && candidates.size > 0; y += stripRows, i++) {
    const strip = (y === 0 ? first : undefined) ?? ctx.getImageData(0, y, width, Math.min(stripRows, height - y));
    const { data } = strip;
    if (!(data instanceof Uint8ClampedArray)) return {};
    const previous = candidates.values().next().value!;
    const words = new Uint32Array(data.buffer, data.byteOffset, data.length / Uint32Array.BYTES_PER_ELEMENT);
    for (const candidate of candidates) {
      if (candidate.colorSpace !== strip.colorSpace || !matchesHistoryStrip(candidate, y * width, i, data, words)) {
        candidates.delete(candidate);
      }
    }
    if (candidates.size === 0) return { prefix: { plane: previous, rows: y, next: strip } };
  }

  // Snapshots only read these private planes, and putImageData copies them to live canvases.
  return { match: candidates.values().next().value };
}

function captureHistoryPaint(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  candidates: readonly HistoryPaint[],
): HistoryPaint {
  const stripRows = historyStripRows(width);
  const first = ctx.getImageData(0, 0, width, Math.min(stripRows, height));
  const { match, prefix } = findHistoryPlane(ctx, width, height, candidates, first);
  return match ?? compactHistoryPaint(ctx, width, height, stripRows, first, prefix)
    ?? (first.height === height ? first : ctx.getImageData(0, 0, width, height));
}

function compactHistoryPaint(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  stripRows: number,
  first: ImageData,
  prefix?: HistoryPlanePrefix<HistoryPaint>,
): StrippedHistoryPaint | undefined {
  const { colorSpace } = first;
  const strips: HistoryPaintStrip[] = [];
  for (let y = 0, index = 0; y < height; y += stripRows, index++) {
    const rows = Math.min(stripRows, height - y);
    // Every preceding strip matched these immutable bytes. Reuse them without
    // another canvas read when a candidate differs near the bottom of the layer.
    if (prefix && y < prefix.rows) {
      const { plane } = prefix;
      if ('strips' in plane) {
        strips.push(plane.strips[index]);
      } else {
        const rgba = plane.data.subarray(y * width * 4, (y + rows) * width * 4) as Uint8ClampedArray;
        const rgb = compactPaintStrip(rgba);
        if (!rgb && y === 0) return undefined;
        strips.push(rgb ?? rgba.slice());
      }
      continue;
    }
    const strip = y === 0 ? first : y === prefix?.rows ? prefix.next : ctx.getImageData(0, y, width, rows);
    const { data } = strip;
    if (!(data instanceof Uint8ClampedArray) || strip.colorSpace !== colorSpace) return undefined;
    const rgb = compactPaintStrip(data);
    // Keep the existing full read for layers that start translucent. For a late
    // alpha change retain only that strip's RGBA, including RGB at alpha zero.
    if (!rgb && y === 0) return undefined;
    strips.push(rgb ?? data);
  }
  return { width, height, colorSpace, strips };
}

function releasePaintBuffer(buffer: ArrayBufferLike): void {
  try {
    if (buffer instanceof ArrayBuffer && typeof buffer.transferToFixedLength === 'function') {
      buffer.transferToFixedLength(0);
    }
  } catch {
    // The browser can reject a transfer. Let it collect the buffer normally.
  }
}

// Compact paint arrays are allocated here. Raw ImageData, retained RGBA and
// subviews of an older plane are never candidates for early release.
function visitCompactPaint(snapshot: HistorySnapshot, visit: (bytes: Uint8Array) => void): void {
  function visitChannel(channel: PaintChannel) {
    if (typeof channel !== 'number') visit(channel instanceof Uint8Array ? channel : channel.bytes);
  }
  for (const { data } of snapshot.layers) {
    if (!('strips' in data)) continue;
    for (const strip of data.strips) {
      if (strip instanceof Uint8Array) visit(strip);
      else if ('red' in strip) {
        visitChannel(strip.red);
        visitChannel(strip.green);
        visitChannel(strip.blue);
      }
    }
  }
}

function releaseConsumedPaint(consumed: HistorySnapshot, history: HistorySnapshot[], redo: HistorySnapshot[]): void {
  // A match can share a whole plane or just its prefix, including with the
  // Redo entry we just captured. Finish the ownership check before detaching.
  try {
    if (typeof ArrayBuffer.prototype.transferToFixedLength !== 'function') return;
    const unused = new Set<ArrayBufferLike>();
    visitCompactPaint(consumed, bytes => {
      if (bytes.byteLength === bytes.buffer.byteLength) unused.add(bytes.buffer);
    });
    const keep = (bytes: Uint8Array) => unused.delete(bytes.buffer);
    for (const stack of [history, redo]) {
      for (const entry of stack) {
        if (!unused.size) return;
        visitCompactPaint(entry, keep);
      }
    }
    for (const buffer of unused) releasePaintBuffer(buffer);
  } catch {
    // Cleanup is optional and happens only after the history commit.
  }
}

function firstPaintChannelValue(channel: PaintChannel): number {
  if (typeof channel === 'number') return channel;
  if (channel instanceof Uint8Array) return channel[0];
  return channel.minimum + (channel.bytes[0] & ((1 << channel.bits) - 1));
}

function matchesPaintChannel(data: Uint8ClampedArray, offset: number, pixels: number, channel: PaintChannel): boolean {
  if (typeof channel === 'number') {
    for (let i = 0, byte = offset; i < pixels; i++, byte += 4) {
      if (data[byte] !== channel) return false;
    }
    return true;
  }
  if (channel instanceof Uint8Array) {
    if (channel.length < pixels) {
      for (let i = 0, byte = offset, repeat = 0; i < pixels; i++, byte += 4) {
        if (data[byte] !== channel[repeat]) return false;
        if (++repeat === channel.length) repeat = 0;
      }
      return true;
    }
    for (let i = 0, byte = offset; i < pixels; i++, byte += 4) {
      if (data[byte] !== channel[i]) return false;
    }
    return true;
  }
  const { minimum, bits, bytes } = channel;
  const mask = (1 << bits) - 1;
  for (let i = 0, byte = offset, bit = 0; i < pixels; i++, byte += 4, bit += bits) {
    const index = bit >> 3;
    const word = bytes[index] | ((bytes[index + 1] ?? 0) << 8);
    if (data[byte] !== minimum + ((word >>> (bit & 7)) & mask)) return false;
  }
  return true;
}

function writePaintChannel(data: Uint8ClampedArray, offset: number, pixels: number, channel: PaintChannel): void {
  if (typeof channel === 'number') {
    for (let i = 0, byte = offset; i < pixels; i++, byte += 4) data[byte] = channel;
    return;
  }
  if (channel instanceof Uint8Array) {
    if (channel.length < pixels) {
      for (let i = 0, byte = offset, repeat = 0; i < pixels; i++, byte += 4) {
        data[byte] = channel[repeat];
        if (++repeat === channel.length) repeat = 0;
      }
      return;
    }
    for (let i = 0, byte = offset; i < pixels; i++, byte += 4) data[byte] = channel[i];
    return;
  }
  const { minimum, bits, bytes } = channel;
  const mask = (1 << bits) - 1;
  for (let i = 0, byte = offset, bit = 0; i < pixels; i++, byte += 4, bit += bits) {
    const index = bit >> 3;
    const word = bytes[index] | ((bytes[index + 1] ?? 0) << 8);
    data[byte] = minimum + ((word >>> (bit & 7)) & mask);
  }
}

// A spread of 128 already needs a full byte. Wide channels can stop scanning
// as soon as they hit that bound, even if a different channel stays narrow.
function findPaintChannelRange(data: Uint8ClampedArray, offset: number): [number, number] | undefined {
  let minimum = data[offset], maximum = minimum;
  for (let byte = offset + 4; byte < data.length; byte += 4) {
    const value = data[byte];
    if (value < minimum) minimum = value;
    else if (value > maximum) maximum = value;
    if (maximum - minimum >= 128) return undefined;
  }
  return [minimum, maximum];
}

function captureRepeatingChannel(data: Uint8ClampedArray, offset: number): Uint8Array | undefined {
  const pixels = data.length / 4;
  if (pixels < 64) return undefined;
  const maxPeriod = Math.min(1_024, Math.floor(pixels / 2));

  // Skip the prefix table unless the first four values recur. On a noisy
  // strip this is just a bounded scan, usually with no allocations.
  let probe = offset + 8;
  const last = offset + maxPeriod * 4;
  for (; probe <= last; probe += 4) {
    if (data[probe] === data[offset] && data[probe + 4] === data[offset + 4] &&
        data[probe + 8] === data[offset + 8] && data[probe + 12] === data[offset + 12]) break;
  }
  if (probe > last) return undefined;

  // Find the shortest period in two maximum periods of input. A shorter
  // recurrence inside the real pattern must not hide that pattern.
  const sample = maxPeriod * 2;
  const prefix = new Uint16Array(sample);
  for (let i = 1, match = 0; i < sample; i++) {
    const value = data[offset + i * 4];
    while (match > 0 && value !== data[offset + match * 4]) match = prefix[match - 1];
    if (value === data[offset + match * 4]) match++;
    prefix[i] = match;
  }
  const period = sample - prefix[sample - 1];
  if (period > maxPeriod) return undefined;

  // Verify the whole strip, including its partial final cycle, before keeping
  // a short byte array. Matching and writing use the strip length to repeat it.
  for (let byte = offset + sample * 4, prior = byte - period * 4; byte < data.length; byte += 4, prior += 4) {
    if (data[byte] !== data[prior]) return undefined;
  }
  const channel = new Uint8Array(period);
  for (let i = 0, byte = offset; i < period; i++, byte += 4) channel[i] = data[byte];
  return channel;
}

function captureChannel(data: Uint8ClampedArray, offset: number, range?: [number, number]): PaintChannel {
  const minimum = range?.[0] ?? 0;
  const maximum = range?.[1] ?? 255;
  if (minimum === maximum) return minimum;
  const pixels = data.length / 4;
  const bits = 32 - Math.clz32(maximum - minimum);
  const length = Math.ceil(pixels * bits / 8);
  if (length === pixels) {
    const channel = new Uint8Array(pixels);
    for (let i = 0, byte = offset; i < pixels; i++, byte += 4) channel[i] = data[byte];
    return channel;
  }
  const bytes = new Uint8Array(length);
  let output = 0, pending = 0, available = 0;
  for (let i = 0, byte = offset; i < pixels; i++, byte += 4) {
    pending |= (data[byte] - minimum) << available;
    available += bits;
    if (available >= 8) {
      bytes[output++] = pending;
      pending >>>= 8;
      available -= 8;
    }
  }
  if (available > 0) bytes[output] = pending;
  return { minimum, bits, bytes };
}

function compactPaintStrip(data: Uint8ClampedArray): Uint8Array | ChannelPaintStrip | undefined {
  for (let byte = 3; byte < data.length; byte += 4) {
    if (data[byte] !== 255) return undefined;
  }
  const red = findPaintChannelRange(data, 0);
  const green = findPaintChannelRange(data, 1);
  const blue = findPaintChannelRange(data, 2);
  const redRepeat = red ? undefined : captureRepeatingChannel(data, 0);
  const greenRepeat = green ? undefined : captureRepeatingChannel(data, 1);
  const blueRepeat = blue ? undefined : captureRepeatingChannel(data, 2);
  if (red || green || blue || redRepeat || greenRepeat || blueRepeat) {
    return {
      red: redRepeat ?? captureChannel(data, 0, red),
      green: greenRepeat ?? captureChannel(data, 1, green),
      blue: blueRepeat ?? captureChannel(data, 2, blue),
    };
  }
  const rgb = new Uint8Array(data.length / 4 * 3);
  for (let source = 0, target = 0; source < data.length; source += 4, target += 3) {
    rgb[target] = data[source];
    rgb[target + 1] = data[source + 1];
    rgb[target + 2] = data[source + 2];
  }
  return rgb;
}

// Only Undo of a project switch uses these fresh, validated mask readbacks.
// Never detach a subview, a shared buffer or a plane borrowed from history.
function maskStripBuffer(data: Uint8ClampedArray, length: number, reuse: boolean): Uint8Array {
  const { buffer } = data;
  if (reuse && buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === buffer.byteLength &&
      typeof buffer.transferToFixedLength === 'function') return new Uint8Array(buffer, 0, length);
  return new Uint8Array(length);
}

function finishMaskStrip(bytes: Uint8Array): Uint8Array {
  if (bytes.buffer.byteLength === bytes.length) return bytes;
  try {
    return new Uint8Array((bytes.buffer as ArrayBuffer).transferToFixedLength(bytes.length));
  } catch {
    // A browser can expose transfer but reject it for a particular backing store.
    return bytes.slice();
  }
}

function captureHistoryMask(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  candidates: readonly (HistoryMask | null)[],
  large: boolean,
  reuse: boolean,
): HistoryMask {
  if (!large) return ctx.getImageData(0, 0, width, height);
  const { match: reusable } = findHistoryPlane(ctx, width, height, candidates);
  if (reusable) return reusable;

  const stripRows = historyStripRows(width);
  const first = ctx.getImageData(0, 0, width, Math.min(stripRows, height));
  // Other masks retain all four channels, including invisible RGB.
  return compactHistoryMask(ctx, width, height, stripRows, first, reuse)
    ?? (first.height === height ? first : ctx.getImageData(0, 0, width, height));
}

// Zero means transparent black, so even hidden RGB prevents this fast path.
function binaryMaskColor(data: Uint8ClampedArray, color: 0 | 255 | undefined): 0 | 255 | undefined | null {
  if ((data.byteOffset & 3) !== 0) return null;
  const words = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  let i = 0;
  if (color === undefined) {
    while (i < words.length && words[i] === 0) i++;
    if (i === words.length) return undefined;
    const first = words[i++];
    if (first === 0xffffffff) color = 255;
    else if (first === MASK_ALPHA_WORD) color = 0;
    else return null;
  }
  const visible = color === 255 ? 0xffffffff : MASK_ALPHA_WORD;
  for (; i < words.length; i++) {
    const pixel = words[i];
    // Random binary masks are common. Compare the whole pixel at once.
    if (pixel !== ((-(data[i * 4 + 3] & 1) & visible) >>> 0)) return null;
  }
  return color;
}

function packBinaryMask(data: Uint8ClampedArray, bytes: Uint8Array): void {
  for (let i = 0, alpha = 3; i < bytes.length; i++) {
    // Read the whole group before writing, even when output aliases data.
    let bits = 0;
    for (let bit = 0; bit < 8 && alpha < data.length; bit++, alpha += 4) {
      bits |= (data[alpha] & 1) << bit;
    }
    bytes[i] = bits;
  }
}

function compactHistoryMask(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  stripRows: number,
  first: ImageData,
  reuse: boolean,
): AlphaHistoryMask | undefined {
  const { colorSpace } = first;
  // Editor masks usually use white. Raster masks imported from PSD use black.
  let rgb: 0 | 255 | undefined;
  const alpha: MaskAlphaStrip[] = [];
  for (let y = 0; y < height; y += stripRows) {
    const strip = y === 0 ? first : ctx.getImageData(0, y, width, Math.min(stripRows, height - y));
    const { data } = strip;
    if (!(data instanceof Uint8ClampedArray) || strip.colorSpace !== colorSpace) return undefined;
    const binaryColor = binaryMaskColor(data, rgb);
    if (binaryColor !== null) {
      rgb = binaryColor;
      const bytes = maskStripBuffer(data, Math.ceil(data.length / 32), reuse);
      packBinaryMask(data, bytes);
      alpha.push({ packed: true, bytes: finishMaskStrip(bytes) });
      continue;
    }
    let packed = true;
    for (let byte = 0; byte < data.length; byte += 4) {
      const opacity = data[byte + 3];
      if (opacity && rgb === undefined) {
        const red = data[byte];
        if (red !== 0 && red !== 255) return undefined;
        rgb = red;
      }
      if (!matchesMaskRgb(data, byte, opacity && rgb ? 255 : 0)) return undefined;
      if (opacity !== 0 && opacity !== 255) packed = false;
    }

    // Only the strips containing a soft edge need a full byte per pixel.
    const pixels = data.length / 4;
    const bytes = maskStripBuffer(data, packed ? Math.ceil(pixels / 8) : pixels, reuse);
    if (packed) {
      packBinaryMask(data, bytes);
    } else {
      for (let i = 0; i < pixels; i++) bytes[i] = data[i * 4 + 3];
    }
    alpha.push({ packed, bytes: finishMaskStrip(bytes) });
  }
  return { width, height, colorSpace, alpha, rgb: rgb ?? 0 };
}

function maskOpacity({ packed, bytes }: MaskAlphaStrip, i: number): number {
  return packed ? ((bytes[i >> 3] >> (i & 7)) & 1) * 255 : bytes[i];
}

function putHistoryPlane(ctx: CanvasRenderingContext2D, plane: HistoryMask | HistoryPaint): void {
  if ('data' in plane) {
    ctx.putImageData(plane, 0, 0);
    return;
  }

  const { width, height, colorSpace } = plane;
  const stripRows = Math.min(historyStripRows(width), height);
  const strip = new ImageData(width, stripRows, { colorSpace });
  const { data } = strip;
  const maskWords = 'alpha' in plane && (data.byteOffset & 3) === 0
    ? new Uint32Array(data.buffer, data.byteOffset, data.length / 4)
    : undefined;
  for (let y = 0, index = 0; y < height; y += stripRows, index++) {
    const rows = Math.min(stripRows, height - y);
    const length = width * rows;
    if ('alpha' in plane) {
      const saved = plane.alpha[index];
      if (saved.packed && maskWords) {
        const visible = plane.rgb ? 0xffffffff : MASK_ALPHA_WORD;
        for (let i = 0; i < length; i++) {
          const bit = (saved.bytes[i >> 3] >> (i & 7)) & 1;
          maskWords[i] = -bit & visible;
        }
      } else {
        for (let i = 0; i < length; i++) {
          const opacity = maskOpacity(saved, i);
          const rgb = opacity ? plane.rgb : 0;
          const byte = i * 4;
          data[byte] = data[byte + 1] = data[byte + 2] = rgb;
          data[byte + 3] = opacity;
        }
      }
    } else {
      const saved = plane.strips[index];
      if (saved instanceof Uint8ClampedArray) {
        data.set(saved);
      } else if ('red' in saved) {
        writePaintChannel(data, 0, length, saved.red);
        writePaintChannel(data, 1, length, saved.green);
        writePaintChannel(data, 2, length, saved.blue);
        for (let byte = 3; byte < length * 4; byte += 4) data[byte] = 255;
      } else {
        for (let i = 0, rgb = 0; i < length; i++, rgb += 3) {
          const byte = i * 4;
          data[byte] = saved[rgb];
          data[byte + 1] = saved[rgb + 1];
          data[byte + 2] = saved[rgb + 2];
          data[byte + 3] = 255;
        }
      }
    }
    ctx.putImageData(strip, 0, y, 0, 0, width, rows);
  }
}

function restoreHistoryMask(mask: HTMLCanvasElement, plane: HistoryMask): CanvasRenderingContext2D {
  mask.width = plane.width;
  mask.height = plane.height;
  const ctx = mask.getContext('2d', { colorSpace: plane.colorSpace });
  if (!ctx) throw new Error('Unable to allocate history mask canvas');
  putHistoryPlane(ctx, plane);
  return ctx;
}

class EditorStore {
  layers = $state<Layer[]>([]);
  private selectedLayerId = $state<string | null>(null);
  private maskPaintLayerId = $state<string | null>(null);
  maskPaintEffect = $state<'hide' | 'reveal'>('hide');
  width = $state(0);
  height = $state(0);
  tool = $state<ToolType>('move');
  zoom = $state(1);
  brushColor = $state('#ffffff');
  brushSize = $state(10);
  brushHardness = $state(1);
  brushOpacity = $state(1);
  usePenPressure = $state(false);
  textColor = $state('#ffffff');
  textFont = $state('Arial');
  textSize = $state(48);
  textBold = $state(false);
  textItalic = $state(false);
  fillTolerance = $state(32);
  gradientStartColor = $state('#000000');
  gradientEndColor = $state('#ffffff');
  gradientAngle = $state(0);
  selectionRect = $state<Rect | null>(null);
  clipboard: ImageData | null = null;
  clipboardPos = { x: 0, y: 0 };
  shapeMode = $state<ShapeMode>('stroke');
  shapeStrokeWidth = $state(3);
  shapeCornerRadius = $state(0);
  showGrid = $state(false);
  gridSize = $state(32);
  snapToGrid = $state(false);
  cloneSource = $state<Point | null>(null);
  cloneOpacity = $state(100);
  wandTolerance = $state(32);
  adjustments = $state<AdjustmentValues>({ brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 });
  needsRender = $state(0);
  isDirty = $state(false);
  changeVersion = $state(0);
  documentVersion = $state(0);
  private documentId = 0;
  private nextDocumentId = 0;
  pendingFilter = $state<WorkerFilterId | null>(null);

  viewport = new Viewport();

  private filterGeneration = 0;
  private shapePreviewActive = $state(false);
  private strokeInProgress = $state(false);
  private adjustmentUpdatePending = $state(false);
  private flushAdjustmentUpdate: (() => void) | null = null;
  private opacityPreviewId = $state<string | null>(null);
  private opacityPreviewOriginal = 1;
  private finalizingPreviews = false;
  private gestureHistory = $state.raw<{ token: symbol; snapshot: HistorySnapshot; layer: Layer; layers: Layer[]; wasDirty: boolean; lastVersion: number } | null>(null);
  private history: HistorySnapshot[] = [];
  private historyBytes = 0;
  private redoStack: HistorySnapshot[] = [];
  private redoBytes = 0;
  canUndo = $state(false);
  canRedo = $state(false);

  get activeLayerId(): string | null {
    return this.selectedLayerId;
  }

  set activeLayerId(id: string | null) {
    if (this.selectedLayerId !== id) {
      this.flushAdjustmentUpdate?.();
      this.maskPaintLayerId = null;
      this.invalidatePendingFilter();
    }
    this.selectedLayerId = id;
  }

  get activeLayer(): Layer | null {
    return this.layers.find((l) => l.id === this.activeLayerId) ?? null;
  }

  get canApplyFilter(): boolean {
    return !!this.activeLayer && !this.pendingFilter && !this.shapePreviewActive;
  }

  get isPaintingMask(): boolean {
    const layer = this.activeLayer;
    return !!layer?.maskCtx && layer.maskEnabled && layer.id === this.maskPaintLayerId;
  }

  get hasImage(): boolean {
    return this.width > 0 && this.height > 0;
  }

  triggerRender(): void {
    this.needsRender++;
  }

  get isDocumentEditPending(): boolean {
    // Live adjustment pixels are stored outside Svelte state. Track their revision.
    void this.changeVersion;
    return this.strokeInProgress || this.adjustmentUpdatePending || !!this.gestureHistory || this.shapePreviewActive || (!!this.opacityPreviewId && this.layers.some((layer) => layer.id === this.opacityPreviewId))
      || this.layers.some((layer) => !!(layer as LayerWithOriginal)._originalImageData);
  }

  registerAdjustmentUpdateFlusher(flush: (() => void) | null): void {
    this.flushAdjustmentUpdate = flush;
  }

  setAdjustmentUpdatePending(pending: boolean): void {
    if (this.adjustmentUpdatePending !== pending) this.changeVersion++;
    this.adjustmentUpdatePending = pending;
  }

  beginStroke(): void {
    this.strokeInProgress = true;
    this.invalidatePendingFilter();
    this.pushHistory(false);
  }

  endStroke(): void {
    this.strokeInProgress = false;
  }

  markDocumentChanged(): void {
    this.changeVersion++;
    this.isDirty = true;
  }

  markGestureChanged(token: symbol | null): void {
    this.markDocumentChanged();
    if (token && this.gestureHistory?.token === token) this.gestureHistory.lastVersion = this.changeVersion;
  }

  private replaceDocument(dirty: boolean): void {
    this.documentId = ++this.nextDocumentId;
    this.documentVersion++;
    this.changeVersion++;
    this.isDirty = dirty;
  }

  // Only for a complete replacement with fresh canvases. History owns its pixel data.
  private replaceAllLayers(next: Layer[]): void {
    const previous = this.layers;
    this.layers = next;
    releaseLayerCanvases(previous);
  }

  private assertUnchanged(version: number): void {
    if (version !== this.changeVersion || this.isDocumentEditPending) throw new Error(i18n.t('autosave.pendingEdits'));
  }

  setShapePreviewActive(active: boolean): void {
    if (this.shapePreviewActive !== active) {
      this.changeVersion++;
      this.shapePreviewActive = active;
      this.updateHistoryFlags();
    }
    if (active) this.invalidatePendingFilter();
  }

  private invalidatePendingFilter(): void {
    this.filterGeneration++;
  }

  beginGestureHistory(): symbol | null {
    if (this.gestureHistory || !this.activeLayer) return null;
    const bytes = this.estimateCurrentSnapshotBytes();
    if (bytes > LIMITS.maxHistoryBytes) {
      toast.info(i18n.t('toast.touchStrokeTooLarge'));
      return null;
    }
    while (this.historyBytes + this.redoBytes + bytes > LIMITS.maxHistoryBytes && this.history.length > 0) {
      this.historyBytes -= this.estimateSnapshotBytes(this.history.shift()!);
    }
    while (this.historyBytes + this.redoBytes + bytes > LIMITS.maxHistoryBytes && this.redoStack.length > 0) {
      this.redoBytes -= this.estimateSnapshotBytes(this.redoStack.shift()!);
    }
    this.updateHistoryFlags();
    const token = Symbol('gesture');
    this.invalidatePendingFilter();
    // A cancelled touch restores the live mask directly, without allocating a strip.
    this.gestureHistory = { token, snapshot: this.captureSnapshot(false, { touchLayer: this.activeLayer }), layer: this.activeLayer, layers: [...this.layers], wasDirty: this.isDirty, lastVersion: this.changeVersion };
    return token;
  }

  isGestureHistoryActive(token: symbol): boolean {
    const gesture = this.gestureHistory;
    return !!gesture && gesture.token === token && this.activeLayer === gesture.layer
      && this.layers.length === gesture.layers.length && this.layers.every((layer, i) => layer === gesture.layers[i]);
  }

  endGestureHistory(token: symbol, commit: boolean): void {
    const gesture = this.gestureHistory;
    if (!gesture || gesture.token !== token) return;
    const valid = this.isGestureHistoryActive(token);
    this.gestureHistory = null;
    if (!valid) return;
    if (commit) {
      this.appendHistorySnapshot(gesture.snapshot);
    } else {
      if (this.changeVersion === gesture.lastVersion) {
        this.changeVersion++;
        this.isDirty = gesture.wasDirty;
      }
      const saved = gesture.snapshot.layers.find((layer) => layer.id === gesture.layer.id);
      if (!saved) return;
      putHistoryPlane(gesture.layer.ctx, saved.data);
      if (saved.maskData && gesture.layer.maskCtx) putHistoryPlane(gesture.layer.maskCtx, saved.maskData);
      gesture.layer.revision++;
      updateThumbnail(gesture.layer);
      this.triggerRender();
    }
  }

  setViewportSize(w: number, h: number): void {
    this.viewport.setViewportSize(w, h);
    if (this.hasImage) this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
  }

  newCanvas(width: number, height: number): void {
    validateCanvasSize(width, height, 'New canvas');
    this.pushHistory(false);
    this.width = width;
    this.height = height;
    this.replaceAllLayers([]);
    this.activeLayerId = null;
    this.viewport.setCanvasSize(width, height);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.adjustments = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
    this.replaceDocument(false);
    this.triggerRender();
  }

  async addImageLayer(file: File): Promise<void> {
    const version = this.changeVersion;
    const img = await loadImageFromFile(file);
    this.assertUnchanged(version);

    // The browser decoder already applies the JPEG's EXIF orientation.
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    validateCanvasSize(width, height, 'Image layer');
    validateLayerCount(this.layers.length + 1);
    this.validateDocumentAddition(width, height);

    const wasEmpty = !this.hasImage;
    if (wasEmpty) {
      this.width = width;
      this.height = height;
      this.viewport.setCanvasSize(this.width, this.height);
      this.viewport.fitToScreen();
      this.zoom = this.viewport.zoom;
    }

    this.pushHistory();
    const layer = createLayer(width, height, file.name.replace(/\.[^/.]+$/, ''));
    layer.ctx.drawImage(img, 0, 0);
    updateThumbnail(layer);
    this.layers = [...this.layers, layer];
    this.activeLayerId = layer.id;
    if (wasEmpty) this.replaceDocument(true);
    this.triggerRender();
  }

  async loadPsd(file: File) {
    const version = this.changeVersion;
    const result = await importPsdFromFile(file);
    this.assertUnchanged(version);
    validateCanvasSize(result.width, result.height, 'PSD canvas');
    validateLayerCount(result.layers.length);
    this.validateDocumentLayers(result.layers, 'PSD');
    this.pushHistory();
    this.replaceAllLayers(result.layers);
    this.width = result.width;
    this.height = result.height;
    this.activeLayerId = result.layers.length > 0 ? result.layers[result.layers.length - 1].id : null;
    this.viewport.setCanvasSize(this.width, this.height);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.replaceDocument(true);
    this.triggerRender();
    return result.notice;
  }

  addBlankLayer(): void {
    if (!this.hasImage) return;
    validateLayerCount(this.layers.length + 1);
    this.validateDocumentAddition(this.width, this.height);
    this.pushHistory();
    const layer = createLayer(this.width, this.height, `Layer ${this.layers.length + 1}`);
    this.layers = [...this.layers, layer];
    this.activeLayerId = layer.id;
    this.triggerRender();
  }

  addAdjustmentLayer(): void {
    if (!this.hasImage) return;
    validateLayerCount(this.layers.length + 1);
    this.validateDocumentAddition(this.width, this.height);
    this.pushHistory();
    const layer = createLayer(this.width, this.height, 'Adjustment');
    layer.isAdjustment = true;
    layer.adjustmentValues = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
    let idx = this.activeLayerId ? this.layers.findIndex((l) => l.id === this.activeLayerId) : this.layers.length - 1;
    // An adjustment cannot become the base of an existing clipping stack.
    while (this.layers[idx + 1]?.clipped) idx++;
    this.layers = [...this.layers.slice(0, idx + 1), layer, ...this.layers.slice(idx + 1)];
    this.activeLayerId = layer.id;
    this.triggerRender();
  }

  setAdjustmentLayerValues(id: string, values: AdjustmentValues): void {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer || !layer.isAdjustment) return;
    const effectiveAdjustmentLayers = this.layers.reduce((count, candidate) => {
      if (!candidate.isAdjustment) return count;
      const adjustmentValues = candidate.id === id ? values : candidate.adjustmentValues;
      return count + (adjustmentValues && Object.values(adjustmentValues).some((value) => value !== 0) ? 1 : 0);
    }, 0);
    validateAdjustmentWork(this.width, this.height, effectiveAdjustmentLayers);
    this.pushHistory();
    layer.adjustmentValues = { ...values };
    this.layers = [...this.layers];
    this.triggerRender();
  }

  upgradeAdjustmentLayer(id: string): void {
    const layer = this.layers.find((candidate) => candidate.id === id);
    if (!layer || !layer.isAdjustment || layer.adjustmentVersion === 2) return;
    this.pushHistory();
    layer.adjustmentVersion = 2;
    this.layers = [...this.layers];
    this.triggerRender();
  }

  deleteLayer(id: string): void {
    const index = this.layers.findIndex(layer => layer.id === id);
    if (index < 0) return;
    this.pushHistory();
    // Removing a base must never expose paint or bind it to unrelated artwork.
    if (!this.layers[index].clipped) {
      for (let i = index + 1; this.layers[i]?.clipped; i++) {
        this.layers[i].clipped = false;
        this.layers[i].visible = false;
      }
    }
    this.layers = this.layers.filter((l) => l.id !== id);
    this.clearDetachedBackdrops();
    if (this.activeLayerId === id) {
      this.activeLayerId = this.layers.length > 0 ? this.layers[this.layers.length - 1].id : null;
    }
    this.triggerRender();
  }

  duplicateActiveLayer(): void {
    if (!this.activeLayer) return;
    validateLayerCount(this.layers.length + 1);
    this.validateDocumentAddition(
      this.activeLayer.width,
      this.activeLayer.height,
      this.activeLayer.mask !== null,
    );
    this.pushHistory();
    const copy = duplicateLayer(this.activeLayer);
    const idx = this.layers.findIndex((l) => l.id === this.activeLayerId);
    const insert = !this.activeLayer.clipped && this.layers[idx + 1]?.clipped ? idx : idx + 1;
    this.layers = [...this.layers.slice(0, insert), copy, ...this.layers.slice(insert)];
    this.activeLayerId = copy.id;
    this.triggerRender();
  }

  addLayerMask(): void {
    if (!this.activeLayer || this.activeLayer.mask) return;
    this.validateDocumentAddition(this.activeLayer.width, this.activeLayer.height, true, true);
    this.pushHistory();
    addMask(this.activeLayer);
    this.layers = [...this.layers];
    this.triggerRender();
  }

  removeLayerMask(): void {
    if (!this.activeLayer?.mask) return;
    this.pushHistory();
    this.maskPaintLayerId = null;
    removeMask(this.activeLayer);
    this.layers = [...this.layers];
    this.triggerRender();
  }

  toggleLayerMask(): void {
    if (!this.activeLayer?.mask) return;
    this.pushHistory();
    toggleMask(this.activeLayer);
    if (!this.activeLayer.maskEnabled) this.maskPaintLayerId = null;
    this.layers = [...this.layers];
    this.triggerRender();
  }

  setMaskPainting(enabled: boolean): void {
    const layer = this.activeLayer;
    if (!enabled) {
      this.maskPaintLayerId = null;
    } else if (layer?.maskCtx && layer.maskEnabled && !layer.isAdjustment) {
      this.setTool('brush');
      this.maskPaintLayerId = layer.id;
    }
  }

  get canToggleClipping(): boolean {
    const index = this.layers.findIndex(layer => layer.id === this.activeLayerId);
    return index > 0 && !this.layers[index].isAdjustment && !this.layers[index - 1].isAdjustment && !this.isDocumentEditPending;
  }

  toggleLayerClipping(): void {
    if (!this.canToggleClipping || !this.activeLayer) return;
    this.pushHistory();
    this.activeLayer.clipped = !this.activeLayer.clipped;
    this.clearDetachedBackdrops();
    this.layers = [...this.layers];
    this.triggerRender();
  }

  private clearDetachedBackdrops(): void {
    // A pass-through group boundary only exists while its stack is intact.
    for (const [i, layer] of this.layers.entries()) {
      if (layer.clippingPassThrough && (layer.clipped || !this.layers[i + 1]?.clipped)) {
        delete layer.clippingPassThrough;
      }
    }
  }

  moveLayer(from: number, to: number): void {
    if (from === to || from < 0 || to < 0 || from >= this.layers.length || to >= this.layers.length) return;
    const arr = [...this.layers];
    if (arr[from].clipped) {
      // Reorder clipped siblings only. Release a clip before moving it elsewhere.
      if (!arr.slice(Math.min(from, to), Math.max(from, to) + 1).every(layer => layer.clipped)) return;
      arr.splice(to, 0, ...arr.splice(from, 1));
    } else {
      // A base moves with its children. Snap destinations to stack boundaries.
      let end = from + 1;
      while (arr[end]?.clipped) end++;
      if (to > from) {
        to = Math.max(to, end);
        if (to >= arr.length) return;
        while (arr[to + 1]?.clipped) to++;
      } else {
        while (arr[to].clipped) to--;
      }
      const stack = arr.splice(from, end - from);
      arr.splice(to > from ? to + 1 - stack.length : to, 0, ...stack);
    }
    this.pushHistory();
    this.layers = arr;
    this.triggerRender();
  }

  private finishPendingPreviews(): void {
    if (this.finalizingPreviews) return;
    this.finalizingPreviews = true;
    try {
      this.flushAdjustmentUpdate?.();
      if (this.opacityPreviewId) {
        const id = this.opacityPreviewId;
        const layer = this.layers.find((item) => item.id === id);
        if (layer) this.commitLayerOpacity(id, layer.opacity, this.opacityPreviewOriginal);
        else this.opacityPreviewId = null;
      }
      if ((this.activeLayer as LayerWithOriginal | null)?._originalImageData) this.commitAdjustments();
    } finally {
      this.finalizingPreviews = false;
    }
  }

  setActiveLayer(id: string): void {
    if (id !== this.activeLayerId) this.finishPendingPreviews();
    if (this.gestureHistory && id !== this.activeLayerId) this.endGestureHistory(this.gestureHistory.token, true);
    this.activeLayerId = id;
  }

  setLayerOpacity(id: string, opacity: number): void {
    const layer = this.layers.find((l) => l.id === id);
    if (layer) {
      const nextOpacity = this.normalizeOpacity(opacity);
      if (layer.opacity === nextOpacity) return;
      this.pushHistory();
      layer.opacity = nextOpacity;
      this.layers = [...this.layers];
      this.triggerRender();
    }
  }

  previewLayerOpacity(id: string, opacity: number): void {
    const layer = this.layers.find((l) => l.id === id);
    if (layer && this.opacityPreviewId !== id) {
      this.finishPendingPreviews();
      this.opacityPreviewId = id;
      this.opacityPreviewOriginal = layer.opacity;
    }
    if (layer) {
      const nextOpacity = this.normalizeOpacity(opacity);
      if (layer.opacity === nextOpacity) return;
      this.changeVersion++;
      layer.opacity = nextOpacity;
      this.layers = [...this.layers];
      this.triggerRender();
    }
  }

  commitLayerOpacity(id: string, opacity: number, previousOpacity?: number): void {
    if (this.opacityPreviewId === id) this.opacityPreviewId = null;
    const layer = this.layers.find((l) => l.id === id);
    if (layer) {
      const nextOpacity = this.normalizeOpacity(opacity);
      const beforeOpacity = previousOpacity === undefined
        ? layer.opacity
        : this.normalizeOpacity(previousOpacity);
      if (beforeOpacity === nextOpacity) {
        layer.opacity = nextOpacity;
        this.layers = [...this.layers];
        this.triggerRender();
        return;
      }
      layer.opacity = beforeOpacity;
      this.pushHistory();
      layer.opacity = nextOpacity;
      this.layers = [...this.layers];
      this.triggerRender();
    }
  }

  toggleLayerVisibility(id: string): void {
    const layer = this.layers.find((l) => l.id === id);
    if (layer) {
      this.pushHistory();
      layer.visible = !layer.visible;
      this.triggerRender();
    }
  }

  renameLayer(id: string, name: string): void {
    const layer = this.layers.find((l) => l.id === id);
    const layerName = normalizeLayerName(name);
    if (layer && layer.name !== layerName) {
      this.pushHistory();
      layer.name = layerName;
    }
  }

  setLayerBlendMode(id: string, blendMode: Layer['blendMode']): void {
    const layer = this.layers.find((l) => l.id === id);
    if (layer) {
      if (layer.blendMode === blendMode) return;
      this.pushHistory();
      layer.blendMode = blendMode;
      this.triggerRender();
    }
  }

  setTool(tool: ToolType): void {
    if (tool !== this.tool) this.finishPendingPreviews();
    const redrawGradient = this.tool !== tool && (this.tool === 'gradient' || tool === 'gradient');
    this.tool = tool;
    if (tool !== 'select' && tool !== 'gradient') this.selectionRect = null;
    if (tool !== 'brush' && tool !== 'eraser') this.maskPaintLayerId = null;
    if (redrawGradient) this.triggerRender();
  }

  setGradientAngle(angle: number): void {
    if (Number.isFinite(angle)) this.gradientAngle = ((Math.round(angle) % 360) + 360) % 360;
  }

  setFillTolerance(tolerance: number): void {
    this.fillTolerance = tolerance;
  }

  setSelectionRect(rect: Rect | null): void {
    this.selectionRect = rect;
  }

  setBrushColor(color: string): void {
    this.brushColor = color;
  }

  setShapeMode(mode: ShapeMode): void {
    this.shapeMode = mode;
  }

  setShapeStrokeWidth(width: number): void {
    this.shapeStrokeWidth = width;
  }

  setShapeCornerRadius(radius: number): void {
    this.shapeCornerRadius = radius;
  }

  toggleGrid(): void {
    this.showGrid = !this.showGrid;
    this.triggerRender();
  }

  setGridSize(size: number): void {
    this.gridSize = size;
    this.triggerRender();
  }

  toggleSnapToGrid(): void {
    this.snapToGrid = !this.snapToGrid;
  }

  snapPointToGrid(point: Point): Point {
    if (!this.snapToGrid || this.gridSize <= 1) return point;
    return {
      x: Math.round(point.x / this.gridSize) * this.gridSize,
      y: Math.round(point.y / this.gridSize) * this.gridSize,
    };
  }

  fitToScreen(): void {
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  actualSize(): void {
    this.viewport.setZoom(1, this.viewport.viewportWidth / 2, this.viewport.viewportHeight / 2);
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  zoomIn(): void {
    this.viewport.setZoom(this.viewport.zoom * 1.25, this.viewport.viewportWidth / 2, this.viewport.viewportHeight / 2);
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  zoomOut(): void {
    this.viewport.setZoom(this.viewport.zoom / 1.25, this.viewport.viewportWidth / 2, this.viewport.viewportHeight / 2);
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  setBrushSize(size: number): void {
    this.brushSize = size;
  }

  setBrushOpacity(opacity: number): void {
    this.brushOpacity = this.normalizeOpacity(opacity);
  }

  setBrushHardness(hardness: number): void {
    this.brushHardness = this.normalizeOpacity(hardness);
  }

  setTextColor(color: string): void {
    this.textColor = color;
  }

  setTextFont(font: string): void {
    this.textFont = font;
  }

  setTextSize(size: number): void {
    this.textSize = size;
  }

  setTextBold(bold: boolean): void {
    this.textBold = bold;
  }

  setTextItalic(italic: boolean): void {
    this.textItalic = italic;
  }

  flipHorizontal(): void {
    if (!this.hasImage) return;
    this.pushHistory();
    for (const layer of this.layers) {
      const flipped = createLayer(layer.width, layer.height, layer.name, layer.x, layer.y);
      flipped.ctx.save();
      flipped.ctx.translate(layer.width, 0);
      flipped.ctx.scale(-1, 1);
      flipped.ctx.drawImage(layer.canvas, 0, 0);
      flipped.ctx.restore();
      this.copyLayerState(layer, flipped);
      this.transformLayerMask(layer, flipped, (maskCtx, sourceMask) => {
        maskCtx.save();
        maskCtx.translate(layer.width, 0);
        maskCtx.scale(-1, 1);
        maskCtx.drawImage(sourceMask, 0, 0);
        maskCtx.restore();
      });
      updateThumbnail(flipped);
      const idx = this.layers.indexOf(layer);
      this.layers[idx] = flipped;
      if (this.activeLayerId === layer.id) this.activeLayerId = flipped.id;
    }
    this.layers = [...this.layers];
    this.triggerRender();
  }

  flipVertical(): void {
    if (!this.hasImage) return;
    this.pushHistory();
    for (const layer of this.layers) {
      const flipped = createLayer(layer.width, layer.height, layer.name, layer.x, layer.y);
      flipped.ctx.save();
      flipped.ctx.translate(0, layer.height);
      flipped.ctx.scale(1, -1);
      flipped.ctx.drawImage(layer.canvas, 0, 0);
      flipped.ctx.restore();
      this.copyLayerState(layer, flipped);
      this.transformLayerMask(layer, flipped, (maskCtx, sourceMask) => {
        maskCtx.save();
        maskCtx.translate(0, layer.height);
        maskCtx.scale(1, -1);
        maskCtx.drawImage(sourceMask, 0, 0);
        maskCtx.restore();
      });
      updateThumbnail(flipped);
      const idx = this.layers.indexOf(layer);
      this.layers[idx] = flipped;
      if (this.activeLayerId === layer.id) this.activeLayerId = flipped.id;
    }
    this.layers = [...this.layers];
    this.triggerRender();
  }

  get mergeDownUnsafe(): boolean {
    const index = this.layers.findIndex((layer) => layer.id === this.activeLayerId);
    if (index < 1) return false;
    const bottom = this.layers[index - 1];
    const top = this.layers[index];
    if (bottom.clipped || top.clipped || this.layers[index + 1]?.clipped) return true;
    if (index > 1) {
      return bottom.isAdjustment || top.isAdjustment || bottom.blendMode !== 'normal' || top.blendMode !== 'normal';
    }
    if (bottom.isAdjustment || top.isAdjustment) {
      const outside = [bottom, top].some((layer) => layer.x < 0 || layer.y < 0
        || layer.x + layer.width > this.width || layer.y + layer.height > this.height);
      return outside || this.layers.slice(index + 1).some((layer) => layer.isAdjustment);
    }
    return false;
  }

  get canMergeDown(): boolean {
    const index = this.layers.findIndex((layer) => layer.id === this.activeLayerId);
    return index >= 1 && !this.mergeDownUnsafe && !this.isDocumentEditPending;
  }

  mergeDown(): void {
    if (!this.canMergeDown) return;
    const index = this.layers.findIndex((layer) => layer.id === this.activeLayerId);
    const bottom = this.layers[index - 1];
    const top = this.layers[index];
    const remaining = this.layers.filter((_, i) => i !== index - 1 && i !== index);
    const hasAdjustment = bottom.isAdjustment || top.isAdjustment;
    const left = hasAdjustment ? 0 : Math.floor(Math.min(0, bottom.x, top.x));
    const topEdge = hasAdjustment ? 0 : Math.floor(Math.min(0, bottom.y, top.y));
    const right = hasAdjustment ? this.width : Math.ceil(Math.max(this.width, bottom.x + bottom.width, top.x + top.width));
    const bottomEdge = hasAdjustment ? this.height : Math.ceil(Math.max(this.height, bottom.y + bottom.height, top.y + top.height));
    const mergedWidth = right - left;
    const mergedHeight = bottomEdge - topEdge;
    let decodedBytes = 0;
    for (const layer of remaining) {
      decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Merged document');
      if (layer.mask) decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Merged document');
    }
    addDecodedPixelBytes(decodedBytes, mergedWidth, mergedHeight, 'Merged document');

    const merged = createLayer(mergedWidth, mergedHeight, bottom.name, left, topEdge);
    const pair = [bottom, top].map((layer) => ({ ...layer, x: layer.x - left, y: layer.y - topEdge }));
    renderComposite(merged.ctx, pair, mergedWidth, mergedHeight);
    updateThumbnail(merged);
    this.pushHistory();
    this.layers = [...this.layers.slice(0, index - 1), merged, ...this.layers.slice(index + 1)];
    this.activeLayerId = merged.id;
    this.triggerRender();
  }

  flattenAll(): void {
    if (this.layers.length <= 1) return;
    this.pushHistory();
    const flat = createLayer(this.width, this.height, 'Background', 0, 0);
    flat.ctx.drawImage(flattenToCanvas(this.layers, this.width, this.height), 0, 0);
    updateThumbnail(flat);
    this.layers = [flat];
    this.activeLayerId = flat.id;
    this.triggerRender();
  }

  copySelection(): void {
    if (!this.activeLayer || !this.selectionRect) return;
    const r = this.selectionRect;
    const layer = this.activeLayer;
    const x = Math.round(r.x - layer.x);
    const y = Math.round(r.y - layer.y);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    if (x < 0 || y < 0 || x + w > layer.width || y + h > layer.height) return;
    this.clipboard = layer.ctx.getImageData(x, y, w, h);
    this.clipboardPos = { x: r.x, y: r.y };
  }

  cutSelection(): void {
    if (!this.activeLayer || !this.selectionRect) return;
    const r = this.selectionRect;
    const layer = this.activeLayer;
    const x = Math.round(r.x - layer.x);
    const y = Math.round(r.y - layer.y);
    const w = Math.round(r.width);
    const h = Math.round(r.height);
    if (x < 0 || y < 0 || x + w > layer.width || y + h > layer.height) return;
    this.pushHistory();
    this.clipboard = layer.ctx.getImageData(x, y, w, h);
    this.clipboardPos = { x: r.x, y: r.y };
    layer.ctx.clearRect(x, y, w, h);
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  pasteClipboard(inPlace = false): void {
    if (!this.clipboard || !this.hasImage) return;
    validateCanvasSize(this.clipboard.width, this.clipboard.height, 'Pasted layer');
    validateLayerCount(this.layers.length + 1);
    this.validateDocumentAddition(this.clipboard.width, this.clipboard.height);
    this.pushHistory();
    const layer = createLayer(this.clipboard.width, this.clipboard.height, 'Pasted', 0, 0);
    layer.ctx.putImageData(this.clipboard, 0, 0);
    if (inPlace) {
      layer.x = Math.round(this.clipboardPos.x);
      layer.y = Math.round(this.clipboardPos.y);
    } else {
      layer.x = Math.round((this.width - this.clipboard.width) / 2);
      layer.y = Math.round((this.height - this.clipboard.height) / 2);
    }
    updateThumbnail(layer);
    this.layers = [...this.layers, layer];
    this.activeLayerId = layer.id;
    this.triggerRender();
  }

  async pasteFromClipboard(items: DataTransferItemList): Promise<void> {
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const blob = await item.getAsFile();
        if (blob) {
          await this.addImageLayer(blob);
        }
      }
    }
  }

  sampleColorAt(x: number, y: number): string | null {
    if (!this.hasImage) return null;
    const flat = flattenToCanvas(this.layers, this.width, this.height);
    const ctx = flat.getContext('2d')!;
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return null;
    const data = ctx.getImageData(px, py, 1, 1).data;
    const hex = '#' + [data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    return hex;
  }

  floodFillAt(x: number, y: number): void {
    if (!this.activeLayer) return;
    const layer = this.activeLayer;
    const localX = Math.round(x - layer.x);
    const localY = Math.round(y - layer.y);
    if (localX < 0 || localY < 0 || localX >= layer.width || localY >= layer.height) return;
    this.pushHistory();
    const imageData = layer.ctx.getImageData(0, 0, layer.width, layer.height);
    const fillRgba = hexToRgba(this.brushColor, 255);
    floodFill(imageData, localX, localY, fillRgba, this.fillTolerance);
    layer.ctx.putImageData(imageData, 0, 0);
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  commitGradient(drag?: { layer: Layer; start: Point; end: Point }): void {
    const layer = this.activeLayer;
    if (!layer || layer.isAdjustment || (drag && drag.layer !== layer)) return;
    const bounds = getGradientBounds(layer, this.selectionRect);
    if (!bounds) return;

    let axis = getGradientAxis(bounds, this.gradientAngle);
    if (drag) {
      if (drag.start.x === drag.end.x && drag.start.y === drag.end.y) return;
      axis = {
        start: { x: drag.start.x - layer.x, y: drag.start.y - layer.y },
        end: { x: drag.end.x - layer.x, y: drag.end.y - layer.y },
      };
    }

    const { start, end } = axis;
    const { ctx } = layer;
    const gradient = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
    gradient.addColorStop(0, this.gradientStartColor);
    gradient.addColorStop(1, this.gradientEndColor);

    this.pushHistory();
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.restore();
    if (drag) this.setGradientAngle(Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI);
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  magicWandAt(x: number, y: number): void {
    if (!this.activeLayer) return;
    const layer = this.activeLayer;
    const localX = Math.round(x - layer.x);
    const localY = Math.round(y - layer.y);
    if (localX < 0 || localY < 0 || localX >= layer.width || localY >= layer.height) return;
    const imageData = layer.ctx.getImageData(0, 0, layer.width, layer.height);
    const result = magicWandSelect(imageData, localX, localY, this.wandTolerance);
    if (result.bounds) {
      this.setSelectionRect({
        x: result.bounds.x + layer.x,
        y: result.bounds.y + layer.y,
        width: result.bounds.w,
        height: result.bounds.h,
      });
    } else {
      this.selectionRect = null;
    }
    this.triggerRender();
  }

  commitText(text: string, x: number, y: number): void {
    if (!this.activeLayer || !text) return;
    const lines = text.split('\n');
    if (text.length > LIMITS.maxTextLength || lines.length > LIMITS.maxTextLines) {
      toast.error(i18n.t('toast.textLimit', {
        characters: LIMITS.maxTextLength.toLocaleString(i18n.locale),
        lines: LIMITS.maxTextLines,
      }));
      return;
    }
    this.pushHistory();
    const layer = this.activeLayer;
    const style = `${this.textItalic ? 'italic ' : ''}${this.textBold ? 'bold ' : ''}${this.textSize}px ${this.textFont}`;
    layer.ctx.font = style;
    layer.ctx.fillStyle = this.textColor;
    layer.ctx.textBaseline = 'top';
    for (let i = 0; i < lines.length; i++) {
      layer.ctx.fillText(lines[i], x - layer.x, y - layer.y + i * this.textSize * 1.2);
    }
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  commitShape(start: Point, end: Point, shiftKey: boolean): void {
    if (!this.activeLayer) return;
    this.pushHistory();
    const layer = this.activeLayer;
    const sx = start.x - layer.x;
    const sy = start.y - layer.y;
    let ex = end.x - layer.x;
    let ey = end.y - layer.y;

    if (shiftKey && this.tool !== 'line') {
      const size = Math.max(Math.abs(ex - sx), Math.abs(ey - sy));
      ex = sx + Math.sign(ex - sx) * size;
      ey = sy + Math.sign(ey - sy) * size;
    }

    const ctx = layer.ctx;
    ctx.save();
    ctx.fillStyle = this.brushColor;
    ctx.strokeStyle = this.brushColor;
    ctx.lineWidth = this.shapeStrokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (this.tool === 'rectangle') {
      const x = Math.min(sx, ex);
      const y = Math.min(sy, ey);
      const w = Math.abs(ex - sx);
      const h = Math.abs(ey - sy);
      const r = Math.min(this.shapeCornerRadius, w / 2, h / 2);
      ctx.beginPath();
      if (r > 0) {
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
      } else {
        ctx.rect(x, y, w, h);
      }
      if (this.shapeMode === 'fill') ctx.fill();
      else ctx.stroke();
    } else if (this.tool === 'ellipse') {
      const cx = (sx + ex) / 2;
      const cy = (sy + ey) / 2;
      const rx = Math.abs(ex - sx) / 2;
      const ry = Math.abs(ey - sy) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (this.shapeMode === 'fill') ctx.fill();
      else ctx.stroke();
    } else if (this.tool === 'line') {
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      if (shiftKey) {
        const dx = ex - sx;
        const dy = ey - sy;
        const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.sqrt(dx * dx + dy * dy);
        ctx.lineTo(sx + Math.cos(angle) * len, sy + Math.sin(angle) * len);
      } else {
        ctx.lineTo(ex, ey);
      }
      ctx.stroke();
    }

    ctx.restore();
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  setZoom(zoom: number, cx: number, cy: number): void {
    this.viewport.setZoom(zoom, cx, cy);
    this.zoom = this.viewport.zoom;
  }

  setPan(x: number, y: number): void {
    this.viewport.panX = x;
    this.viewport.panY = y;
  }

  applyCrop(x: number, y: number, w: number, h: number): void {
    if (w <= 0 || h <= 0) return;
    validateCanvasSize(w, h, 'Crop');
    this.validateUniformDocument(w, h, 'Cropped document');
    this.pushHistory();
    const newLayers: Layer[] = [];
    for (const layer of this.layers) {
      const newLayer = createLayer(w, h, layer.name, 0, 0);
      newLayer.ctx.drawImage(
        layer.canvas,
        x - layer.x, y - layer.y, w, h,
        0, 0, w, h,
      );
      this.copyLayerState(layer, newLayer);
      this.transformLayerMask(layer, newLayer, (maskCtx, sourceMask) => {
        maskCtx.drawImage(sourceMask, x - layer.x, y - layer.y, w, h, 0, 0, w, h);
      });
      newLayer.x = 0;
      newLayer.y = 0;
      updateThumbnail(newLayer);
      newLayers.push(newLayer);
    }
    this.layers = newLayers;
    this.width = w;
    this.height = h;
    this.viewport.setCanvasSize(w, h);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  resizeCanvas(newWidth: number, newHeight: number): void {
    if (newWidth <= 0 || newHeight <= 0) return;
    validateCanvasSize(newWidth, newHeight, 'Resize');
    this.validateUniformDocument(newWidth, newHeight, 'Resized document');
    this.pushHistory();
    const scaleX = newWidth / this.width;
    const scaleY = newHeight / this.height;
    for (const layer of this.layers) {
      const resized = createLayer(newWidth, newHeight, layer.name, 0, 0);
      resized.ctx.imageSmoothingEnabled = true;
      resized.ctx.imageSmoothingQuality = 'high';
      resized.ctx.drawImage(
        layer.canvas,
        0, 0, layer.width, layer.height,
        layer.x * scaleX, layer.y * scaleY,
        layer.width * scaleX, layer.height * scaleY,
      );
      this.copyLayerState(layer, resized);
      this.transformLayerMask(layer, resized, (maskCtx, sourceMask) => {
        maskCtx.drawImage(
          sourceMask,
          0, 0, layer.width, layer.height,
          layer.x * scaleX, layer.y * scaleY,
          layer.width * scaleX, layer.height * scaleY,
        );
      });
      updateThumbnail(resized);
      const idx = this.layers.indexOf(layer);
      this.layers[idx] = resized;
      if (this.activeLayerId === layer.id) this.activeLayerId = resized.id;
    }
    this.layers = [...this.layers];
    this.width = newWidth;
    this.height = newHeight;
    this.viewport.setCanvasSize(newWidth, newHeight);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  rotate90(clockwise: boolean): void {
    if (!this.hasImage) return;
    const newW = this.height;
    const newH = this.width;
    validateCanvasSize(newW, newH, 'Rotated canvas');
    this.validateUniformDocument(newW, newH, 'Rotated document');
    this.pushHistory();
    const newLayers: Layer[] = [];
    for (const layer of this.layers) {
      const rotated = createLayer(newW, newH, layer.name, 0, 0);
      const ctx = rotated.ctx;
      ctx.save();
      if (clockwise) {
        ctx.translate(newW, 0);
        ctx.rotate(Math.PI / 2);
      } else {
        ctx.translate(0, newH);
        ctx.rotate(-Math.PI / 2);
      }
      ctx.drawImage(layer.canvas, layer.x, layer.y);
      ctx.restore();
      this.copyLayerState(layer, rotated);
      this.transformLayerMask(layer, rotated, (maskCtx, sourceMask) => {
        maskCtx.save();
        if (clockwise) {
          maskCtx.translate(newW, 0);
          maskCtx.rotate(Math.PI / 2);
        } else {
          maskCtx.translate(0, newH);
          maskCtx.rotate(-Math.PI / 2);
        }
        maskCtx.drawImage(sourceMask, layer.x, layer.y);
        maskCtx.restore();
      });
      updateThumbnail(rotated);
      newLayers.push(rotated);
    }
    this.layers = newLayers;
    this.width = newW;
    this.height = newH;
    this.viewport.setCanvasSize(newW, newH);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  rotateCanvas(degrees: number): void {
    if (!this.hasImage || degrees === 0) return;
    const rad = (degrees * Math.PI) / 180;
    const absSin = Math.abs(Math.sin(rad));
    const absCos = Math.abs(Math.cos(rad));
    const newW = Math.round(this.width * absCos + this.height * absSin);
    const newH = Math.round(this.width * absSin + this.height * absCos);
    validateCanvasSize(newW, newH, 'Rotated canvas');
    this.validateUniformDocument(newW, newH, 'Rotated document');
    this.pushHistory();
    const newLayers: Layer[] = [];
    for (const layer of this.layers) {
      const rotated = createLayer(newW, newH, layer.name, 0, 0);
      const ctx = rotated.ctx;
      ctx.save();
      ctx.translate(newW / 2, newH / 2);
      ctx.rotate(rad);
      ctx.translate(-this.width / 2, -this.height / 2);
      ctx.drawImage(layer.canvas, layer.x, layer.y);
      ctx.restore();
      this.copyLayerState(layer, rotated);
      this.transformLayerMask(layer, rotated, (maskCtx, sourceMask) => {
        maskCtx.save();
        maskCtx.translate(newW / 2, newH / 2);
        maskCtx.rotate(rad);
        maskCtx.translate(-this.width / 2, -this.height / 2);
        maskCtx.drawImage(sourceMask, layer.x, layer.y);
        maskCtx.restore();
      });
      updateThumbnail(rotated);
      newLayers.push(rotated);
    }
    this.layers = newLayers;
    this.width = newW;
    this.height = newH;
    this.viewport.setCanvasSize(newW, newH);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
  }

  rotateLayer(degrees: number): void {
    if (!this.activeLayer || degrees === 0) return;
    const layer = this.activeLayer;
    const rad = (degrees * Math.PI) / 180;
    const absSin = Math.abs(Math.sin(rad));
    const absCos = Math.abs(Math.cos(rad));
    const newW = Math.round(layer.width * absCos + layer.height * absSin);
    const newH = Math.round(layer.width * absSin + layer.height * absCos);
    validateCanvasSize(newW, newH, 'Rotated layer');
    this.validateLayerReplacement(layer.id, newW, newH);
    this.pushHistory();
    const rotated = createLayer(newW, newH, layer.name, layer.x, layer.y);
    rotated.ctx.save();
    rotated.ctx.translate(newW / 2, newH / 2);
    rotated.ctx.rotate(rad);
    rotated.ctx.translate(-layer.width / 2, -layer.height / 2);
    rotated.ctx.drawImage(layer.canvas, 0, 0);
    rotated.ctx.restore();
    this.copyLayerState(layer, rotated);
    this.transformLayerMask(layer, rotated, (maskCtx, sourceMask) => {
      maskCtx.save();
      maskCtx.translate(newW / 2, newH / 2);
      maskCtx.rotate(rad);
      maskCtx.translate(-layer.width / 2, -layer.height / 2);
      maskCtx.drawImage(sourceMask, 0, 0);
      maskCtx.restore();
    });
    updateThumbnail(rotated);
    const idx = this.layers.indexOf(layer);
    this.layers[idx] = rotated;
    this.layers = [...this.layers];
    this.triggerRender();
  }

  applyAdjustmentsLive(adj: AdjustmentValues): void {
    if (!this.activeLayer) return;
    const layer = this.activeLayer as LayerWithOriginal;
    if (!layer._originalImageData) {
      layer._originalImageData = layer.ctx.getImageData(0, 0, layer.width, layer.height);
    }
    this.changeVersion++;
    const adjusted = applyAdjustments(layer._originalImageData, adj);
    layer.ctx.putImageData(adjusted, 0, 0);
    layer.revision++;
    updateThumbnail(layer);
    this.triggerRender();
  }

  resetAdjustments(): void {
    if (!this.activeLayer) return;
    const layer = this.activeLayer as LayerWithOriginal;
    if (layer._originalImageData) {
      this.changeVersion++;
      layer.ctx.putImageData(layer._originalImageData, 0, 0);
      layer._originalImageData = null;
      layer.revision++;
      updateThumbnail(layer);
      this.triggerRender();
    }
    this.adjustments = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
  }

  commitAdjustments(): void {
    if (!this.activeLayer) return;
    const layer = this.activeLayer as LayerWithOriginal;
    if (layer._originalImageData) {
      const adjusted = layer.ctx.getImageData(0, 0, layer.width, layer.height);
      layer.ctx.putImageData(layer._originalImageData, 0, 0);
      layer._originalImageData = null;
      this.pushHistory();
      layer.ctx.putImageData(adjusted, 0, 0);
      layer.revision++;
      updateThumbnail(layer);
      this.triggerRender();
    }
    this.adjustments = { brightness: 0, contrast: 0, saturation: 0, hue: 0, temperature: 0, vibrance: 0, exposure: 0, highlights: 0, shadows: 0 };
  }

  async applyFilterPreset(id: string): Promise<'applied' | 'discarded' | 'skipped'> {
    const layer = this.activeLayer;
    const preset = FILTER_PRESETS.find((candidate) => candidate.id === id);
    if (!layer || !preset || !this.canApplyFilter || this.gestureHistory) return 'skipped';

    const readPixels = () => layer.ctx.getImageData(0, 0, layer.width, layer.height);
    let image = readPixels();
    let usedWorker = false;
    try {
      if (shouldUseFilterWorker(id, layer.width, layer.height)) {
        this.pendingFilter = id;
        const generation = this.filterGeneration;
        const revision = layer.revision;
        const isCurrent = () =>
          this.filterGeneration === generation && this.activeLayer === layer && layer.revision === revision;

        const width = image.width;
        const height = image.height;
        const colorSpace = image.colorSpace;
        const pixels = await runFilterInWorker(id, image).catch((error: unknown) => {
          if (isCurrent()) throw error;
          return null;
        });
        if (!isCurrent()) return 'discarded';
        if (pixels) {
          image = new ImageData(new Uint8ClampedArray(pixels), width, height, { colorSpace });
          usedWorker = true;
        } else if (image.data.byteLength === 0) {
          // A worker startup error may arrive after the source buffer was transferred.
          image = readPixels();
        }
      }

      if (!usedWorker) preset.apply(image.data, image.width, image.height);
      this.pushHistory();
      layer.ctx.putImageData(image, 0, 0);
      layer.revision++;
      updateThumbnail(layer);
      this.triggerRender();
      return 'applied';
    } finally {
      this.pendingFilter = null;
    }
  }

  async saveProject(): Promise<number> {
    if (this.isDocumentEditPending) throw new Error(i18n.t('autosave.finishEdit'));
    const version = this.changeVersion;
    const document = this.documentVersion;
    const activeLayerId = this.activeLayerId;
    const job = startProjectSave(this.layers, this.width, this.height, activeLayerId);
    const saved = job && await job;
    let format: number;
    if (saved) {
      await downloadProjectBlob(saved.blob);
      format = saved.version;
    } else {
      // A failed worker may have yielded to edits. Never silently recapture
      // newer pixels (or a different document) for the original Save click.
      if (job) this.assertUnchanged(version);
      const project = await exportProject(this.layers, this.width, this.height, activeLayerId);
      await downloadProject(project);
      format = project.version;
    }
    if (version === this.changeVersion && document === this.documentVersion) this.isDirty = false;
    return format;
  }

  async loadProject(file: File): Promise<void> {
    const version = this.changeVersion;
    const project = await loadProjectFile(file);
    this.assertUnchanged(version);
    await this.replaceFromProject(project, version, false);
  }

  async recoverySnapshot(): Promise<ProjectFile | null> {
    if (!this.hasImage || !this.layers.length || this.isDocumentEditPending) return null;
    return exportProject(this.layers, this.width, this.height, this.activeLayerId);
  }

  async restoreAutosave(project: ProjectFile | BitmapRecovery): Promise<void> {
    await this.replaceFromProject(project, this.changeVersion, true);
  }

  private async replaceFromProject(project: ProjectFile | BitmapRecovery, version: number, dirty: boolean): Promise<void> {
    const result = await importProject(project);
    try {
      this.assertUnchanged(version);
      // Later decodes can invalidate an earlier layer. Reject before history
      // preparation, which can clear both stacks for an oversized document.
      this.layers.forEach(assertLayerContext);
      result.layers.forEach(assertLayerContext);
      if (this.prepareHistoryCapture()) {
        const outgoing = this.captureSnapshot(true);
        // The readback itself can lose a context. Check both documents again
        // before appending the Undo entry, which would also clear Redo.
        this.layers.forEach(assertLayerContext);
        result.layers.forEach(assertLayerContext);
        this.appendHistorySnapshot(outgoing);
      }
    } catch (error) {
      releaseLayerCanvases(result.layers);
      throw error;
    }
    this.replaceAllLayers(result.layers);
    this.width = result.width;
    this.height = result.height;
    this.activeLayerId = result.activeLayerId;
    this.viewport.setCanvasSize(this.width, this.height);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.replaceDocument(dirty);
    this.triggerRender();
  }

  render(ctx: CanvasRenderingContext2D, vw: number, vh: number): void {
    ctx.fillStyle = '#181825';
    ctx.fillRect(0, 0, vw, vh);

    if (!this.hasImage) return;

    const vp = this.viewport;
    const cw = this.width * vp.zoom;
    const ch = this.height * vp.zoom;
    const cx = vp.panX;
    const cy = vp.panY;

    ctx.save();
    ctx.fillStyle = '#313244';
    ctx.fillRect(cx, cy, cw, ch);
    ctx.restore();

    ctx.save();
    ctx.translate(vp.panX, vp.panY);
    ctx.scale(vp.zoom, vp.zoom);
    renderComposite(ctx, this.layers, this.width, this.height);
    ctx.restore();

    ctx.strokeStyle = '#89b4fa';
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - 0.5, cy - 0.5, cw + 1, ch + 1);
  }

  private pushHistory(changed = true): void {
    if (!this.finalizingPreviews) this.finishPendingPreviews();
    if (changed) this.markDocumentChanged();
    if (this.gestureHistory) this.endGestureHistory(this.gestureHistory.token, true);
    if (!this.prepareHistoryCapture()) return;
    this.appendHistorySnapshot(this.captureSnapshot());
  }

  private appendHistorySnapshot(snapshot: HistorySnapshot): void {
    this.clearRedo();
    this.history.push(snapshot);
    this.historyBytes += this.estimateSnapshotBytes(snapshot);
    this.trimHistory();
    this.updateHistoryFlags();
  }

  private captureSnapshot(projectReplacement = false, options: { touchLayer?: Layer; forRedo?: boolean } = {}): HistorySnapshot {
    const reuseMaskReadback = projectReplacement && options.forRedo === true;
    const recent = projectReplacement ? this.history.slice(-PROJECT_HISTORY_LOOKBACK).reverse() : [];
    return {
      documentId: this.documentId,
      projectReplacement,
      layers: this.layers.map((l) => {
        const large = estimatePixelBytes(l.width, l.height) >= PROJECT_HISTORY_MIN_PLANE_BYTES;
        const candidates = large
          ? recent.flatMap((snapshot) => snapshot.layers.filter((layer) =>
            layer.id === l.id && layer.width === l.width && layer.height === l.height,
          ))
          : [];
        return {
          id: l.id,
          name: l.name,
          data: large && projectReplacement
            ? captureHistoryPaint(l.ctx, l.width, l.height, candidates.map((layer) => layer.data))
            : l.ctx.getImageData(0, 0, l.width, l.height),
          x: l.x,
          y: l.y,
          width: l.width,
          height: l.height,
          opacity: l.opacity,
          visible: l.visible,
          blendMode: l.blendMode,
          clipped: l.clipped,
          clippingPassThrough: l.clippingPassThrough,
          maskData: l.maskCtx
            ? captureHistoryMask(l.maskCtx, l.width, l.height, candidates.map((layer) => layer.maskData), large && l !== options.touchLayer, reuseMaskReadback)
            : null,
          maskEnabled: l.maskEnabled,
          isAdjustment: l.isAdjustment,
          adjustmentVersion: l.adjustmentVersion,
          adjustmentValues: l.adjustmentValues ? { ...l.adjustmentValues } : null,
        };
      }),
      activeLayerId: this.activeLayerId,
      canvasWidth: this.width,
      canvasHeight: this.height,
    };
  }

  undo(): void {
    if (this.shapePreviewActive) return;
    if (this.gestureHistory) this.endGestureHistory(this.gestureHistory.token, true);
    const previous = this.history.at(-1);
    if (!previous) return;
    if (!this.prepareHistoryCapture()) return;
    const current = this.swapHistorySnapshot(previous, true);
    if (!current) return;
    this.history.pop();
    this.historyBytes -= this.estimateSnapshotBytes(previous);
    this.redoStack.push(current);
    this.redoBytes += this.estimateSnapshotBytes(current);
    this.trimRedo();
    this.markDocumentChanged();
    this.updateHistoryFlags();
    if (previous.projectReplacement) releaseConsumedPaint(previous, this.history, this.redoStack);
  }

  redo(): void {
    if (this.shapePreviewActive) return;
    if (this.gestureHistory) this.endGestureHistory(this.gestureHistory.token, true);
    const next = this.redoStack.at(-1);
    if (!next) return;
    if (!this.prepareHistoryCapture()) return;

    const beforeRedo = this.swapHistorySnapshot(next, false);
    if (!beforeRedo) return;
    this.redoStack.pop();
    this.redoBytes -= this.estimateSnapshotBytes(next);
    this.history.push(beforeRedo);
    this.historyBytes += this.estimateSnapshotBytes(beforeRedo);
    this.markDocumentChanged();
    this.trimHistory();
    this.updateHistoryFlags();
    if (next.projectReplacement) releaseConsumedPaint(next, this.history, this.redoStack);
  }

  private swapHistorySnapshot(snap: HistorySnapshot, forRedo: boolean): HistorySnapshot | undefined {
    const restored: Layer[] = [];
    let pendingMask: CanvasRenderingContext2D | undefined;
    let maskCanvas: HTMLCanvasElement | undefined;
    let outgoing: HistorySnapshot;
    try {
      // Rebuild one large mask before allocating paint or reading the live
      // pixels. Avoid holding every layer's mask across that capture.
      const firstMasked = snap.projectReplacement ? snap.layers.find(s =>
        s.maskData && estimatePixelBytes(s.width, s.height) >= PROJECT_HISTORY_MIN_PLANE_BYTES,
      ) : undefined;
      if (firstMasked?.maskData) {
        maskCanvas = document.createElement('canvas');
        pendingMask = restoreHistoryMask(maskCanvas, firstMasked.maskData);
      }
      outgoing = this.captureSnapshot(snap.projectReplacement, { forRedo });
      for (const s of snap.layers) {
        const layer = createLayer(s.width, s.height, s.name, s.x, s.y);
        restored.push(layer);
        layer.id = s.id;
        putHistoryPlane(layer.ctx, s.data);
        layer.opacity = s.opacity;
        layer.visible = s.visible;
        layer.blendMode = s.blendMode;
        layer.clipped = s.clipped;
        layer.clippingPassThrough = s.clippingPassThrough;
        if (s.maskData) {
          if (s === firstMasked && maskCanvas && pendingMask) {
            layer.mask = maskCanvas;
            layer.maskCtx = pendingMask;
            maskCanvas = undefined;
          } else {
            layer.mask = document.createElement('canvas');
            layer.maskCtx = restoreHistoryMask(layer.mask, s.maskData);
          }
          layer.maskEnabled = s.maskEnabled;
        }
        layer.adjustmentVersion = s.adjustmentVersion;
        if (s.isAdjustment) {
          layer.isAdjustment = true;
          layer.adjustmentValues = s.adjustmentValues ? { ...s.adjustmentValues } : null;
        }
        updateThumbnail(layer);
      }
      // Canvas reads and writes can silently fail on a lost context. Neither
      // the new document nor the other stack may receive those pixels.
      this.layers.forEach(assertLayerContext);
      restored.forEach(assertLayerContext);
    } catch {
      // Only staging can be retried safely. Keep the live document and both
      // stacks in place instead of sending a canvas failure to the reload screen.
      if (maskCanvas) maskCanvas.width = maskCanvas.height = 0;
      releaseLayerCanvases(restored);
      toast.error(i18n.t('toast.historyFailed'));
      return;
    }
    if (this.documentId !== snap.documentId) {
      this.documentId = snap.documentId;
      this.documentVersion++;
    }
    this.replaceAllLayers(restored);
    this.activeLayerId = snap.activeLayerId;
    if (!this.isPaintingMask) this.maskPaintLayerId = null;
    this.width = snap.canvasWidth;
    this.height = snap.canvasHeight;
    this.viewport.setCanvasSize(this.width, this.height);
    this.viewport.fitToScreen();
    this.zoom = this.viewport.zoom;
    this.triggerRender();
    return outgoing;
  }

  private updateHistoryFlags(): void {
    this.canUndo = !this.shapePreviewActive && this.history.length > 0;
    this.canRedo = !this.shapePreviewActive && this.redoStack.length > 0;
  }

  private estimateSnapshotBytes(snapshot: HistorySnapshot): number {
    // Count each entry at its full logical size to keep history depth consistent.
    return snapshot.layers.reduce((sum, layer) => {
      const layerBytes = estimatePixelBytes(layer.width, layer.height);
      return sum + layerBytes + (layer.maskData ? layerBytes : 0);
    }, 0);
  }

  private estimateCurrentSnapshotBytes(): number {
    return this.layers.reduce((sum, layer) => {
      const layerBytes = estimatePixelBytes(layer.width, layer.height);
      return sum + layerBytes + (layer.mask ? layerBytes : 0);
    }, 0);
  }

  private prepareHistoryCapture(): boolean {
    if (this.estimateCurrentSnapshotBytes() <= LIMITS.maxHistoryBytes) return true;

    this.history = [];
    this.historyBytes = 0;
    this.clearRedo();
    this.updateHistoryFlags();
    toast.info(i18n.t('toast.historyCleared'));
    return false;
  }

  private validateDocumentLayers(layers: readonly Layer[], label = 'Document'): void {
    let decodedBytes = 0;
    for (const layer of layers) {
      decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, label);
      if (layer.mask) {
        decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, label);
      }
    }
  }

  private validateDocumentAddition(
    width: number,
    height: number,
    includeMask = false,
    maskOnly = false,
  ): void {
    let decodedBytes = 0;
    for (const layer of this.layers) {
      decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Document');
      if (layer.mask) {
        decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Document');
      }
    }
    if (!maskOnly) decodedBytes = addDecodedPixelBytes(decodedBytes, width, height, 'Document');
    if (includeMask) addDecodedPixelBytes(decodedBytes, width, height, 'Document');
  }

  private validateUniformDocument(width: number, height: number, label: string): void {
    let decodedBytes = 0;
    for (const layer of this.layers) {
      decodedBytes = addDecodedPixelBytes(decodedBytes, width, height, label);
      if (layer.mask) decodedBytes = addDecodedPixelBytes(decodedBytes, width, height, label);
    }
  }

  private validateLayerReplacement(layerId: string, width: number, height: number): void {
    let decodedBytes = 0;
    for (const layer of this.layers) {
      const isReplacement = layer.id === layerId;
      decodedBytes = addDecodedPixelBytes(
        decodedBytes,
        isReplacement ? width : layer.width,
        isReplacement ? height : layer.height,
        'Document',
      );
      if (layer.mask) {
        decodedBytes = addDecodedPixelBytes(
          decodedBytes,
          isReplacement ? width : layer.width,
          isReplacement ? height : layer.height,
          'Document',
        );
      }
    }
  }

  private copyLayerState(source: Layer, target: Layer): void {
    target.id = source.id;
    target.opacity = source.opacity;
    target.visible = source.visible;
    target.blendMode = source.blendMode;
    target.clipped = source.clipped;
    target.clippingPassThrough = source.clippingPassThrough;
    target.isAdjustment = source.isAdjustment;
    target.adjustmentVersion = source.adjustmentVersion;
    target.adjustmentValues = source.adjustmentValues ? { ...source.adjustmentValues } : null;
    target.maskEnabled = source.maskEnabled;
    target.revision = source.revision + 1;
  }

  private transformLayerMask(
    source: Layer,
    target: Layer,
    draw: (ctx: CanvasRenderingContext2D, sourceMask: HTMLCanvasElement) => void,
  ): void {
    if (!source.mask) return;
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = target.width;
    maskCanvas.height = target.height;
    const maskCtx = maskCanvas.getContext('2d')!;
    draw(maskCtx, source.mask);
    target.mask = maskCanvas;
    target.maskCtx = maskCtx;
    target.maskEnabled = source.maskEnabled;
  }

  private trimHistory(): void {
    while (this.history.length > LIMITS.maxHistorySteps) {
      const removed = this.history.shift()!;
      this.historyBytes -= this.estimateSnapshotBytes(removed);
    }

    while (this.history.length > 0 && this.historyBytes > LIMITS.maxHistoryBytes) {
      const removed = this.history.shift()!;
      this.historyBytes -= this.estimateSnapshotBytes(removed);
    }
  }

  private trimRedo(): void {
    while (this.redoStack.length > LIMITS.maxHistorySteps) {
      const removed = this.redoStack.shift()!;
      this.redoBytes -= this.estimateSnapshotBytes(removed);
    }

    while (this.redoStack.length > 0 && this.redoBytes > LIMITS.maxHistoryBytes) {
      const removed = this.redoStack.shift()!;
      this.redoBytes -= this.estimateSnapshotBytes(removed);
    }
  }

  private clearRedo(): void {
    this.redoStack = [];
    this.redoBytes = 0;
  }

  private normalizeOpacity(opacity: number): number {
    if (!Number.isFinite(opacity)) return 1;
    return Math.min(1, Math.max(0, opacity));
  }
}

export const editor = new EditorStore();
