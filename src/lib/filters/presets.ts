import type { FilterFn } from './adjustments';

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export const grayscale: FilterFn = (data, _w, _h) => {
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.2989 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    data[i] = data[i + 1] = data[i + 2] = gray;
  }
};

export const sepia: FilterFn = (data, _w, _h) => {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    data[i] = clamp(r * 0.393 + g * 0.769 + b * 0.189);
    data[i + 1] = clamp(r * 0.349 + g * 0.686 + b * 0.168);
    data[i + 2] = clamp(r * 0.272 + g * 0.534 + b * 0.131);
  }
};

export const invert: FilterFn = (data, _w, _h) => {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
};

export function blur(data: Uint8ClampedArray, width: number, height: number, radius: number = 2): void {
  gaussianBlur(data, width, height, radius);
}

export function gaussianBlur(data: Uint8ClampedArray, width: number, height: number, radius: number = 2): void {
  const r = Math.max(1, Math.round(radius));
  const sigma = r / 2;
  const kernel: number[] = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(v);
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const horizontal = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let rs = 0, gs = 0, bs = 0, as = 0;
      for (let k = -r; k <= r; k++) {
        const nx = Math.min(width - 1, Math.max(0, x + k));
        const idx = (y * width + nx) * 4;
        const w = kernel[k + r];
        rs += data[idx] * w;
        gs += data[idx + 1] * w;
        bs += data[idx + 2] * w;
        as += data[idx + 3] * w;
      }
      const idx = (y * width + x) * 4;
      horizontal[idx] = rs;
      horizontal[idx + 1] = gs;
      horizontal[idx + 2] = bs;
      horizontal[idx + 3] = as;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let rs = 0, gs = 0, bs = 0, as = 0;
      for (let k = -r; k <= r; k++) {
        const ny = Math.min(height - 1, Math.max(0, y + k));
        const idx = (ny * width + x) * 4;
        const w = kernel[k + r];
        rs += horizontal[idx] * w;
        gs += horizontal[idx + 1] * w;
        bs += horizontal[idx + 2] * w;
        as += horizontal[idx + 3] * w;
      }
      const idx = (y * width + x) * 4;
      data[idx] = rs;
      data[idx + 1] = gs;
      data[idx + 2] = bs;
      data[idx + 3] = as;
    }
  }
}

export function sharpen(data: Uint8ClampedArray, width: number, height: number): void {
  const copy = new Uint8ClampedArray(data);
  const kernel = [0, -1, 0, -1, 5, -1, 0, -1, 0];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let ki = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4 + c;
            sum += copy[idx] * kernel[ki++];
          }
        }
        const idx = (y * width + x) * 4 + c;
        data[idx] = clamp(sum);
      }
    }
  }
}

export function pixelate(data: Uint8ClampedArray, width: number, height: number, blockSize: number = 8): void {
  const bs = Math.max(1, Math.round(blockSize));
  for (let y = 0; y < height; y += bs) {
    for (let x = 0; x < width; x += bs) {
      let rs = 0, gs = 0, bs2 = 0, count = 0;
      for (let dy = 0; dy < bs && y + dy < height; dy++) {
        for (let dx = 0; dx < bs && x + dx < width; dx++) {
          const idx = ((y + dy) * width + (x + dx)) * 4;
          rs += data[idx];
          gs += data[idx + 1];
          bs2 += data[idx + 2];
          count++;
        }
      }
      const r = rs / count, g = gs / count, b = bs2 / count;
      for (let dy = 0; dy < bs && y + dy < height; dy++) {
        for (let dx = 0; dx < bs && x + dx < width; dx++) {
          const idx = ((y + dy) * width + (x + dx)) * 4;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        }
      }
    }
  }
}

export function noise(data: Uint8ClampedArray, _w: number, _h: number, intensity: number = 30): void {
  const amt = intensity;
  for (let i = 0; i < data.length; i += 4) {
    const n = (Math.random() - 0.5) * amt * 2;
    data[i] = clamp(data[i] + n);
    data[i + 1] = clamp(data[i + 1] + n);
    data[i + 2] = clamp(data[i + 2] + n);
  }
}

