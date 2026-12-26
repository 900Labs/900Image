import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawNativeProjectPng, PROJECT_DATA_URL_PREFIX } from '../utils/project-native-png';

const repeated = 'YWJj'.repeat(1024 * 1024);
const large = `${PROJECT_DATA_URL_PREFIX}${repeated}eA`;
// PNG signature, 1×1 RGBA IHDR and the first IDAT header. The decoder owns the
// bytes after that point, so these routing tests use a mocked image decoder.
const plainPngHeader = [
  137, 80, 78, 71, 13, 10, 26, 10,
  0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
  31, 21, 196, 137,
  0, 48, 0, 2, 73, 68, 65, 84,
  120,
];

function pngHeaderUrl(header: readonly number[]): string {
  return PROJECT_DATA_URL_PREFIX + btoa(String.fromCharCode(...header));
}

const largePlainPng = `${pngHeaderUrl(plainPngHeader)}${repeated}eA`;

function nativeImage(fails = false) {
  const request = vi.fn<(url: string) => void>();
  const detach = vi.fn();
  const create = vi.fn((_blob: Blob) => 'blob:project-png');
  const revoke = vi.fn();
  const draw = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    removeAttribute = detach;

    set src(url: string) {
      request(url);
      queueMicrotask(() => { (fails ? this.onerror : this.onload)?.(); });
    }
  });
  return { ctx: { drawImage: draw } as unknown as CanvasRenderingContext2D, request, create, revoke, draw, detach };
}

function nativeBitmap() {
  const close = vi.fn();
  const bitmap: ImageBitmap = { width: 1, height: 1, close };
  const decode = vi.fn<(blob: Blob) => Promise<ImageBitmap>>().mockResolvedValue(bitmap);
  vi.stubGlobal('createImageBitmap', decode);
  return { bitmap, close, decode };
}

function observeSetFromBase64() {
  const native = Uint8Array.prototype.setFromBase64;
  const decode = vi.fn(function (this: Uint8Array, encoded: string) {
    if (native) return native.call(this, encoded);
    const binary = atob(encoded);
    const complete = binary.length <= this.length;
    const written = complete ? binary.length : this.length - this.length % 3;
    for (let i = 0; i < written; i++) this[i] = binary.charCodeAt(i);
    return { read: complete ? encoded.length : written / 3 * 4, written };
  });
  vi.stubGlobal('Uint8Array', class extends Uint8Array { setFromBase64 = decode; });
  return decode;
}

