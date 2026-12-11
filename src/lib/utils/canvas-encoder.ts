import { detectSupportedImageMimeType } from './image';
import { UserFacingError } from './limits';

export type CanvasImageFormat = 'png' | 'jpeg' | 'webp';

export const WEBP_UNAVAILABLE_MESSAGE = 'This browser could not export WebP. Choose PNG or JPEG.';

export function supportsCanvasWebP(): boolean {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const dataUrl = canvas.toDataURL('image/webp');
    const prefix = 'data:image/webp;base64,';
    return dataUrl.startsWith(prefix) && dataUrl.length > prefix.length;
  } catch {
    return false;
  }
}

export async function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: CanvasImageFormat,
  quality: number,
): Promise<Blob> {
  const mime = `image/${format}`;
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, mime, format === 'png' ? undefined : quality / 100);
  });
  if (!blob?.size) throw new UserFacingError('The browser could not encode this image.');

  // Browsers can silently substitute PNG for an unsupported encoder.
  const header = blob.type === mime ? new Uint8Array(await blob.slice(0, 16).arrayBuffer()) : null;
  if (!header || detectSupportedImageMimeType(header) !== mime) {
    throw new UserFacingError(format === 'webp' ? WEBP_UNAVAILABLE_MESSAGE : 'The browser could not encode this image.');
  }
  return blob;
}
