import type { AdjustmentValues, AdjustmentVersion, BlendMode, Layer } from '../types';
import { BLEND_MODES } from '../types';
import { createLayer, normalizeLayerName, releaseLayerCanvases, updateThumbnail } from '../canvas/layer';
import { drawNativeProjectPng, PROJECT_DATA_URL_PREFIX } from './project-native-png';
import { restoreRgbaPng, type RgbaWriteMode } from './project-png';
import {
  LIMITS,
  UserFacingError,
  addDecodedPixelBytes,
  assertPositiveInteger,
  validateAdjustmentWork,
  validateCanvasSize,
  validateFileSize,
  validateLayerCount,
} from './limits';

export interface ProjectLayerData {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  x: number;
  y: number;
  opacity: number;
  visible: boolean;
  blendMode: BlendMode;
  clipped?: boolean;
  clippingPassThrough?: boolean;
  maskDataUrl?: string | null;
  maskEnabled?: boolean;
  isAdjustment?: boolean;
  adjustmentValues?: AdjustmentValues | null;
  adjustmentVersion?: AdjustmentVersion;
}

export interface ProjectFile {
  version: number;
  canvasWidth: number;
  canvasHeight: number;
  activeLayerId: string | null;
  layers: ProjectLayerData[];
  savedAt: number;
}

type ProjectVersion = 1 | 2 | 3;

const MAX_ID_LENGTH = 120;

function usesVersionSensitiveControls(values: AdjustmentValues | null | undefined): boolean {
  return !!values && (values.highlights !== 0 || values.shadows !== 0 || values.vibrance !== 0);
}

function readClipped(value: unknown, name: string): boolean {
  return value !== undefined && readBoolean(value, `Layer "${name}" clipping`);
}

function requiresV3Blend({ blendMode }: Pick<Layer, 'blendMode'>): boolean {
  return blendMode === 'lighter-color' || blendMode === 'darker-color';
}

function validateClippingStack(layers: Pick<ProjectLayerData, 'name' | 'clipped' | 'isAdjustment'>[]): boolean {
  let hasImageBase = false;
  let hasClippedLayer = false;
  for (const layer of layers) {
    if (!readClipped(layer.clipped, layer.name)) {
      hasImageBase = layer.isAdjustment !== true;
      continue;
    }
    if (layer.isAdjustment === true || !hasImageBase) {
      throw new UserFacingError('Project clipping stack is invalid.');
    }
    hasClippedLayer = true;
  }
  return hasClippedLayer;
}

export async function exportProject(
  layers: Layer[],
  width: number,
  height: number,
  activeLayerId: string | null,
): Promise<ProjectFile> {
  validateCanvasSize(width, height, 'Project canvas');
  validateLayerCount(layers.length);

  const requiresV3 = validateClippingStack(layers) || layers.some(requiresV3Blend);
  const hasUpdatedAdjustment = layers.some((layer) =>
    layer.isAdjustment && layer.adjustmentVersion === 2 && usesVersionSensitiveControls(layer.adjustmentValues),
  );
  const version: ProjectVersion = requiresV3 ? 3 : hasUpdatedAdjustment ? 2 : 1;
  const layerData: ProjectLayerData[] = [];
  for (const [index, layer] of layers.entries()) {
    const name = normalizeLayerName(layer.name);
    const adjustmentVersion = layer.isAdjustment ? readAdjustmentVersion(layer.adjustmentVersion, name) : undefined;
    validateCanvasSize(layer.width, layer.height, `Layer "${name}"`);
    const dataUrl = canvasToPngDataUrl(layer.canvas);
    const maskDataUrl = layer.mask ? canvasToPngDataUrl(layer.mask) : null;
    layerData.push({
      id: layer.id,
      name,
      dataUrl,
      width: layer.width,
      height: layer.height,
      x: layer.x,
      y: layer.y,
      opacity: layer.opacity,
      visible: layer.visible,
      blendMode: layer.blendMode,
      ...(layer.clipped ? { clipped: true } : {}),
      ...(layer.clippingPassThrough && !layer.clipped && layers[index + 1]?.clipped
        ? { clippingPassThrough: true } : {}),
      maskDataUrl,
      maskEnabled: layer.maskEnabled,
      isAdjustment: layer.isAdjustment,
      adjustmentValues: layer.adjustmentValues ? { ...layer.adjustmentValues } : null,
      ...(version >= 2 && adjustmentVersion !== undefined ? { adjustmentVersion } : {}),
    });
  }

  return {
    version,
    canvasWidth: width,
    canvasHeight: height,
    activeLayerId,
    layers: layerData,
    savedAt: Date.now(),
  };
}

