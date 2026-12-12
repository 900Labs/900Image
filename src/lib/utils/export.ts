import type { Layer } from '../types';
import { flattenToCanvas } from '../canvas/renderer';
import { UserFacingError, validateCanvasSize } from './limits';
import { encodeCanvas, type CanvasImageFormat } from './canvas-encoder';

export type ExportFormat = CanvasImageFormat;

export interface ExportOptions {
  format: ExportFormat;
  quality: number;
  flatten: boolean;
  activeLayer: Layer | null;
  resizeWidth: number | null;
  resizeHeight: number | null;
}

export async function exportImage(
  layers: Layer[],
  width: number,
  height: number,
  options: ExportOptions,
): Promise<Blob> {
  const active = options.flatten ? null : options.activeLayer;
  if (active) validateCanvasSize(active.width, active.height, 'Active layer export');
  else validateCanvasSize(width, height, 'Export');

  const { resizeWidth, resizeHeight } = options;
  if (resizeWidth !== null || resizeHeight !== null) {
    if (!resizeWidth || !resizeHeight) {
      throw new UserFacingError('Export resize dimensions are invalid.');
    }
    validateCanvasSize(resizeWidth, resizeHeight, 'Export resize');
  }

  const source = active?.canvas ?? flattenToCanvas(layers, width, height);
  let resized: HTMLCanvasElement | undefined;
  try {
    if (resizeWidth && resizeHeight) {
      resized = document.createElement('canvas');
      resized.width = resizeWidth;
      resized.height = resizeHeight;
      const ctx = resized.getContext('2d')!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, resizeWidth, resizeHeight);
      if (!active) source.width = source.height = 0;
    }

    // Keep the encoder's input alive until toBlob finishes, even for asynchronous failures.
    return await encodeCanvas(resized ?? source, options.format, options.quality);
  } finally {
    if (!active && source.width) source.width = source.height = 0;
    if (resized) resized.width = resized.height = 0;
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = filename;
  link.href = url;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  link.click();
}

export function getExtension(format: ExportFormat): string {
  return format === 'jpeg' ? 'jpg' : format;
}
