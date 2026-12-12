import { describe, expect, it, vi } from 'vitest';
import { createLayer } from '../canvas/layer';
import { createPsdAdjustmentPlan } from '../utils/psd-brightness';
import { drawPsdGroup, type PsdGroupStep } from '../utils/psd-group-composite';
import { projectPsdMask } from '../utils/psd-mask';

function layer(width: number, height: number, data: Uint8ClampedArray, x = 0, y = 0) {
  const paint = createLayer(width, height, 'Paint', x, y);
  const read = mockRead(paint.ctx, width, data);
  return { paint, read };
}

function mockRead(ctx: CanvasRenderingContext2D, width: number, data: Uint8ClampedArray) {
  return vi.spyOn(ctx, 'getImageData').mockImplementation((x, y, w, h) => {
    const result = new ImageData(w, h);
    for (let row = 0; row < h; row++) {
      const start = ((y + row) * width + x) * 4;
      result.data.set(data.subarray(start, start + w * 4), row * w * 4);
    }
    return result;
  });
}

function draw(width: number, height: number, layers: ReturnType<typeof layer>[], steps: PsdGroupStep[]) {
  const ctx = createLayer(width, height).ctx;
  const result = new Uint8ClampedArray(width * height * 4);
  const write = vi.spyOn(ctx, 'putImageData').mockImplementation((image, x, y) => {
    result.set(image.data, (y * width + x) * 4);
  });
  drawPsdGroup(ctx, width, height, layers.map(({ paint }) => paint), steps);
  return { result, write };
}

function mask(value: number, x = 0) {
  const pixels = new ImageData(Uint8ClampedArray.of(value, 0, 0, 255), 1, 1);
  return projectPsdMask({ x: 0, y: 0 }, 0, 0, { left: x, defaultColor: 0 }, pixels);
}

const brighten = createPsdAdjustmentPlan((color, i) => {
  for (let channel = i; channel < i + 3; channel++) color[channel] += 60;
});

describe('scoped PSD group paint', () => {
  it('uses the positioned paint, original opacity and explicitly requested layer mask', () => {
    const lower = layer(3, 1, Uint8ClampedArray.of(255, 255, 255, 255, 100, 50, 0, 128, 0, 100, 50, 255), -1);
    const upper = layer(2, 1, Uint8ClampedArray.of(200, 100, 60, 255, 200, 40, 80, 128));
    upper.paint.opacity = 0.75;
    upper.paint.visible = false; // The scope planner supplies only participating layers.
    upper.paint.maskCtx = createLayer(2, 1).ctx;
    const maskRead = mockRead(upper.paint.maskCtx, 2, Uint8ClampedArray.of(255, 255, 255, 128, 255, 255, 255, 0));
    const first = { kind: 'paint', index: 0, masked: false } as const;

    const { result } = draw(3, 1, [lower, upper], [first, { kind: 'paint', index: 1, masked: true }]);
    expect([...result]).toEqual([155, 77, 33, 176, 0, 100, 50, 255, 0, 0, 0, 0]);
    expect(lower.read.mock.calls).toEqual([[1, 0, 2, 1]]);
    expect(maskRead).toHaveBeenCalledOnce();
    const withoutMask = draw(3, 1, [lower, upper], [first, { kind: 'paint', index: 1, masked: false }]);
    expect([...withoutMask.result.slice(0, 4)]).toEqual([186, 93, 51, 223]);
    expect(maskRead).toHaveBeenCalledOnce();
  });

  it('applies a document-offset adjustment mask without creating coverage', () => {
    const source = layer(3, 1, Uint8ClampedArray.of(90, 30, 10, 128, 90, 30, 10, 128, 90, 30, 10, 0));
    const { result } = draw(3, 1, [source], [
      { kind: 'paint', index: 0, masked: false },
      { kind: 'adjust', plan: brighten, mask: mask(128, 1) },
    ]);
    expect([...result]).toEqual([90, 30, 10, 128, 120, 60, 40, 128, 0, 0, 0, 0]);
  });

  it('blends a masked pass-through group between the parent states in premultiplied RGBA', () => {
    const before = layer(1, 1, Uint8ClampedArray.of(90, 30, 10, 128));
    const upper = layer(1, 1, Uint8ClampedArray.of(240, 0, 0, 128));
    const base = { kind: 'paint', index: 0, masked: false } as const;
    const steps: PsdGroupStep[] = [{ kind: 'adjust', plan: brighten }, { kind: 'paint', index: 1, masked: false }];

    const result = draw(1, 1, [before, upper], [base, { kind: 'group', mode: 'pass through', mask: mask(128), steps }]);
    expect([...result.result]).toEqual([162, 30, 18, 160]);
    const isolated = draw(1, 1, [before, upper], [base, { kind: 'group', mode: 'normal', steps: [steps[0]] }]);
    expect([...isolated.result]).toEqual([90, 30, 10, 128]);
  });

  it('handles a darken leaf and an isolated screened group with translucent backdrops', () => {
    const before = layer(1, 1, Uint8ClampedArray.of(70, 170, 210, 128));
    const upper = layer(1, 1, Uint8ClampedArray.of(180, 120, 40, 128));
    const base = { kind: 'paint', index: 0, masked: false } as const;
    const front = { kind: 'paint', index: 1, masked: false } as const;

    upper.paint.blendMode = 'darken';
    expect([...draw(1, 1, [before, upper], [base, front]).result]).toEqual([107, 137, 97, 192]);
    upper.paint.blendMode = 'normal';
    const group: PsdGroupStep = { kind: 'group', mode: 'screen', mask: mask(128), steps: [front] };
    expect([...draw(1, 1, [before, upper], [base, group]).result]).toEqual([118, 168, 177, 160]);
  });

  it('covers the final row without a read or output larger than 65,536 pixels', () => {
    const width = 2048;
    const height = 33;
    const data = new Uint8ClampedArray(width * height * 4);
    data.set([5, 6, 7, 128], data.length - 4);
    const paint = layer(width, height, data);
    const { result, write } = draw(width, height, [paint], [{ kind: 'group', mode: 'normal', steps: [
      { kind: 'paint', index: 0, masked: false }, { kind: 'adjust', plan: brighten },
    ] }]);

    expect(paint.read.mock.calls).toEqual([[0, 0, width, 32], [0, 32, width, 1]]);
    expect(write.mock.calls.map(([image, x, y]) => [x, y, image.width, image.height])).toEqual(paint.read.mock.calls);
    expect([...result.slice(-4)]).toEqual([65, 66, 67, 128]);
  });
});
