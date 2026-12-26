/// <reference lib="webworker" />

import { projectBlob, PROJECT_DATA_URL_PREFIX } from './project-blob';
import type { SaveRequest } from './project-save';

const worker = self as unknown as DedicatedWorkerGlobalScope;

// Consume one bitmap at a time without redrawing or resampling its pixels.
// PNG bytes and base64 strings never have to cross back to the editor.
async function encode({ project, images, maxBytes }: SaveRequest): Promise<Blob | 'too-large'> {
  const reader = new FileReaderSync();
  let next = 0;
  let remaining = maxBytes;
  for (const layer of project.layers) {
    for (const key of ['dataUrl', 'maskDataUrl'] as const) {
      if (layer[key] == null) continue;
      const image = images[next++];
      const canvas = new OffscreenCanvas(image.width, image.height);
      const target = canvas.getContext('bitmaprenderer');
      if (!target) throw new Error('Bitmap transfer unavailable');
      target.transferFromImageBitmap(image);
      const png = await canvas.convertToBlob({ type: 'image/png' });
      canvas.width = canvas.height = 0;
      if (!png.size || png.type !== 'image/png') throw new Error('PNG encoding failed');
      remaining -= PROJECT_DATA_URL_PREFIX.length + Math.ceil(png.size / 3) * 4;
      if (remaining < 0) return 'too-large';
      layer[key] = reader.readAsDataURL(png);
    }
  }
  const blob = projectBlob(project);
  if (blob.size > maxBytes) return 'too-large';
  // Let the browser finish materializing the Blob before the page terminates
  // this worker. The page alone owns the object URL and starts the download.
  await blob.slice(-1).arrayBuffer();
  return blob;
}

worker.onmessageerror = () => worker.postMessage(null);
worker.onmessage = async ({ data }: MessageEvent<SaveRequest>) => {
  try {
    worker.postMessage(await encode(data));
  } catch {
    worker.postMessage(null);
  } finally {
    for (const image of data.images) image.close();
  }
};
