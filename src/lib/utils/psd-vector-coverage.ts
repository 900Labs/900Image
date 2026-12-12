import type { Layer as PsdLayer, LayerMaskData, PixelData } from 'ag-psd';
import type { Layer } from '../types';
import { projectPsdMask } from './psd-mask';

const RGB_COLOR_MODE = 3;
const MAX_STRIP_PIXELS = 128 * 1024;

export function canCheckVectorCoverage(source: PsdLayer): boolean {
  const { mask, rawData, vectorFill, vectorMask, vectorStroke } = source;
  const emptyUserMask = hasEmptyUserMask(source);
  const realMask = emptyUserMask ? undefined : source.realMask;
  if (rawData?.colorMode !== RGB_COLOR_MODE || rawData.bitsPerChannel !== 8 ||
      !mask?.fromVectorData || mask.disabled || hasMaskAdjustments(mask, emptyUserMask) ||
      vectorFill?.type !== 'color' || !('r' in vectorFill.color) || 'a' in vectorFill.color ||
      !vectorMask || vectorMask.disable || vectorMask.invert || vectorMask.fillStartsWithAllPixels ||
      !vectorMask.paths.length || vectorStroke?.strokeEnabled || vectorStroke?.fillEnabled === false ||
      (source.fillOpacity ?? 1) !== 1 || source.adjustment) return false;

  // With no user mask we can compare the complete rasterized shape directly,
  // including compound paths and shapes that carry a separate overlay.
  if (!realMask || realMask.disabled) return vectorMask.paths.every(path => !path.open);
  const [path] = vectorMask.paths;
  return !source.effects && vectorMask.paths.length === 1 && !path.open &&
    (path.operation === undefined || path.operation === 'combine') &&
    !realMask.fromVectorData && !hasMaskAdjustments(realMask);
}

function hasEmptyUserMask(source: PsdLayer): boolean {
  const mask = source.realMask;
  // A zero-area white placeholder has no user coverage to feather. The
  // vector portion still has to match every pixel of the base exactly.
  return mask?.defaultColor === 255 && !mask.disabled && !mask.fromVectorData && mask.left === 0 && mask.right === 0 &&
    mask.top === 0 && mask.bottom === 0 && !source.rawData?.channels.some(c => c.id === -3 && c.data);
}

function hasMaskAdjustments(mask: LayerMaskData, emptyUserMask = false): boolean {
  return (mask.userMaskDensity ?? 1) !== 1 || (!emptyUserMask && (mask.userMaskFeather ?? 0) !== 0) ||
    (mask.vectorMaskDensity ?? 1) !== 1 || (mask.vectorMaskFeather ?? 0) !== 0;
}

export function matchesVectorCoverage(
  layer: Layer, source: PsdLayer, primary: PixelData, real?: PixelData,
): boolean {
  if (!canCheckVectorCoverage(source) || !isByteMask(primary)) return false;
  const activeReal = source.realMask?.disabled || hasEmptyUserMask(source) ? undefined : source.realMask;
  if (activeReal ? !real || !isByteMask(real) : real !== undefined) return false;

  const ownerX = source.left ?? layer.x;
  const ownerY = source.top ?? layer.y;
  const baked = projectPsdMask(layer, ownerX, ownerY, source.mask!, primary);
  const user = activeReal && real ? projectPsdMask(layer, ownerX, ownerY, activeReal, real) : undefined;
  const stripHeight = Math.max(1, Math.floor(MAX_STRIP_PIXELS / layer.width));
  let duplicateCoverage = false;

  // The merged mask can already include the vector shape found in raster alpha.
  // Verify that the user mask alone reproduces that coverage across the layer.
  for (let row = 0; row < layer.height; row += stripHeight) {
    const height = Math.min(stripHeight, layer.height - row);
    const { data } = layer.ctx.getImageData(0, row, layer.width, height);
    let alphaIndex = 3;
    for (let y = row; y < row + height; y++) {
      for (let x = 0; x < layer.width; x++, alphaIndex += 4) {
        const alpha = data[alphaIndex];
        const merged = coverageAt(baked, x, y);
        const userCoverage = user ? coverageAt(user, x, y) : 255;
        if (merged !== Math.round(alpha * userCoverage / 255)) return false;
        if (Math.round(alpha * merged / 255) !== merged) duplicateCoverage = true;
      }
    }
  }
  return duplicateCoverage;
}

function isByteMask(pixels: PixelData): boolean {
  return (pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray) &&
    pixels.data.length === pixels.width * pixels.height * 4;
}

function coverageAt(mask: ReturnType<typeof projectPsdMask>, x: number, y: number): number {
  const { pixels } = mask;
  const sx = x - mask.x;
  const sy = y - mask.y;
  if (sx < 0 || sx >= pixels.width || sy < 0 || sy >= pixels.height) return mask.defaultAlpha * 255;
  return pixels.data[(sy * pixels.width + sx) * 4];
}
