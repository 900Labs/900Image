import type { Layer } from '../types';
import { LIMITS, UserFacingError } from './limits';
import { snapshotProject, type ProjectFile } from './project';
import { pngBlobFragments, projectBlob, PROJECT_DATA_URL_PREFIX, type ProjectPngFragments } from './project-blob';

export type SaveRequest = { project: ProjectFile; images: ImageBitmap[]; maxBytes: number };
type SavedProject = { version: number; blob: Blob };

// A slow browser can expire its download gesture before the worker replies.
// A fresh Save click can then use the ordinary path for this tab.
let useOrdinarySave = false;

// Avoid a second full set of snapshots on deeply layered documents. Count
// masks too, including disabled masks, which must survive the round trip.
function canSnapshot(layers: Layer[]): boolean {
  if (useOrdinarySave || typeof createImageBitmap !== 'function'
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
    return ''; // The encoder fills these in order. Absent masks stay null.
  });
  let worker: Worker | undefined;
  if (typeof Worker === 'function') {
    try {
      worker = new Worker(new URL('./project-save.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      // The same snapshots can be encoded in sequence on the page.
    }
  }
  return encodeSnapshots(worker, project, canvases);
}

async function encodeBitmapOnPage(image: ImageBitmap, signal: AbortSignal): Promise<Blob> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const release = () => { canvas.width = canvas.height = 0; };
  signal.addEventListener('abort', release, { once: true });
  try {
    const target = canvas.getContext('bitmaprenderer');
    if (!target) throw new Error('Bitmap transfer unavailable');
    target.transferFromImageBitmap(image);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}

async function encodePlanesOnPage(
  project: ProjectFile, images: ImageBitmap[], signal: AbortSignal,
): Promise<Blob | 'too-large' | null> {
  const pngs: ProjectPngFragments[] = [];
  let remaining = LIMITS.maxProjectFileBytes;
  // For a single masked layer, release the mask bitmap before converting
  // the paint PNG. Store the fragments in capture order for the file.
  const singleMask = project.layers.length === 1 && images.length === 2;
  for (let i = 0; i < images.length; i++) {
    const index = singleMask ? 1 - i : i;
    const image = images[index];
    if (signal.aborted) return null;
    const png = await encodeBitmapOnPage(image, signal);
    if (signal.aborted || !png.size || png.type !== 'image/png') return null;
    remaining -= PROJECT_DATA_URL_PREFIX.length + Math.ceil(png.size / 3) * 4;
    if (remaining < 0) return 'too-large';
    const fragments = await pngBlobFragments(png, signal);
    if (!fragments) return null;
    pngs[index] = fragments;
  }

  let next = 0;
  const layers = project.layers.map(layer => ({
    ...layer,
    dataUrl: pngs[next++],
    maskDataUrl: layer.maskDataUrl == null ? null : pngs[next++],
  }));
  return projectBlob({ ...project, layers });
}

async function encodeSnapshots(
  worker: Worker | undefined, project: ProjectFile, canvases: HTMLCanvasElement[],
): Promise<SavedProject | null> {
  const pageAbort = new AbortController();
  let done = false;
  const staged = new Set<ImageBitmap>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = await new Promise<unknown>(resolve => {
      if (worker) {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => { event.preventDefault(); resolve(null); };
        worker.onmessageerror = () => resolve(null);
      }
      // Include stalled snapshots as well as a stalled encoder.
      timeout = setTimeout(() => resolve(null), 30_000);

      const snapshots = canvases.map(async canvas => {
        const image = await createImageBitmap(canvas);
        if (done) image.close();
        else staged.add(image);
        return image;
      });
      void Promise.allSettled(snapshots).then(async results => {
        if (done) return;
        const images = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        if (images.length !== results.length) return resolve(null);
        if (!worker) return resolve(await encodePlanesOnPage(project, images, pageAbort.signal));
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
    worker?.terminate();
    pageAbort.abort();
    for (const image of staged) image.close();
  }
}
