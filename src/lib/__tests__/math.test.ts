import { describe, it, expect } from 'vitest';
import { clamp, lerp, rectsIntersect, rectFromPoints, pointInRect } from '../utils/math';

describe('clamp', () => {
  it('clamps below min', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
  });
  it('clamps above max', () => {
    expect(clamp(15, 0, 10)).toBe(10);
  });
  it('returns value within range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
});

describe('lerp', () => {
  it('interpolates at t=0', () => {
    expect(lerp(0, 10, 0)).toBe(0);
  });
  it('interpolates at t=1', () => {
    expect(lerp(0, 10, 1)).toBe(10);
  });
  it('interpolates at t=0.5', () => {
    expect(lerp(0, 10, 0.5)).toBe(5);
  });
});

describe('rectsIntersect', () => {
  it('detects overlapping rects', () => {
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(true);
  });
  it('detects non-overlapping rects', () => {
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 })).toBe(false);
  });
  it('detects touching rects as non-overlapping', () => {
    expect(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
  });
});

describe('rectFromPoints', () => {
  it('creates rect from top-left and bottom-right', () => {
    expect(rectFromPoints({ x: 0, y: 0 }, { x: 10, y: 20 })).toEqual({ x: 0, y: 0, width: 10, height: 20 });
  });
  it('creates rect from bottom-right and top-left', () => {
    expect(rectFromPoints({ x: 10, y: 20 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, width: 10, height: 20 });
  });
});

describe('pointInRect', () => {
  it('detects point inside rect', () => {
    expect(pointInRect({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(true);
  });
  it('detects point outside rect', () => {
    expect(pointInRect({ x: 15, y: 15 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(false);
  });
  it('detects point on edge as inside', () => {
    expect(pointInRect({ x: 0, y: 0 }, { x: 0, y: 0, width: 10, height: 10 })).toBe(true);
  });
});
