import type { Psd } from 'ag-psd';
import { estimatePixelBytes, LIMITS } from './limits';
import type { Layer } from '../types';
import type { ImportablePsdLayer } from './psd-import';
import {
  MAX_LAYER_EFFECT_WORK_PIXELS, hasDefaultBlendRanges, planPsdClippedColor, planPsdClippedInset,
  planPsdVectorBorder, type PsdEffectPlan,
} from './psd-effects';

// Keep the effects for one clipping run together. The original host and child
// have already been admitted and must remain usable if any check fails.
interface ClippedStyles {
  host: PsdEffectPlan[];
  child: PsdEffectPlan[];
}

function eligibleHost(layer: ImportablePsdLayer) {
  const { source, mask } = layer;
  return layer.visible && layer.opacity === 1 && !layer.clipped && !layer.clippingPassThrough &&
    !layer.vector && !layer.effects && !layer.adjustments && !layer.inheritedMasks.length &&
    !source.clipping && !source.text && !source.adjustment && !source.placedLayer &&
    !source.filterMask && !source.filterEffectsMasks?.length && !source.knockout && !source.layerMaskAsGlobalMask &&
    !source.blendInteriorElements && source.blendClippendElements !== false && source.transparencyShapesLayer !== false &&
    (source.blendMode ?? 'normal') === 'normal' && hasDefaultBlendRanges(source.blendingRanges) &&
    !source.realMask && (!source.mask || (mask && (source.mask.userMaskDensity ?? 1) === 1 &&
      !(source.mask.userMaskFeather ?? 0)));
}

function active(style?: { enabled?: boolean; present?: boolean }) {
  return style && style.enabled !== false && style.present !== false;
}

// A host with an inside vector border paints it over the clips and gradient.
// An inset layer effect, if present, follows the masked silhouette above it.
function planHost(layer: ImportablePsdLayer, psd: Psd): PsdEffectPlan[] | undefined {
  const { source } = layer;
  const border = source.vectorStroke?.strokeEnabled
    ? planPsdVectorBorder(source, layer, psd.width, psd.height) : undefined;
  if (source.vectorStroke?.strokeEnabled && !border) return;
  if (!source.effects || source.effects.disabled) return border ? [border] : [];
  const { stroke = [], gradientOverlay = [], disabled: _disabled, scale = 1, ...other } = source.effects;
  if (scale !== 1 || Object.values(other).some(style => Array.isArray(style) ? style.some(active) : active(style))) return;
  const gradients = gradientOverlay.filter(active);
  if (gradients.length !== Number(!!layer.gradient)) return;
  const insets = stroke.filter(active);
  if (!insets.length) return border ? [border] : [];
  if (!border || insets.length !== 1) return;
  const inset = planPsdClippedInset(insets[0], layer);
  if (inset) return [border, inset];
}

function planClippedStyles(psd: Psd, items: ImportablePsdLayer[], index: number): ClippedStyles | undefined {
  const base = items[index - 1], layer = items[index];
  if (!base || layer.directBase !== base.source || !layer.clipped || !layer.visible ||
      layer.effects || layer.vector || layer.inheritedMasks.length || !eligibleHost(base)) return;
  // A non-Normal sibling can switch the renderer to a different blend path.
  for (let i = index; items[i]?.clipped; i++) {
    if ((items[i].source.blendMode ?? 'normal') !== 'normal') return;
  }
  const child = planPsdClippedColor(layer.source, layer, psd.width, psd.height);
  if (!child.length) {
    if (!base.source.vectorStroke?.strokeEnabled) return;
    // Leave an unsupported child overlay and its host together on the original path.
    const styles = layer.source.effects;
    if (!styles?.disabled && styles?.solidFill?.some(active)) return;
  }
  const host = planHost(base, psd);
  if (!host || (!host.length && !child.length)) return;
  return { host, child };
}

// With source-atop, a second application of partial child alpha mixes the
// host into the result again. Partial HOST alpha is safe and stays editable.
function binaryPaint(layer: Layer) {
  const rows = Math.floor(65_536 / layer.width);
  let painted = false;
  for (let y = 0; y < layer.height; y += rows) {
    const { data } = layer.ctx.getImageData(0, y, layer.width, Math.min(rows, layer.height - y));
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] === 255) painted = true;
      else if (data[i] !== 0) return false;
    }
  }
  return painted;
}

export function applyClippedStyles(
  psd: Psd, items: ImportablePsdLayer[], layers: Layer[],
  budget: { count: number; bytes: number; scratch: number; work: number },
) {
  const refinements: { host: PsdEffectPlan[]; inset: PsdEffectPlan }[] = [];
  let { count, bytes, scratch, work } = budget;
  for (let index = 1; index < items.length && count < LIMITS.maxLayers; index++) {
    const plan = planClippedStyles(psd, items, index);
    if (!plan) continue;
    const { host, child } = plan;
    const inset = host[1];
    if (inset?.fallback) host[1] = inset.fallback;
    const paints = [...host, ...child];
    if (count + paints.length > LIMITS.maxLayers) continue;
    const cost = paints.reduce((total, paint) => total + paint.workPixels, 0);
    const retained = paints.reduce((total, paint) => total + estimatePixelBytes(paint.width, paint.height), 0);
    const peak = Math.max(scratch, ...paints.map(paint => paint.transientBytes));
    if (work + cost > MAX_LAYER_EFFECT_WORK_PIXELS || bytes + retained + peak > LIMITS.maxDecodedDocumentBytes) continue;

    // Even a rejected shape costs a pixel scan, but consumes no layer slots.
    work += cost;
    if (host.length && !host[0].validate?.(layers[index - 1])) continue;
    if (child.length && !(child[0].validate ?? binaryPaint)(layers[index])) continue;
    count += paints.length;
    bytes += retained;
    scratch = peak;
    if (host.length) items[index - 1].effects = host;
    if (child.length) items[index].effects = child;
    if (inset?.fallback && items[index - 1].mask) refinements.push({ host, inset });
  }

  // The refined inset uses the same canvas and scratch space. Only spend
  // extra work on its edge after reserving every complete clipping run.
  for (const { host, inset } of refinements) {
    const extra = inset.workPixels - host[1].workPixels;
    if (work + extra > MAX_LAYER_EFFECT_WORK_PIXELS) continue;
    work += extra;
    host[1] = inset;
  }
}
