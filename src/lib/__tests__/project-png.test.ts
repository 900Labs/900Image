import { describe, expect, it, vi } from 'vitest';
import { restoreRgbaPng } from '../utils/project-png';
import { bytesToDataUrl } from './binary-fixtures';

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const filtered = [
  0, 199, 0, 0, 128, 255, 255, 255, 0,
  1, 106, 225, 199, 128, 98, 151, 57, 65,
  2, 189, 24, 107, 125, 61, 108, 1, 79,
  3, 81, 171, 148, 218, 174, 176, 5, 193,
  4, 119, 216, 84, 40, 70, 100, 76, 43,
];
const expected = [
  199, 0, 0, 128, 255, 255, 255, 0,
  106, 225, 199, 128, 204, 120, 0, 193,
  39, 249, 50, 253, 9, 228, 1, 16,
  100, 39, 173, 88, 228, 53, 92, 245,
  219, 255, 1, 128, 42, 99, 77, 32,
];

function chunk(type: string, data = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const content = Uint8Array.from([...new TextEncoder().encode(type), ...data]);
  let crc = ~0;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return Uint8Array.from([...uint32s([data.length]), ...content, ...uint32s([~crc])]);
}

function uint32s(values: number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return bytes;
}

function pngUrl(...chunks: Uint8Array[]): string {
  return bytesToDataUrl(Uint8Array.from([...signature, ...chunks.flatMap((part) => [...part])]), 'image/png');
}

function header({ width = 2, height = 5, depth = 8, type = 6, interlace = 0 } = {}): Uint8Array<ArrayBuffer> {
  return chunk('IHDR', Uint8Array.of(...uint32s([width, height]), depth, type, 0, 0, interlace));
}

async function deflate(values: number[]): Promise<Uint8Array<ArrayBuffer>> {
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(Uint8Array.from(values));
      controller.close();
    },
  });
  return new Uint8Array(await new Response(input.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

function context() {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 5;
  const ctx = canvas.getContext('2d')!;
  const putImageData = vi.spyOn(ctx, 'putImageData');
  return { ctx, putImageData };
}

const [compressed, invalidFilter, shortScanline, excess] = await Promise.all([
  deflate(filtered), deflate([5, ...filtered.slice(1)]), deflate(filtered.slice(0, -1)), deflate([...filtered, 0]),
]);
const idat = chunk('IDAT', compressed);
const end = chunk('IEND');
const text = chunk('tEXt', new TextEncoder().encode('Software\0fixture'));

describe('project PNG pixel restoration', () => {
  it('preserves low-alpha RGBA through all five filters and split IDAT chunks', async () => {
    const url = pngUrl(
      header(), chunk('sBIT', Uint8Array.of(8, 8, 8, 8)), chunk('sRGB', Uint8Array.of(0)),
      chunk('gAMA', uint32s([45455])), chunk('cHRM', uint32s([31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000])),
      chunk('IDAT', compressed.subarray(0, 3)), chunk('IDAT'), chunk('IDAT', compressed.subarray(3)),
      text, chunk('deBG', new TextEncoder().encode('0123456789ABCDEF')), end,
    );
    const { ctx, putImageData } = context();
    await expect(restoreRgbaPng(ctx, url)).resolves.toBe(true);
    expect(putImageData).toHaveBeenCalledOnce();
    const [image, x, y] = putImageData.mock.calls[0];
    expect([x, y, image.width, image.height]).toEqual([0, 0, 2, 5]);
    expect([...image.data]).toEqual(expected);
  });

  it('keeps every saved channel and alpha pair stable on canvases that round up', async () => {
    const scanlines = [];
    for (let alpha = 0; alpha < 256; alpha++) {
      scanlines.push(0);
      for (let value = 0; value < 256; value++) {
        const stored = Math.ceil(value * alpha / 255);
        const saved = alpha ? Math.round(stored * 255 / alpha) : 0;
        scanlines.push(saved, saved, saved, alpha);
      }
    }
    const url = pngUrl(header({ width: 256, height: 256 }), chunk('IDAT', await deflate(scanlines)), end);
    const { ctx, putImageData } = context();
    ctx.canvas.width = ctx.canvas.height = 256;
    await expect(restoreRgbaPng(ctx, url, 'rounds-up')).resolves.toBe(true);
    const { data } = putImageData.mock.calls[0][0];
    for (let i = 0; i < data.length; i += 4) {
      const alpha = Math.floor(i / (256 * 4));
      const value = (i / 4) % 256;
      const stored = Math.ceil(value * alpha / 255);
      if (data[i + 3] !== alpha || data[i] !== data[i + 1] || data[i] !== data[i + 2]
        || Math.ceil(data[i] * alpha / 255) !== stored) {
        throw new Error(`Channel ${value} at alpha ${alpha} did not survive the write`);
      }
    }
  });

  it.each([
    ['different dimensions', pngUrl(header({ width: 3 }), idat, end)],
    ['indexed pixels', pngUrl(header({ type: 3 }), idat, end)],
    ['interlaced pixels', pngUrl(header({ interlace: 1 }), idat, end)],
    ['16-bit pixels', pngUrl(header({ depth: 16 }), idat, end)],
    ['embedded ICC profile', pngUrl(header(), chunk('iCCP', Uint8Array.of(1)), idat, end)],
    ['another gamma', pngUrl(header(), chunk('gAMA', uint32s([100000])), idat, end)],
    ['duplicate color chunk', pngUrl(header(), chunk('sRGB', Uint8Array.of(0)), chunk('sRGB', Uint8Array.of(0)), idat, end)],
    ['misplaced color chunk', pngUrl(header(), idat, chunk('sRGB', Uint8Array.of(0)), end)],
    ['incorrect CRC', pngUrl(header(), idat.map((value, i) => i === 8 ? value ^ 1 : value), end)],
    ['interrupted IDAT', pngUrl(header(), chunk('IDAT'), text, idat, end)],
    ['misplaced Firefox metadata', pngUrl(header(), chunk('deBG', new Uint8Array(16)), idat, end)],
    ['unexpected Firefox metadata length', pngUrl(header(), idat, chunk('deBG', Uint8Array.of(1)), end)],
    ['missing IEND', pngUrl(header(), idat)],
    ['trailing chunks', pngUrl(header(), idat, end, end)],
    ['no compressed data', pngUrl(header(), chunk('IDAT'), end)],
    ['invalid deflate', pngUrl(header(), chunk('IDAT', Uint8Array.of(1, 2, 3)), end)],
    ['invalid filter', pngUrl(header(), chunk('IDAT', invalidFilter), end)],
    ['short scanline', pngUrl(header(), chunk('IDAT', shortScanline), end)],
    ['excess inflated bytes', pngUrl(header(), chunk('IDAT', excess), end)],
  ])('leaves the canvas untouched with %s', async (_label, url) => {
    const { ctx, putImageData } = context();
    await expect(restoreRgbaPng(ctx, url)).resolves.toBe(false);
    expect(putImageData).not.toHaveBeenCalled();
  });
});
