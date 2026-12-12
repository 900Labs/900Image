import type { BlendMode, Layer } from '../types';
import { applyAdjustments } from '../filters/adjustments';
import { validateCanvasSize } from '../utils/limits';
import { drawColorBlend, isColorBlend, type ClipCoverage } from './color-blend';

type RenderContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function drawRasterImage(
  ctx: RenderContext, source: HTMLCanvasElement, x: number, y: number, mode: BlendMode, coverage?: ClipCoverage,
): void {
  if (isColorBlend(mode) || coverage) drawColorBlend(ctx, source, x, y, mode, coverage);
  else ctx.drawImage(source, x, y);
}

function drawMaskedPixels(
  layer: Layer, mask: HTMLCanvasElement, x: number, y: number,
  draw: (source: HTMLCanvasElement, x: number, y: number) => void,
  bounds?: { x: number; y: number; width: number; height: number },
): void {
  // Keep only the source pixels that can reach the clipping surface.
  const left = bounds ? Math.max(0, Math.floor(bounds.x - x)) : 0;
  const top = bounds ? Math.max(0, Math.floor(bounds.y - y)) : 0;
  const right = bounds ? Math.min(layer.width, Math.ceil(bounds.x + bounds.width - x)) : layer.width;
  const bottom = bounds ? Math.min(layer.height, Math.ceil(bounds.y + bounds.height - y)) : layer.height;
  const tmp = document.createElement('canvas');
  tmp.width = right - left;
  tmp.height = bottom - top;
  try {
    const tmpCtx = tmp.getContext('2d')!;
    tmpCtx.drawImage(layer.canvas, -left, -top);
    tmpCtx.globalCompositeOperation = 'destination-in';
    tmpCtx.drawImage(mask, -left, -top);
    draw(tmp, x + left, y + top);
  } finally {
    tmp.width = tmp.height = 0;
  }
}

function drawLayerWithMask(
  ctx: RenderContext, layer: Layer, x = layer.x, y = layer.y, cropToTarget = false, coverage?: ClipCoverage,
): void {
  if (layer.maskEnabled && layer.mask) {
    const bounds = coverage
      ? { x: coverage.x, y: coverage.y, width: coverage.image.width, height: coverage.image.height }
      : cropToTarget ? { x: 0, y: 0, width: ctx.canvas.width, height: ctx.canvas.height } : undefined;
    drawMaskedPixels(layer, layer.mask, x, y, (source, drawX, drawY) => {
      drawRasterImage(ctx, source, drawX, drawY, layer.blendMode, coverage);
    }, bounds);
  } else {
    drawRasterImage(ctx, layer.canvas, x, y, layer.blendMode, coverage);
  }
}

function drawLayer(ctx: RenderContext, layer: Layer, group?: HTMLCanvasElement): void {
  ctx.save();
  try {
    ctx.globalAlpha = layer.opacity;
    if (layer.blendMode !== 'normal' && !isColorBlend(layer.blendMode)) {
      ctx.globalCompositeOperation = layer.blendMode;
    }
    if (group) drawRasterImage(ctx, group, layer.x, layer.y, layer.blendMode);
    else drawLayerWithMask(ctx, layer);
  } finally {
    ctx.restore();
  }
}

function clipContributes(layer: Layer, base: Layer): boolean {
  return layer.visible && layer.opacity > 0 &&
    layer.x < base.x + base.width && layer.x + layer.width > base.x &&
    layer.y < base.y + base.height && layer.y + layer.height > base.y;
}

function makeOpaque(ctx: CanvasRenderingContext2D): void {
  const { width, height } = ctx.canvas;
  const rows = Math.max(1, Math.floor(256 * 1024 / width));
  for (let y = 0; y < height; y += rows) {
    const image = ctx.getImageData(0, y, width, Math.min(rows, height - y));
    for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
    ctx.putImageData(image, 0, y);
  }
}

function drawPassThroughRun(ctx: RenderContext, layers: Layer[], start: number, end: number): void {
  const base = layers[start];
  const drawStack = (image: HTMLCanvasElement, x: number, y: number) => {
    // The carrier blends against lower layers before the external clips.
    drawLayer(ctx, base, image);
    const coverage = { image, x, y, opacity: base.opacity };
    ctx.save();
    try {
      for (let i = start + 1; i < end; i++) {
        const child = layers[i];
        if (!clipContributes(child, base)) continue;
        ctx.globalAlpha = child.opacity;
        drawLayerWithMask(ctx, child, child.x, child.y, false, coverage);
      }
    } finally {
      ctx.restore();
    }
  };
  if (base.maskEnabled && base.mask) drawMaskedPixels(base, base.mask, base.x, base.y, drawStack);
  else drawStack(base.canvas, base.x, base.y);
}

