import type { Layer, Point } from '../types';

export class Viewport {
  zoom = 1;
  panX = 0;
  panY = 0;
  canvasWidth = 0;
  canvasHeight = 0;
  viewportWidth = 0;
  viewportHeight = 0;

  setCanvasSize(w: number, h: number): void {
    this.canvasWidth = w;
    this.canvasHeight = h;
  }

  setViewportSize(w: number, h: number): void {
    this.viewportWidth = w;
    this.viewportHeight = h;
  }

  fitToScreen(): void {
    if (this.canvasWidth === 0 || this.canvasHeight === 0) return;
    const scaleX = (this.viewportWidth - 40) / this.canvasWidth;
    const scaleY = (this.viewportHeight - 40) / this.canvasHeight;
    this.zoom = Math.min(scaleX, scaleY, 1);
    this.panX = (this.viewportWidth - this.canvasWidth * this.zoom) / 2;
    this.panY = (this.viewportHeight - this.canvasHeight * this.zoom) / 2;
  }

  setZoom(zoom: number, centerX: number, centerY: number): void {
    const newZoom = Math.max(0.05, Math.min(32, zoom));
    const ratio = newZoom / this.zoom;
    this.panX = centerX - (centerX - this.panX) * ratio;
    this.panY = centerY - (centerY - this.panY) * ratio;
    this.zoom = newZoom;
  }

  screenToCanvas(sx: number, sy: number): Point {
    return {
      x: (sx - this.panX) / this.zoom,
      y: (sy - this.panY) / this.zoom,
    };
  }

  canvasToScreen(cx: number, cy: number): Point {
    return {
      x: cx * this.zoom + this.panX,
      y: cy * this.zoom + this.panY,
    };
  }
}
