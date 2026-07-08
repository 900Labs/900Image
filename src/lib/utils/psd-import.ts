import type { BlendMode, Layer } from '../types';
import { BLEND_MODES } from '../types';
import { createLayer, updateThumbnail } from '../canvas/layer';
import { LIMITS, UserFacingError, validateCanvasSize, validateLayerCount, validatePsdFile } from './limits';

export interface PsdImportResult {
  width: number;
  height: number;
  layers: Layer[];
}

export async function importPsdFromFile(file: File): Promise<PsdImportResult> {
  validatePsdFile(file);
  await validatePsdHeader(file);
  const buffer = await file.arrayBuffer();
  return await importPsdFromBuffer(buffer);
}

export async function importPsdFromBuffer(buffer: ArrayBuffer): Promise<PsdImportResult> {
  const { readPsd } = await import('ag-psd');
  const psd = readPsd(buffer);

  const width = psd.width;
  const height = psd.height;
  validateCanvasSize(width, height, 'PSD canvas');
  const layers: Layer[] = [];

  function processPsdLayers(psdLayers: typeof psd.children, parentName: string = '', depth = 0): void {
    if (!psdLayers) return;
    if (depth > LIMITS.maxPsdGroupDepth) {
      throw new UserFacingError(`PSD group nesting is too deep. Maximum depth is ${LIMITS.maxPsdGroupDepth}.`);
    }
    for (const psdLayer of psdLayers) {
      const layerName = psdLayer.name || 'Layer';
      const name = parentName ? `${parentName}/${layerName}` : layerName;

      if (psdLayer.children && psdLayer.children.length > 0) {
        processPsdLayers(psdLayer.children, name, depth + 1);
        continue;
      }

      if (!psdLayer.canvas) continue;

      validateLayerCount(layers.length + 1);
      validateCanvasSize(psdLayer.canvas.width, psdLayer.canvas.height, `PSD layer "${name}"`);
      const layer = createLayer(psdLayer.canvas.width, psdLayer.canvas.height, name, psdLayer.left || 0, psdLayer.top || 0);
      layer.ctx.drawImage(psdLayer.canvas, 0, 0);
      layer.opacity = (psdLayer.opacity ?? 255) / 255;
      layer.visible = psdLayer.hidden !== true;
      layer.blendMode = readPsdBlendMode(psdLayer.blendMode);

      if (psdLayer.mask && psdLayer.mask.canvas) {
        validateCanvasSize(psdLayer.mask.canvas.width, psdLayer.mask.canvas.height, `PSD mask "${name}"`);
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = psdLayer.mask.canvas.width;
        maskCanvas.height = psdLayer.mask.canvas.height;
        const maskCtx = maskCanvas.getContext('2d')!;
        maskCtx.drawImage(psdLayer.mask.canvas, 0, 0);
        layer.mask = maskCanvas;
        layer.maskCtx = maskCtx;
        layer.maskEnabled = true;
      }

      updateThumbnail(layer);
      layers.push(layer);
    }
  }

  processPsdLayers(psd.children);

  if (layers.length === 0 && psd.canvas) {
    validateCanvasSize(width, height, 'PSD background');
    const layer = createLayer(width, height, 'Background', 0, 0);
    layer.ctx.drawImage(psd.canvas, 0, 0);
    updateThumbnail(layer);
    layers.push(layer);
  }

  layers.reverse();

  return { width, height, layers };
}

async function validatePsdHeader(file: File): Promise<void> {
  const header = await file.slice(0, 26).arrayBuffer();
  if (header.byteLength < 26) {
    throw new UserFacingError('PSD file is incomplete.');
  }

  const view = new DataView(header);
  const signature = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );

  if (signature !== '8BPS') {
    throw new UserFacingError('File is not a valid PSD.');
  }

  const height = view.getUint32(14, false);
  const width = view.getUint32(18, false);
  validateCanvasSize(width, height, 'PSD canvas');
}

export function readPsdBlendMode(value: unknown): BlendMode {
  if (typeof value === 'string' && (BLEND_MODES as readonly string[]).includes(value)) {
    return value as BlendMode;
  }
  return 'normal';
}
