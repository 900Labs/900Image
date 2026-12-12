import type { Layer, Rect } from '../types';

// Verify the backing independently of the merged PSD. An opaque rectangle
// in Normal mode also rules out contributions from the layers below it.
export function flatTextBackdrop(backing: Layer, text: Rect): [number, number, number] | undefined {
  const x = text.x - backing.x;
  const y = text.y - backing.y;
  if (!backing.visible || backing.opacity !== 1 || backing.blendMode !== 'normal' ||
      x < 0 || y < 0 || x + text.width > backing.width || y + text.height > backing.height) return;
  const mask = backing.maskEnabled ? backing.maskCtx : null;
  const strip = Math.max(1, Math.floor(65_536 / text.width));
  let color: [number, number, number] | undefined;
  for (let top = 0; top < text.height; top += strip) {
    const height = Math.min(strip, text.height - top);
    const data = backing.ctx.getImageData(x, y + top, text.width, height).data;
    const coverage = mask?.getImageData(x, y + top, text.width, height).data;
    color ??= [data[0], data[1], data[2]];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255 || (coverage && coverage[i + 3] !== 255) ||
          data[i] !== color[0] || data[i + 1] !== color[1] || data[i + 2] !== color[2]) return;
    }
  }
  return color;
}
