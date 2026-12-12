import { LIMITS, validateCanvasSize } from './limits';

const PNG_PREFIX = 'data:image/png;base64,';
const FEED_BYTES = 16 * 1024;
const SRGB_CHROMATICITIES = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export type RgbaWriteMode = 'direct' | 'rounds-up';

// Some browsers round translucent colors differently when drawing a decoded PNG.
// Only this canvas-generated PNG subset can be copied directly as sRGB RGBA bytes.
export async function restoreRgbaPng(ctx: CanvasRenderingContext2D, url: string, mode: RgbaWriteMode = 'direct'): Promise<boolean> {
  try {
    if (typeof DecompressionStream !== 'function' || !url.startsWith(PNG_PREFIX) || url.length > LIMITS.maxProjectFileBytes) return false;
    const { width, height } = ctx.canvas;
    validateCanvasSize(width, height);
    const bytes = decodeBase64(url.slice(PNG_PREFIX.length));
    const idat = readImageDataRegion(bytes, width, height);
    if (!idat) return false;

    const pixels = new ImageData(width, height);
    const input = streamIdat(bytes, idat.start, idat.end);
    const reader = input.pipeThrough(new DecompressionStream('deflate')).getReader();
    const scanline = new Uint8Array(width * 4 + 1);
    let rows = 0;
    let buffered = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.length > (height - rows) * scanline.length - buffered) return false;
        for (let at = 0; at < value.length;) {
          const count = Math.min(value.length - at, scanline.length - buffered);
          scanline.set(value.subarray(at, at + count), buffered);
          buffered += count;
          at += count;
          if (buffered < scanline.length) continue;
          if (!unfilterScanline(scanline, pixels.data, rows++)) return false;
          buffered = 0;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if (rows !== height) return false;
    if (mode === 'rounds-up') compensateForUpwardRounding(pixels.data);
    ctx.putImageData(pixels, 0, 0);
    return true;
  } catch {
    return false;
  }
}

// Recover the nearest premultiplied channel from the saved PNG. On canvases
// that round up on write, floor the inverse so the next save keeps that value.
function compensateForUpwardRounding(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha === 0 || alpha === 255) continue;
    for (let j = i; j < i + 3; j++) {
      const channel = Math.round(data[j] * alpha / 255);
      data[j] = Math.floor(channel * 255 / alpha);
    }
  }
}

function decodeBase64(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof Uint8Array.fromBase64 === 'function') {
    return Uint8Array.fromBase64(encoded, { lastChunkHandling: 'strict' });
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function readImageDataRegion(bytes: Uint8Array, width: number, height: number): { start: number; end: number } | null {
  if (bytes.length < 33) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return null;

  let start = 0;
  let end = 0;
  let hasCompressedData = false;
  const colorChunks = new Set<string>();
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    const data = at + 8;
    const crcAt = data + length;
    const next = crcAt + 4;
    if (next > bytes.length || !hasValidCrc(bytes, at + 4, crcAt, view.getUint32(crcAt))) return null;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);

    if (at === 8) {
      if (type !== 'IHDR' || length !== 13 || view.getUint32(data) !== width || view.getUint32(data + 4) !== height
        || view.getUint16(data + 8) !== 0x0806 || view.getUint16(data + 10) !== 0 || bytes[data + 12] !== 0) return null;
    } else if (type === 'IDAT') {
      if (start && end !== at) return null;
      if (!start) start = at;
      end = next;
      hasCompressedData ||= length > 0;
    } else if (type === 'IEND') {
      return length === 0 && next === bytes.length && hasCompressedData ? { start, end } : null;
    } else {
      switch (type) {
        case 'deBG':
          // Firefox canvas PNGs can include this metadata after the image data.
          if (!hasCompressedData || length !== 16) return null;
          break;
        case 'pHYs': case 'bKGD': case 'tIME': case 'tEXt': case 'zTXt': case 'iTXt':
          break;
        case 'sRGB': case 'sBIT': case 'gAMA': case 'cHRM':
          if (start || colorChunks.has(type) || !isSrgbChunk(type, view, data, length)) return null;
          colorChunks.add(type);
          break;
        default:
          return null;
      }
    }
    at = next;
  }
  return null;
}

function isSrgbChunk(type: string, view: DataView, at: number, length: number): boolean {
  switch (type) {
    case 'sRGB': return length === 1 && view.getUint8(at) <= 3;
    case 'sBIT': return length === 4 && view.getUint32(at) === 0x08080808;
    case 'gAMA': return length === 4 && view.getUint32(at) === 45455;
    case 'cHRM': return length === 32 && SRGB_CHROMATICITIES.every((value, i) => view.getUint32(at + i * 4) === value);
    default: return false;
  }
}

function hasValidCrc(bytes: Uint8Array, from: number, to: number, expected: number): boolean {
  let crc = 0xffffffff;
  for (let i = from; i < to; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  return ((crc ^ 0xffffffff) >>> 0) === expected;
}

function streamIdat(bytes: Uint8Array<ArrayBuffer>, start: number, end: number): ReadableStream<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let chunk = start;
  let at = start + 8;
  return new ReadableStream({
    pull(controller) {
      while (chunk < end) {
        const dataEnd = chunk + 8 + view.getUint32(chunk);
        if (at < dataEnd) {
          const next = Math.min(at + FEED_BYTES, dataEnd);
          controller.enqueue(bytes.subarray(at, next));
          at = next;
          return;
        }
        chunk = dataEnd + 4;
        at = chunk + 8;
      }
      controller.close();
    },
  });
}

function unfilterScanline(scanline: Uint8Array, pixels: Uint8ClampedArray, row: number): boolean {
  const filter = scanline[0];
  const stride = scanline.length - 1;
  const start = row * stride;
  if (filter === 0) {
    pixels.set(scanline.subarray(1), start);
    return true;
  }
  if (filter > 4) return false;
  for (let i = 0; i < stride; i++) {
    const at = start + i;
    const left = i >= 4 ? pixels[at - 4] : 0;
    const above = row > 0 ? pixels[at - stride] : 0;
    const corner = row > 0 && i >= 4 ? pixels[at - stride - 4] : 0;
    let predictor = 0;
    switch (filter) {
      case 1: predictor = left; break;
      case 2: predictor = above; break;
      case 3: predictor = (left + above) >>> 1; break;
      case 4: predictor = paeth(left, above, corner); break;
    }
    pixels[at] = (scanline[i + 1] + predictor) & 0xff;
  }
  return true;
}

function paeth(left: number, above: number, corner: number): number {
  const a = Math.abs(above - corner);
  const b = Math.abs(left - corner);
  const c = Math.abs(left + above - 2 * corner);
  if (a <= b && a <= c) return left;
  return b <= c ? above : corner;
}
