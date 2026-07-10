import type { BlendMode, Layer } from '../types';
import type { Layer as PsdLayer, Psd } from 'ag-psd';
import { BLEND_MODES } from '../types';
import { createLayer, updateThumbnail } from '../canvas/layer';
import {
  LIMITS,
  UserFacingError,
  addDecodedPixelBytes,
  validateCanvasSize,
  validateLayerCount,
  validatePsdFile,
} from './limits';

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
  const { decodeLayerPixels, getCompositeCanvas, readPsd } = await import('ag-psd');
  const psd = readPsd(buffer, {
    useRawData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: LIMITS.maxDecodedDocumentBytes,
  });

  const width = psd.width;
  const height = psd.height;
  validateCanvasSize(width, height, 'PSD canvas');
  const importableLayers = collectPsdLayers(psd);
  const layers: Layer[] = [];

  for (const item of importableLayers) {
    decodeLayerPixels(item.source);
    const sourceCanvas = item.source.canvas;
    if (!sourceCanvas) continue;

    const layer = createLayer(item.width, item.height, item.name, item.source.left || 0, item.source.top || 0);
    layer.ctx.drawImage(sourceCanvas, 0, 0);
    layer.opacity = (item.source.opacity ?? 255) / 255;
    layer.visible = item.source.hidden !== true;
    layer.blendMode = readPsdBlendMode(item.source.blendMode);

    const sourceMask = item.source.mask?.canvas;
    if (sourceMask) {
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = sourceMask.width;
      maskCanvas.height = sourceMask.height;
      const maskCtx = maskCanvas.getContext('2d')!;
      maskCtx.drawImage(sourceMask, 0, 0);
      layer.mask = maskCanvas;
      layer.maskCtx = maskCtx;
      layer.maskEnabled = true;
    }

    releaseCanvas(sourceCanvas);
    item.source.canvas = undefined;
    if (sourceMask) releaseCanvas(sourceMask);
    if (item.source.mask) item.source.mask.canvas = undefined;
    if (item.source.realMask?.canvas) releaseCanvas(item.source.realMask.canvas);
    if (item.source.realMask) item.source.realMask.canvas = undefined;

    updateThumbnail(layer);
    layers.push(layer);
  }

  if (layers.length === 0) {
    const compositeCanvas = getCompositeCanvas(psd);
    if (!compositeCanvas) {
      throw new UserFacingError('PSD does not contain importable image data.');
    }
    validateCanvasSize(width, height, 'PSD background');
    const layer = createLayer(width, height, 'Background', 0, 0);
    layer.ctx.drawImage(compositeCanvas, 0, 0);
    releaseCanvas(compositeCanvas);
    updateThumbnail(layer);
    layers.push(layer);
  }

  layers.reverse();

  return { width, height, layers };
}

interface ImportablePsdLayer {
  source: PsdLayer;
  name: string;
  width: number;
  height: number;
}

export function validatePsdStructure(psd: Psd): void {
  validateCanvasSize(psd.width, psd.height, 'PSD canvas');
  collectPsdLayers(psd);
}

function collectPsdLayers(psd: Psd): ImportablePsdLayer[] {
  const result: ImportablePsdLayer[] = [];
  let decodedBytes = 0;

  function visit(psdLayers: PsdLayer[] | undefined, parentName = '', depth = 0): void {
    if (!psdLayers) return;
    if (depth > LIMITS.maxPsdGroupDepth) {
      throw new UserFacingError(`PSD group nesting is too deep. Maximum depth is ${LIMITS.maxPsdGroupDepth}.`);
    }

    for (const psdLayer of psdLayers) {
      const layerName = psdLayer.name || 'Layer';
      const name = parentName ? `${parentName}/${layerName}` : layerName;
      if (psdLayer.children && psdLayer.children.length > 0) {
        visit(psdLayer.children, name, depth + 1);
        continue;
      }

      const width = Math.max(0, (psdLayer.right ?? 0) - (psdLayer.left ?? 0));
      const height = Math.max(0, (psdLayer.bottom ?? 0) - (psdLayer.top ?? 0));
      if (width === 0 || height === 0 || !psdLayer.rawData) continue;

      validateLayerCount(result.length + 1);
      decodedBytes = addDecodedPixelBytes(decodedBytes, width, height, `PSD layer "${name}"`);
      decodedBytes = addPsdMaskBytes(decodedBytes, psdLayer.mask, `PSD mask "${name}"`);
      decodedBytes = addPsdMaskBytes(decodedBytes, psdLayer.realMask, `PSD real mask "${name}"`);
      result.push({ source: psdLayer, name, width, height });
    }
  }

  visit(psd.children);
  if (result.length === 0) {
    addDecodedPixelBytes(decodedBytes, psd.width, psd.height, 'PSD background');
  }
  return result;
}

function addPsdMaskBytes(
  currentBytes: number,
  mask: PsdLayer['mask'] | PsdLayer['realMask'],
  label: string,
): number {
  if (!mask) return currentBytes;
  const width = Math.max(0, (mask.right ?? 0) - (mask.left ?? 0));
  const height = Math.max(0, (mask.bottom ?? 0) - (mask.top ?? 0));
  if (width === 0 || height === 0) return currentBytes;
  return addDecodedPixelBytes(currentBytes, width, height, label);
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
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
