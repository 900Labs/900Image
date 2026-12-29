import { vi } from 'vitest';

// The test canvas lacks drawImage and returns a fresh context on each call.
export function mockCanvasCopy() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  return vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement, type: string, ...args: unknown[]
  ) {
    const existing = contexts.get(this);
    if (existing && type === '2d') return existing;
    const ctx = Reflect.apply(getContext, this, [type, ...args]) as CanvasRenderingContext2D | null;
    if (type !== '2d' || !ctx) return ctx;
    contexts.set(this, ctx);
    ctx.drawImage = (image: CanvasImageSource, ...args: number[]) => {
      // Preserve the imported raster when it is copied to its editor layer.
      if (!(image instanceof HTMLCanvasElement) || args.length !== 2) return;
      const source = contexts.get(image);
      if (source) ctx.putImageData(source.getImageData(0, 0, image.width, image.height), args[0], args[1]);
    };
    return ctx;
  });
}
