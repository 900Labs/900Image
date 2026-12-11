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
  let canvas: HTMLCanvasElement;

  if (options.flatten || !options.activeLayer) {
    validateCanvasSize(width, height, 'Export');
    canvas = flattenToCanvas(layers, width, height);
  } else {
    validateCanvasSize(options.activeLayer.width, options.activeLayer.height, 'Active layer export');
    canvas = options.activeLayer.canvas;
  }

  if (options.resizeWidth !== null || options.resizeHeight !== null) {
    if (!options.resizeWidth || !options.resizeHeight) {
      throw new UserFacingError('Export resize dimensions are invalid.');
    }
    validateCanvasSize(options.resizeWidth, options.resizeHeight, 'Export resize');
    const resized = document.createElement('canvas');
    resized.width = options.resizeWidth;
    resized.height = options.resizeHeight;
    const ctx = resized.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, options.resizeWidth, options.resizeHeight);
    canvas = resized;
  }

  return encodeCanvas(canvas, options.format, options.quality);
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
