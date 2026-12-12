import type { BlendMode } from '../types';

type RenderContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type ColorBlendMode = 'lighter-color' | 'darker-color';

export interface ClipCoverage {
  image: HTMLCanvasElement;
  x: number;
  y: number;
  opacity: number;
}

export function isColorBlend(mode: string | undefined): mode is ColorBlendMode {
  return mode === 'lighter-color' || mode === 'darker-color';
}

export function blendColorPixels(
  backdrop: Uint8ClampedArray, source: Uint8ClampedArray, mode: ColorBlendMode | 'normal', opacity: number,
  coverage?: Uint8ClampedArray, coverageOpacity = 1,
): void {
  const lighter = mode === 'lighter-color';
  for (let i = 0; i < backdrop.length; i += 4) {
    const sourceAlpha = opacity * source[i + 3] / 255;
    if (sourceAlpha === 0) continue;

    const backdropAlpha = backdrop[i + 3] / 255;
    const sourceTotal = source[i] + source[i + 1] + source[i + 2];
    const backdropTotal = backdrop[i] + backdrop[i + 1] + backdrop[i + 2];
    const useSource = mode === 'normal' || (lighter ? sourceTotal >= backdropTotal : sourceTotal <= backdropTotal);

    let sourceWeight: number;
    if (coverage) {
      if (!useSource || backdropAlpha === 0) continue;
      // The base already contributed this coverage to the target alpha.
      // Replace its share of the existing color without changing alpha.
      sourceWeight = sourceAlpha * Math.min(1, coverageOpacity * coverage[i + 3] / backdrop[i + 3]);
    } else {
      const alpha = sourceAlpha + backdropAlpha * (1 - sourceAlpha);
      // Outside backdrop coverage, the source keeps its own RGB.
      sourceWeight = (useSource ? sourceAlpha : sourceAlpha * (1 - backdropAlpha)) / alpha;
      backdrop[i + 3] = alpha * 255;
    }
    for (let channel = i; channel < i + 3; channel++) {
      backdrop[channel] = backdrop[channel] * (1 - sourceWeight) + source[channel] * sourceWeight;
    }
  }
}

function transformedBounds(image: HTMLCanvasElement, x: number, y: number, transform: DOMMatrix) {
  const originX = transform.a * x + transform.c * y + transform.e;
  const originY = transform.b * x + transform.d * y + transform.f;
  const widthX = transform.a * image.width;
  const widthY = transform.b * image.width;
  const heightX = transform.c * image.height;
  const heightY = transform.d * image.height;
  return {
    left: Math.floor(originX + Math.min(0, widthX) + Math.min(0, heightX)),
    top: Math.floor(originY + Math.min(0, widthY) + Math.min(0, heightY)),
    right: Math.ceil(originX + Math.max(0, widthX) + Math.max(0, heightX)),
    bottom: Math.ceil(originY + Math.max(0, widthY) + Math.max(0, heightY)),
  };
}

function rasterizeStrip(
  ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, x: number, y: number,
  transform: DOMMatrix, left: number, top: number, width: number, height: number,
): ImageData {
  ctx.resetTransform();
  ctx.clearRect(0, 0, width, height);
  ctx.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e - left, transform.f - top);
  ctx.drawImage(image, x, y);
  ctx.resetTransform();
  return ctx.getImageData(0, 0, width, height);
}

function blendNativeClip(
  scratch: CanvasRenderingContext2D, sourceScratch: CanvasRenderingContext2D,
  backdrop: ImageData, source: ImageData, mask: ImageData,
  mode: Exclude<BlendMode, ColorBlendMode | 'normal'>, opacity: number, coverageOpacity: number,
): ImageData {
  // Blend against opaque RGB on the scratch surface. Use the existing
  // destination alpha to normalize the clip weight and restore it afterward.
  for (let i = 3; i < backdrop.data.length; i += 4) {
    const alpha = backdrop.data[i];
    source.data[i] *= alpha === 0 ? 0 : opacity * Math.min(1, coverageOpacity * mask.data[i] / alpha);
    mask.data[i] = alpha;
    backdrop.data[i] = 255;
  }
  scratch.putImageData(backdrop, 0, 0);
  sourceScratch.putImageData(source, 0, 0);
  scratch.globalCompositeOperation = mode;
  scratch.drawImage(sourceScratch.canvas, 0, 0);
  scratch.globalCompositeOperation = 'source-over';
  const result = scratch.getImageData(0, 0, backdrop.width, backdrop.height);
  for (let i = 3; i < result.data.length; i += 4) result.data[i] = mask.data[i];
  return result;
}

export function drawColorBlend(
  ctx: RenderContext, image: HTMLCanvasElement, x: number, y: number, mode: BlendMode,
  coverage?: ClipCoverage,
): void {
  const transform = ctx.getTransform();
  const sourceBounds = transformedBounds(image, x, y, transform);
  const coverageBounds = coverage ? transformedBounds(coverage.image, coverage.x, coverage.y, transform) : sourceBounds;
  const left = Math.max(0, sourceBounds.left, coverageBounds.left);
  const top = Math.max(0, sourceBounds.top, coverageBounds.top);
  const right = Math.min(ctx.canvas.width, sourceBounds.right, coverageBounds.right);
  const bottom = Math.min(ctx.canvas.height, sourceBounds.bottom, coverageBounds.bottom);
  const width = right - left;
  if (width <= 0 || bottom <= top) return;
  const opacity = ctx.globalAlpha;

  // Canvas readback uses device pixels. Draw the source with the same
  // transform as the target and read at most 1 MiB per image per strip.
  const rows = Math.min(bottom - top, Math.max(1, Math.floor((256 * 1024) / width)));
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = rows;
  const coverageScratch = coverage ? document.createElement('canvas') : null;
  if (coverageScratch) {
    coverageScratch.width = width;
    coverageScratch.height = rows;
  }
  try {
    const scratchCtx = scratch.getContext('2d', { willReadFrequently: true })!;
    scratchCtx.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
    scratchCtx.imageSmoothingQuality = ctx.imageSmoothingQuality;
    const coverageCtx = coverageScratch?.getContext('2d', { willReadFrequently: true });
    if (coverageScratch && !coverageCtx) throw new Error('Unable to allocate clipping coverage.');
    if (coverageCtx) {
      coverageCtx.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
      coverageCtx.imageSmoothingQuality = ctx.imageSmoothingQuality;
    }
    for (let row = top; row < bottom; row += rows) {
      const height = Math.min(rows, bottom - row);
      const source = rasterizeStrip(scratchCtx, image, x, y, transform, left, row, width, height);
      const backdrop = ctx.getImageData(left, row, width, height);
      const mask = coverage && coverageCtx
        ? rasterizeStrip(coverageCtx, coverage.image, coverage.x, coverage.y, transform, left, row, width, height)
        : undefined;
      if (mode === 'normal' || isColorBlend(mode)) {
        blendColorPixels(backdrop.data, source.data, mode, opacity, mask?.data, coverage?.opacity);
        ctx.putImageData(backdrop, left, row);
      } else if (mask && coverageCtx && coverage) {
        const result = blendNativeClip(scratchCtx, coverageCtx, backdrop, source, mask, mode, opacity, coverage.opacity);
        ctx.putImageData(result, left, row);
      }
    }
  } finally {
    scratch.width = scratch.height = 0;
    if (coverageScratch) coverageScratch.width = coverageScratch.height = 0;
  }
}
