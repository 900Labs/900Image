import {
  UserFacingError,
  SUPPORTED_IMAGE_MIME_TYPES,
  validateCanvasSize,
  validateImageFile,
} from './limits';

type SupportedImageMimeType = (typeof SUPPORTED_IMAGE_MIME_TYPES)[number];

export async function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  validateImageFile(file);
  await validateImageFileSignature(file);

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        validateCanvasSize(img.naturalWidth || img.width, img.naturalHeight || img.height, 'Image');
        resolve(img);
      } catch (error) {
        reject(error);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to load image file.'));
    };

    img.src = url;
  });
}

export async function validateImageFileSignature(file: File): Promise<SupportedImageMimeType> {
  validateImageFile(file);

  const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const detectedType = detectSupportedImageMimeType(header);
  if (!detectedType) {
    throw new UserFacingError('Image file contents do not match a supported format.');
  }

  return detectedType;
}

export function detectSupportedImageMimeType(bytes: Uint8Array): SupportedImageMimeType | null {
  if (bytes.length >= 8 && matches(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    matches(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    matches(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    matches(bytes, [0x47, 0x49, 0x46, 0x38]) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  return null;
}

function matches(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((byte, index) => bytes[index] === byte);
}

export function getEXIFOrientation(file: File): Promise<number> {
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = () => {
      try {
        const view = new DataView(reader.result as ArrayBuffer);
        if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) {
          resolve(1);
          return;
        }

        let offset = 2;
        while (offset + 4 <= view.byteLength) {
          const marker = view.getUint16(offset);
          offset += 2;

          if (marker === 0xffe1) {
            const segmentLength = view.getUint16(offset);
            offset += 2;
            const segmentEnd = offset + segmentLength - 2;

            if (segmentLength < 8 || segmentEnd > view.byteLength) {
              resolve(1);
              return;
            }

            if (view.getUint32(offset) !== 0x45786966 || view.getUint16(offset + 4) !== 0) {
              offset = segmentEnd;
              continue;
            }

            const tiffStart = offset + 6;
            if (tiffStart + 8 > segmentEnd) {
              resolve(1);
              return;
            }

            const byteOrder = view.getUint16(tiffStart);
            const little = byteOrder === 0x4949;
            if ((!little && byteOrder !== 0x4d4d) || view.getUint16(tiffStart + 2, little) !== 42) {
              resolve(1);
              return;
            }
            const ifdOffset = view.getUint32(tiffStart + 4, little);
            const ifdStart = tiffStart + ifdOffset;

            if (ifdOffset < 8 || ifdStart + 2 > segmentEnd) {
              resolve(1);
              return;
            }

            const entries = view.getUint16(ifdStart, little);
            for (let i = 0; i < entries; i++) {
              const entryOffset = ifdStart + 2 + i * 12;
              if (entryOffset + 12 > segmentEnd) break;
              const tag = view.getUint16(entryOffset, little);
              if (tag === 0x0112) {
                const orientation = view.getUint16(entryOffset + 8, little);
                resolve(orientation >= 1 && orientation <= 8 ? orientation : 1);
                return;
              }
            }
            offset = segmentEnd;
          } else if ((marker & 0xff00) !== 0xff00) {
            break;
          } else {
            const segmentLength = view.getUint16(offset);
            if (segmentLength < 2) {
              resolve(1);
              return;
            }
            offset += segmentLength;
          }
        }
      } catch {
        resolve(1);
        return;
      }

      resolve(1);
    };

    reader.onerror = () => resolve(1);
    reader.readAsArrayBuffer(file.slice(0, 65536));
  });
}

export function applyEXIFOrientation(
  img: HTMLImageElement,
  orientation: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const w = img.width;
  const h = img.height;

  if (orientation >= 5 && orientation <= 8) {
    canvas.width = h;
    canvas.height = w;
  } else {
    canvas.width = w;
    canvas.height = h;
  }

  validateCanvasSize(canvas.width, canvas.height, 'Image');

  switch (orientation) {
    case 2: ctx.scale(-1, 1); ctx.translate(-w, 0); break;
    case 3: ctx.scale(-1, -1); ctx.translate(-w, -h); break;
    case 4: ctx.scale(1, -1); ctx.translate(0, -h); break;
    case 5: ctx.rotate(Math.PI / 2); ctx.scale(1, -1); break;
    case 6: ctx.rotate(Math.PI / 2); ctx.translate(0, -h); break;
    case 7: ctx.rotate(Math.PI / 2); ctx.scale(-1, 1); ctx.translate(-w, -h); break;
    case 8: ctx.rotate(-Math.PI / 2); ctx.translate(-w, 0); break;
  }

  ctx.drawImage(img, 0, 0);
  return canvas;
}