export function vignette(data: Uint8ClampedArray, width: number, height: number, strength: number = 0.5): void {
  const cx = width / 2;
  const cy = height / 2;
  const maxDist = Math.sqrt(cx * cx + cy * cy);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy) / maxDist;
      const factor = 1 - Math.pow(dist, 2) * strength;
      const idx = (y * width + x) * 4;
      data[idx] = clamp(data[idx] * factor);
      data[idx + 1] = clamp(data[idx + 1] * factor);
      data[idx + 2] = clamp(data[idx + 2] * factor);
    }
  }
}

export function emboss(data: Uint8ClampedArray, width: number, height: number): void {
  const copy = new Uint8ClampedArray(data);
  const kernel = [-2, -1, 0, -1, 1, 1, 0, 1, 2];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let ki = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4 + c;
            sum += copy[idx] * kernel[ki++];
          }
        }
        const idx = (y * width + x) * 4 + c;
        data[idx] = clamp(sum + 128);
      }
    }
  }
}

export function edgeDetect(data: Uint8ClampedArray, width: number, height: number): void {
  const copy = new Uint8ClampedArray(data);
  const kx = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
  const ky = [-1, -2, -1, 0, 0, 0, 1, 2, 1];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      let gx = 0, gy = 0;
      let ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const idx = ((y + dy) * width + (x + dx)) * 4;
          const gray = 0.2989 * copy[idx] + 0.587 * copy[idx + 1] + 0.114 * copy[idx + 2];
          gx += gray * kx[ki];
          gy += gray * ky[ki];
          ki++;
        }
      }
      const mag = clamp(Math.sqrt(gx * gx + gy * gy));
      const idx = (y * width + x) * 4;
      data[idx] = mag;
      data[idx + 1] = mag;
      data[idx + 2] = mag;
    }
  }
}

export function solarize(data: Uint8ClampedArray, _w: number, _h: number, threshold: number = 128): void {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > threshold) data[i] = 255 - data[i];
    if (data[i + 1] > threshold) data[i + 1] = 255 - data[i + 1];
    if (data[i + 2] > threshold) data[i + 2] = 255 - data[i + 2];
  }
}

export function glow(data: Uint8ClampedArray, width: number, height: number): void {
  const copy = new Uint8ClampedArray(data);
  const blurred = new Uint8ClampedArray(copy);
  gaussianBlur(blurred, width, height, 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clamp(copy[i] + blurred[i] * 0.8);
    data[i + 1] = clamp(copy[i + 1] + blurred[i + 1] * 0.8);
    data[i + 2] = clamp(copy[i + 2] + blurred[i + 2] * 0.8);
  }
}

export interface FilterPreset {
  id: string;
  name: string;
  apply: (data: Uint8ClampedArray, width: number, height: number) => void;
}

export const gaussianBlurPreset: FilterFn = (data, width, height) => gaussianBlur(data, width, height, 3);

export const FILTER_PRESETS: FilterPreset[] = [
  { id: 'grayscale', name: 'Grayscale', apply: grayscale },
  { id: 'sepia', name: 'Sepia', apply: sepia },
  { id: 'invert', name: 'Invert', apply: invert },
  { id: 'blur', name: 'Gaussian Blur', apply: gaussianBlurPreset },
  { id: 'sharpen', name: 'Sharpen', apply: sharpen },
  { id: 'pixelate', name: 'Pixelate', apply: (d, w, h) => pixelate(d, w, h, 8) },
  { id: 'noise', name: 'Noise', apply: (d, w, h) => noise(d, w, h, 30) },
  { id: 'vignette', name: 'Vignette', apply: (d, w, h) => vignette(d, w, h, 0.6) },
  { id: 'emboss', name: 'Emboss', apply: emboss },
  { id: 'edgeDetect', name: 'Edge Detect', apply: edgeDetect },
  { id: 'solarize', name: 'Solarize', apply: (d, w, h) => solarize(d, w, h, 128) },
  { id: 'glow', name: 'Glow', apply: glow },
];
