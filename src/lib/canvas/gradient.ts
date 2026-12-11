import type { Point, Rect } from '../types';

export function getGradientBounds(layer: Rect, selection: Rect | null): Rect | null {
  if (!selection) return { x: 0, y: 0, width: layer.width, height: layer.height };

  const left = Math.max(0, selection.x - layer.x);
  const top = Math.max(0, selection.y - layer.y);
  const right = Math.min(layer.width, selection.x - layer.x + selection.width);
  const bottom = Math.min(layer.height, selection.y - layer.y + selection.height);
  if (right <= left || bottom <= top) return null;

  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function getGradientAxis(bounds: Rect, angle: number): { start: Point; end: Point } {
  const radians = angle * Math.PI / 180;
  const dx = Math.cos(radians);
  const dy = Math.sin(radians);
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  // The projected half-width puts both stops at the extremities of the rectangle.
  const extent = (Math.abs(dx) * bounds.width + Math.abs(dy) * bounds.height) / 2;
  return {
    start: { x: cx - dx * extent, y: cy - dy * extent },
    end: { x: cx + dx * extent, y: cy + dy * extent },
  };
}
