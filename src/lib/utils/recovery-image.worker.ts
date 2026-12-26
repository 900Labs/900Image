/// <reference lib="webworker" />

import { isAutosaveKey, openExistingDB, readProject } from './recovery-db';
import { canDecodeRecoveryBitmap, projectPngBlob } from './project-native-png';
import type { BitmapLayer, BitmapProject } from './project';

const worker = self as unknown as DedicatedWorkerGlobalScope;

async function decode(key: string, savedAt: number, images: ImageBitmap[]): Promise<BitmapProject | 'fallback' | null> {
  if (!isAutosaveKey(key) || !Number.isFinite(savedAt)) return null;
  const db = await openExistingDB();
  // Validate the actual selection and release its transaction before decoding.
  const project = await readProject(db, key, savedAt).finally(() => db.close());
  if (!project) return null;

  // Keep the same snapshot ceiling as large Save. Count disabled masks, too.
  let pixels = 0;
  for (const layer of project.layers) {
    pixels += layer.width * layer.height * (layer.maskDataUrl ? 2 : 1);
    if (pixels > 32_000_000 || !canDecodeRecoveryBitmap(layer.dataUrl) ||
        (layer.maskDataUrl && !canDecodeRecoveryBitmap(layer.maskDataUrl))) return 'fallback';
  }

  async function bitmap(url: string) {
    const png = projectPngBlob(url);
    // Preserve the Image path for profiles and other nonstandard headers.
    if (!png?.plainRgba) return null;
    const image = await createImageBitmap(png.blob);
    images.push(image);
    return image;
  }

  const layers: BitmapLayer[] = [];
  for (const { dataUrl, maskDataUrl, ...metadata } of project.layers) {
    const paint = await bitmap(dataUrl);
    if (!paint) return 'fallback';
    const mask = maskDataUrl ? await bitmap(maskDataUrl) : null;
    if (maskDataUrl && !mask) return 'fallback';
    layers.push({ ...metadata, paint, mask });
  }
  return { ...project, layers };
}

worker.onmessageerror = () => {
  worker.postMessage('fallback');
  worker.close();
};
worker.onmessage = async ({ data }: MessageEvent<{ key: string; savedAt: number }>) => {
  const images: ImageBitmap[] = [];
  try {
    const result = await decode(data.key, data.savedAt, images);
    worker.postMessage(result, result && result !== 'fallback' ? images : []);
  } catch {
    worker.postMessage('fallback');
  } finally {
    for (const image of images) image.close();
    worker.close();
  }
};
