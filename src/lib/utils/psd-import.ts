import type { BlendMode, Layer, Rect } from '../types';
import type { Layer as PsdLayer, LayerMaskData, PixelData, Psd } from 'ag-psd';
import { BLEND_MODES } from '../types';
import { createLayer, normalizeLayerName, updateThumbnail } from '../canvas/layer';
import { planPsdBrightness, type PsdAdjustmentPlan } from './psd-brightness';
import { planPsdColorAdjustment } from './psd-color-adjustments';
import { MAX_LAYER_EFFECT_WORK_PIXELS, planPsdEffects, type PsdEffectPlan } from './psd-effects';
import { planPsdGradient, type PsdGradientPlan } from './psd-gradient';
import { applyPsdMaskIntersection, balanceGroupMask, decodeZipMask, hasSoftPsdMask, projectPsdMask } from './psd-mask';
import { correctPsdTextAlpha } from './psd-text';
import { fitsTextShadowBudget, flatTextBackdrop } from './psd-text-backdrop';
import { planPsdVector, type PsdVectorPlan } from './psd-vector';
import { canCheckVectorCoverage, matchesVectorCoverage } from './psd-vector-coverage';
import {
  LIMITS,
  UserFacingError,
  addDecodedPixelBytes,
  estimatePixelBytes,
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
  const {
    getCompositeCanvas, getCompositeImageData, getLayerCanvas, getLayerImageData,
    getLayerMaskImageData, getLayerRealMaskImageData, readPsd,
  } = await import('ag-psd');
  const options = {
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: LIMITS.maxDecodedDocumentBytes,
  };
  // Keep a view of the merged bytes for the empty-layer fallback and for
  // verifying text on a flat backing. Neither path requires eager decoding.
  const psd = readPsd(buffer, { ...options, useRawData: true });

  const width = psd.width;
  const height = psd.height;
  validateCanvasSize(width, height, 'PSD canvas');
  const { items, groupMaskUsage, approximate: approximateStructure } = collectPsdLayers(psd);
  let approximate = approximateStructure;
  const layers: Layer[] = [];
  const groupPixels = new Map<PsdRasterMask, PixelData>();
  let textReference: PixelData | undefined;
  let referenceRead = false;
  function readTextReference() {
    if (referenceRead) return textReference;
    referenceRead = true;
    try {
      textReference = getCompositeImageData(psd);
    } catch {
      // The reference is optional. A damaged composite must not discard editable layers.
      approximate = true;
    }
    return textReference;
  }

  function readRaster(item: ImportablePsdLayer, layer: Layer) {
    const backdrop = item.textBacking === undefined ? undefined : flatTextBackdrop(layers[item.textBacking], layer);
    const reference = backdrop && readTextReference();
    if (!backdrop || !reference) return getLayerCanvas(item.source);
    const pixels = getLayerImageData(item.source);
    if (!pixels) return;
    if (correctPsdTextAlpha(pixels, reference, layer.x, layer.y, backdrop)) approximate = true;
    // Mirror ag-psd's 8-bit imageDataToCanvas path even when a candidate
    // fails verification. The original, unpremultiplied bytes are read once.
    const canvas = document.createElement('canvas');
    canvas.width = layer.width;
    canvas.height = layer.height;
    canvas.getContext('2d')!.putImageData(pixels as ImageData, 0, 0);
    return canvas;
  }

  function decodeMask(mask: PsdRasterMask): PixelData {
    // ag-psd reads every channel with the requested ID. Only expose the
    // channel whose dimensions and compression were checked during import.
    const owner = { ...mask.owner, rawData: { ...mask.owner.rawData!, channels: [mask.channel] } };
    const pixels = mask.field === 'mask'
      ? getLayerMaskImageData(owner)
      : getLayerRealMaskImageData(owner);
    if (!pixels) throw new UserFacingError('PSD does not contain importable image data.');
    return pixels;
  }

  async function decodeAdditionalMask(mask: PsdRasterMask): Promise<PixelData> {
    const { channel } = mask;
    if (channel.compression === 2 || channel.compression === 3) {
      return decodeZipMask(channel.data!, mask.width, mask.height, channel.compression === 3);
    }
    return decodeMask(mask);
  }

  // ag-psd uses the same bottom-to-top layer order as the editor.
  for (const item of items) {
    const layer = createLayer(item.width, item.height, item.name, item.x, item.y);
    if (item.vector) {
      item.vector.draw(layer.ctx);
    } else {
      const sourceCanvas = readRaster(item, layer);
      // Skipping an admitted base could bind its children to an unrelated layer.
      if (!sourceCanvas) throw new UserFacingError('PSD does not contain importable image data.');
      layer.ctx.drawImage(sourceCanvas, 0, 0);
      releaseCanvas(sourceCanvas);
    }
    layer.opacity = item.opacity;
    layer.visible = item.visible;
    layer.clipped = item.clipped;
    if (item.clippingPassThrough) layer.clippingPassThrough = true;
    layer.blendMode = readPsdBlendMode(item.source.blendMode);

    let ownMask = item.mask;
    let ownPixels = ownMask && (!item.inheritedMasks.length || !ownMask.source.disabled)
      ? decodeMask(ownMask) : undefined;
    if (ownPixels && ownMask?.field === 'mask' && canCheckVectorCoverage(item.source)) {
      // This channel is only an optional comparison. Keep the primary mask
      // if the extra channel is damaged or cannot be decoded in this browser.
      const realPixels = item.realCoverage ? await decodeAdditionalMask(item.realCoverage).catch(() => undefined) : undefined;
      if (matchesVectorCoverage(layer, item.source, ownPixels, realPixels)) {
        // The vector coverage is already in the raster alpha. Apply only
        // the additional user mask, if any, to avoid darkening edges twice.
        ownMask = item.realCoverage;
        ownPixels = realPixels;
      }
    }

    if (item.inheritedMasks.length) {
      const projections = [];
      for (const mask of item.inheritedMasks) {
        const usage = groupMaskUsage.get(mask)!;
        let pixels = groupPixels.get(mask);
        if (!pixels) {
          pixels = await decodeAdditionalMask(mask);
          if (usage.overlaps && hasSoftPsdMask(mask.source, pixels)) {
            approximate = true;
            if (canBalanceGroup(mask, usage.visibleLeaves)) usage.stack = [];
          }
          groupPixels.set(mask, pixels);
        }
        if (layer.visible && layer.opacity > 0) usage.stack?.push(layer);
        projections.push(projectPsdMask(layer, mask.owner.left ?? 0, mask.owner.top ?? 0, mask.source, pixels));
      }
      if (ownMask && ownPixels) projections.push(projectPsdMask(layer, layer.x, layer.y, ownMask.source, ownPixels));
      applyPsdMaskIntersection(layer, projections);
      for (const mask of item.inheritedMasks) {
        const usage = groupMaskUsage.get(mask)!;
        if (--usage.remaining !== 0) continue;
        if (usage.stack) {
          const projection = projectPsdMask({ x: 0, y: 0 }, mask.owner.left ?? 0, mask.owner.top ?? 0,
            mask.source, groupPixels.get(mask)!);
          balanceGroupMask(usage.stack, projection);
        }
        groupPixels.delete(mask);
        delete mask.owner.rawData;
      }
    } else if (ownMask && ownPixels) {
      importPsdMask(layer, ownMask.source, ownPixels);
    }

    delete item.source.rawData;

    updateThumbnail(layer);
    layers.push(layer);
  }

  textReference = undefined;
  insertPsdStyles(items, layers);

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

// Insert from the top down so the original stack indices remain valid.
function insertPsdStyles(items: ImportablePsdLayer[], layers: Layer[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const base = layers[i];
    const behind = item.effects?.map(effect => {
      const name = normalizeLayerName(base.name, effect.suffix);
      const paint = createLayer(effect.width, effect.height, name, effect.x, effect.y);
      effect.draw(paint.ctx, base);
      paint.opacity = item.layerOpacity * effect.opacity;
      paint.blendMode = effect.blendMode;
      paint.visible = base.visible;
      updateThumbnail(paint);
      return paint;
    });
    if (item.adjustment) {
      const { name, plan, opacity, visible } = item.adjustment;
      const paint = createLayer(base.width, base.height, name, base.x, base.y);
      plan.draw(paint.ctx, base);
      paint.clipped = true;
      paint.opacity = opacity;
      paint.visible = visible;
      updateThumbnail(paint);
      layers.splice(i + 1, 0, paint);
    }
    if (item.gradient) insertGradient(layers, i, item, item.gradient);
    if (behind?.length) layers.splice(i, 0, ...behind);
  }
}

function insertGradient(layers: Layer[], index: number, item: ImportablePsdLayer, gradient: PsdGradientPlan) {
  const base = layers[index];
  const overlay = createLayer(base.width, base.height, normalizeLayerName(base.name, ' / Gradient'), base.x, base.y);
  gradient.draw(overlay.ctx);
  if (item.source.fillOpacity === 0) {
    // With no visible fill the effect supplies all of the paint. Keep the
    // original alpha and editable mask without exposing the hidden color.
    overlay.ctx.globalCompositeOperation = 'destination-in';
    overlay.ctx.drawImage(base.canvas, 0, 0);
    overlay.ctx.globalCompositeOperation = 'source-over';
    releaseCanvas(base.canvas);
    base.canvas = overlay.canvas;
    base.ctx = overlay.ctx;
    base.opacity = item.layerOpacity * gradient.opacity;
    updateThumbnail(base);
  } else {
    overlay.clipped = true;
    overlay.opacity = gradient.opacity;
    updateThumbnail(overlay);
    let end = index + 1;
    while (layers[end]?.clipped) end++;
    layers.splice(end, 0, overlay);
  }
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
function rasterMask(layer: PsdLayer, field: keyof typeof RASTER_MASK_CHANNEL) {
  const source = layer[field];
  if (!source) return;
  const id = RASTER_MASK_CHANNEL[field];
  // Some PSDs include bounds and a channel header without any pixel data.
  const channel = layer.rawData?.channels.find(channel => channel.id === id && channel.data !== undefined);
  if (!channel) return;
  const width = (source.right ?? 0) - (source.left ?? 0);
  const height = (source.bottom ?? 0) - (source.top ?? 0);
  if (width > 0 && height > 0) return { field, source, width, height, owner: layer, channel };
}

function selectRasterMask(layer: PsdLayer) {
  for (const field of ['mask', 'realMask'] as const) {
    // The real channel alone cannot reproduce a composite with an active vector mask.
    if (field === 'realMask' && layer.vectorMask && !layer.vectorMask.disable) continue;
    const mask = rasterMask(layer, field);
    if (mask) return mask;
  }
}

type PsdRasterMask = NonNullable<ReturnType<typeof selectRasterMask>>;

interface ImportablePsdLayer {
  source: PsdLayer;
  vector?: PsdVectorPlan;
  gradient?: PsdGradientPlan;
  adjustment?: { plan: PsdAdjustmentPlan; name: string; opacity: number; visible: boolean };
  effects?: PsdEffectPlan[];
  textBacking?: number;
  clipped: boolean;
  clippingPassThrough?: boolean;
  mask?: PsdRasterMask;
  realCoverage?: PsdRasterMask;
  inheritedMasks: PsdRasterMask[];
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layerOpacity: number;
  opacity: number;
  visible: boolean;
}

interface GroupMaskUsage {
  remaining: number;
  visibleLeaves: ImportablePsdLayer[];
  overlaps: boolean;
  stack?: Layer[];
}

function canBalanceGroup(mask: PsdRasterMask, siblings: ImportablePsdLayer[]): boolean {
  const { owner, source } = mask;
  // A single, shared 8-bit mask over direct source-over children. Independent
  // blend stacks or nested groups need their own compositing boundaries.
  return owner.rawData?.bitsPerChannel === 8 && !owner.clipping && (owner.opacity ?? 1) === 1 &&
    (owner.fillOpacity ?? 1) === 1 && (!owner.blendMode || ['normal', 'pass through'].includes(owner.blendMode)) &&
    (source.userMaskDensity ?? 1) === 1 && !source.userMaskFeather &&
    (source.defaultColor === undefined || source.defaultColor === 0 || source.defaultColor === 255) &&
    siblings.every(item => !item.clipped && item.inheritedMasks.length === 1 &&
      owner.children?.includes(item.source) && (item.source.blendMode ?? 'normal') === 'normal' &&
      !item.gradient && !item.clippingPassThrough && item.layerOpacity === (item.source.opacity ?? 1));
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
  let lastSkipped = 0;

  function visit(
    psdLayers: PsdLayer[] | undefined, parentName = '', depth = 0, parentOpacity = 1, parentVisible = true,
    inheritedMasks: PsdRasterMask[] = [],
  ): void {
    if (!psdLayers) return;
    if (depth > LIMITS.maxPsdGroupDepth) {
      throw new UserFacingError(`PSD group nesting is too deep. Maximum depth is ${LIMITS.maxPsdGroupDepth}.`);
    }

    // Clipping attaches to a sibling, never to a previous group's last leaf.
    let hasBase = false;
    let passThroughBase: ImportablePsdLayer | undefined;
    for (const [index, psdLayer] of psdLayers.entries()) {
      if (!psdLayer.clipping) {
        hasBase = false;
        passThroughBase = undefined;
      }
      const layerName = psdLayer.name || 'Layer';
      const name = parentName ? `${parentName}/${layerName}` : layerName;
      // The editor stores a flat layer stack, so carry group state onto each editable leaf.
      const ownOpacity = (psdLayer.opacity ?? 1) * (psdLayer.fillOpacity ?? 1);
      const opacity = parentOpacity * ownOpacity;
      const visible = parentVisible && psdLayer.hidden !== true;
      if (visible && opacity > 0 && mayChangeAppearance(psdLayer)) approximate = true;
      if (psdLayer.children && psdLayer.children.length > 0) {
        const start = result.length;
        const mask = selectRasterMask(psdLayer);
        const zip = mask?.channel.compression === 2 || mask?.channel.compression === 3;
        const unsupportedZip = zip && (psdLayer.rawData?.bitsPerChannel !== 8 || typeof DecompressionStream !== 'function');
        const activeMask = mask && !mask.source.disabled && !unsupportedZip ? mask : undefined;
        if (visible && opacity > 0 && (
          ((!mask || unsupportedZip) && hasActiveRasterMaskMetadata(psdLayer)) ||
          (activeMask && ((activeMask.source.userMaskDensity ?? 1) !== 1 || (activeMask.source.userMaskFeather ?? 0) > 0))
        )) approximate = true;
        const masks = activeMask ? [...inheritedMasks, activeMask] : inheritedMasks;
        visit(psdLayer.children, name, depth + 1, psdLayer.clipping && hasBase ? ownOpacity : opacity, visible, masks);
        const members = result.slice(start);
        if (visible && psdLayer.effects && !psdLayer.effects.disabled) lastSkipped = result.length;
        if (psdLayer.clipping) {
          // A clip within a clipped group needs two independent boundaries.
          // Keep the inner stack editable but hidden rather than leaking paint
          // outside its own base. Later siblings cannot cross that stack.
          if (!hasBase || members.some(member => member.clipped)) {
            for (const member of members) member.visible = false;
            hasBase = false;
          } else {
            if (members.length && passThroughBase) passThroughBase.clippingPassThrough = true;
            for (const member of members) member.clipped = true;
          }
        } else {
          // A flattened group with one visible stack has an unambiguous base.
          // Do not clip against just the top leaf of a multi-base group.
          const bases = members.filter(item => !item.clipped);
          hasBase = bases.length === 1 || (bases.length > 1 && bases.at(-1)!.visible &&
            bases.slice(0, -1).every(item => !item.visible));
          if (hasBase && members.length === 1 && psdLayer.blendMode === 'pass through') {
            passThroughBase = members[0];
          }
        }
        continue;
      }

      const rasterWidth = Math.max(0, (psdLayer.right ?? 0) - (psdLayer.left ?? 0));
      const rasterHeight = Math.max(0, (psdLayer.bottom ?? 0) - (psdLayer.top ?? 0));
      const { rawData } = psdLayer;
      // Masks, transparency and auxiliary channels do not supply a color image.
      const colorChannels = rawData?.colorMode === RGB_COLOR_MODE ? 3 : rawData?.colorMode === CMYK_COLOR_MODE ? 4 : 1;
      const raster = rasterWidth && rasterHeight && rawData?.channels.some(c => c.id >= 0 && c.id < colorChannels && c.data?.length)
        ? rawData : undefined;
      const vector = raster ? undefined : planPsdVector(psdLayer, psd.width, psd.height, psd.bitsPerChannel);
      if (!raster && !vector) {
        if (visible && opacity > 0) lastSkipped = result.length;
        // A raster copy can represent an adjustment on its own sibling base.
        // Never attach across a skipped layer, another clip or a group boundary.
        const base = result[result.length - 1];
        if (hasBase && base && base.source === psdLayers[index - 1] && !base.source.clipping &&
            psdLayer.adjustment && canPaintAdjustment(psdLayer)) {
          const plan = planPsdBrightness(psdLayer) ?? planPsdColorAdjustment(psdLayer);
          if (plan) base.adjustment = { plan, name, opacity: ownOpacity, visible };
        }
        continue;
      }
      const width = vector?.width ?? rasterWidth;
      const height = vector?.height ?? rasterHeight;

      validateLayerCount(result.length + 1);
      const bytesPerPixel = raster ? psdDecodedBytesPerPixel(raster.bitsPerChannel, raster.colorMode) : 4;
      decodedBytes = addPsdDecodedBytes(decodedBytes, width, height, bytesPerPixel, `PSD layer "${name}"`);
      retainedBytes = addDecodedPixelBytes(retainedBytes, width, height, `PSD layer "${name}"`);
      const mask = raster ? selectRasterMask(psdLayer) : undefined;
      const clipped = !!psdLayer.clipping && hasBase;
      if (clipped && passThroughBase) passThroughBase.clippingPassThrough = true;
      result.push({
        source: psdLayer, name, width, height, vector, clipped, mask, inheritedMasks,
        x: vector?.x ?? psdLayer.left ?? 0, y: vector?.y ?? psdLayer.top ?? 0,
        // The base applies the inherited group opacity once for the stack.
        layerOpacity: (clipped ? 1 : parentOpacity) * (psdLayer.opacity ?? 1),
        opacity: clipped ? ownOpacity : opacity,
        visible: visible && (!psdLayer.clipping || clipped),
      });
      if (!psdLayer.clipping) hasBase = true;
    }
  }

  visit(psd.children);
  const groupMaskUsage = new Map<PsdRasterMask, GroupMaskUsage>();
  let baseMasks: PsdRasterMask[] = [];
  for (const layer of result) {
    if (layer.clipped) {
      // The base already applies shared group coverage to the entire run.
      layer.inheritedMasks = layer.inheritedMasks.filter(mask => !baseMasks.includes(mask));
    } else {
      baseMasks = layer.inheritedMasks;
    }
    for (const mask of layer.inheritedMasks) {
      let usage = groupMaskUsage.get(mask);
      if (!usage) {
        decodedBytes = countPsdMaskBytes(decodedBytes, mask, mask.owner.name || 'Layer');
        usage = { remaining: 0, visibleLeaves: [], overlaps: false };
        groupMaskUsage.set(mask, usage);
      }
      usage.remaining++;
      if (layer.visible && layer.opacity > 0) {
        usage.overlaps ||= usage.visibleLeaves.some(other => rectanglesOverlap(layer, other));
        usage.visibleLeaves.push(layer);
      }
    }
    if (layer.mask && (!layer.inheritedMasks.length || !layer.mask.source.disabled)) {
      decodedBytes = countPsdMaskBytes(decodedBytes, layer.mask, layer.name);
    }
    if (layer.mask || layer.inheritedMasks.length) {
      retainedBytes = addDecodedPixelBytes(retainedBytes, layer.width, layer.height, `PSD mask "${layer.name}"`);
    }
  }
  for (const layer of result) {
    if (layer.mask?.field !== 'mask' || !canCheckVectorCoverage(layer.source)) continue;
    const real = rasterMask(layer.source, 'realMask');
    if (!real || real.source.disabled || real.width > LIMITS.maxCanvasDimension ||
        real.height > LIMITS.maxCanvasDimension || real.width * real.height > LIMITS.maxCanvasPixels ||
        decodedBytes + estimatePixelBytes(real.width, real.height) > LIMITS.maxDecodedDocumentBytes) continue;
    decodedBytes = countPsdMaskBytes(decodedBytes, real, layer.name);
    layer.realCoverage = real;
  }
  // A single vector-only shape has no other layers to preserve. Its genuine
  // saved rendering retains source antialiasing that canvas paths can change.
  if (result.length === 1 && result[0].vector && result[0].visible &&
      psd.children?.length === 1 && psd.children[0] === result[0].source &&
      psd.imageResources?.versionInfo?.hasRealMergedData && psd.rawCompositeData?.length) {
    result.length = 0;
    decodedBytes = 0;
  }
  if (result.length === 0) {
    const bytesPerPixel = psdDecodedBytesPerPixel(psd.bitsPerChannel, psd.colorMode);
    addPsdDecodedBytes(decodedBytes, psd.width, psd.height, bytesPerPixel, 'PSD background');
  }
  const styles = planStyles(psd, result, Math.max(decodedBytes, retainedBytes));
  planTextChecks(psd, result, styles.bytes, lastSkipped);
  return { items: result, approximate: approximate || styles.approximate, groupMaskUsage };
}

function canPaintAdjustment(source: PsdLayer): boolean {
  if (!source.clipping || source.effects && !source.effects.disabled || source.vectorMask && !source.vectorMask.disable) return false;
  for (const field of ['mask', 'realMask'] as const) {
    const mask = source[field];
    if (!mask || mask.disabled) continue;
    // Some writers emit a white, zero-area placeholder on unmasked adjustments.
    if (mask.defaultColor !== 255 || mask.right !== mask.left || mask.bottom !== mask.top ||
        source.rawData?.channels.some(channel => channel.id === RASTER_MASK_CHANNEL[field] && channel.data?.length)) return false;
  }
  return true;
}

// Reserve all original layers and masks first. Optional paint is rendered one
// layer at a time, so only the largest temporary working set needs to fit.
function planStyles(psd: Psd, items: ImportablePsdLayer[], bytes: number) {
  let count = items.length;
  let scratch = 0;
  let work = 0;
  let approximate = false;
  const rgb8 = psd.colorMode === RGB_COLOR_MODE && psd.bitsPerChannel === 8;
  function reserve(retained: number, temporary: number, slots = retained ? 1 : 0) {
    const peak = Math.max(scratch, temporary);
    if (count + slots > LIMITS.maxLayers || bytes + retained + peak > LIMITS.maxDecodedDocumentBytes) return false;
    bytes += retained;
    scratch = peak;
    count += slots;
    approximate = true;
    return true;
  }

  for (const [index, layer] of items.entries()) {
    const eligible = rgb8 && !layer.clipped && !layer.source.clipping;
    const fill = layer.source.fillOpacity ?? 1;
    const area = estimatePixelBytes(layer.width, layer.height);
    const strip = Math.min(area, 256 * 1024);
    if (layer.adjustment) {
      const cost = layer.width * layer.height * layer.adjustment.plan.passes;
      if (eligible && fill === 1 && !layer.clippingPassThrough &&
          work + cost <= MAX_LAYER_EFFECT_WORK_PIXELS && reserve(area, strip)) {
        work += cost;
      } else {
        layer.adjustment = undefined;
        approximate = true;
      }
    }
    if (!eligible || !layer.source.effects) continue;
    if (fill === 1 || (fill === 0 && !items[index + 1]?.clipped)) {
      const gradient = planPsdGradient(layer.source, psd.width, psd.height, layer);
      if (gradient?.opacity && reserve(fill ? area : 0, strip + (fill ? 0 : area))) layer.gradient = gradient;
    }
    // Expanding a shadow outside an inherited group mask would expose
    // otherwise hidden pixels. Keep those cases on the approximation path.
    if (layer.inheritedMasks.length || items[index + 1]?.clipped) continue;
    const effects = planPsdEffects(layer.source, layer, psd.imageResources?.globalAngle, psd);
    if (effects.length) {
      const retained = effects.reduce((total, effect) => total + estimatePixelBytes(effect.width, effect.height), 0);
      const peak = Math.max(...effects.map(effect => effect.transientBytes));
      const cost = effects.reduce((sum, effect) => sum + effect.workPixels, 0);
      if (work + cost <= MAX_LAYER_EFFECT_WORK_PIXELS && reserve(retained, peak, effects.length)) {
        work += cost;
        layer.effects = effects;
      } else approximate = true;
    }
  }
  return { approximate, bytes };
}

function planTextChecks(psd: Psd, items: ImportablePsdLayer[], bytes: number, lastSkipped: number) {
  if (psd.colorMode !== RGB_COLOR_MODE || psd.bitsPerChannel !== 8 || psd.channels !== 3 ||
      !psd.imageResources?.versionInfo?.hasRealMergedData || !psd.rawCompositeData?.length) return;
  const canvasBytes = Math.max(0, ...items.map(item => estimatePixelBytes(item.width, item.height)));
  if (bytes + canvasBytes + estimatePixelBytes(psd.width, psd.height) + 512 * 1024 > LIMITS.maxDecodedDocumentBytes) return;
  for (const [index, layer] of items.entries()) {
    if (!layer.source.text || !layer.visible || layer.opacity !== 1 || layer.vector || layer.mask ||
        layer.inheritedMasks.length || layer.clipped || layer.adjustment || layer.source.effects ||
        layer.source.blendMode !== 'normal' || layer.x < 0 || layer.y < 0 ||
        layer.x + layer.width > psd.width || layer.y + layer.height > psd.height) continue;
    const overlapsPaint = (other: ImportablePsdLayer) => other.visible && rectanglesOverlap(other, layer) && (
      other.opacity > 0 || (other.gradient && other.gradient.opacity > 0 && other.layerOpacity > 0)
    );
    const above = items.slice(index + 1);
    if (above.some(overlapsPaint)) continue;
    let backing = index - 1;
    while (backing >= lastSkipped && !overlapsPaint(items[backing])) backing--;
    if (backing < lastSkipped) continue;
    const below = items[backing];
    if (below.clipped || below.adjustment || below.gradient || items[backing + 1]?.clipped) continue;
    if (!fitsTextShadowBudget([...items.slice(backing + 1, index), ...above], layer)) continue;
    layer.textBacking = backing;
  }
}

function rectanglesOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function hasActiveRasterMaskMetadata(layer: PsdLayer): boolean {
  return (layer.mask !== undefined && !layer.mask.disabled) || (layer.realMask !== undefined && !layer.realMask.disabled);
}

function countPsdMaskBytes(currentBytes: number, mask: PsdRasterMask, name: string): number {
  const label = mask.field === 'mask' ? `PSD mask "${name}"` : `PSD real mask "${name}"`;
  return addPsdDecodedBytes(currentBytes, mask.width, mask.height, psdDecodedBytesPerPixel(mask.owner.rawData?.bitsPerChannel), label);
}

function mayChangeAppearance(layer: PsdLayer): boolean {
  if (layer.clipping || layer.adjustment || layer.vectorFill || (layer.vectorMask && !layer.vectorMask.disable) ||
      (layer.effects && !layer.effects.disabled) || (layer.fillOpacity ?? 1) < 1) return true;
  if (layer.children?.length) {
    return (layer.opacity ?? 1) < 1 ||
      (layer.blendMode !== undefined && layer.blendMode !== 'pass through');
  }
  return layer.blendMode !== undefined && layer.blendMode !== 'normal' && readPsdBlendMode(layer.blendMode) === 'normal';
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
  if (typeof value === 'string') {
    const mode = value.replaceAll(' ', '-');
    if ((BLEND_MODES as readonly string[]).includes(mode)) return mode as BlendMode;
  }
  return 'normal';
}
