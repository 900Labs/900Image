import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawNativeProjectPng, PROJECT_DATA_URL_PREFIX } from '../utils/project-native-png';

const repeated = 'YWJj'.repeat(1024 * 1024);
const large = `${PROJECT_DATA_URL_PREFIX}${repeated}eA`;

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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('native project PNG drawing', () => {
  it('passes small PNGs to the original data URL loader', async () => {
    const { ctx, request, create, revoke, draw } = nativeImage();
    const url = `${PROJECT_DATA_URL_PREFIX}YWJj`;
    await drawNativeProjectPng(ctx, url);
    expect(request).toHaveBeenCalledWith(url);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('decodes legacy whitespace and missing padding in bounded chunks and releases a successful load', async () => {
    const { ctx, request, create, revoke, draw, detach } = nativeImage();
    vi.stubGlobal('Uint8Array', Object.assign(class extends Uint8Array {}, { fromBase64: undefined }));
    const decode = vi.spyOn(globalThis, 'atob');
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
    vi.stubGlobal('URL', {});
    await drawNativeProjectPng(ctx, large);
    expect(request).toHaveBeenCalledWith(large);
    expect(draw).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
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
    const padded = PROJECT_DATA_URL_PREFIX + repeated.slice(0, 262_140) + 'eA==' + repeated;
    await expect(drawNativeProjectPng(ctx, padded)).rejects.toThrow('Project contains an invalid layer image.');
    expect(create).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(padded);
  });
});
