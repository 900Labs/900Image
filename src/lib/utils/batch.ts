import { UserFacingError, getErrorMessage, validateCanvasSize, validateImageFile } from './limits';

export type BatchFormat = 'png' | 'jpeg' | 'webp';

export interface BatchOptions {
  resizeEnabled: boolean;
  resizeWidth: number;
  resizeHeight: number;
  maintainAspect: boolean;
  format: BatchFormat;
  quality: number;
  adjustmentsEnabled: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
}

export interface BatchResult {
  filename: string;
  blob: Blob;
  success: boolean;
  error?: string;
}

export const defaultBatchOptions: BatchOptions = {
  resizeEnabled: false,
  resizeWidth: 800,
  resizeHeight: 600,
  maintainAspect: true,
  format: 'jpeg',
  quality: 90,
  adjustmentsEnabled: false,
  brightness: 0,
  contrast: 0,
  saturation: 0,
};

export async function processImageFile(file: File, options: BatchOptions): Promise<BatchResult> {
  try {
    validateImageFile(file);
    const img = await loadImageFromFile(file);
    validateCanvasSize(img.width, img.height, `Batch image "${file.name}"`);

    let canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);

    if (options.resizeEnabled) {
      let newW = options.resizeWidth;
      let newH = options.resizeHeight;
      if (options.maintainAspect) {
        const ratio = img.width / img.height;
        if (newW / newH > ratio) {
          newW = Math.round(newH * ratio);
        } else {
          newH = Math.round(newW / ratio);
        }
      }

      validateCanvasSize(newW, newH, `Batch output "${file.name}"`);
      const resized = document.createElement('canvas');
      resized.width = newW;
      resized.height = newH;
      const rCtx = resized.getContext('2d')!;
      rCtx.imageSmoothingEnabled = true;
      rCtx.imageSmoothingQuality = 'high';
      rCtx.drawImage(canvas, 0, 0, newW, newH);
      canvas = resized;
    }

    if (options.adjustmentsEnabled) {
      const ctx2 = canvas.getContext('2d')!;
      const imageData = ctx2.getImageData(0, 0, canvas.width, canvas.height);
      const data = imageData.data;
      if (options.brightness !== 0) {
        const delta = (options.brightness / 100) * 255;
        for (let i = 0; i < data.length; i += 4) {
          data[i] = clamp(data[i] + delta);
          data[i + 1] = clamp(data[i + 1] + delta);
          data[i + 2] = clamp(data[i + 2] + delta);
        }
      }
      if (options.contrast !== 0) {
        const factor = (259 * (options.contrast + 255)) / (255 * (259 - options.contrast));
        for (let i = 0; i < data.length; i += 4) {
          data[i] = clamp(factor * (data[i] - 128) + 128);
          data[i + 1] = clamp(factor * (data[i + 1] - 128) + 128);
          data[i + 2] = clamp(factor * (data[i + 2] - 128) + 128);
        }
      }
      if (options.saturation !== 0) {
        const sat = 1 + options.saturation / 100;
        for (let i = 0; i < data.length; i += 4) {
          const gray = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          data[i] = clamp(gray + (data[i] - gray) * sat);
          data[i + 1] = clamp(gray + (data[i + 1] - gray) * sat);
          data[i + 2] = clamp(gray + (data[i + 2] - gray) * sat);
        }
      }
      ctx2.putImageData(imageData, 0, 0);
    }

    const mimeType = options.format === 'png' ? 'image/png' : options.format === 'webp' ? 'image/webp' : 'image/jpeg';
    const blob = await canvasToBlob(canvas, mimeType, options.quality / 100);

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    return { filename: `${baseName}.${options.format}`, blob, success: true };
  } catch (err) {
    return { filename: file.name, blob: new Blob([]), success: false, error: getErrorMessage(err) };
  }
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new UserFacingError('Unable to load image file.'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new UserFacingError('The browser could not encode this image.'));
        return;
      }
      resolve(blob);
    }, mime, quality);
  });
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
