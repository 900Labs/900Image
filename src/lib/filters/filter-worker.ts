export type WorkerFilterId = 'blur' | 'sharpen';

export interface FilterWorkerRequest {
  id: WorkerFilterId;
  width: number;
  height: number;
  pixels: ArrayBuffer;
}

export type FilterWorkerResponse =
  | { status: 'complete'; pixels: ArrayBuffer }
  | { status: 'failed' };

// Keep small images synchronous to avoid worker startup and round-trip overhead.
const WORKER_MIN_PIXELS = 512 * 512;

export function shouldUseFilterWorker(id: string, width: number, height: number): id is WorkerFilterId {
  return (id === 'blur' || id === 'sharpen') && width * height >= WORKER_MIN_PIXELS;
}

export function runFilterInWorker(id: WorkerFilterId, image: ImageData): Promise<ArrayBuffer | null> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined') {
      resolve(null);
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./filter.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(null);
      return;
    }

    const request: FilterWorkerRequest = {
      id,
      width: image.width,
      height: image.height,
      pixels: image.data.buffer,
    };
    const byteLength = request.pixels.byteLength;

    // A worker may be unavailable even if the constructor succeeds, for example when loading its script fails.
    const fallback = () => {
      worker.terminate();
      resolve(null);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      fallback();
    };
    worker.onmessageerror = fallback;
    worker.onmessage = ({ data }: MessageEvent<FilterWorkerResponse>) => {
      worker.terminate();
      if (data?.status === 'complete' && data.pixels instanceof ArrayBuffer && data.pixels.byteLength === byteLength) {
        resolve(data.pixels);
      } else {
        reject(new Error('Filter worker failed'));
      }
    };
    try {
      worker.postMessage(request, [request.pixels]);
    } catch {
      fallback();
    }
  });
}