export async function importProject(project: ProjectFile): Promise<{
  layers: Layer[];
  width: number;
  height: number;
  activeLayerId: string | null;
}> {
  const safeProject = validateProjectFile(project);
  const layers: Layer[] = [];
  const pngMode = await projectPngMode();

  // Register each canvas before its first draw so a later decode failure
  // can release the entire pending document, including a partial mask.
  try {
    for (const ld of safeProject.layers) {
      const layer = createLayer(ld.width, ld.height, ld.name, ld.x, ld.y);
      layers.push(layer);
      // Avoid holding two full decoded copies of a large layer on affected engines.
      if (pngMode === 'native' || !await restoreRgbaPng(layer.ctx, ld.dataUrl, pngMode)) {
        await drawNativeProjectPng(layer.ctx, ld.dataUrl);
      }
      layer.opacity = ld.opacity;
      layer.visible = ld.visible;
      layer.blendMode = ld.blendMode;
      if (ld.clipped) layer.clipped = true;
      if (ld.clippingPassThrough) layer.clippingPassThrough = true;
      layer.id = ld.id;
      layer.isAdjustment = ld.isAdjustment === true;
      layer.adjustmentValues = ld.adjustmentValues ? { ...ld.adjustmentValues } : null;
      // Keep v1 file data field-free and infer its rendering behavior on the editor layer only.
      layer.adjustmentVersion = ld.adjustmentVersion ??
        (layer.isAdjustment && usesVersionSensitiveControls(ld.adjustmentValues) ? 1 : 2);

      if (ld.maskDataUrl) {
        const maskCanvas = document.createElement('canvas');
        layer.mask = maskCanvas;
        maskCanvas.width = ld.width;
        maskCanvas.height = ld.height;
        const maskCtx = maskCanvas.getContext('2d')!;
        await drawNativeProjectPng(maskCtx, ld.maskDataUrl);
        layer.maskCtx = maskCtx;
        layer.maskEnabled = ld.maskEnabled === true;
      }

      updateThumbnail(layer);
    }
  } catch (error) {
    releaseLayerCanvases(layers);
    throw error;
  }

  return {
    layers,
    width: safeProject.canvasWidth,
    height: safeProject.canvasHeight,
    activeLayerId: safeProject.activeLayerId,
  };
}

// Keep the embedded PNGs out of a second, project-sized JSON string. Build
// the two object levels in property order and let JSON escape all metadata.
function projectBlob(project: ProjectFile): Blob {
  const threshold = 256 * 1024;
  const chunkSize = 48 * 1024;
  const type = 'application/json';
  if (project.layers.every(layer => layer.dataUrl.length < threshold && (layer.maskDataUrl?.length ?? 0) < threshold)) {
    return new Blob([JSON.stringify(project)], { type });
  }

  const parts: BlobPart[] = [];
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : undefined;
  const buffer = typeof encoder?.encodeInto === 'function' ? new Uint8Array(chunkSize) : undefined;

  function pngChunk(slice: string): Blob {
    if (encoder && buffer) {
      const { read, written } = encoder.encodeInto(slice, buffer);
      if (read === slice.length) return new Blob([buffer.subarray(0, written)]);
    }
    return new Blob([slice]);
  }

  function appendObject(object: ProjectFile | ProjectLayerData) {
    parts.push('{');
    let separator = '';
    for (const [key, value] of Object.entries(object)) {
      if (value === undefined) continue;
      parts.push(separator, JSON.stringify(key), ':');
      separator = ',';
      if (key === 'layers' && Array.isArray(value)) {
        parts.push('[');
        value.forEach((layer, index) => {
          if (index) parts.push(',');
          appendObject(layer);
        });
        parts.push(']');
      } else if ((key === 'dataUrl' || key === 'maskDataUrl') && typeof value === 'string' &&
          value.length >= threshold && value.startsWith(PROJECT_DATA_URL_PREFIX) && !/[^A-Za-z0-9+/=;:,]/.test(value)) {
        // The checked ASCII text needs one byte per character and no JSON escapes.
        // Each Blob snapshots its bytes before the next slice reuses the buffer.
        parts.push('"');
        for (let at = 0; at < value.length; at += chunkSize) {
          parts.push(pngChunk(value.slice(at, at + chunkSize)));
        }
        parts.push('"');
      } else {
        parts.push(JSON.stringify(value));
      }
    }
    parts.push('}');
  }
  appendObject(project);
  return new Blob(parts, { type });
}

