import type { ProjectFile, ProjectLayerData } from './project';

export const PROJECT_DATA_URL_PREFIX = 'data:image/png;base64,';

const PNG_SPLIT_THRESHOLD = 256 * 1024;
const PNG_CHUNK_SIZE = 48 * 1024;

export type ProjectPngFragments = readonly BlobPart[];

// Keep every nonfinal source slice divisible by three. Its Base64 output
// then occupies one 48 KiB fragment and has no interior padding.
const BINARY_PNG_CHUNK_SIZE = PNG_CHUNK_SIZE / 4 * 3;

export async function pngBlobFragments(png: Blob, signal: AbortSignal): Promise<ProjectPngFragments | null> {
  const fragments: BlobPart[] = ['"' + PROJECT_DATA_URL_PREFIX];
  // A Blob read can stall even after the caller times out. Release the pieces
  // on cancellation. Successful saves have already snapshotted the final Blob.
  signal.addEventListener('abort', () => { fragments.length = 0; }, { once: true });
  // Read several fragments per browser round trip. Keep each Base64 call
  // small enough for the spread-based fallback on older browsers.
  const batchBytes = 16 * BINARY_PNG_CHUNK_SIZE;
  for (let at = 0; at < png.size; at += batchBytes) {
    if (signal.aborted) return null;
    const batch = new Uint8Array(await png.slice(at, at + batchBytes).arrayBuffer());
    if (signal.aborted) return null;
    for (let i = 0; i < batch.length; i += BINARY_PNG_CHUNK_SIZE) {
      const bytes = batch.subarray(i, i + BINARY_PNG_CHUNK_SIZE);
      const encoded = typeof bytes.toBase64 === 'function'
        ? bytes.toBase64()
        : btoa(String.fromCharCode(...bytes));
      fragments.push(new Blob([encoded]));
    }
    // The fragments own their encoded bytes. Release this private Blob read
    // before the next batch without waiting for garbage collection.
    try {
      batch.buffer.transferToFixedLength?.(0);
    } catch {
      // A browser can expose transfer but reject an individual buffer.
    }
  }
  fragments.push('"');
  return fragments;
}

function smallPng(value: string | ProjectPngFragments | null | undefined): boolean {
  return value == null || (typeof value === 'string' && value.length < PNG_SPLIT_THRESHOLD);
}

// Keep the embedded PNGs out of a second, project-sized JSON string. Build
// the two object levels in property order and let JSON escape all metadata.
export function projectBlob(project: ProjectFile<string | ProjectPngFragments>): Blob {
  const type = 'application/json';
  if (project.layers.every(layer => smallPng(layer.dataUrl) && smallPng(layer.maskDataUrl))) {
    return new Blob([JSON.stringify(project)], { type });
  }

  const parts: BlobPart[] = [];
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : undefined;
  const buffer = typeof encoder?.encodeInto === 'function' ? new Uint8Array(PNG_CHUNK_SIZE) : undefined;

  function pngChunk(slice: string): Blob {
    if (encoder && buffer) {
      const { read, written } = encoder.encodeInto(slice, buffer);
      if (read === slice.length) return new Blob([buffer.subarray(0, written)]);
    }
    return new Blob([slice]);
  }

  function appendObject(object: ProjectFile<string | ProjectPngFragments> | ProjectLayerData<string | ProjectPngFragments>) {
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
      } else if ((key === 'dataUrl' || key === 'maskDataUrl') && Array.isArray(value)) {
        // Only the local bitmap encoder supplies pre-quoted, aligned PNG pieces.
        for (const part of value) parts.push(part);
      } else if ((key === 'dataUrl' || key === 'maskDataUrl') && typeof value === 'string' &&
          value.length >= PNG_SPLIT_THRESHOLD && value.startsWith(PROJECT_DATA_URL_PREFIX) && !/[^A-Za-z0-9+/=;:,]/.test(value)) {
        // The checked ASCII text needs one byte per character and no JSON escapes.
        // Each Blob snapshots its bytes before the next slice reuses the buffer.
        parts.push('"');
        for (let at = 0; at < value.length; at += PNG_CHUNK_SIZE) {
          parts.push(pngChunk(value.slice(at, at + PNG_CHUNK_SIZE)));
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
