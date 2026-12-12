import { UserFacingError } from './limits';

export const PROJECT_DATA_URL_PREFIX = 'data:image/png;base64,';
const BLOB_URL_THRESHOLD = 4 * 1024 * 1024;
const BASE64_CHUNK_CHARS = 256 * 1024;

export async function drawNativeProjectPng(ctx: CanvasRenderingContext2D, dataUrl: string): Promise<void> {
  if (!dataUrl.startsWith(PROJECT_DATA_URL_PREFIX)) {
    throw new UserFacingError('Project images must be embedded PNG data.');
  }

  const image = new Image();
  const objectUrl = createProjectPngUrl(dataUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new UserFacingError('Project contains an invalid layer image.'));
      image.src = objectUrl ?? dataUrl;
    });
    ctx.drawImage(image, 0, 0);
  } finally {
    image.onload = image.onerror = null;
    if (objectUrl !== undefined) {
      URL.revokeObjectURL(objectUrl);
      image.removeAttribute('src');
    }
  }
}

function createProjectPngUrl(dataUrl: string): string | undefined {
  if (dataUrl.length < BLOB_URL_THRESHOLD || typeof URL.createObjectURL !== 'function' ||
      typeof URL.revokeObjectURL !== 'function') return;
  try {
    const parts: Blob[] = [];
    let tail = '';
    let padded = false;
    for (let at = PROJECT_DATA_URL_PREFIX.length; at < dataUrl.length; at += BASE64_CHUNK_CHARS) {
      const end = Math.min(at + BASE64_CHUNK_CHARS, dataUrl.length);
      const chunk = tail + dataUrl.slice(at, end).replace(/[\t\n\f\r ]/g, '');
      if (padded && chunk.length) return;
      const complete = end === dataUrl.length ? chunk.length : chunk.length - chunk.length % 4;
      const encoded = chunk.slice(0, complete);
      tail = chunk.slice(complete);
      if (!encoded) continue;
      padded = encoded.includes('=');
      if (padded && tail) return;
      // Snapshot each decoded chunk before continuing to avoid allocating a
      // whole PNG byte buffer plus a copy of it for the Blob.
      parts.push(new Blob([decodeBase64(encoded)]));
    }
    return URL.createObjectURL(new Blob(parts, { type: 'image/png' }));
  } catch {
    // Let the browser handle legacy data-URL forms it can decode natively.
    return undefined;
  }
}

function decodeBase64(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded);
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