export function downloadProject(project: ProjectFile): void {
  // Each embedded character needs at least one byte, even before JSON overhead.
  const chars = project.layers.reduce((n, layer) => n + layer.dataUrl.length + (layer.maskDataUrl?.length ?? 0), 0);
  if (chars > LIMITS.maxProjectFileBytes) throw new UserFacingError('Project file is too large.');
  const blob = projectBlob(project);
  if (blob.size > LIMITS.maxProjectFileBytes) {
    throw new UserFacingError('Project file is too large.');
  }
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = `900image-project-${Date.now()}.json`;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadProjectFile(file: File): Promise<ProjectFile> {
  validateFileSize(file, LIMITS.maxProjectFileBytes, 'Project file');
  const text = await file.text();
  if (text.length > LIMITS.maxProjectFileBytes) {
    throw new UserFacingError('Project file is too large.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UserFacingError('Project file is not valid JSON.');
  }

  return validateProjectFile(parsed);
}

export function validateProjectFile(project: unknown): ProjectFile {
  if (!isRecord(project)) throw new UserFacingError('Invalid project file.');

  const version = project.version;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new UserFacingError('Unsupported project version. Expected version 1, 2, or 3.');
  }

  const canvasWidth = readPositiveInteger(project.canvasWidth, 'Project width');
  const canvasHeight = readPositiveInteger(project.canvasHeight, 'Project height');
  validateCanvasSize(canvasWidth, canvasHeight, 'Project canvas');

  if (!Array.isArray(project.layers)) throw new UserFacingError('Project layers are invalid.');
  validateLayerCount(project.layers.length);

  const layers = project.layers.map((layer, index) => validateProjectLayer(layer, index, version));
  if (layers.some((layer, i) => layer.clippingPassThrough && (layer.clipped || !layers[i + 1]?.clipped))) {
    throw new UserFacingError('Project clipping stack is invalid.');
  }
  if (version === 3 && !validateClippingStack(layers) && !layers.some(requiresV3Blend)) {
    throw new UserFacingError('Version 3 projects require clipping, Lighter Color or Darker Color.');
  }
  let decodedBytes = 0;
  let effectiveAdjustmentLayers = 0;
  for (const layer of layers) {
    decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Project');
    if (layer.maskDataUrl) {
      decodedBytes = addDecodedPixelBytes(decodedBytes, layer.width, layer.height, 'Project');
    }
    if (
      layer.isAdjustment === true
      && layer.adjustmentValues
      && Object.values(layer.adjustmentValues).some((value) => value !== 0)
    ) {
      effectiveAdjustmentLayers++;
    }
  }
  validateAdjustmentWork(canvasWidth, canvasHeight, effectiveAdjustmentLayers, 'Project adjustment stack');
  const ids = new Set(layers.map((layer) => layer.id));

  let activeLayerId: string | null = null;
  if (project.activeLayerId !== null && project.activeLayerId !== undefined) {
    if (typeof project.activeLayerId !== 'string' || !ids.has(project.activeLayerId)) {
      throw new UserFacingError('Project active layer is invalid.');
    }
    activeLayerId = project.activeLayerId;
  }

  const savedAt = typeof project.savedAt === 'number' && Number.isFinite(project.savedAt)
    ? project.savedAt
    : Date.now();

  return {
    version,
    canvasWidth,
    canvasHeight,
    activeLayerId,
    layers,
    savedAt,
  };
}

function validateProjectLayer(layer: unknown, index: number, version: ProjectVersion): ProjectLayerData {
  if (!isRecord(layer)) throw new UserFacingError(`Layer ${index + 1} is invalid.`);

  const id = readLimitedString(layer.id, `Layer ${index + 1} id`, MAX_ID_LENGTH);
  // Older saves could contain an empty or overlong name written by the editor.
  if (typeof layer.name !== 'string') throw new UserFacingError(`Layer ${index + 1} name is invalid.`);
  const name = normalizeLayerName(layer.name);
  const isAdjustment = layer.isAdjustment === true;
  // Versions 1 and 2 have no clipping semantics. Preserve how earlier readers handled extra fields.
  const clipped = version === 3 && readClipped(layer.clipped, name);
  const clippingPassThrough = version === 3 && readClipped(layer.clippingPassThrough, name);
  const adjustmentVersion = version >= 2 && isAdjustment ? readAdjustmentVersion(layer.adjustmentVersion, name) : undefined;
  if (adjustmentVersion === undefined && 'adjustmentVersion' in layer) {
    throw new UserFacingError(`Layer "${name}" adjustment version is invalid.`);
  }
  const width = readPositiveInteger(layer.width, `Layer "${name}" width`);
  const height = readPositiveInteger(layer.height, `Layer "${name}" height`);
  validateCanvasSize(width, height, `Layer "${name}"`);

  const dataUrl = readProjectDataUrl(layer.dataUrl, `Layer "${name}" image`, width, height);
  const opacity = readNumberInRange(layer.opacity, `Layer "${name}" opacity`, 0, 1);
  const visible = readBoolean(layer.visible, `Layer "${name}" visibility`);
  const blendMode = readBlendMode(layer.blendMode, `Layer "${name}" blend mode`, version);
  const x = readFiniteNumber(layer.x, `Layer "${name}" x`);
  const y = readFiniteNumber(layer.y, `Layer "${name}" y`);

  let maskDataUrl: string | null = null;
  if (layer.maskDataUrl !== null && layer.maskDataUrl !== undefined) {
    maskDataUrl = readProjectDataUrl(layer.maskDataUrl, `Layer "${name}" mask`, width, height);
  }

  let adjustmentValues: AdjustmentValues | null = null;
  if (layer.adjustmentValues !== null && layer.adjustmentValues !== undefined) {
    adjustmentValues = readAdjustmentValues(layer.adjustmentValues, `Layer "${name}" adjustment`);
  }

  return {
    id,
    name,
    dataUrl,
    width,
    height,
    x,
    y,
    opacity,
    visible,
    blendMode,
    ...(clipped ? { clipped: true } : {}),
    ...(clippingPassThrough ? { clippingPassThrough: true } : {}),
    maskDataUrl,
    maskEnabled: layer.maskEnabled === true,
    isAdjustment,
    adjustmentValues,
    ...(adjustmentVersion !== undefined ? { adjustmentVersion } : {}),
  };
}

function readAdjustmentVersion(value: unknown, layerName: string): AdjustmentVersion {
  if (value === 1 || value === 2) return value;
  throw new UserFacingError(`Layer "${layerName}" adjustment version is invalid.`);
}

function canvasToPngDataUrl(canvas: HTMLCanvasElement): string {
  validateCanvasSize(canvas.width, canvas.height, 'Project layer');
  return canvas.toDataURL('image/png');
}

// Some canvas implementations shift color on each PNG reload at partial
// alpha. Probe the actual read/write path once, without relying on a user agent.
type PngMode = 'native' | RgbaWriteMode;
let straightAlphaProbe: Promise<PngMode> | undefined;
function projectPngMode(): Promise<PngMode> {
  return straightAlphaProbe ??= probePngRoundTrip().catch(() => 'native' as const);
}

async function probePngRoundTrip(): Promise<PngMode> {
  if (typeof DecompressionStream === 'undefined') return 'native';
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d')!;
  const pixel = ctx.createImageData(1, 1);
  // WebKit can darken bright channels, while Firefox can lighten dark ones.
  pixel.data.set([200, 1, 2, 128]);
  ctx.putImageData(pixel, 0, 0);
  const before = ctx.getImageData(0, 0, 1, 1).data;
  const url = canvas.toDataURL('image/png');
  ctx.clearRect(0, 0, 1, 1);
  await drawNativeProjectPng(ctx, url);
  const after = ctx.getImageData(0, 0, 1, 1).data;
  if (before.every((value, i) => value === after[i])) return 'native';
  // A blue value of 2 at half alpha reads back as 3 with upward rounding.
  return before[2] === 3 ? 'rounds-up' : 'direct';
}

function readProjectDataUrl(value: unknown, label: string, expectedWidth: number, expectedHeight: number): string {
  const dataUrl = readLimitedString(value, label, LIMITS.maxProjectFileBytes);
  if (!dataUrl.startsWith(PROJECT_DATA_URL_PREFIX)) {
    throw new UserFacingError(`${label} must be an embedded PNG image.`);
  }
  const dimensions = readPngDataUrlDimensions(dataUrl, label);
  if (dimensions.width !== expectedWidth || dimensions.height !== expectedHeight) {
    throw new UserFacingError(`${label} dimensions do not match the project metadata.`);
  }
  validateCanvasSize(dimensions.width, dimensions.height, label);
  return dataUrl;
}

function readPngDataUrlDimensions(dataUrl: string, label: string): { width: number; height: number } {
  const base64 = dataUrl.slice(PROJECT_DATA_URL_PREFIX.length);
  let binary: string;
  try {
    binary = atob(base64.slice(0, 64));
  } catch {
    throw new UserFacingError(`${label} is not valid base64 PNG data.`);
  }

  if (binary.length < 24) {
    throw new UserFacingError(`${label} is incomplete.`);
  }

  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < signature.length; i++) {
    if (binary.charCodeAt(i) !== signature[i]) {
      throw new UserFacingError(`${label} is not a PNG image.`);
    }
  }

  return {
    width: readPngUint32(binary, 16),
    height: readPngUint32(binary, 20),
  };
}

