import type { Layer } from '../types';
import { validateCanvasSize } from './limits';
import type { PsdAdjustmentPlan } from './psd-brightness';
import type { PsdMaskProjection } from './psd-mask';

export type PsdGroupStep =
  | { kind: 'paint'; index: number; masked: boolean }
  | { kind: 'adjust'; plan: PsdAdjustmentPlan; mask?: PsdMaskProjection }
  | { kind: 'group'; mode: 'normal' | 'pass through' | 'screen'; steps: PsdGroupStep[]; mask?: PsdMaskProjection };

const STRIP_PIXELS = 65_536;

// Render one isolated group on transparent. Premultiplied RGB is in byte
// units and alpha is in [0, 1]. Scratch strips are reused by nesting depth.
export function drawPsdGroup(
  ctx: CanvasRenderingContext2D, width: number, height: number, layers: Layer[], steps: PsdGroupStep[],
): void {
  validateCanvasSize(width, height, 'PSD group');
  const stripHeight = Math.min(height, Math.max(1, Math.floor(STRIP_PIXELS / width)));
  const stripSamples = width * stripHeight * 4;
  const root = new Float32Array(stripSamples);
  const scratch: Float32Array[] = [];
  const color = new Uint8ClampedArray(4);

  function render(dst: Float32Array, scope: PsdGroupStep[], y: number, rows: number, depth: number): void {
    for (const step of scope) {
      switch (step.kind) {
        case 'paint':
          drawPaint(dst, layers[step.index], step.masked, width, y, rows);
          break;
        case 'adjust':
          adjustColor(dst, step, color, width, y, rows);
          break;
        case 'group': {
          if (step.mode === 'pass through' && !step.mask) {
            render(dst, step.steps, y, rows, depth);
            break;
          }
          const sub = scratch[depth] ??= new Float32Array(stripSamples);
          if (step.mode === 'pass through') sub.set(dst);
          else sub.fill(0);
          render(sub, step.steps, y, rows, depth + 1);
          mergeGroup(dst, sub, step, width, y, rows);
          break;
        }
      }
    }
  }

  for (let y = 0; y < height; y += stripHeight) {
    const rows = Math.min(stripHeight, height - y);
    root.fill(0);
    render(root, steps, y, rows, 0);
    const image = ctx.createImageData(width, rows);
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = root[i + 3];
      if (alpha === 0) continue;
      image.data[i] = root[i] / alpha;
      image.data[i + 1] = root[i + 1] / alpha;
      image.data[i + 2] = root[i + 2] / alpha;
      image.data[i + 3] = alpha * 255;
    }
    ctx.putImageData(image, 0, y);
  }
}

function drawPaint(dst: Float32Array, layer: Layer, masked: boolean, width: number, y: number, rows: number): void {
  const left = Math.max(0, layer.x);
  const top = Math.max(y, layer.y);
  const right = Math.min(width, layer.x + layer.width);
  const bottom = Math.min(y + rows, layer.y + layer.height);
  if (left >= right || top >= bottom || layer.opacity <= 0) return;
  const localX = left - layer.x;
  const localY = top - layer.y;
  const readWidth = right - left;
  const readHeight = bottom - top;
  const data = layer.ctx.getImageData(localX, localY, readWidth, readHeight).data;
  const mask = masked ? layer.maskCtx!.getImageData(localX, localY, readWidth, readHeight).data : undefined;
  const darken = layer.blendMode === 'darken';
  for (let row = top; row < bottom; row++) {
    let dest = ((row - y) * width + left) * 4;
    let src = (row - top) * readWidth * 4;
    for (let x = left; x < right; x++, src += 4, dest += 4) {
      const sourceAlpha = data[src + 3] / 255 * layer.opacity * (mask ? mask[src + 3] / 255 : 1);
      if (sourceAlpha === 0) continue;
      const remaining = 1 - sourceAlpha;
      const backdropAlpha = dst[dest + 3];
      for (let channel = 0; channel < 3; channel++) {
        const source = data[src + channel] * sourceAlpha;
        const backdrop = dst[dest + channel];
        dst[dest + channel] = backdrop * remaining + (darken
          ? source * (1 - backdropAlpha) + Math.min(source * backdropAlpha, backdrop * sourceAlpha)
          : source);
      }
      dst[dest + 3] = sourceAlpha + backdropAlpha * remaining;
    }
  }
}

function adjustColor(
  dst: Float32Array, step: Extract<PsdGroupStep, { kind: 'adjust' }>, color: Uint8ClampedArray,
  width: number, y: number, rows: number,
): void {
  for (let row = 0; row < rows; row++) {
    for (let x = 0; x < width; x++) {
      const index = (row * width + x) * 4;
      const alpha = dst[index + 3];
      if (alpha === 0) continue;
      const strength = sampleMask(step.mask, x, y + row);
      if (strength === 0) continue;
      for (let channel = 0; channel < 3; channel++) color[channel] = dst[index + channel] / alpha;
      color[3] = alpha * 255;
      step.plan.transfer(color, 0);
      for (let channel = 0; channel < 3; channel++) {
        dst[index + channel] += (color[channel] * alpha - dst[index + channel]) * strength;
      }
    }
  }
}

function mergeGroup(
  dst: Float32Array, sub: Float32Array, step: Extract<PsdGroupStep, { kind: 'group' }>,
  width: number, y: number, rows: number,
): void {
  for (let row = 0; row < rows; row++) {
    for (let x = 0; x < width; x++) {
      const index = (row * width + x) * 4;
      const coverage = sampleMask(step.mask, x, y + row);
      if (coverage === 0) continue;
      if (step.mode === 'pass through') {
        // A masked pass-through group interpolates its effect on the existing
        // backdrop, including changes to alpha in a transparent parent.
        for (let c = 0; c < 4; c++) dst[index + c] += (sub[index + c] - dst[index + c]) * coverage;
        continue;
      }
      const alpha = sub[index + 3] * coverage;
      if (alpha === 0) continue;
      for (let c = 0; c < 3; c++) {
        const source = sub[index + c] * coverage;
        const backdrop = dst[index + c];
        // Screen's source-over terms simplify directly in premultiplied RGB.
        dst[index + c] = source + backdrop * (1 - (step.mode === 'screen' ? source / 255 : alpha));
      }
      dst[index + 3] = alpha + dst[index + 3] * (1 - alpha);
    }
  }
}

function sampleMask(mask: PsdMaskProjection | undefined, x: number, y: number): number {
  if (!mask) return 1;
  const mx = x - mask.x;
  const my = y - mask.y;
  const { pixels } = mask;
  if (mx < 0 || my < 0 || mx >= pixels.width || my >= pixels.height) return mask.defaultAlpha;
  return pixels.data[(my * pixels.width + mx) * 4] / mask.maxValue;
}
