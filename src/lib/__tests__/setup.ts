import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/svelte';

if (typeof Element !== 'undefined' && !Element.prototype.animate) {
  Element.prototype.animate = (function () {
    return {
      cancel() {},
      finish() {},
      addEventListener() {},
      removeEventListener() {},
    };
  }) as unknown as typeof Element.prototype.animate;
}

if (typeof globalThis.ImageData === 'undefined') {
  globalThis.ImageData = class ImageData {
    width: number;
    height: number;
    data: Uint8ClampedArray;
    constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight?: number, height?: number) {
      if (typeof dataOrWidth === 'number') {
        this.width = dataOrWidth;
        this.height = widthOrHeight!;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
      } else {
        this.data = dataOrWidth;
        this.width = widthOrHeight!;
        this.height = height!;
      }
    }
  } as unknown as typeof ImageData;
}

// Canvas mock for jsdom
class MockContext2D {
  canvas: HTMLCanvasElement;
  _imageData: Map<string, ImageData> = new Map();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  private _key(x: number, y: number, w: number, h: number) { return `${x},${y},${w},${h}`; }

  getImageData(x: number, y: number, w: number, h: number): ImageData {
    const key = this._key(x, y, w, h);
    if (!this._imageData.has(key)) {
      this._imageData.set(key, new ImageData(w, h));
    }
    return this._imageData.get(key)!;
  }

  putImageData(data: ImageData, x: number, y: number) {
    this._imageData.set(this._key(x, y, data.width, data.height), data);
  }

  createImageData(w: number, h: number): ImageData {
    return new ImageData(w, h);
  }

  drawImage() {}
  fillRect() {}
  strokeRect() {}
  clearRect() {}
  beginPath() {}
  closePath() {}
  moveTo() {}
  lineTo() {}
  arc() {}
  arcTo() {}
  ellipse() {}
  rect() {}
  fill() {}
  stroke() {}
  clip() {}
  save() {}
  restore() {}
  translate() {}
  rotate() {}
  scale() {}
  setTransform() {}
  transform() {}
  fillText() {}
  strokeText() {}
  measureText() { return { width: 0 }; }
  createLinearGradient() { return { addColorStop() {} }; }
  createRadialGradient() { return { addColorStop() {} }; }
  createPattern() { return null; }
  toDataURL() { return 'data:image/png;base64,'; }
  toBlob(cb: (b: Blob | null) => void) { cb(new Blob([])); }

  fillStyle = '#000000';
  strokeStyle = '#000000';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  font = '10px sans-serif';
  textAlign = 'start';
  textBaseline = 'alphabetic';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
}

if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = (function (this: HTMLCanvasElement, type: string) {
    if (type === '2d') {
      return new MockContext2D(this) as unknown as CanvasRenderingContext2D;
    }
    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = (function () {
    return 'data:image/png;base64,';
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.toBlob = (function (cb: (b: Blob | null) => void) {
    cb(new Blob([]));
  }) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
}

afterEach(() => {
  cleanup();
});