function observeAtob() {
  class ByteArray extends Uint8Array {}
  Object.defineProperty(ByteArray.prototype, 'setFromBase64', { value: undefined });
  vi.stubGlobal('Uint8Array', ByteArray);
  return vi.spyOn(globalThis, 'atob');
}

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('native project PNG drawing', () => {
  it('passes small PNGs to the original data URL loader', async () => {
    const { ctx, request, create, revoke, draw } = nativeImage();
    const { decode } = nativeBitmap();
    const url = pngHeaderUrl(plainPngHeader);
    await drawNativeProjectPng(ctx, url);
    expect(request).toHaveBeenCalledWith(url);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it('draws and closes a large decoded bitmap without creating a Blob URL', async () => {
    const { ctx, request, create, revoke, draw } = nativeImage();
    const { bitmap, close, decode } = nativeBitmap();
    await drawNativeProjectPng(ctx, largePlainPng);

    expect(decode).toHaveBeenCalledOnce();
    const [blob] = decode.mock.calls[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(plainPngHeader.length + 3 * 1024 * 1024 + 1);
    expect(draw).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0);
    expect(close).toHaveBeenCalledOnce();
    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(request).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('closes the bitmap and propagates the original draw failure', async () => {
    const { ctx, request, create, draw } = nativeImage();
    const { bitmap, close, decode } = nativeBitmap();
    const error = new Error('Bitmap draw failed');
    draw.mockImplementation(() => { throw error; });

    await expect(drawNativeProjectPng(ctx, largePlainPng)).rejects.toBe(error);
    expect(decode).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0);
    expect(close).toHaveBeenCalledOnce();
    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(request).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['throws', 'rejects'] as const)('uses the Blob URL image loader when bitmap decoding %s', async (failure) => {
    const { ctx, request, create, revoke, draw, detach } = nativeImage();
    const { close, decode } = nativeBitmap();
    const error = new Error('Bitmap decode failed');
    if (failure === 'throws') decode.mockImplementationOnce(() => { throw error; });
    else decode.mockRejectedValueOnce(error);

    await drawNativeProjectPng(ctx, largePlainPng);
    expect(decode).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledExactlyOnceWith(decode.mock.calls[0][0]);
    expect(request).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(draw).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(detach).toHaveBeenCalledExactlyOnceWith('src');
    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]);
    expect(close).not.toHaveBeenCalled();
  });

  it('uses the data URL when both bitmap decoding and Blob URL creation fail', async () => {
    const { ctx, request, create, revoke, draw, detach } = nativeImage();
    const { decode } = nativeBitmap();
    decode.mockRejectedValueOnce(new Error('Bitmap decode failed'));
    create.mockImplementationOnce(() => { throw new Error('Blob URL allocation failed'); });

    await drawNativeProjectPng(ctx, largePlainPng);
    expect(decode).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledExactlyOnceWith(largePlainPng);
    expect(draw).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
  });

  it.each([
    ['iCCP profile', 37, [105, 67, 67, 80]],
    ['sRGB metadata', 37, [115, 82, 71, 66]],
    ['RGB color type', 25, [2]],
    ['16-bit RGBA', 24, [16]],
    ['Adam7 interlacing', 28, [1]],
    ['unexpected compression method', 26, [1]],
    ['unexpected filter method', 27, [1]],
    ['invalid PNG signature', 0, [0]],
    ['wrong IHDR length', 11, [12]],
    ['missing IHDR tag', 12, [88]],
  ] as const)('uses the Blob URL image loader for %s', async (_name, offset, replacement) => {
    const { ctx, request, create, revoke, draw, detach } = nativeImage();
    const { decode } = nativeBitmap();
    const header = [...plainPngHeader];
    header.splice(offset, replacement.length, ...replacement);
    const url = `${pngHeaderUrl(header)}${repeated}eA`;

    await drawNativeProjectPng(ctx, url);
    expect(decode).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(draw).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(detach).toHaveBeenCalledExactlyOnceWith('src');
  });

  it('uses the Blob URL image loader when the decoded header ends before IDAT', async () => {
    const { ctx, request, create, revoke } = nativeImage();
    const { decode } = nativeBitmap();
    const short = pngHeaderUrl(plainPngHeader.slice(0, 40)) + ' '.repeat(4 * 1024 * 1024);
    await drawNativeProjectPng(ctx, short);

    expect(decode).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0][0].size).toBe(40);
    expect(request).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:project-png');
  });

  it('lets the bitmap decoder validate the stream after the complete 41-byte header', async () => {
    const { ctx, create, request } = nativeImage();
    const { decode } = nativeBitmap();
    const headerOnly = pngHeaderUrl(plainPngHeader.slice(0, 41)) + ' '.repeat(4 * 1024 * 1024);
    await drawNativeProjectPng(ctx, headerOnly);

    expect(decode).toHaveBeenCalledOnce();
    expect(decode.mock.calls[0][0].size).toBe(41);
    expect(create).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('decodes legacy whitespace and missing padding in bounded chunks and releases a successful load', async () => {
    const { ctx, request, create, revoke, draw, detach } = nativeImage();
    const decode = observeAtob();
    const spaced = `${PROJECT_DATA_URL_PREFIX}${repeated.slice(0, 262_143)}\n\t${repeated.slice(262_143)}eA`;
    await drawNativeProjectPng(ctx, spaced);

    const [blob] = create.mock.calls[0];
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(3 * 1024 * 1024 + 1);
    expect([...new Uint8Array(await blob.slice(-4).arrayBuffer())]).toEqual([97, 98, 99, 120]);
    expect(decode.mock.calls.length).toBeGreaterThan(1);
    expect(Math.max(...decode.mock.calls.map(([chunk]) => chunk.length))).toBeLessThanOrEqual(256 * 1024 + 3);
    expect(request).toHaveBeenCalledWith('blob:project-png');
    expect(revoke).toHaveBeenCalledWith('blob:project-png');
    expect(detach).toHaveBeenCalledWith('src');
    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]);
  });

  it.each([
    ['setFromBase64', observeSetFromBase64],
    ['atob', observeAtob],
  ] as const)('preserves both Blob chunks when %s decodes a full final chunk with three carried characters', async (method, observe) => {
    const { ctx, create, request } = nativeImage();
    const decode = observe();
    const chunkChars = 256 * 1024;
    const groups = chunkChars / 4;
    const final = 'eHl6'.repeat(groups) + 'eHk';
    // Whitespace in the penultimate chunk leaves three characters to carry
    // into the final raw chunk, which decodes to 192 KiB plus two bytes.
    const penultimate = 'YWJj'.padEnd(chunkChars - 3) + final.slice(0, 3);
    const url = PROJECT_DATA_URL_PREFIX + ' '.repeat(4 * 1024 * 1024) + penultimate + final.slice(3);

    await drawNativeProjectPng(ctx, url);

    expect(decode).toHaveBeenCalledTimes(2);
    expect(decode.mock.calls.map(([encoded]) => encoded.length)).toEqual([4, chunkChars + 3]);
    if (method === 'setFromBase64') expect(decode.mock.contexts[1]).toBe(decode.mock.contexts[0]);
    expect(request).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(create).toHaveBeenCalledOnce();
    const [blob] = create.mock.calls[0];
    expect(blob.size).toBe(3 + 192 * 1024 + 2);
    expect(await blob.text()).toBe('abc' + 'xyz'.repeat(groups) + 'xy');
  });

  it('uses the original data URL when setFromBase64 reports an incomplete read', async () => {
    const { ctx, request, create, revoke, draw } = nativeImage();
    const decode = observeSetFromBase64();
    decode.mockReturnValueOnce({ read: 4, written: 3 });

    await drawNativeProjectPng(ctx, largePlainPng);

    expect(decode).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledExactlyOnceWith(largePlainPng);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('revokes the Blob URL when native decoding fails and preserves the existing error', async () => {
    const { ctx, create, revoke, draw, detach } = nativeImage(true);
    await expect(drawNativeProjectPng(ctx, `${large}==`)).rejects.toThrow('Project contains an invalid layer image.');
    expect(create).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:project-png');
    expect(detach).toHaveBeenCalledWith('src');
    expect(draw).not.toHaveBeenCalled();
  });

  it('retains the native data URL fallback when object URLs are unavailable', async () => {
    const { ctx, request, draw, create } = nativeImage();
    const { decode } = nativeBitmap();
    vi.stubGlobal('URL', {});
    await drawNativeProjectPng(ctx, largePlainPng);
    expect(request).toHaveBeenCalledWith(largePlainPng);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it('uses the native data URL loader when no Blob can be made', async () => {
    const { ctx, request, draw, create } = nativeImage();
    const { decode } = nativeBitmap();
    vi.stubGlobal('Blob', undefined);

    await drawNativeProjectPng(ctx, largePlainPng);
    expect(request).toHaveBeenCalledExactlyOnceWith(largePlainPng);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it('releases the object URL even if drawing runs out of canvas resources', async () => {
    const { ctx, draw, revoke, detach } = nativeImage();
    draw.mockImplementation(() => { throw new Error('Draw failed'); });
    await expect(drawNativeProjectPng(ctx, large)).rejects.toThrow('Draw failed');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:project-png');
    expect(detach).toHaveBeenCalledWith('src');
  });

  it('does not silently accept the first padded chunk of a longer stream', async () => {
    const { ctx, request, create } = nativeImage(true);
    const { decode } = nativeBitmap();
    const padded = PROJECT_DATA_URL_PREFIX + repeated.slice(0, 262_140) + 'eA==' + repeated;
    await expect(drawNativeProjectPng(ctx, padded)).rejects.toThrow('Project contains an invalid layer image.');
    expect(create).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(padded);
    expect(decode).not.toHaveBeenCalled();
  });
});