function readPngUint32(binary: string, offset: number): number {
  return (
    binary.charCodeAt(offset) * 0x1000000 +
    binary.charCodeAt(offset + 1) * 0x10000 +
    binary.charCodeAt(offset + 2) * 0x100 +
    binary.charCodeAt(offset + 3)
  );
}

function readAdjustmentValues(value: unknown, label: string): AdjustmentValues {
  if (!isRecord(value)) throw new UserFacingError(`${label} values are invalid.`);
  return {
    brightness: readNumberInRange(value.brightness, `${label} brightness`, -100, 100),
    contrast: readNumberInRange(value.contrast, `${label} contrast`, -100, 100),
    saturation: readNumberInRange(value.saturation, `${label} saturation`, -100, 100),
    hue: readNumberInRange(value.hue, `${label} hue`, -180, 180),
    temperature: readNumberInRange(value.temperature, `${label} temperature`, -100, 100),
    vibrance: readNumberInRange(value.vibrance, `${label} vibrance`, -100, 100),
    exposure: readNumberInRange(value.exposure, `${label} exposure`, -100, 100),
    highlights: readNumberInRange(value.highlights, `${label} highlights`, -100, 100),
    shadows: readNumberInRange(value.shadows, `${label} shadows`, -100, 100),
  };
}

function readBlendMode(value: unknown, label: string, version: ProjectVersion): BlendMode {
  if (typeof value === 'string' && (BLEND_MODES as readonly string[]).includes(value)) {
    const blendMode = value as BlendMode;
    if (version === 3 || !requiresV3Blend({ blendMode })) return blendMode;
  }
  throw new UserFacingError(`${label} is invalid.`);
}

function readPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number') throw new UserFacingError(`${label} is invalid.`);
  return assertPositiveInteger(value, label);
}

function readFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UserFacingError(`${label} is invalid.`);
  }
  return value;
}

function readNumberInRange(value: unknown, label: string, min: number, max: number): number {
  const numberValue = readFiniteNumber(value, label);
  if (numberValue < min || numberValue > max) {
    throw new UserFacingError(`${label} is outside the allowed range.`);
  }
  return numberValue;
}

function readBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new UserFacingError(`${label} is invalid.`);
  return value;
}

function readLimitedString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new UserFacingError(`${label} is invalid.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
