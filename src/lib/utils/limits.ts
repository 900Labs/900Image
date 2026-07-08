export const LIMITS = {
  maxCanvasDimension: 8192,
  maxCanvasPixels: 16_000_000,
  maxImageFileBytes: 50 * 1024 * 1024,
  maxPsdFileBytes: 100 * 1024 * 1024,
  maxProjectFileBytes: 80 * 1024 * 1024,
  maxBatchFiles: 50,
  maxLayers: 40,
  maxLayerNameLength: 120,
  maxHistorySteps: 50,
  maxHistoryBytes: 256 * 1024 * 1024,
} as const;

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || 'Unexpected error');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export function estimatePixelBytes(width: number, height: number): number {
  return width * height * 4;
}

export function assertPositiveInteger(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0 || Math.floor(value) !== value) {
    throw new UserFacingError(`${label} must be a positive whole number.`);
  }
  return value;
}

export function validateCanvasSize(width: number, height: number, label = 'Canvas'): void {
  assertPositiveInteger(width, `${label} width`);
  assertPositiveInteger(height, `${label} height`);

  if (width > LIMITS.maxCanvasDimension || height > LIMITS.maxCanvasDimension) {
    throw new UserFacingError(
      `${label} is too large. Maximum dimension is ${LIMITS.maxCanvasDimension}px.`,
    );
  }

  const pixels = width * height;
  if (pixels > LIMITS.maxCanvasPixels) {
    throw new UserFacingError(
      `${label} is too large. Maximum size is ${LIMITS.maxCanvasPixels.toLocaleString()} pixels.`,
    );
  }
}

export function validateLayerCount(count: number): void {
  if (!Number.isInteger(count) || count < 0) {
    throw new UserFacingError('Layer count is invalid.');
  }
  if (count > LIMITS.maxLayers) {
    throw new UserFacingError(`Project has too many layers. Maximum is ${LIMITS.maxLayers}.`);
  }
}

export function validateFileSize(file: File, maxBytes: number, label: string): void {
  if (file.size > maxBytes) {
    throw new UserFacingError(
      `${label} is too large (${formatBytes(file.size)}). Maximum is ${formatBytes(maxBytes)}.`,
    );
  }
}

export function validateImageFile(file: File): void {
  validateFileSize(file, LIMITS.maxImageFileBytes, 'Image file');
  if (file.type && !file.type.startsWith('image/')) {
    throw new UserFacingError('Unsupported image file type.');
  }
}

export function validatePsdFile(file: File): void {
  validateFileSize(file, LIMITS.maxPsdFileBytes, 'PSD file');
}
