import type { Layer } from '../types';
import { LIMITS, UserFacingError } from './limits';
import { snapshotProject, type ProjectFile } from './project';

export type SaveRequest = { project: ProjectFile; images: ImageBitmap[]; maxBytes: number };
type SavedProject = { version: number; blob: Blob };

// A slow browser can expire its download gesture before the worker replies.
// A fresh Save click can then use the ordinary path for this tab.
let useOrdinarySave = false;

// Avoid a second full set of snapshots on deeply layered documents. Count
// masks too, including disabled masks, which must survive the round trip.
function canSnapshot(layers: Layer[]): boolean {
  if (useOrdinarySave || typeof Worker !== 'function' || typeof createImageBitmap !== 'function'
    || typeof OffscreenCanvas !== 'function' || typeof OffscreenCanvas.prototype.convertToBlob !== 'function'
    || !navigator.userActivation?.isActive) return false;

  let total = 0;
  let large = false;
  for (const layer of layers) {
    for (const canvas of [layer.canvas, layer.mask]) {
      if (!canvas) continue;
      const pixels = canvas.width * canvas.height;
      total += pixels;
      if (pixels >= 8_000_000) large = true;
    }
  }
  if (!large || total > 32_000_000) return false;
  return layers.every(layer => [layer.ctx, layer.maskCtx].every(ctx =>
    !ctx || ctx.getContextAttributes?.().colorSpace === 'srgb'));
}

// Request every bitmap before yielding to the next edit. A null result
// permits the ordinary serializer only if the caller still owns this version.
export function startProjectSave(
  layers: Layer[], width: number, height: number, activeLayerId: string | null,
): Promise<SavedProject | null> | undefined {
  if (!canSnapshot(layers)) return;
  const canvases: HTMLCanvasElement[] = [];
  const project = snapshotProject(layers, width, height, activeLayerId, canvas => {
    canvases.push(canvas);
    return ''; // The worker fills these in order. Absent masks stay null.
  });
  let worker: Worker;
  try {
    worker = new Worker(new URL('./project-save.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return;
  }
  return encodeSnapshots(worker, project, canvases);
}

async function encodeSnapshots(
  worker: Worker, project: ProjectFile, canvases: HTMLCanvasElement[],
): Promise<SavedProject | null> {
  let done = false;
  const staged = new Set<ImageBitmap>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = await new Promise<unknown>(resolve => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => { event.preventDefault(); resolve(null); };
      worker.onmessageerror = () => resolve(null);
      // Include stalled snapshots as well as a nonresponding worker.
      timeout = setTimeout(() => resolve(null), 30_000);

      const snapshots = canvases.map(async canvas => {
        const image = await createImageBitmap(canvas);
        if (done) image.close();
        else staged.add(image);
        return image;
      });
      void Promise.allSettled(snapshots).then(results => {
        if (done) return;
        const images = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        if (images.length !== results.length) return resolve(null);
        const request: SaveRequest = { project, images, maxBytes: LIMITS.maxProjectFileBytes };
        worker.postMessage(request, images);
        staged.clear(); // Ownership passed to the worker.
      }).catch(() => resolve(null));
    });

    if (data === 'too-large' || (data instanceof Blob && data.size > LIMITS.maxProjectFileBytes)) {
      throw new UserFacingError('Project file is too large.');
    }
    if (!navigator.userActivation?.isActive) {
      useOrdinarySave = true;
      throw new UserFacingError('The browser could not encode this image.');
    }
    if (!(data instanceof Blob) || !data.size || data.type !== 'application/json') return null;
    return { version: project.version, blob: data };
  } finally {
    done = true;
    clearTimeout(timeout);
    worker.terminate();
    for (const image of staged) image.close();
  }
}