function drawRasterRun(ctx: RenderContext, layers: Layer[], start: number, limit: number): number {
  const base = layers[start];
  let end = start + 1;
  let hasVisibleClip = false;
  let hasBlendedClip = false;
  while (end < limit && layers[end].clipped && !layers[end].isAdjustment) {
    const child = layers[end++];
    if (!clipContributes(child, base)) continue;
    hasVisibleClip = true;
    hasBlendedClip ||= child.blendMode !== 'normal';
  }

  if (!hasVisibleClip) {
    drawLayer(ctx, base);
    return end;
  }

  if (base.clippingPassThrough) {
    drawPassThroughRun(ctx, layers, start, end);
    return end;
  }

  const group = document.createElement('canvas');
  group.width = base.width;
  group.height = base.height;
  try {
    const groupCtx = hasBlendedClip
      ? group.getContext('2d', { willReadFrequently: true })!
      : group.getContext('2d')!;
    const mask = base.maskEnabled ? base.mask : null;
    groupCtx.drawImage(base.canvas, 0, 0);
    if (hasBlendedClip) {
      // Blend modes use source-over alpha. Blend against opaque RGB and
      // restore the base coverage after all children have been applied.
      makeOpaque(groupCtx);
    } else if (mask) {
      groupCtx.globalCompositeOperation = 'destination-in';
      groupCtx.drawImage(mask, 0, 0);
    }

    const normalClipOperation = hasBlendedClip ? 'source-over' : 'source-atop';
    for (let i = start + 1; i < end; i++) {
      const child = layers[i];
      if (!clipContributes(child, base)) continue;
      groupCtx.globalAlpha = child.opacity;
      if (!isColorBlend(child.blendMode)) {
        groupCtx.globalCompositeOperation = child.blendMode === 'normal' ? normalClipOperation : child.blendMode;
      }
      drawLayerWithMask(groupCtx, child, child.x - base.x, child.y - base.y, true);
    }

    if (hasBlendedClip) {
      groupCtx.globalAlpha = 1;
      groupCtx.globalCompositeOperation = 'destination-in';
      groupCtx.drawImage(base.canvas, 0, 0);
      if (mask) groupCtx.drawImage(mask, 0, 0);
    }
    drawLayer(ctx, base, group);
  } finally {
    group.width = group.height = 0;
  }
  return end;
}

export function renderComposite(
  ctx: RenderContext,
  layers: Layer[],
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);

  const skipSet = new Set<number>();
  const adjustmentRanges: { idx: number; startIdx: number }[] = [];

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l.isAdjustment && !l.clipped && l.visible && l.opacity > 0 && l.adjustmentValues) {
      const hasEffect = Object.values(l.adjustmentValues).some((v) => v !== 0);
      if (!hasEffect) continue;

      let startIdx = 0;
      if (adjustmentRanges.length > 0) {
        startIdx = adjustmentRanges[adjustmentRanges.length - 1].idx + 1;
      }
      adjustmentRanges.push({ idx: i, startIdx });
      for (let j = startIdx; j < i; j++) {
        skipSet.add(j);
      }
    }
  }

  let i = 0;
  while (i < layers.length) {
    const layer = layers[i];

    if (layer.clipped || !layer.visible || layer.opacity <= 0) {
      i++;
      continue;
    }

    if (layer.isAdjustment && layer.adjustmentValues) {
      const adjValues = layer.adjustmentValues;
      const hasEffect = Object.values(adjValues).some((v) => v !== 0);
      if (!hasEffect) {
        i++;
        continue;
      }

      let startIdx = 0;
      for (let j = i - 1; j >= 0; j--) {
        if (layers[j].isAdjustment && !layers[j].clipped && layers[j].visible && layers[j].opacity > 0) {
          startIdx = j + 1;
          break;
        }
      }

      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = width;
      tmpCanvas.height = height;
      try {
        const tmpCtx = tmpCanvas.getContext('2d')!;
        for (let j = startIdx; j < i;) {
          const l = layers[j];
          j = l.visible && l.opacity > 0 && !l.isAdjustment && !l.clipped
            ? drawRasterRun(tmpCtx, layers, j, i)
            : j + 1;
        }

        const imageData = tmpCtx.getImageData(0, 0, width, height);
        const adjusted = applyAdjustments(imageData, adjValues, layer.adjustmentVersion);
        tmpCtx.putImageData(adjusted, 0, 0);

        ctx.save();
        try {
          ctx.globalAlpha = layer.opacity;
          ctx.drawImage(tmpCanvas, 0, 0);
        } finally {
          ctx.restore();
        }
      } finally {
        tmpCanvas.width = tmpCanvas.height = 0;
      }

      i++;
    } else if (skipSet.has(i)) {
      i++;
    } else if (layer.isAdjustment) {
      drawLayer(ctx, layer);
      i++;
    } else {
      i = drawRasterRun(ctx, layers, i, layers.length);
    }
  }
}

export function flattenToCanvas(
  layers: Layer[],
  width: number,
  height: number,
): HTMLCanvasElement {
  validateCanvasSize(width, height, 'Composite canvas');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  renderComposite(ctx, layers, width, height);
  return canvas;
}

const _offscreenSupported = typeof OffscreenCanvas !== 'undefined';

export function flattenToOffscreen(
  layers: Layer[],
  width: number,
  height: number,
): OffscreenCanvas | null {
  if (!_offscreenSupported) return null;
  validateCanvasSize(width, height, 'Composite canvas');
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  renderComposite(ctx, layers, width, height);
  return canvas;
}
