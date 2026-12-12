import type { Layer, Rect } from '../types';
import type { PsdEffectPlan } from './psd-effects';

interface TextNeighbor {
  visible: boolean;
  layerOpacity: number;
  effects?: readonly Pick<PsdEffectPlan, 'x' | 'y' | 'width' | 'height' | 'opacity' | 'maxAlphaIn'>[];
}

// Recompose only where every overlapping effect is either proved empty or
// together bounded to one output level. Round each contribution up because
// the canvas can quantize successive draws separately.
export function fitsTextShadowBudget(neighbors: readonly TextNeighbor[], text: Rect): boolean {
  let bound = 0;
  for (const neighbor of neighbors) {
    if (!neighbor.visible || neighbor.layerOpacity <= 0) continue;
    for (const effect of neighbor.effects ?? []) {
      if (text.x >= effect.x + effect.width || text.x + text.width <= effect.x ||
          text.y >= effect.y + effect.height || text.y + text.height <= effect.y) continue;
      const alpha = effect.maxAlphaIn?.(text);
      if (alpha === undefined || !Number.isFinite(alpha) || alpha < 0 || alpha > 255) return false;
      const contribution = alpha * neighbor.layerOpacity * effect.opacity;
      if (!Number.isFinite(contribution) || contribution < 0) return false;
      bound += Math.ceil(contribution);
      if (bound > 1) return false;
    }
  }
  return true;
}

// Verify the backing independently of the merged PSD. An opaque rectangle
// in Normal mode also rules out contributions from the layers below it.
export function flatTextBackdrop(backing: Layer, text: Rect): [number, number, number] | undefined {
  const x = text.x - backing.x;
  const y = text.y - backing.y;
  if (!backing.visible || backing.opacity !== 1 || backing.blendMode !== 'normal' ||
      x < 0 || y < 0 || x + text.width > backing.width || y + text.height > backing.height) return;
  const mask = backing.maskEnabled ? backing.maskCtx : null;
  const strip = Math.max(1, Math.floor(65_536 / text.width));
  let color: [number, number, number] | undefined;
  for (let top = 0; top < text.height; top += strip) {
    const height = Math.min(strip, text.height - top);
    const data = backing.ctx.getImageData(x, y + top, text.width, height).data;
    const coverage = mask?.getImageData(x, y + top, text.width, height).data;
    color ??= [data[0], data[1], data[2]];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255 || (coverage && coverage[i + 3] !== 255) ||
          data[i] !== color[0] || data[i + 1] !== color[1] || data[i + 2] !== color[2]) return;
    }
  }
  return color;
}
