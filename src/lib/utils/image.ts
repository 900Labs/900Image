import { validateCanvasSize, validateImageFile } from './limits';

export async function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  validateImageFile(file);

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

            if (segmentLength < 8 || offset + segmentLength - 2 > view.byteLength) {
              resolve(1);
              return;
            }

            if (view.getUint32(offset) !== 0x45786966) {
              resolve(1);
              return;
            }

            offset += 6;
            if (offset + 8 > view.byteLength) {
              resolve(1);
              return;
            }

            const little = view.getUint16(offset) === 0x4949;
            offset += 2;
            const ifdOffset = view.getUint32(offset + 4, little);
            offset += ifdOffset;

            if (offset + 2 > view.byteLength) {
              resolve(1);
              return;
            }

            const entries = view.getUint16(offset, little);
            offset += 2;
            for (let i = 0; i < entries; i++) {
              const entryOffset = offset + i * 12;
              if (entryOffset + 12 > view.byteLength) break;
              const tag = view.getUint16(entryOffset, little);
              if (tag === 0x0112) {
                resolve(view.getUint16(entryOffset + 8, little));
                return;
              }
            }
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
    case 7: ctx.rotate(Math.PI / 2); ctx.scale(-1, 1); ctx.translate(-w, 0); ctx.translate(0, h); break;
    case 8: ctx.rotate(-Math.PI / 2); ctx.translate(-w, 0); break;
  }

  ctx.drawImage(img, 0, 0);
  return canvas;
}
