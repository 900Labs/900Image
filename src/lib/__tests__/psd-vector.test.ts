import type { BezierPath, Layer } from 'ag-psd';
import { describe, expect, it, vi } from 'vitest';
import { planPsdVector } from '../utils/psd-vector';

function rectangle(x: number, y: number, right: number, bottom: number): BezierPath {
  return {
    open: false, operation: 'combine', fillRule: 'even-odd',
    knots: [[x, y], [right, y], [right, bottom], [x, bottom]].map(([x, y]) => ({
      linked: false, points: [x, y, x, y, x, y],
    })),
  };
}

function solidShape(path = rectangle(4, 5, 14, 25), overrides: Partial<Layer> = {}): Layer {
  return {
    vectorFill: { type: 'color', color: { r: 172, g: 11.466925889253616, b: 11.466925889253616 } },
    vectorMask: { paths: [path] },
    ...overrides,
  };
}

function recordingContext() {
  const calls = {
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
    bezierCurveTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(), fillStyle: '',
  };
  return { calls, ctx: calls as unknown as CanvasRenderingContext2D };
}

describe('PSD vector fill fallback', () => {
  it('uses integer layer bounds and the same 32-bit display values as the raster decoder', () => {
    const path = rectangle(15.999996662139893, 52.99999415874481, 61.99999451637268, 109.99999344348907);
    const plan = planPsdVector(solidShape(path), 100, 150, 32)!;
    expect(plan).toMatchObject({ x: 16, y: 53, width: 46, height: 57 });
    const { ctx, calls } = recordingContext();
    plan.draw(ctx);
    expect(calls.fillStyle).toBe('rgb(213, 62, 62)');
    expect(calls.moveTo).toHaveBeenCalledWith(0, 0);
    expect(calls.fill).toHaveBeenCalledWith('evenodd');
  });

  it('draws each cubic with the previous outgoing and next incoming handles, including the closing curve', () => {
    const path: BezierPath = {
      open: false, fillRule: 'non-zero', knots: [
        { linked: true, points: [4, 20, 4, 10, 4, 2.5] },
        { linked: true, points: [16, 2.5, 16, 10, 16, 20] },
      ],
    };
    const plan = planPsdVector(solidShape(path), 50, 50)!;
    expect(plan).toMatchObject({ x: 4, y: 2, width: 12, height: 18 });
    const { ctx, calls } = recordingContext();
    plan.draw(ctx);
    expect(calls.moveTo).toHaveBeenCalledWith(0, 8);
    expect(calls.bezierCurveTo.mock.calls).toEqual([[0, 0.5, 12, 0.5, 12, 8], [12, 18, 0, 18, 0, 8]]);
    expect(calls.closePath).toHaveBeenCalledOnce();
    expect(calls.fill).toHaveBeenCalledWith('nonzero');
    expect(calls.fillStyle).toBe('rgb(172, 11, 11)');
  });

  it('retains the underlying color fill on a shape with an enabled layer effect', () => {
    const shape = solidShape(rectangle(4, 5, 14, 25), {
      effects: { solidFill: [{ enabled: true, color: { r: 0, g: 0, b: 255 } }] },
    });
    const { ctx, calls } = recordingContext();
    planPsdVector(shape, 50, 50)!.draw(ctx);
    expect(calls.fillStyle).toBe('rgb(172, 11, 11)');
  });

  it('bounds drawing to the part of the shape inside the document', () => {
    const plan = planPsdVector(solidShape(rectangle(-3, 5.2, 80, 14.2)), 50, 50);
    expect(plan).toMatchObject({ x: 0, y: 5, width: 50, height: 10 });
    expect(planPsdVector(solidShape(rectangle(-10, 5, -2, 14)), 50, 50)).toBeUndefined();
  });

  it.each<Partial<Layer>>([
    { vectorMask: { disable: true, paths: [rectangle(4, 5, 14, 25)] } },
    { vectorMask: { invert: true, paths: [rectangle(4, 5, 14, 25)] } },
    { vectorMask: { fillStartsWithAllPixels: true, paths: [rectangle(4, 5, 14, 25)] } },
    { vectorMask: { paths: [rectangle(4, 5, 14, 25), rectangle(8, 8, 12, 12)] } },
    { vectorStroke: { fillEnabled: false } },
    { vectorStroke: { strokeEnabled: true } },
    { vectorFill: { type: 'color', color: { r: NaN, g: 0, b: 0 } } },
    { vectorFill: { type: 'color', color: { c: 0, m: 0, y: 0, k: 0 } } },
    { mask: { vectorMaskFeather: 2 } },
    { realMask: {} },
    { fillOpacity: 0.5 },
  ])('skips unsupported fill and mask records %#', overrides => {
    expect(planPsdVector(solidShape(undefined, overrides), 50, 50)).toBeUndefined();
  });

  it('skips open, subtractive, malformed and degenerate paths', () => {
    const path = rectangle(4, 5, 14, 25);
    const malformed = rectangle(4, 5, 14, 25);
    malformed.knots[0].points[0] = Infinity;
    const invalidPaths: BezierPath[] = [
      { ...path, open: true },
      { ...path, operation: 'subtract' },
      { ...path, knots: Array.from({ length: 257 }, () => path.knots[0]) },
      malformed,
      rectangle(4, 5, 4, 25),
    ];
    for (const invalid of invalidPaths) {
      expect(planPsdVector(solidShape(invalid), 50, 50)).toBeUndefined();
    }
  });
});
