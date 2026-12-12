import type { Layer } from '../types';
import { applyAdjustments } from '../filters/adjustments';
import { validateCanvasSize } from '../utils/limits';

function drawLayerWithMask(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, layer: Layer): void {
  if (layer.maskEnabled && layer.mask) {
    const tmp = document.createElement('canvas');
    tmp.width = layer.width;
    tmp.height = layer.height;
    const tmpCtx = tmp.getContext('2d')!;
    tmpCtx.drawImage(layer.canvas, 0, 0);
    tmpCtx.globalCompositeOperation = 'destination-in';
    tmpCtx.drawImage(layer.mask, 0, 0);
    ctx.drawImage(tmp, layer.x, layer.y);
    tmp.width = tmp.height = 0;
  } else {
    ctx.drawImage(layer.canvas, layer.x, layer.y);
  }
}

export function renderComposite(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layers: Layer[],
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);

  const skipSet = new Set<number>();
  const adjustmentRanges: { idx: number; startIdx: number }[] = [];

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l.isAdjustment && l.visible && l.opacity > 0 && l.adjustmentValues) {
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

    if (!layer.visible || layer.opacity <= 0) {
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
        if (layers[j].isAdjustment && layers[j].visible && layers[j].opacity > 0) {
          startIdx = j + 1;
          break;
        }
      }

      const tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = width;
      tmpCanvas.height = height;
      const tmpCtx = tmpCanvas.getContext('2d')!;
      for (let j = startIdx; j < i; j++) {
        const l = layers[j];
        if (!l.visible || l.opacity <= 0 || l.isAdjustment) continue;
        tmpCtx.save();
        tmpCtx.globalAlpha = l.opacity;
        tmpCtx.globalCompositeOperation = l.blendMode as GlobalCompositeOperation;
        drawLayerWithMask(tmpCtx, l);
        tmpCtx.restore();
      }

      const imageData = tmpCtx.getImageData(0, 0, width, height);
      const adjusted = applyAdjustments(imageData, adjValues, layer.adjustmentVersion);
      tmpCtx.putImageData(adjusted, 0, 0);

      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(tmpCanvas, 0, 0);
      tmpCanvas.width = tmpCanvas.height = 0;
      ctx.restore();

      i++;
    } else if (skipSet.has(i)) {
      i++;
    } else {
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode as GlobalCompositeOperation;
      drawLayerWithMask(ctx, layer);
      ctx.restore();
      i++;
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
