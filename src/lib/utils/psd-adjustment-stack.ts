import type { Layer } from '../types';
import { validateCanvasSize } from './limits';
import type { PsdAdjustmentPlan } from './psd-brightness';

const STRIP_PIXELS = 65_536;

// The importer supplies bottom-to-top normal clips sized and positioned on
// their base. Each snapshot stores full adjusted paint over the base's raw
// coverage. The editable renderer applies the base and each current clip mask.
export function drawPsdAdjustmentStack(base: Layer, clips: { paint: Layer; plan: PsdAdjustmentPlan }[]): void {
  if (!clips.length) return;
  const { width, height } = base;
  validateCanvasSize(width, height, 'PSD layer');
  const contexts = new Set([base.ctx]);
  for (const { paint } of clips) {
    if (paint.width !== width || paint.height !== height || paint.x !== base.x || paint.y !== base.y || contexts.has(paint.ctx)) {
      throw new Error('PSD adjustment paint must match its clipping base and use its own canvas.');
    }
    if (paint.maskEnabled && (paint.maskCtx?.canvas.width !== width || paint.maskCtx.canvas.height !== height)) {
      throw new Error('PSD adjustment mask must match its clipping base.');
    }
    contexts.add(paint.ctx);
  }

  const stripHeight = Math.max(1, Math.floor(STRIP_PIXELS / width));
  for (let y = 0; y < height; y += stripHeight) {
    const rows = Math.min(stripHeight, height - y);
    const running = base.ctx.getImageData(0, y, width, rows).data;
    const output = clips[0].paint.ctx.createImageData(width, rows);
    const adjusted = output.data;
    for (const [index, { paint, plan }] of clips.entries()) {
      const feedsNext = index < clips.length - 1 && paint.visible && paint.opacity > 0;
      const mask = feedsNext && paint.maskEnabled ? paint.maskCtx!.getImageData(0, y, width, rows).data : undefined;
      for (let i = 0; i < running.length; i += 4) {
        if (running[i + 3] === 0) continue;
        adjusted[i] = running[i];
        adjusted[i + 1] = running[i + 1];
        adjusted[i + 2] = running[i + 2];
        plan.transfer(adjusted, i);
        adjusted[i + 3] = 255;
        if (!feedsNext) continue;
        const coverage = mask ? mask[i + 3] / 255 : 1;
        const strength = coverage * paint.opacity;
        if (strength === 0) continue;
        for (let channel = i; channel < i + 3; channel++) {
          running[channel] += (adjusted[channel] - running[channel]) * strength;
        }
      }
      paint.ctx.putImageData(output, 0, y);
    }
  }
}
