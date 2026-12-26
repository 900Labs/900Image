import type { LayerEffectStroke, PatternInfo } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { isolatedStrokeFrame } from '../utils/psd-effects';
import { matchesStrokePattern, planStrokePattern } from '../utils/psd-pattern';

const bounds = { x: 63, y: 131, width: 22, height: 22 };
const referencePoint = { x: -201, y: -71 };

const placement = {
  id: 'embedded-tile',
  name: 'Tile',
  linked: true,
  phase: { x: { units: 'Percent', value: 0 }, y: { units: 'Percent', value: 0 } },
};

const tile: PatternInfo = {
  id: placement.id,
  name: placement.name,
  x: 2,
  y: 2,
  bounds: { x: 0, y: 0, w: 2, h: 2 },
  data: Uint8Array.of(
    21, 86, 128, 255, 7, 42, 94, 128,
    87, 195, 220, 32, 132, 140, 155, 64,
  ),
};

function stroke(pattern = placement): LayerEffectStroke {
  return { enabled: true, position: 'outside', fillType: 'pattern', pattern };
}

describe('PSD pattern-filled outside strokes', () => {
  it('uses the linked layer reference point and wraps in both directions in document space', () => {
    const plan = planStrokePattern(stroke(), bounds, [tile], referencePoint)!;
    expect(plan.approximate).toBe(true);
    const output = new Uint8ClampedArray(16).fill(3);
    plan.sample(63, 127, output, 4);
    plan.sample(-200, -71, output, 8);
    plan.sample(-202, -72, output, 12);
    expect(Array.from(output)).toEqual([
      3, 3, 3, 3,
      21, 86, 128, 255,
      7, 42, 94, 128,
      132, 140, 155, 64,
    ]);
  });

  it('requires an unambiguous embedded tile ID and a valid reference point', () => {
    expect(planStrokePattern(stroke(), bounds, [{ ...tile, id: 'different-id' }], referencePoint)).toBeUndefined();
    expect(planStrokePattern(stroke(), bounds, [tile, tile], referencePoint)).toBeUndefined();
    expect(planStrokePattern(stroke(), bounds, [tile], undefined)).toBeUndefined();
    expect(planStrokePattern(stroke(), bounds, [tile], { x: 0.5, y: -1 })).toBeUndefined();
    expect(planStrokePattern(stroke(), bounds, [tile], { x: 0, y: 2 ** 32 })).toBeUndefined();
  });

  it('declines other stroke forms, unlinking, nonzero phase and known nonunit scaling', () => {
    const nonzero = { ...placement, phase: { ...placement.phase, y: { units: 'Percent', value: 25 } } };
    const scaled = { ...placement, scale: { units: 'Percent', value: 50 } };
    for (const effect of [
      { ...stroke(), enabled: false }, { ...stroke(), position: 'inside' as const }, { ...stroke(), overprint: true },
      stroke({ ...placement, linked: false }), stroke(nonzero), stroke(scaled),
    ]) {
      expect(planStrokePattern(effect, bounds, [tile], referencePoint)).toBeUndefined();
    }
  });

  it('checks tile geometry, exact RGBA byte count and supported size before sampling', () => {
    for (const pattern of [
      { ...tile, bounds: { ...tile.bounds, x: 1 } }, { ...tile, x: 1 },
      { ...tile, data: tile.data.subarray(0, -1) },
      {
        ...tile, x: 1025, y: 1024, bounds: { x: 0, y: 0, w: 1025, h: 1024 },
        data: new Uint8Array(1025 * 1024 * 4),
      },
    ]) {
      expect(planStrokePattern(stroke(), bounds, [pattern], referencePoint)).toBeUndefined();
    }
    expect(planStrokePattern(stroke(), { ...bounds, width: 0 }, [tile], referencePoint)).toBeUndefined();
  });
});

describe('PSD pattern evidence', () => {
  const box = { x: 2, y: 2, width: 2, height: 2 };

  it('rejects missing alpha, off-canvas evidence and stale side pixels', () => {
    const pattern = { ...tile, data: new Uint8Array(16).fill(255) };
    const plan = planStrokePattern(stroke(), box, [pattern], referencePoint)!;
    const reference = new ImageData(6, 6);
    reference.data.fill(255);
    expect(matchesStrokePattern(plan, box, 2, reference)).toBe(true);
    expect(matchesStrokePattern(plan, box, 3, reference)).toBe(false);
    for (const [x, y, channel] of [[2, 0, 3], [3, 5, 0], [1, 2, 1], [4, 3, 2]]) {
      const offset = (y * 6 + x) * 4 + channel;
      reference.data[offset] = 254;
      expect(matchesStrokePattern(plan, box, 2, reference)).toBe(false);
      reference.data[offset] = 255;
    }
  });

  it('requires an isolated visible source even when the composite colors match', () => {
    const frame = { x: 1, y: 1, width: 4, height: 4 };
    const subject = { opacity: 1 };
    const adjacent = { left: 5, right: 10, top: 1, bottom: 5 };
    const wide = { x: 0, y: 0, width: 6, height: 6 };
    // This layer reaches only the outer pixel of a two-pixel stroke.
    expect(isolatedStrokeFrame([subject, adjacent], subject, wide)).toBe(false);
    const nearbyStroke = { ...stroke(), size: { units: 'Pixels' as const, value: 1 } };
    expect(isolatedStrokeFrame([subject, adjacent], subject, frame)).toBe(true);
    expect(isolatedStrokeFrame([{ children: [subject], opacity: 0.5 }], subject, frame)).toBe(false);
    expect(isolatedStrokeFrame([subject, { ...adjacent, left: 4 }], subject, frame)).toBe(false);
    expect(isolatedStrokeFrame([subject, { ...adjacent, effects: { stroke: [nearbyStroke] } }], subject, frame)).toBe(false);
    expect(isolatedStrokeFrame([subject, { ...adjacent, effects: { dropShadow: [{ enabled: true }] } }], subject, frame)).toBe(false);
    expect(isolatedStrokeFrame([subject, { ...adjacent, left: 4, hidden: true }], subject, frame)).toBe(true);
    expect(isolatedStrokeFrame([subject, { adjustment: { type: 'invert' } }], subject, frame)).toBe(false);
  });
});
