import type { Point } from '../types';

export interface BrushStyle {
  color: string;
  operation: 'source-over' | 'destination-out';
  hardness: number;
  opacity: number;
}

export interface BrushPoint extends Point {
  radius: number;
}

export function paintBrushSegment(
  ctx: CanvasRenderingContext2D,
  style: BrushStyle,
  to: BrushPoint,
  from: BrushPoint | null,
): boolean {
  if (style.opacity <= 0 || to.radius <= 0) return false;
  if (from && from.x === to.x && from.y === to.y && from.radius === to.radius) return false;

  const start = from ?? to;
  const dx = to.x - start.x;
  const dy = to.y - start.y;
  const radius = Math.max(start.radius, to.radius);
  const spacing = Math.max(0.75, Math.min(start.radius, to.radius) / 3);
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / spacing));
  if (!Number.isFinite(radius) || !Number.isSafeInteger(steps)) return false;
  const visible = visibleRange(ctx.canvas, start, dx, dy, radius);
  if (!visible) return false;

  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.globalCompositeOperation = style.operation;
  if (style.hardness === 1 && from && from.radius === to.radius) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = to.radius * 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  } else if (from) {
    const first = Math.max(1, Math.ceil(visible.start * steps));
    const last = Math.min(steps, Math.floor(visible.end * steps));
    for (let step = first; step <= last; step++) {
      const progress = step / steps;
      const dabRadius = from.radius + (to.radius - from.radius) * progress;
      paintDab(ctx, style, from.x + dx * progress, from.y + dy * progress, dabRadius);
    }
  } else {
    paintDab(ctx, style, to.x, to.y, to.radius);
  }
  ctx.restore();
  return true;
}

// Limit dab generation to the part of the segment that can touch the layer.
function visibleRange(canvas: HTMLCanvasElement, point: Point, dx: number, dy: number, radius: number) {
  let start = 0;
  let end = 1;
  for (const [origin, delta, size] of [[point.x, dx, canvas.width], [point.y, dy, canvas.height]]) {
    if (!delta) {
      if (origin < -radius || origin > size + radius) return null;
      continue;
    }
    const near = (-radius - origin) / delta;
    const far = (size + radius - origin) / delta;
    start = Math.max(start, Math.min(near, far));
    end = Math.min(end, Math.max(near, far));
  }
  return start <= end ? { start, end } : null;
}

function paintDab(
  ctx: CanvasRenderingContext2D,
  style: BrushStyle,
  x: number,
  y: number,
  radius: number,
): void {
  if (x + radius <= 0 || y + radius <= 0 || x - radius >= ctx.canvas.width || y - radius >= ctx.canvas.height) return;
  if (style.hardness === 1) {
    ctx.fillStyle = style.color;
  } else {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, style.color);
    gradient.addColorStop(style.hardness, style.color);
    gradient.addColorStop(1, 'transparent');
    ctx.fillStyle = gradient;
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}
