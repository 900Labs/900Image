import type { ProjectFile, ProjectLayerData } from './project';

export const PROJECT_DATA_URL_PREFIX = 'data:image/png;base64,';

// Keep the embedded PNGs out of a second, project-sized JSON string. Build
// the two object levels in property order and let JSON escape all metadata.
export function projectBlob(project: ProjectFile): Blob {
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
