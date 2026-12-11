import type { BlendMode, Layer } from '../types';
import type { Layer as PsdLayer, LayerMaskData, PixelData, Psd } from 'ag-psd';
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
  const { getCompositeCanvas, getLayerCanvas, getLayerMaskImageData, readPsd } = await import('ag-psd');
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

  // ag-psd uses the same bottom-to-top layer order as the editor.
  for (const item of importableLayers) {
    const sourceCanvas = getLayerCanvas(item.source);
    if (!sourceCanvas) continue;

    const layer = createLayer(item.width, item.height, item.name, item.source.left || 0, item.source.top || 0);
    layer.ctx.drawImage(sourceCanvas, 0, 0);
    layer.opacity = item.source.opacity ?? 1;
    layer.visible = item.source.hidden !== true;
    layer.blendMode = readPsdBlendMode(item.source.blendMode);

    const sourceMask = item.source.mask;
    if (sourceMask) {
      const pixels = getLayerMaskImageData(item.source);
      if (pixels) importPsdMask(layer, sourceMask, pixels);
    }

    releaseCanvas(sourceCanvas);
    delete item.source.rawData;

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

  return { width, height, layers };
}

function importPsdMask(layer: Layer, source: LayerMaskData, pixels: PixelData): void {
  const mask = document.createElement('canvas');
  mask.width = layer.width;
  mask.height = layer.height;
  const ctx = mask.getContext('2d')!;
  if (source.defaultColor === 255) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, mask.width, mask.height);
  }

  const x = (source.left ?? 0) - (source.positionRelativeToLayer ? 0 : layer.x);
  const y = (source.top ?? 0) - (source.positionRelativeToLayer ? 0 : layer.y);
  const left = Math.max(0, -x);
  const top = Math.max(0, -y);
  const width = Math.min(pixels.width, layer.width - x) - left;
  const bottom = Math.min(pixels.height, layer.height - y);

  if (width > 0) {
    // ag-psd decodes grayscale masks into opaque RGB. The renderer uses mask alpha.
    const maxValue = pixels.data instanceof Float32Array ? 1 : pixels.data instanceof Uint16Array ? 65535 : 255;
    for (let row = top; row < bottom; row += 128) {
      const strip = ctx.createImageData(width, Math.min(128, bottom - row));
      for (let dy = 0; dy < strip.height; dy++) {
        const sourceRow = ((row + dy) * pixels.width + left) * 4;
        const targetRow = dy * width * 4;
        for (let dx = 0; dx < width * 4; dx += 4) {
          strip.data[targetRow + dx + 3] = pixels.data[sourceRow + dx] * 255 / maxValue;
        }
      }
      ctx.putImageData(strip, x + left, y + row);
    }
  }

  layer.mask = mask;
  layer.maskCtx = ctx;
  layer.maskEnabled = !source.disabled;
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
  let retainedBytes = 0;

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
      retainedBytes = addDecodedPixelBytes(retainedBytes, width, height, `PSD layer "${name}"`);
      const beforeMask = decodedBytes;
      decodedBytes = addPsdMaskBytes(decodedBytes, psdLayer.mask, `PSD mask "${name}"`);
      if (decodedBytes > beforeMask) {
        retainedBytes = addDecodedPixelBytes(retainedBytes, width, height, `PSD mask "${name}"`);
      }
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
