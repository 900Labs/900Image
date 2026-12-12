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

const RASTER_MASK_CHANNEL = { mask: -2, realMask: -3 } as const;
const RGB_COLOR_MODE = 3;
const CMYK_COLOR_MODE = 4;

export interface PsdImportResult {
  width: number;
  height: number;
  layers: Layer[];
  notice?: 'composite' | 'approximate';
}

export async function importPsdFromFile(file: File): Promise<PsdImportResult> {
  validatePsdFile(file);
  await validatePsdHeader(file);
  const buffer = await file.arrayBuffer();
  return await importPsdFromBuffer(buffer);
}

export async function importPsdFromBuffer(buffer: ArrayBuffer): Promise<PsdImportResult> {
  const { getCompositeCanvas, getLayerCanvas, getLayerMaskImageData, getLayerRealMaskImageData, readPsd } = await import('ag-psd');
  const options = {
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: LIMITS.maxDecodedDocumentBytes,
  };
  // Keep a view of the merged bytes. A layer list can consist entirely of
  // empty placeholders. Only decode the composite if there are no pixel layers.
  const psd = readPsd(buffer, { ...options, useRawData: true });

  const width = psd.width;
  const height = psd.height;
  validateCanvasSize(width, height, 'PSD canvas');
  const { items, approximate } = collectPsdLayers(psd);
  const layers: Layer[] = [];

  // ag-psd uses the same bottom-to-top layer order as the editor.
  for (const item of items) {
    const sourceCanvas = getLayerCanvas(item.source);
    if (!sourceCanvas) continue;

    const layer = createLayer(item.width, item.height, item.name, item.source.left || 0, item.source.top || 0);
    layer.ctx.drawImage(sourceCanvas, 0, 0);
    releaseCanvas(sourceCanvas);
    layer.opacity = item.opacity;
    layer.visible = item.visible;
    layer.blendMode = readPsdBlendMode(item.source.blendMode);

    if (item.mask) {
      const pixels = item.mask.field === 'mask'
        ? getLayerMaskImageData(item.source)
        : getLayerRealMaskImageData(item.source);
      if (pixels) importPsdMask(layer, item.mask.source, pixels);
    }

    delete item.source.rawData;

    updateThumbnail(layer);
    layers.push(layer);
  }

  if (layers.length === 0) {
    // ag-psd's lazy getter loses the original transparency flag. Its 8-bit
    // reader needs that flag to remove the white matte from translucent RGB.
    const compositeCanvas = psd.bitsPerChannel === 8
      ? readPsd(buffer, { ...options, skipLayerImageData: true }).canvas
      : getCompositeCanvas(psd);
    if (!compositeCanvas) {
      throw new UserFacingError('PSD does not contain importable image data.');
    }
    validateCanvasSize(width, height, 'PSD background');
    const layer = createLayer(width, height, 'Background', 0, 0);
    layer.ctx.drawImage(compositeCanvas, 0, 0);
    releaseCanvas(compositeCanvas);
    updateThumbnail(layer);
    layers.push(layer);
    return { width, height, layers, notice: 'composite' };
  }

  return { width, height, layers, notice: approximate ? 'approximate' : undefined };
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

// Select once so admission and the lazy decoder agree on which channel is read.
function selectRasterMask(layer: PsdLayer) {
  for (const field of ['mask', 'realMask'] as const) {
    // The real channel alone cannot reproduce a composite with an active vector mask.
    if (field === 'realMask' && layer.vectorMask && !layer.vectorMask.disable) continue;
    const source = layer[field];
    if (!source) continue;
    const id = RASTER_MASK_CHANNEL[field];
    // Some PSDs include bounds and a channel header without any pixel data.
    if (!layer.rawData?.channels.some(channel => channel.id === id && channel.data !== undefined)) continue;
    const width = (source.right ?? 0) - (source.left ?? 0);
    const height = (source.bottom ?? 0) - (source.top ?? 0);
    if (width > 0 && height > 0) return { field, source, width, height };
  }
}

interface ImportablePsdLayer {
  source: PsdLayer;
  mask: ReturnType<typeof selectRasterMask>;
  name: string;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
}

export function validatePsdStructure(psd: Psd): void {
  validateCanvasSize(psd.width, psd.height, 'PSD canvas');
  collectPsdLayers(psd);
}

function collectPsdLayers(psd: Psd) {
  const result: ImportablePsdLayer[] = [];
  let approximate = false;
  let decodedBytes = 0;
  let retainedBytes = 0;

  function visit(psdLayers: PsdLayer[] | undefined, parentName = '', depth = 0, parentOpacity = 1, parentVisible = true): void {
    if (!psdLayers) return;
    if (depth > LIMITS.maxPsdGroupDepth) {
      throw new UserFacingError(`PSD group nesting is too deep. Maximum depth is ${LIMITS.maxPsdGroupDepth}.`);
    }

    for (const psdLayer of psdLayers) {
      const layerName = psdLayer.name || 'Layer';
      const name = parentName ? `${parentName}/${layerName}` : layerName;
      // The editor stores a flat layer stack, so carry group state onto each editable leaf.
      const opacity = parentOpacity * (psdLayer.opacity ?? 1);
      const visible = parentVisible && psdLayer.hidden !== true;
      if (visible && opacity > 0 && mayChangeAppearance(psdLayer)) approximate = true;
      if (psdLayer.children && psdLayer.children.length > 0) {
        visit(psdLayer.children, name, depth + 1, opacity, visible);
        continue;
      }

      const width = Math.max(0, (psdLayer.right ?? 0) - (psdLayer.left ?? 0));
      const height = Math.max(0, (psdLayer.bottom ?? 0) - (psdLayer.top ?? 0));
      const { rawData } = psdLayer;
      if (width === 0 || height === 0 || !rawData) continue;
      // Masks, transparency and auxiliary channels do not supply a color image.
      const colorChannels = rawData.colorMode === RGB_COLOR_MODE ? 3 : rawData.colorMode === CMYK_COLOR_MODE ? 4 : 1;
      if (!rawData.channels.some(c => c.id >= 0 && c.id < colorChannels && c.data?.length)) continue;

      validateLayerCount(result.length + 1);
      const bytesPerPixel = psdDecodedBytesPerPixel(rawData.bitsPerChannel, rawData.colorMode);
      decodedBytes = addPsdDecodedBytes(decodedBytes, width, height, bytesPerPixel, `PSD layer "${name}"`);
      retainedBytes = addDecodedPixelBytes(retainedBytes, width, height, `PSD layer "${name}"`);
      const mask = selectRasterMask(psdLayer);
      if (mask) {
        const label = mask.field === 'mask' ? `PSD mask "${name}"` : `PSD real mask "${name}"`;
        decodedBytes = addPsdDecodedBytes(decodedBytes, mask.width, mask.height, psdDecodedBytesPerPixel(rawData.bitsPerChannel), label);
        retainedBytes = addDecodedPixelBytes(retainedBytes, width, height, `PSD mask "${name}"`);
      }
      result.push({ source: psdLayer, name, width, height, opacity, visible, mask });
    }
  }

  visit(psd.children);
  if (result.length === 0) {
    const bytesPerPixel = psdDecodedBytesPerPixel(psd.bitsPerChannel, psd.colorMode);
    addPsdDecodedBytes(decodedBytes, psd.width, psd.height, bytesPerPixel, 'PSD background');
  }
  return { items: result, approximate };
}

function mayChangeAppearance(layer: PsdLayer): boolean {
  if (layer.clipping || layer.adjustment || layer.vectorFill || (layer.vectorMask && !layer.vectorMask.disable) ||
      (layer.effects && !layer.effects.disabled) || (layer.fillOpacity ?? 1) < 1) return true;
  if (layer.children?.length) {
    return !!layer.mask || !!layer.realMask || (layer.opacity ?? 1) < 1 ||
      (layer.blendMode !== undefined && layer.blendMode !== 'pass through');
  }
  return layer.blendMode !== undefined && layer.blendMode !== readPsdBlendMode(layer.blendMode);
}

function psdDecodedBytesPerPixel(bitsPerChannel = 8, colorMode?: Psd['colorMode']): number {
  if (bitsPerChannel === 32) return 16;
  if (bitsPerChannel === 16) return 8;
  return colorMode === CMYK_COLOR_MODE ? 5 : 4;
}

function addPsdDecodedBytes(currentBytes: number, width: number, height: number, bytesPerPixel: number, label: string): number {
  // The shared limit accounts for RGBA8. Include the extra bytes in the decoded PSD buffer.
  return addDecodedPixelBytes(currentBytes + width * height * (bytesPerPixel - 4), width, height, label);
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
