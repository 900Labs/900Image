import type { Layer as PsdLayer } from 'ag-psd';
import type { Point, Rect } from '../types';
import { readVectorPath, type Knot } from './psd-vector';

interface Edge {
  x: number;
  top: number;
  bottom: number;
  dxPerY: number;
}

const MAX_PATHS = 4;
const MAX_KNOTS = 32;
const MAX_DIMENSION = 256;
const MAX_PIXELS = 16_384;
const MAX_SEGMENTS = 512;
const MAX_SUBDIVISIONS = 12;
export const COMPOUND_WORK = 2_000_000;
const SUBROWS = 16;
const TOLERANCE = 1 / 128;

// A single Combine operation and its continuation paths share an even-odd
// fill. Use the vector geometry only for the stroke, never to replace paint.
export function planCompoundContour(source: PsdLayer, bounds: Rect, field: Rect, width: number, height: number) {
  const { vectorMask: mask, vectorStroke: stroke } = source;
  if (!mask || mask.disable || mask.invert || mask.fillStartsWithAllPixels ||
      stroke?.strokeEnabled || stroke?.fillEnabled === false ||
      mask.paths.length < 2 || mask.paths.length > MAX_PATHS ||
      field.width > MAX_DIMENSION || field.height > MAX_DIMENSION || field.width * field.height > MAX_PIXELS) return;

  const paths: Knot[][] = [];
  let count = 0;
  let x = width, y = height, right = 0, bottom = 0;
  for (const path of mask.paths) {
    count += path.knots.length;
    if (path.open || path.fillRule !== 'even-odd' || path.knots.length < 2 || count > MAX_KNOTS ||
        path.operation !== (paths.length ? undefined : 'combine')) return;
    const parsed = readVectorPath(path, width, height);
    if (!parsed) return;
    for (const point of parsed.points) {
      x = Math.min(x, Math.floor(point.x));
      y = Math.min(y, Math.floor(point.y));
      right = Math.max(right, Math.ceil(point.x));
      bottom = Math.max(bottom, Math.ceil(point.y));
    }
    paths.push(parsed.knots);
  }
  // Reject clipped control polygons. A one-pixel transparent margin in the
  // stored raster can extend beyond the document, even for an in-bounds path.
  if (x < 0 || y < 0 || right > width || bottom > height) return;
  const pads = [x - bounds.x, y - bounds.y, bounds.x + bounds.width - right, bounds.y + bounds.height - bottom];
  if (!pads.every(pad => pad >= 0 && pad <= 1)) return;
  return { x, y, width: right - x, height: bottom - y, coverage: () => rasterize(paths, field) };
}

// Integrate horizontal intervals at subpixel heights. A tiny difference at
// the edge can seed an entire pixel when the one-pixel stroke is expanded.
function rasterize(paths: Knot[][], bounds: Rect): Uint8Array | undefined {
  const { x, y, width, height } = bounds;
  const edges: Edge[] = [];
  let segments = 0;
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      const current = path[i];
      const next = path[(i + 1) % path.length];
      if (!flatten(current.anchor, current.outgoing, next.incoming, next.anchor, 0)) return;
    }
  }
  if (edges.length === 0) return;

  const samples = new Float64Array(edges.length);
  const row = new Float64Array(width);
  const coverage = new Uint8Array(width * height);
  // Reserve the bounded subdivision and row setup as well as the edge visits.
  let remaining = COMPOUND_WORK - 2 * MAX_SEGMENTS - (edges.length * SUBROWS + 2 * width) * height;
  if (remaining < 0) return;
  for (let py = 0; py < height; py++) {
    row.fill(0);
    for (let subrow = 0; subrow < SUBROWS; subrow++) {
      const sampleY = py + (subrow + 0.5) / SUBROWS;
      let found = 0;
      for (const edge of edges) {
        // A shared vertex counts once when a subrow passes through it.
        if (sampleY < edge.top || sampleY >= edge.bottom) continue;
        const crossing = edge.x + (sampleY - edge.top) * edge.dxPerY;
        let index = found++;
        if (--remaining < 0) return;
        while (index > 0 && samples[index - 1] > crossing) {
          if (--remaining < 0) return;
          samples[index] = samples[index - 1];
          index--;
        }
        samples[index] = crossing;
      }
      if (found % 2 !== 0) return;
      for (let i = 0; i < found; i += 2) {
        const left = Math.max(0, samples[i]);
        const right = Math.min(width, samples[i + 1]);
        if (right <= left) continue;
        const start = Math.floor(left);
        const end = Math.ceil(right);
        remaining -= end - start;
        if (remaining < 0) return;
        // Integrate each filled interval horizontally before rounding to 8 bits.
        for (let px = start; px < end; px++) row[px] += Math.min(px + 1, right) - Math.max(px, left);
      }
    }
    for (let px = 0; px < width; px++) coverage[py * width + px] = Math.round(row[px] * 255 / SUBROWS);
  }
  return coverage;

  function flatten(a: Point, b: Point, c: Point, d: Point, depth: number): boolean {
    // Compare the cubic controls with a line parametrized as a cubic. This
    // also subdivides collinear curves that reverse direction along the line.
    const dx = (d.x - a.x) / 3;
    const dy = (d.y - a.y) / 3;
    const line = a.x === b.x && a.y === b.y && c.x === d.x && c.y === d.y;
    if (line || (Math.hypot((b.x - a.x) - dx, (b.y - a.y) - dy) <= TOLERANCE &&
        Math.hypot((d.x - c.x) - dx, (d.y - c.y) - dy) <= TOLERANCE)) {
      if (++segments > MAX_SEGMENTS) return false;
      if (a.y === d.y) return true;
      const [top, bottom] = a.y < d.y ? [a, d] : [d, a];
      const dxPerY = (bottom.x - top.x) / (bottom.y - top.y);
      if (!Number.isFinite(dxPerY)) return false;
      edges.push({
        x: top.x - x, top: top.y - y, bottom: bottom.y - y,
        dxPerY,
      });
      return true;
    }
    if (depth >= MAX_SUBDIVISIONS) return false;
    const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
    const left = midpoint(ab, bc), right = midpoint(bc, cd);
    const middle = midpoint(left, right);
    return flatten(a, ab, left, middle, depth + 1) && flatten(middle, right, cd, d, depth + 1);
  }
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
