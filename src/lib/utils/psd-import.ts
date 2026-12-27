import type { BlendMode, Layer, Rect } from '../types';
import type { Layer as PsdLayer, LayerMaskData, PixelData, Psd } from 'ag-psd';
import { BLEND_MODES } from '../types';
import { createLayer, normalizeLayerName, updateThumbnail } from '../canvas/layer';
import { renderComposite } from '../canvas/renderer';
import { drawPsdAdjustmentStack } from './psd-adjustment-stack';
import { createPsdAdjustmentPlan, planPsdBrightness, type PsdAdjustmentPlan } from './psd-brightness';
import { planPsdColorAdjustment } from './psd-color-adjustments';
import { drawPsdGroup } from './psd-group-composite';
import { applyClippedStyles } from './psd-clipping';
import { planPsdGroup, type PsdGroupPlan } from './psd-group-plan';
import { hasDefaultBlendRanges, isolatedStrokeFrame, MAX_LAYER_EFFECT_WORK_PIXELS, planPsdClippedStrokes, planPsdEffects, type PsdEffectPlan } from './psd-effects';
import { planPsdGradient, type PsdGradientPlan } from './psd-gradient';
import {
  applyNestedGroupMask, applyPsdMaskIntersection, balanceGroupMask, decodeZipMask, hasSoftPsdMask, projectPsdMask, validPsdMaskRle,
} from './psd-mask';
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
  const { items, groupMaskUsage, documentAdjustments, clipBudget, approximate: approximateStructure } =
    collectPsdLayers(psd, getCompositeImageData);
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
          if (usage.compositeMask?.kind === 'group') {
            usage.compositeMask.mask = projectPsdMask({ x: 0, y: 0 }, mask.owner.left ?? 0, mask.owner.top ?? 0, mask.source, pixels);
          }
          // Partial group opacity also makes fully revealed mask pixels translucent.
          if (usage.overlaps && (usage.groupOpacity !== undefined || hasSoftPsdMask(mask.source, pixels))) {
            approximate = true;
            if (!usage.nested && canBalanceGroup(mask, usage.visibleLeaves, usage.groupOpacity)) usage.stack = [];
          }
          groupPixels.set(mask, pixels);
        }
        if (usage.nested || (layer.visible && layer.opacity > 0)) usage.stack?.push(layer);
        if (!usage.nested) projections.push(projectPsdMask(layer, mask.owner.left ?? 0, mask.owner.top ?? 0, mask.source, pixels));
      }
      if (ownMask && ownPixels) projections.push(projectPsdMask(layer, layer.x, layer.y, ownMask.source, ownPixels));
      applyPsdMaskIntersection(layer, projections);
      // Complete the innermost group first. Its corrected coverage becomes
      // the input to the enclosing group, even when both end at this leaf.
      for (let i = item.inheritedMasks.length - 1; i >= 0; i--) {
        const mask = item.inheritedMasks[i];
        const usage = groupMaskUsage.get(mask)!;
        if (--usage.remaining !== 0) continue;
        if (usage.stack) {
          const projection = projectPsdMask({ x: 0, y: 0 }, mask.owner.left ?? 0, mask.owner.top ?? 0,
            mask.source, groupPixels.get(mask)!);
          if (usage.nested) applyNestedGroupMask(usage.stack, projection);
          else balanceGroupMask(usage.stack, projection, usage.groupOpacity);
          usage.stack = undefined;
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
  if (clipBudget) applyClippedStyles(psd, items, layers, clipBudget);
  const starts = await insertPsdStyles(items, layers, width, height, decodeAdditionalMask);
  for (const { index, adjustments } of documentAdjustments) {
    // Include previous snapshots, but never the next layer or its shadows.
    const end = index === starts.length ? layers.length : layers.indexOf(starts[index]);
    if (end <= 0) continue;
    const snapshot = createLayer(width, height);
    try {
      renderComposite(snapshot.ctx, layers.slice(0, end), width, height);
      // An opaque document copy would otherwise fill holes or change alpha.
      if (isOpaque(snapshot)) {
        layers.splice(end, 0, ...await renderAdjustments(snapshot, adjustments, decodeAdditionalMask));
      }
    } finally {
      releaseCanvas(snapshot.canvas);
    }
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

function isOpaque(layer: Layer): boolean {
  const rows = Math.max(1, Math.floor(65_536 / layer.width));
  for (let y = 0; y < layer.height; y += rows) {
    const { data } = layer.ctx.getImageData(0, y, layer.width, Math.min(rows, layer.height - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  }
  return true;
}

type DecodeMask = (mask: PsdRasterMask) => Promise<PixelData>;

async function renderAdjustments(base: Layer, adjustments: ImportableAdjustment[], decode: DecodeMask) {
  const stack = [];
  for (const { plan, name, opacity, visible, mask, clipped } of adjustments) {
    const valid = mask && (mask.channel.compression !== 1 ||
      validPsdMaskRle(mask.channel.data!, mask.width, mask.height, mask.owner.rawData!.large));
    const pixels = valid ? await decode(mask).catch(() => undefined) : undefined;
    // A damaged optional mask must never expose unmasked paint. Later
    // adjustments depend on this result, so stop at the last valid snapshot.
    if (mask && !pixels && !mask.source.disabled) break;
    const paint = createLayer(base.width, base.height, name, base.x, base.y);
    paint.clipped = clipped;
    paint.opacity = opacity;
    paint.visible = visible;
    if (mask && pixels) {
      const { source, owner } = mask;
      applyPsdMaskIntersection(paint, [projectPsdMask(paint, owner.left ?? 0, owner.top ?? 0, source, pixels)]);
      paint.maskEnabled = !source.disabled;
    }
    stack.push({ paint, plan });
  }
  if (stack.length === 1) stack[0].plan.draw(stack[0].paint.ctx, base);
  else drawPsdAdjustmentStack(base, stack);
  return stack.map(({ paint }) => {
    updateThumbnail(paint);
    return paint;
  });
}

// Group masks were decoded once with the sources. Adjustment masks are
// optional here, but the entire snapshot depends on every active one.
async function appendGroupCopy(
  plan: PsdGroupPlan, layers: Layer[], last: number, width: number, height: number, decode: DecodeMask,
) {
  for (const [mask, step] of plan.adjustmentMasks) {
    if (mask.channel.compression === 1 && !validPsdMaskRle(mask.channel.data!, mask.width, mask.height, mask.owner.rawData!.large)) return;
    const pixels = await decode(mask).catch(() => undefined);
    if (!pixels) return;
    step.mask = projectPsdMask({ x: 0, y: 0 }, mask.owner.left ?? 0, mask.owner.top ?? 0, mask.source, pixels);
  }
  for (const step of plan.groupMasks.values()) if (!step.mask) return;
  const copy = createLayer(width, height, normalizeLayerName(plan.name, ' / Composite'));
  drawPsdGroup(copy.ctx, width, height, layers, plan.steps);
  copy.blendMode = plan.mode;
  updateThumbnail(copy);
  for (let i = plan.first; i <= last; i++) layers[i].visible = false;
  layers.splice(last + 1, 0, copy);
}

// Insert from the top down so the original stack indices remain valid.
async function insertPsdStyles(items: ImportablePsdLayer[], layers: Layer[], width: number, height: number, decode: DecodeMask) {
  const starts = layers.slice();
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.composite) {
      await appendGroupCopy(item.composite, layers, i, width, height, decode);
      for (const step of item.composite.adjustmentMasks.values()) step.mask = undefined;
    }
    const base = layers[i];
    const behind: Layer[] = [];
    const above: Layer[] = [];
    for (let effect of item.effects ?? []) {
      const name = normalizeLayerName(base.name, effect.suffix);
      const paint = createLayer(effect.width, effect.height, name, effect.x, effect.y);
      if (effect.draw(paint.ctx, base) === false && effect.fallback) {
        effect = effect.fallback;
        effect.draw(paint.ctx, base);
      }
      paint.clipped = !!effect.clipToBase;
      paint.opacity = effect.clipToBase ? effect.opacity : item.layerOpacity * effect.opacity;
      paint.blendMode = effect.blendMode;
      paint.visible = base.visible;
      updateThumbnail(paint);
      (effect.above ? above : behind).push(paint);
    }
    if (item.adjustments) layers.splice(i + 1, 0, ...await renderAdjustments(base, item.adjustments, decode));
    if (item.gradient) insertGradient(layers, i, item, item.gradient);
    if (above.length) {
      let end = i + 1;
      // The child's effects belong below later siblings and the host's effects.
      if (!item.clipped) while (layers[end]?.clipped) end++;
      layers.splice(end, 0, ...above);
    }
    if (behind.length) {
      starts[i] = behind[0];
      layers.splice(i, 0, ...behind);
    }
  }
  return starts;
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

export type PsdRasterMask = NonNullable<ReturnType<typeof selectRasterMask>>;

interface ImportableAdjustment {
  clipped: boolean;
  plan: PsdAdjustmentPlan;
  name: string;
  opacity: number;
  visible: boolean;
  mask?: PsdRasterMask;
}

interface DocumentAdjustmentRun {
  index: number;
  adjustments: ImportableAdjustment[];
}

export interface ImportablePsdLayer {
  composite?: PsdGroupPlan;
  directBase?: PsdLayer;
  source: PsdLayer;
  vector?: PsdVectorPlan;
  gradient?: PsdGradientPlan;
  adjustments?: ImportableAdjustment[];
  dependentClips?: ImportablePsdLayer[];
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
  groupOpacity?: number;
  stack?: Layer[];
  nested?: boolean;
  compositeMask?: PsdGroupPlan['steps'][number];
}

// Only source-over subtrees can be represented by changing mask coverage
// alone. Leave clipped, transformed or separately blended groups on the
// ordinary intersection path, including every descendant of those groups.
function simpleMaskTree(layer: PsdLayer, admitted: Set<PsdLayer>, groupOpacity = 1): boolean {
  if (hasActiveRasterMaskMetadata(layer) && !admitted.has(layer)) return false;
  if (layer.clipping || layer.adjustment || (layer.effects && !layer.effects.disabled) ||
      (layer.vectorMask && !layer.vectorMask.disable)) return false;
  const mode = layer.blendMode ?? 'normal';
  if (!layer.children?.length) return mode === 'normal';
  return (mode === 'normal' || mode === 'pass through') && (layer.opacity ?? 1) === groupOpacity &&
    (layer.fillOpacity ?? 1) === 1 && layer.children.every(child => simpleMaskTree(child, admitted));
}

function planNestedMasks(items: ImportablePsdLayer[], usages: Map<PsdRasterMask, GroupMaskUsage>, bytes: number): number {
  if (bytes + 768 * 1024 > LIMITS.maxDecodedDocumentBytes) return 0;
  let work = 0;
  const roots = new Set(items.filter(item => item.inheritedMasks.length > 1).map(item => item.inheritedMasks[0]));
  for (const root of roots) {
    if (!usages.get(root)!.overlaps) continue;
    const members = items.filter(item => item.inheritedMasks[0] === root);
    if (members.some(item => item.clipped || item.clippingPassThrough || item.layerOpacity !== (item.source.opacity ?? 1))) continue;
    const masks = new Set(members.flatMap(item => item.inheritedMasks));
    const admitted = new Set([...masks].map(mask => mask.owner));
    for (const item of members) if (item.mask && !item.mask.source.disabled) admitted.add(item.source);
    if (!simpleMaskTree(root.owner, admitted)) continue;
    if ([...masks].some(({ source, owner }) => owner.rawData?.bitsPerChannel !== 8 ||
        (source.userMaskDensity ?? 1) !== 1 || source.userMaskFeather ||
        ((source.defaultColor ?? 0) !== 0 && source.defaultColor !== 255))) continue;
    const cost = members.reduce((sum, item) => sum + item.width * item.height * item.inheritedMasks.length, 0);
    if (work + cost > LIMITS.maxAdjustmentWorkPixels) continue;
    work += cost;
    for (const mask of masks) {
      const usage = usages.get(mask)!;
      usage.nested = true;
      usage.stack = [];
    }
  }
  return work;
}

function canBalanceGroup(mask: PsdRasterMask, siblings: ImportablePsdLayer[], opacity = 1): boolean {
  const { owner, source } = mask;
  // A single, shared 8-bit mask over direct source-over children. Independent
  // blend stacks or nested groups need their own compositing boundaries.
  return owner.rawData?.bitsPerChannel === 8 && !owner.clipping && (owner.opacity ?? 1) === opacity &&
    (owner.fillOpacity ?? 1) === 1 && (!owner.blendMode || ['normal', 'pass through'].includes(owner.blendMode)) &&
    (source.userMaskDensity ?? 1) === 1 && !source.userMaskFeather &&
    (source.defaultColor === undefined || source.defaultColor === 0 || source.defaultColor === 255) &&
    siblings.every(item => !item.clipped && item.inheritedMasks.length === 1 &&
      owner.children?.includes(item.source) && (item.source.blendMode ?? 'normal') === 'normal' &&
      !item.gradient && !item.clippingPassThrough && item.layerOpacity === opacity * (item.source.opacity ?? 1));
}

// Direct Normal children give the same source-over contribution in isolated
// and Pass Through groups. Black defaults require no work outside the mask.
function planTranslucentGroupMasks(psd: Psd, usages: Map<PsdRasterMask, GroupMaskUsage>, bytes: number, work: number): number {
  if (psd.bitsPerChannel !== 8 || psd.colorMode !== RGB_COLOR_MODE ||
      bytes + 768 * 1024 > LIMITS.maxDecodedDocumentBytes) return work;
  for (const [mask, usage] of usages) {
    const { owner, source } = mask;
    const opacity = owner.opacity ?? 1;
    const siblings = usage.visibleLeaves;
    if (!usage.overlaps || usage.nested || opacity <= 0 || opacity >= 1 || (source.defaultColor ?? 0) !== 0 ||
        owner.children?.length !== siblings.length || !canBalanceGroup(mask, siblings, opacity)) continue;
    const root = psd.children?.indexOf(owner) ?? -1;
    if (root < 0 || psd.children?.[root + 1]?.clipping) continue;
    const safeSource = (layer: PsdLayer) => !layer.knockout && !layer.blendInteriorElements && !layer.layerMaskAsGlobalMask &&
      layer.transparencyShapesLayer !== false && !layer.text && !layer.placedLayer && !layer.vectorFill &&
      (!layer.realMask || layer.realMask.disabled) && hasDefaultBlendRanges(layer.blendingRanges);
    if (!safeSource(owner) || siblings.some(item => item.vector || !safeSource(item.source) ||
        (item.source.fillOpacity ?? 1) !== 1 || (item.mask && !item.mask.source.disabled &&
          ((item.mask.source.userMaskDensity ?? 1) !== 1 || item.mask.source.userMaskFeather)))) continue;
    const admitted = new Set([owner, ...siblings.filter(item => item.mask && !item.mask.source.disabled).map(item => item.source)]);
    if (!simpleMaskTree(owner, admitted, opacity)) continue;
    const cost = siblings.reduce((sum, item) => sum + item.width * item.height, mask.width * mask.height);
    if (work + cost > LIMITS.maxAdjustmentWorkPixels) continue;
    work += cost;
    usage.groupOpacity = opacity;
  }
  return work;
}

export function validatePsdStructure(psd: Psd): void {
  validateCanvasSize(psd.width, psd.height, 'PSD canvas');
  collectPsdLayers(psd);
}

type ReadComposite = (psd: Psd) => PixelData | undefined;

function collectPsdLayers(psd: Psd, readComposite?: ReadComposite) {
  const result: ImportablePsdLayer[] = [];
  const runs: DocumentAdjustmentRun[] = [];
  let remainingAdjustments = LIMITS.maxLayers;
  let approximate = false;
  // ag-psd has already decoded these shared tiles, even if a style is skipped.
  const patternBytes = (owner: Psd | PsdLayer) =>
    owner.patterns?.reduce((sum, tile) => sum + tile.data.byteLength, 0) ?? 0;
  let tileBytes = patternBytes(psd);
  let decodedBytes = tileBytes;
  let retainedBytes = tileBytes;
  let lastSkipped = 0;

  function visit(
    psdLayers: PsdLayer[] | undefined, parentName = '', depth = 0, parentOpacity = 1, parentVisible = true,
    inheritedMasks: PsdRasterMask[] = [], documentScope = true,
  ): void {
    if (!psdLayers) return;
    if (depth > LIMITS.maxPsdGroupDepth) {
      throw new UserFacingError(`PSD group nesting is too deep. Maximum depth is ${LIMITS.maxPsdGroupDepth}.`);
    }

    // Clipping attaches to a sibling, never to a previous group's last leaf.
    let hasBase = false;
    let adjustmentBase: ImportablePsdLayer | undefined;
    let passThroughBase: ImportablePsdLayer | undefined;
    let runEnd = 0;
    for (const [index, psdLayer] of psdLayers.entries()) {
      const localTiles = patternBytes(psdLayer);
      tileBytes += localTiles;
      decodedBytes += localTiles;
      retainedBytes += localTiles;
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
        adjustmentBase = undefined;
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
        const plainGroup = visible && opacity === 1 && !psdLayer.clipping && !psdLayers[index + 1]?.clipping &&
          !hasActiveRasterMaskMetadata(psdLayer) &&
          (!psdLayer.vectorMask || psdLayer.vectorMask.disable) && (!psdLayer.effects || psdLayer.effects.disabled);
        const passesBackdrop = documentScope && plainGroup && psdLayer.blendMode === 'pass through';
        visit(psdLayer.children, name, depth + 1, psdLayer.clipping && hasBase ? ownOpacity : opacity, visible, masks, !!passesBackdrop);
        const members = result.slice(start);
        if (depth === 0 && plainGroup && members.length && psd.bitsPerChannel === 8 && psd.colorMode === RGB_COLOR_MODE) {
          if (psdLayer.blendMode === 'normal') planIsolatedAdjustment(psdLayer.children, members, name);
          members.at(-1)!.composite = planPsdGroup(psd, psdLayer, start, members,
            source => planAdjustment(source, source.name || 'Layer', 1, true), isNeutralAdjustment);
        }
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
        if (documentScope && result.length && remainingAdjustments && index >= runEnd &&
            psdLayer.adjustment && !psdLayer.clipping && psd.bitsPerChannel === 8 && psd.colorMode === RGB_COLOR_MODE) {
          runEnd = index + 1;
          while (psdLayers[runEnd]?.adjustment) runEnd++;
          const adjustments = documentRun(psdLayers, index, runEnd, parentName, remainingAdjustments);
          if (adjustments.length) {
            runs.push({ index: result.length, adjustments });
            remainingAdjustments -= adjustments.length;
          }
        }
        // Only consecutive adjustments on this sibling base can share RGB.
        if (hasBase && adjustmentBase && psdLayer.clipping && (adjustmentBase.adjustments?.length ?? 0) < LIMITS.maxLayers) {
          if (isNeutralAdjustment(psdLayer)) continue;
          const adjustment = planAdjustment(psdLayer, name, ownOpacity, visible);
          if (adjustment) {
            (adjustmentBase.adjustments ??= []).push(adjustment);
            continue;
          }
        }
        adjustmentBase = undefined;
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
        directBase: clipped && depth === 0 ? psdLayers[index - 1] : undefined,
        x: vector?.x ?? psdLayer.left ?? 0, y: vector?.y ?? psdLayer.top ?? 0,
        // The base applies the inherited group opacity once for the stack.
        layerOpacity: (clipped ? 1 : parentOpacity) * (psdLayer.opacity ?? 1),
        opacity: clipped ? ownOpacity : opacity,
        visible: visible && (!psdLayer.clipping || clipped),
      });
      if (!psdLayer.clipping) hasBase = true;
      adjustmentBase = psdLayer.clipping ? undefined : result.at(-1);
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
    decodedBytes = tileBytes;
  }
  if (result.length === 0) {
    const bytesPerPixel = psdDecodedBytesPerPixel(psd.bitsPerChannel, psd.colorMode);
    addPsdDecodedBytes(decodedBytes, psd.width, psd.height, bytesPerPixel, 'PSD background');
  }
  const bytes = Math.max(decodedBytes, retainedBytes);
  const maskWork = planTranslucentGroupMasks(psd, groupMaskUsage, bytes, planNestedMasks(result, groupMaskUsage, bytes));
  const styles = planStyles(psd, result, bytes, runs, maskWork, readComposite);
  for (const item of result) {
    if (item.composite) {
      for (const [mask, step] of item.composite.groupMasks) groupMaskUsage.get(mask)!.compositeMask = step;
    }
  }
  planTextChecks(psd, result, styles.bytes, lastSkipped);
  return { items: result, approximate: approximate || styles.approximate, groupMaskUsage,
    documentAdjustments: styles.documentAdjustments, clipBudget: styles.clipBudget };
}

// A Normal group with one raster base has a known local backdrop, even
// where the document is transparent. The adjustment and its followers
// share that base's coverage. Keep orphan clips hidden until reservation.
function planIsolatedAdjustment(children: PsdLayer[], members: ImportablePsdLayer[], name: string) {
  const [base, ...followers] = members;
  const source = children[1];
  if (!base || children.length !== members.length + 1 || children[0] !== base.source ||
      !base.visible || base.opacity !== 1 || base.source.clipping || !source?.adjustment ||
      source.clipping || source.children || source.hidden || (source.opacity ?? 1) !== 1 ||
      (source.fillOpacity ?? 1) !== 1 || (source.left ?? 0) !== (source.right ?? 0) ||
      (source.top ?? 0) !== (source.bottom ?? 0)) return;
  if (members.some(({ source, vector }) => vector || source.children || source.adjustment ||
      (source.blendMode ?? 'normal') !== 'normal' || source.effects || source.vectorMask ||
      hasActiveRasterMaskMetadata(source))) return;
  if (followers.some((item, i) => !item.source.clipping || item.source !== children[i + 2])) return;
  const adjustment = planAdjustment(source, `${name}/${source.name || 'Layer'}`, 1, true);
  if (!adjustment || adjustment.mask) return;
  base.adjustments = [{ ...adjustment, clipped: true }];
  base.dependentClips = followers;
}

// A no-op needs no paint, but unlike an unknown transfer it leaves a known
// input for the next adjustment. Only skip unambiguous identity settings.
function isNeutralAdjustment(source: PsdLayer) {
  if ((source.blendMode ?? 'normal') !== 'normal' || (source.effects && !source.effects.disabled)) return false;
  const a = source.adjustment;
  if (a?.type === 'exposure') return a.exposure === 0 && a.offset === 0 && a.gamma === 1;
  if (a?.type === 'brightness/contrast') return !a.auto && !a.brightness && !a.contrast;
  if (a?.type === 'curves') {
    return [a.rgb, a.red, a.green, a.blue].every(points => !points || (points[0]?.input === 0 &&
      points.at(-1)?.input === 255 && points.every(point => point.input === point.output)));
  }
  if (a?.type === 'hue/saturation') {
    return !a.master?.a && [a.master, a.reds, a.yellows, a.greens, a.cyans, a.blues, a.magentas]
      .every(range => !range || (!range.hue && !range.saturation && !range.lightness));
  }
  return false;
}

function planAdjustment(
  source: PsdLayer, name: string, opacity: number, visible: boolean, identityCarrier = false,
): ImportableAdjustment | undefined {
  if (!source.adjustment || (source.effects && !source.effects.disabled) || (source.vectorMask && !source.vectorMask.disable)) return;
  // A document adjustment uses an opaque snapshot as its temporary clipping
  // base. Keep the original layer metadata for mask decoding and projection.
  const clip = source.clipping ? source : { ...source, clipping: true };
  const plan = identityCarrier ? createPsdAdjustmentPlan(() => {}) : planPsdBrightness(clip) ?? planPsdColorAdjustment(clip);
  if (!plan) return;
  let mask = selectRasterMask(source);
  for (const field of ['mask', 'realMask'] as const) {
    const other = source[field];
    if (!other || other.disabled || mask?.field === field) continue;
    // Some writers emit a white, zero-area placeholder on unmasked adjustments.
    if (other.defaultColor !== 255 || other.right !== other.left || other.bottom !== other.top ||
        source.rawData?.channels.some(channel => channel.id === RASTER_MASK_CHANNEL[field] && channel.data?.length)) return;
  }
  if (mask) {
    const { width, height, channel, source: metadata } = mask;
    if (width > LIMITS.maxCanvasDimension || height > LIMITS.maxCanvasDimension || width * height > LIMITS.maxCanvasPixels ||
        source.rawData?.bitsPerChannel !== 8 || !channel.data?.length || ![0, 1, 2, 3].includes(channel.compression) ||
        (channel.compression === 0 && channel.data.length !== width * height) ||
        (channel.compression >= 2 && typeof DecompressionStream !== 'function') ||
        (metadata.userMaskDensity ?? 1) !== 1 || metadata.userMaskFeather) {
      if (!metadata.disabled) return;
      mask = undefined;
    }
  }
  return { plan, name, opacity, visible, mask, clipped: !!source.clipping };
}

function documentRun(children: PsdLayer[], start: number, end: number, parentName: string, limit: number) {
  const adjustments: ImportableAdjustment[] = [];
  let canClip = false;
  for (let i = start; i < end && adjustments.length < limit; i++) {
    const source = children[i];
    if (source.children || (source.clipping && !canClip) || (source.right ?? 0) !== (source.left ?? 0) ||
        (source.bottom ?? 0) !== (source.top ?? 0)) break;
    const opacity = (source.opacity ?? 1) * (source.fillOpacity ?? 1);
    const neutral = isNeutralAdjustment(source);
    if (neutral) {
      if (source.clipping) continue;
      canClip = false;
      // Only a subsequent clip needs an actual layer for an identity transfer.
      if (!children[i + 1]?.clipping || opacity !== 1 || source.hidden || hasActiveRasterMaskMetadata(source)) continue;
    }
    const name = source.name || 'Layer';
    const adjustment = planAdjustment(source, parentName ? `${parentName}/${name}` : name, opacity, !source.hidden, neutral);
    if (!adjustment) break;
    // A clip above a document adjustment shares the running RGB only
    // when that adjustment completely replaces the previous composite.
    if (!source.clipping) canClip = adjustment.visible && opacity === 1 && (!adjustment.mask || !!adjustment.mask.source.disabled);
    adjustments.push(adjustment);
  }
  return adjustments;
}

function canPairStrokes(layer: ImportablePsdLayer, base?: ImportablePsdLayer): boolean {
  const source = layer.directBase;
  return !!source && !!base && source === base.source && layer.visible && !layer.vector &&
    !base.clipped && base.visible && !base.vector && !base.adjustments && !base.clippingPassThrough &&
    !source.clipping && !source.effects && !source.knockout && !source.layerMaskAsGlobalMask &&
    !source.blendInteriorElements && source.blendClippendElements !== false && source.transparencyShapesLayer !== false &&
    (!source.vectorMask || !!source.vectorMask.disable) && !hasActiveRasterMaskMetadata(source) &&
    (source.blendMode ?? 'normal') === 'normal' && (source.fillOpacity ?? 1) === 1 && hasDefaultBlendRanges(source.blendingRanges);
}

// Reserve all original layers and masks first. Optional paint is rendered one
// layer at a time, so only the largest temporary working set needs to fit.
function planStyles(
  psd: Psd, items: ImportablePsdLayer[], bytes: number, runs: DocumentAdjustmentRun[], maskWork: number,
  readComposite?: ReadComposite,
) {
  type OptionalStyle = { layer: ImportablePsdLayer; effect: PsdEffectPlan };
  const fades: OptionalStyle[] = [];
  const compounds: OptionalStyle[] = [];
  const sampled: OptionalStyle[] = [];
  let count = items.length;
  let scratch = 0;
  let work = maskWork;
  let largest = Math.max(0, ...items.map(item => estimatePixelBytes(item.width, item.height)));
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

  function reserveStack(stack: ImportableAdjustment[], area: number, snapshot = false): boolean {
    const pixels = area / 4;
    let retained = 0;
    let cost = 0;
    let temporary = (stack.length === 1 ? 1 : 3) * Math.min(area, 256 * 1024);
    for (const { plan, mask } of stack) {
      retained += area;
      cost += pixels * plan.passes;
      if (mask) {
        const decoded = estimatePixelBytes(mask.width, mask.height);
        retained += area;
        cost += pixels + decoded / 4;
        temporary = Math.max(temporary, decoded + 12 * Math.min(pixels, 128 * 1024));
      }
    }
    cost += pixels * (stack.length - 1); // Mix earlier snapshots into the next input.
    if (snapshot) {
      // The composite may need a base group, a masked child and color blend
      // strips. Charge all admitted paint plus the document alpha scan.
      temporary = area + Math.max(temporary, 2 * largest + 6 * 1024 * 1024);
      cost += bytes / 4 + pixels;
    }
    if (work + cost > MAX_LAYER_EFFECT_WORK_PIXELS || !reserve(retained, temporary, stack.length)) {
      // Inactive masks are optional editing data and cannot change the image.
      if (!stack.some(item => item.mask?.source.disabled)) return false;
      for (const item of stack) if (item.mask?.source.disabled) item.mask = undefined;
      return reserveStack(stack, area, snapshot);
    }
    work += cost;
    // A later snapshot may composite a full-size masked layer generated here.
    if (snapshot) largest = Math.max(largest, area);
    return true;
  }

  for (const [index, layer] of items.entries()) {
    if (layer.composite) {
      const area = estimatePixelBytes(psd.width, psd.height);
      const { work: cost, temporary, maskBytes } = layer.composite;
      if (work + cost <= MAX_LAYER_EFFECT_WORK_PIXELS && reserve(area + maskBytes, temporary)) {
        largest = Math.max(largest, area);
        work += cost;
      } else {
        layer.composite = undefined;
        approximate = true;
      }
    }
    const eligible = rgb8 && !layer.clipped && !layer.source.clipping;
    const fill = layer.source.fillOpacity ?? 1;
    const area = estimatePixelBytes(layer.width, layer.height);
    const strip = Math.min(area, 256 * 1024);
    if (layer.adjustments && (!eligible || fill !== 1 || layer.clippingPassThrough || !reserveStack(layer.adjustments, area))) {
      layer.adjustments = undefined;
      approximate = true;
    } else if (layer.dependentClips) {
      for (const child of layer.dependentClips) {
        child.clipped = true;
        child.visible = !child.source.hidden;
      }
    }
    if (!rgb8 || !layer.source.effects) continue;
    if (eligible && (fill === 1 || (fill === 0 && !items[index + 1]?.clipped))) {
      const gradient = planPsdGradient(layer.source, psd.width, psd.height, layer);
      if (gradient?.opacity && reserve(fill ? area : 0, strip + (fill ? 0 : area))) layer.gradient = gradient;
    }
    // Expanding a shadow outside an inherited group mask would expose
    // otherwise hidden pixels. Keep those cases on the approximation path.
    if (layer.inheritedMasks.length || (eligible && items[index + 1]?.clipped)) continue;
    let effects = eligible ? planPsdEffects(layer.source, layer, psd.imageResources?.globalAngle, psd, layer.layerOpacity)
      : canPairStrokes(layer, items[index - 1]) ? planPsdClippedStrokes(layer.source, layer) : [];
    if (!effects.length) continue;
    // Reserve the ordinary outline first so enhanced coverage cannot
    // displace later styles, adjustments or a previously supported fill.
    const [outline] = effects;
    if (effects.length === 1 && (outline.fadingRaster || outline.compoundContour) && outline.fallback) {
      const upgrades = outline.compoundContour ? compounds : fades;
      upgrades.push({ layer, effect: outline });
      effects = [outline.fallback];
    }
    // A new fill must not displace a later existing stroke or adjustment.
    if (effects.length === 1 && effects[0].sampledStroke) {
      sampled.push({ layer, effect: effects[0] });
      continue;
    }
    // The pair and vector contour cost more than the original raster outline.
    // A failed reservation consumes no work, bytes or layer slots.
    const fallback = effects[0].fallback;
    for (const plans of fallback ? [effects, [fallback]] : [effects]) {
      const retained = plans.reduce((total, effect) => total + estimatePixelBytes(effect.width, effect.height), 0);
      const peak = Math.max(...plans.map(effect => effect.transientBytes));
      const cost = plans.reduce((sum, effect) => sum + effect.workPixels, 0);
      if (work + cost > MAX_LAYER_EFFECT_WORK_PIXELS || !reserve(retained, peak, plans.length)) {
        approximate = true;
        continue;
      }
      work += cost;
      layer.effects = plans;
      for (const effect of plans) largest = Math.max(largest, estimatePixelBytes(effect.width, effect.height));
      break;
    }
  }
  const documentAdjustments = runs.filter(run => !items[run.index]?.clipped &&
    reserveStack(run.adjustments, estimatePixelBytes(psd.width, psd.height), true));
  // Check optional pattern placement before allocating style layers. The
  // composite is shared for verification only and released after planning.
  let reference: PixelData | undefined;
  let triedReference = false;
  const pixels = psd.width * psd.height;
  for (const { layer, effect } of sampled) {
    const { rampBytes, patternFrame, verify } = effect.sampledStroke!;
    const area = effect.width * effect.height;
    const retained = 4 * area + rampBytes;
    if (count >= LIMITS.maxLayers || bytes + retained + Math.max(scratch, effect.transientBytes) > LIMITS.maxDecodedDocumentBytes ||
        work + effect.workPixels > MAX_LAYER_EFFECT_WORK_PIXELS) continue;
    if (verify) {
      if (!layer.visible || !patternFrame || !psd.children) continue;
      if (!triedReference) {
        triedReference = true;
        if (readComposite && psd.channels === 4 &&
            psd.imageResources?.versionInfo?.hasRealMergedData && psd.rawCompositeData?.length &&
            pixels <= 1_048_576 && bytes + 4 * pixels + 512 * 1024 <= LIMITS.maxDecodedDocumentBytes &&
            work + pixels <= MAX_LAYER_EFFECT_WORK_PIXELS) {
          work += pixels;
          try { reference = readComposite(psd); } catch { /* Optional evidence. Keep the original paint. */ }
        }
      }
      if (!reference || work + 2 * area + effect.workPixels > MAX_LAYER_EFFECT_WORK_PIXELS) continue;
      work += 2 * area;
      if (!verify(reference)) continue;
      const preview = reference;
      let compared = false;
      if (!isolatedStrokeFrame(psd.children, layer.source, patternFrame, other => {
        if (compared) return false;
        compared = true;
        const behind = items.find(item => item.source === other)?.effects?.[0];
        return !!behind && differentGradient(behind, patternFrame, preview);
      })) continue;
    }
    if (reserve(retained, effect.transientBytes)) {
      layer.effects = [effect];
      work += effect.workPixels;
    }
  }
  // Give existing raster refinements priority regardless of layer order.
  for (const { layer, effect } of [...fades, ...compounds]) {
    const original = layer.effects?.[0];
    if (!original || original !== effect.fallback) continue;
    const extra = effect.workPixels - original.workPixels;
    const peak = Math.max(scratch, effect.transientBytes);
    if (bytes + peak <= LIMITS.maxDecodedDocumentBytes && work + extra <= MAX_LAYER_EFFECT_WORK_PIXELS) {
      scratch = peak;
      layer.effects = [effect];
      work += extra;
    }
  }
  // The text reference is released before new clipping paints are allocated.
  // Leave document snapshots alone since their input work is already fixed.
  const clipBudget = rgb8 && !documentAdjustments.length ? { count, bytes, scratch, work } : undefined;
  return { approximate, bytes, documentAdjustments, clipBudget };
}

// Adjacent outlines can touch even when the underlying paint is separate.
// Only a previously admitted gradient below the tile can be ruled out by
// color. Reject it as ambiguous if it could have supplied a saved pixel.
function differentGradient(effect: PsdEffectPlan, frame: Rect, preview: PixelData): boolean {
  const gradient = effect.sampledStroke?.gradient;
  if (!gradient || effect.blendMode !== 'normal' || effect.opacity !== 1) return false;
  const pixel = new Uint8ClampedArray(4);
  const right = Math.min(effect.x + effect.width, frame.x + frame.width);
  const bottom = Math.min(effect.y + effect.height, frame.y + frame.height);
  for (let y = Math.max(frame.y, effect.y); y < bottom; y++) {
    for (let x = Math.max(frame.x, effect.x); x < right; x++) {
      const at = (y * preview.width + x) * 4;
      if (preview.data[at + 3] !== 255) continue;
      gradient.sample(x, y, pixel, 0);
      if (Math.abs(pixel[0] - preview.data[at]) <= 1 && Math.abs(pixel[1] - preview.data[at + 1]) <= 1 &&
          Math.abs(pixel[2] - preview.data[at + 2]) <= 1) return false;
    }
  }
  return true;
}

function planTextChecks(psd: Psd, items: ImportablePsdLayer[], bytes: number, lastSkipped: number) {
  if (psd.colorMode !== RGB_COLOR_MODE || psd.bitsPerChannel !== 8 || psd.channels !== 3 ||
      !psd.imageResources?.versionInfo?.hasRealMergedData || !psd.rawCompositeData?.length) return;
  const canvasBytes = Math.max(0, ...items.map(item => estimatePixelBytes(item.width, item.height)));
  if (bytes + canvasBytes + estimatePixelBytes(psd.width, psd.height) + 512 * 1024 > LIMITS.maxDecodedDocumentBytes) return;
  for (const [index, layer] of items.entries()) {
    if (!layer.source.text || !layer.visible || layer.opacity !== 1 || layer.vector || layer.mask ||
        layer.inheritedMasks.length || layer.clipped || layer.adjustments || layer.source.effects ||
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
    if (below.clipped || below.adjustments || below.gradient || items[backing + 1]?.clipped) continue;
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
