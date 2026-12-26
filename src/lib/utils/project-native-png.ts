import { UserFacingError } from './limits';
import { PROJECT_DATA_URL_PREFIX } from './project-blob';

export { PROJECT_DATA_URL_PREFIX };

const BLOB_URL_THRESHOLD = 4 * 1024 * 1024;
const BASE64_CHUNK_CHARS = 256 * 1024;

export async function drawNativeProjectPng(ctx: CanvasRenderingContext2D, dataUrl: string): Promise<void> {
  if (!dataUrl.startsWith(PROJECT_DATA_URL_PREFIX)) {
    throw new UserFacingError('Project images must be embedded PNG data.');
  }

  const png = projectPngBlob(dataUrl);
  const blob = png?.blob;
  if (blob && png.plainRgba && typeof createImageBitmap === 'function') {
    // Drop the decoded surface before the next mask, layer or Undo capture.
    // Some browsers can load a PNG via Image even if bitmap decoding fails.
    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      // Fall through to the existing native image loader.
    }
    if (bitmap) {
      try {
        ctx.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
      return;
    }
  }

  const image = new Image();
  let objectUrl: string | undefined;
  if (blob) {
    try {
      objectUrl = URL.createObjectURL(blob);
    } catch {
      // Keep the original data URL usable if the browser refuses a Blob URL.
    }
  }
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

// The bitmap and Image loaders can convert embedded color profiles differently.
// Only opt in for noninterlaced 8-bit RGBA with IDAT immediately after IHDR.
// The project validator checks the dimensions and the decoder checks the data.
function plainRgbaHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 41) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 && // IHDR
    view.getUint16(24) === 0x0806 && view.getUint16(26) === 0 && bytes[28] === 0 &&
    view.getUint32(37) === 0x49444154; // IDAT
}

// Inspect every plane before doing expensive work in the recovery worker.
// A small mask or a color profile requires the ordinary loader for this file.
export function canDecodeRecoveryBitmap(dataUrl: string): boolean {
  if (dataUrl.length < BLOB_URL_THRESHOLD || !dataUrl.startsWith(PROJECT_DATA_URL_PREFIX)) return false;
  try {
    const start = PROJECT_DATA_URL_PREFIX.length;
    const bytes = decodeBase64(dataUrl.slice(start, start + 64), new Uint8Array(48));
    return !!bytes && plainRgbaHeader(bytes);
  } catch {
    return false;
  }
}

export function projectPngBlob(dataUrl: string): { blob: Blob; plainRgba: boolean } | undefined {
  if (dataUrl.length < BLOB_URL_THRESHOLD || typeof URL.createObjectURL !== 'function' ||
      typeof URL.revokeObjectURL !== 'function') return;
  try {
    const parts: Blob[] = [];
    // A final unpadded chunk can include three characters carried from the previous one.
    const scratch = new Uint8Array((BASE64_CHUNK_CHARS / 4 + 1) * 3);
    let tail = '';
    let padded = false;
    let plainRgba = false;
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
      // Blob snapshots the bytes, so the next chunk can reuse the same buffer.
      const bytes = decodeBase64(encoded, scratch);
      if (!bytes) return;
      if (parts.length === 0) plainRgba = plainRgbaHeader(bytes);
      parts.push(new Blob([bytes]));
    }
    return { blob: new Blob(parts, { type: 'image/png' }), plainRgba };
  } catch {
    // Let the browser handle legacy data-URL forms it can decode natively.
    return undefined;
  }
}

function decodeBase64(encoded: string, scratch: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | undefined {
  if (typeof scratch.setFromBase64 === 'function') {
    const { read, written } = scratch.setFromBase64(encoded);
    return read === encoded.length ? scratch.subarray(0, written) : undefined;
  }
  const binary = atob(encoded);
  for (let i = 0; i < binary.length; i++) scratch[i] = binary.charCodeAt(i);
  return scratch.subarray(0, binary.length);
}
