import { describe, it, expect } from 'vitest';
import { Viewport } from '../canvas/viewport';

describe('Viewport', () => {
  it('initializes with default values', () => {
    const vp = new Viewport();
    expect(vp.zoom).toBe(1);
    expect(vp.panX).toBe(0);
    expect(vp.panY).toBe(0);
  });

  it('setCanvasSize updates dimensions', () => {
    const vp = new Viewport();
    vp.setCanvasSize(800, 600);
    expect(vp.canvasWidth).toBe(800);
    expect(vp.canvasHeight).toBe(600);
  });

  it('setViewportSize updates dimensions', () => {
    const vp = new Viewport();
    vp.setViewportSize(1024, 768);
    expect(vp.viewportWidth).toBe(1024);
    expect(vp.viewportHeight).toBe(768);
  });

  it('fitToScreen calculates correct zoom', () => {
    const vp = new Viewport();
    vp.setCanvasSize(800, 600);
    vp.setViewportSize(400, 300);
    vp.fitToScreen();
    expect(vp.zoom).toBeLessThanOrEqual(1);
    expect(vp.zoom).toBeGreaterThan(0);
  });

  it('fitToScreen caps zoom at 1', () => {
    const vp = new Viewport();
    vp.setCanvasSize(100, 100);
    vp.setViewportSize(1000, 1000);
    vp.fitToScreen();
    expect(vp.zoom).toBe(1);
  });

  it('setZoom clamps to min 0.05', () => {
    const vp = new Viewport();
    vp.setZoom(0.001, 0, 0);
    expect(vp.zoom).toBe(0.05);
  });

  it('setZoom clamps to max 32', () => {
    const vp = new Viewport();
    vp.setZoom(100, 0, 0);
    expect(vp.zoom).toBe(32);
  });

  it('screenToCanvas converts correctly', () => {
    const vp = new Viewport();
    vp.panX = 100;
    vp.panY = 50;
    vp.zoom = 2;
    const result = vp.screenToCanvas(150, 70);
    expect(result.x).toBe(25);
    expect(result.y).toBe(10);
  });

  it('canvasToScreen converts correctly', () => {
    const vp = new Viewport();
    vp.panX = 100;
    vp.panY = 50;
    vp.zoom = 2;
    const result = vp.canvasToScreen(25, 10);
    expect(result.x).toBe(150);
    expect(result.y).toBe(70);
  });

  it('screenToCanvas and canvasToScreen are inverse operations', () => {
    const vp = new Viewport();
    vp.panX = 30;
    vp.panY = 40;
    vp.zoom = 1.5;
    const canvas = vp.screenToCanvas(200, 300);
    const screen = vp.canvasToScreen(canvas.x, canvas.y);
    expect(Math.round(screen.x)).toBe(200);
    expect(Math.round(screen.y)).toBe(300);
  });
});
