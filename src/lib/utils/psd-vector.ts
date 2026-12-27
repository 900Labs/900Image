import type { BezierPath, Layer } from 'ag-psd';
import type { Point, Rect } from '../types';

const MAX_KNOTS = 256;
const PSD_PATH_FRACTION = 2 ** 24;
const PSD_PATH_RANGE = 128;

export interface Knot {
  incoming: Point;
  anchor: Point;
  outgoing: Point;
}

export interface PsdVectorPlan extends Rect {
  rectangle?: boolean;
  draw(ctx: CanvasRenderingContext2D): void;
}

// Reconstruct the underlying fill when the PSD contains no rasterized color.
// Only a single closed RGB path is supported. The importer applies layer
// blending and reports unsupported effects. The plan allocates no canvas.
export function planPsdVector(
  layer: Layer, width: number, height: number, bitsPerChannel = 8,
): PsdVectorPlan | undefined {
  const { vectorFill, vectorMask, vectorStroke } = layer;
  if (vectorFill?.type !== 'color' || !vectorMask || vectorMask.disable || vectorMask.invert ||
      vectorMask.fillStartsWithAllPixels || vectorMask.paths.length !== 1 ||
      vectorStroke?.strokeEnabled || vectorStroke?.fillEnabled === false ||
      layer.mask || layer.realMask || (layer.fillOpacity ?? 1) !== 1) return;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return;
  if (bitsPerChannel !== 8 && bitsPerChannel !== 16 && bitsPerChannel !== 32) return;

  const { color } = vectorFill;
  if (!('r' in color) || 'a' in color) return;
  const channels = [color.r, color.g, color.b];
  if (channels.some(channel => !Number.isFinite(channel) || channel < 0 || channel > 255)) return;
  // Match ag-psd's conversion of 32-bit linear raster data to the editor canvas.
  const rgb = channels.map(channel => Math.round(bitsPerChannel === 32 ? 255 * (channel / 255) ** (1 / 2.2) : channel));

  const path = vectorMask.paths[0];
  if (path.open || (path.operation !== undefined && path.operation !== 'combine') ||
      path.knots.length < 2 || path.knots.length > MAX_KNOTS) return;
  const fillRule = path.fillRule === 'even-odd' ? 'evenodd' : 'nonzero';

  const parsed = readVectorPath(path, width, height);
  if (!parsed) return;
  const { knots, points } = parsed;

  // A cubic segment stays inside the bounds of its control points. Keep the
  // conservative bounds inside the document to cap memory for off-canvas paths.
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const x = Math.max(0, Math.floor(Math.min(...xs)));
  const y = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(width, Math.ceil(Math.max(...xs)));
  const bottom = Math.min(height, Math.ceil(Math.max(...ys)));
  if (right <= x || bottom <= y) return;

  return {
    x, y, width: right - x, height: bottom - y,
    rectangle: isRectangle(knots, x, y, right, bottom),
    draw(ctx) {
      ctx.save();
      ctx.fillStyle = `rgb(${rgb.join(', ')})`;
      ctx.beginPath();
      const first = knots[0];
      ctx.moveTo(first.anchor.x - x, first.anchor.y - y);
      let previous = first;
      for (let i = 1; i <= knots.length; i++) {
        const next = knots[i % knots.length];
        ctx.bezierCurveTo(
          previous.outgoing.x - x, previous.outgoing.y - y,
          next.incoming.x - x, next.incoming.y - y,
          next.anchor.x - x, next.anchor.y - y,
        );
        previous = next;
      }
      ctx.closePath();
      ctx.fill(fillRule);
      ctx.restore();
    },
  };
}

export function readVectorPath(path: BezierPath, width: number, height: number) {
  const points: Point[] = [];
  const knots: Knot[] = [];
  for (const knot of path.knots) {
    if (knot.points.length !== 6) return;
    const incoming = readPoint(knot.points[0], knot.points[1], width, height);
    const anchor = readPoint(knot.points[2], knot.points[3], width, height);
    const outgoing = readPoint(knot.points[4], knot.points[5], width, height);
    if (!incoming || !anchor || !outgoing) return;
    points.push(incoming, anchor, outgoing);
    knots.push({ incoming, anchor, outgoing });
  }
  if (!isCollinear(points)) return { knots, points };
}

// Only straight, pixel-aligned sides can be checked against a pattern tile.
function isRectangle(knots: Knot[], left: number, top: number, right: number, bottom: number) {
  if (knots.length !== 4) return false;
  const corners = new Set<number>();
  for (const [i, { incoming, anchor, outgoing }] of knots.entries()) {
    const { x, y } = anchor;
    if ((x !== left && x !== right) || (y !== top && y !== bottom) ||
        incoming.x !== x || outgoing.x !== x || incoming.y !== y || outgoing.y !== y) return false;
    const next = knots[(i + 1) % 4].anchor;
    if (x !== next.x && y !== next.y) return false;
    corners.add((x === left ? 0 : 1) + (y === top ? 0 : 2));
  }
  return corners.size === 4;
}

function readPoint(x: number, y: number, width: number, height: number): Point | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -PSD_PATH_RANGE * width ||
      x >= PSD_PATH_RANGE * width || y < -PSD_PATH_RANGE * height || y >= PSD_PATH_RANGE * height) return;
  return { x: snapPsdCoordinate(x, width), y: snapPsdCoordinate(y, height) };
}

function snapPsdCoordinate(value: number, size: number): number {
  // ag-psd scales signed 8.24 coordinates by the document dimension. A point
  // within one representable step of a pixel boundary may be truncated there.
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= size / PSD_PATH_FRACTION ? nearest : value;
}

function isCollinear(points: Point[]): boolean {
  const first = points[0];
  const second = points.find(point => point.x !== first.x || point.y !== first.y);
  if (!second) return true;
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  return points.every(point => (point.x - first.x) * dy === (point.y - first.y) * dx);
}
