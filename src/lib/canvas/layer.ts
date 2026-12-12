import type { Layer, BlendMode } from '../types';
import { uuid } from '../utils/math';
import { LIMITS, validateCanvasSize } from '../utils/limits';

export function normalizeLayerName(name: string, suffix = ''): string {
  const maxLength = LIMITS.maxLayerNameLength - suffix.length;
  const base = name || 'Layer';
  if (base.length <= maxLength) return base + suffix;

  // Match the layer input's UTF-16 limit and keep surrogate pairs intact.
  return base.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '') + suffix;
}

export function createLayer(
  width: number,
  height: number,
  name: string = 'Layer',
  x: number = 0,
  y: number = 0,
): Layer {
  const layerName = normalizeLayerName(name);
  validateCanvasSize(width, height, layerName);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // History reads every layer on each edit. Prefer readback for surfaces of
  // 16 MiB or more to limit the cost of large GPU copies during Undo.
  const ctx = width * height >= 4 * 1024 * 1024
    ? canvas.getContext('2d', { willReadFrequently: true })!
    : canvas.getContext('2d')!;

  return {
    id: uuid(),
    name: layerName,
    canvas,
    ctx,
    width,
    height,
    x,
    y,
    opacity: 1,
    visible: true,
    blendMode: 'normal' as BlendMode,
    thumbnail: '',
    revision: 0,
    mask: null,
    maskCtx: null,
    maskEnabled: false,
    isAdjustment: false,
    adjustmentVersion: 2,
    adjustmentValues: null,
  };
}

// Only release canvases that no longer belong to a live document.
export function releaseLayerCanvases(layers: Layer[]): void {
  for (const { canvas, mask } of layers) {
    canvas.width = canvas.height = 0;
    if (mask) mask.width = mask.height = 0;
  }
}

export function createLayerFromImage(
  img: HTMLImageElement | ImageBitmap,
  name: string = 'Image',
): Layer {
  const layer = createLayer(img.width, img.height, name);
  layer.ctx.drawImage(img as CanvasImageSource, 0, 0);
  updateThumbnail(layer);
  return layer;
}

const _thumbCache = new WeakMap<HTMLCanvasElement, { revision: number; thumb: string }>();

export function updateThumbnail(layer: Layer, size: number = 48): void {
  const cached = _thumbCache.get(layer.canvas);
  if (cached && cached.revision === layer.revision) {
    layer.thumbnail = cached.thumb;
    return;
  }

  const thumbCanvas = document.createElement('canvas');
  const ratio = layer.width / layer.height;
  thumbCanvas.width = ratio > 1 ? size : Math.round(size * ratio);
  thumbCanvas.height = ratio > 1 ? Math.round(size / ratio) : size;
  const thumbCtx = thumbCanvas.getContext('2d')!;
  thumbCtx.drawImage(layer.canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const dataUrl = thumbCanvas.toDataURL('image/png');
  layer.thumbnail = dataUrl;
  _thumbCache.set(layer.canvas, { revision: layer.revision, thumb: dataUrl });
}

export function duplicateLayer(layer: Layer, name?: string): Layer {
  const copyName = name ?? normalizeLayerName(layer.name, ' copy');
  const copy = createLayer(layer.width, layer.height, copyName, layer.x, layer.y);
  copy.ctx.drawImage(layer.canvas, 0, 0);
  copy.opacity = layer.opacity;
  copy.visible = layer.visible;
  copy.blendMode = layer.blendMode;
  copy.clipped = layer.clipped;
  copy.isAdjustment = layer.isAdjustment;
  copy.adjustmentVersion = layer.adjustmentVersion;
  copy.adjustmentValues = layer.adjustmentValues ? { ...layer.adjustmentValues } : null;
  if (layer.mask && layer.maskCtx) {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = layer.width;
    maskCanvas.height = layer.height;
    const maskCtx = maskCanvas.getContext('2d')!;
    maskCtx.drawImage(layer.mask, 0, 0);
    copy.mask = maskCanvas;
    copy.maskCtx = maskCtx;
    copy.maskEnabled = layer.maskEnabled;
  }
  updateThumbnail(copy);
  return copy;
}

export function addMask(layer: Layer): void {
  if (layer.mask) return;
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = layer.width;
  maskCanvas.height = layer.height;
  const maskCtx = maskCanvas.getContext('2d')!;
  maskCtx.fillStyle = '#ffffff';
  maskCtx.fillRect(0, 0, layer.width, layer.height);
  layer.mask = maskCanvas;
  layer.maskCtx = maskCtx;
  layer.maskEnabled = true;
}

export function removeMask(layer: Layer): void {
  layer.mask = null;
  layer.maskCtx = null;
  layer.maskEnabled = false;
}

export function toggleMask(layer: Layer): void {
  if (!layer.mask) return;
  layer.maskEnabled = !layer.maskEnabled;
}

export function getLayerImageData(layer: Layer): ImageData {
  return layer.ctx.getImageData(0, 0, layer.width, layer.height);
}

export function setLayerImageData(layer: Layer, data: ImageData): void {
  layer.ctx.putImageData(data, 0, 0);
  updateThumbnail(layer);
}
