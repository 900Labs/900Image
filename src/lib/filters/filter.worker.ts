/// <reference lib="webworker" />

import type { FilterWorkerRequest, FilterWorkerResponse, WorkerFilterId } from './filter-worker';
import type { FilterFn } from './adjustments';
import { gaussianBlurPreset, sharpen } from './presets';

const worker = self as unknown as DedicatedWorkerGlobalScope;
const filters: Record<WorkerFilterId, FilterFn> = { blur: gaussianBlurPreset, sharpen };

worker.onmessage = ({ data }: MessageEvent<FilterWorkerRequest>) => {
  try {
    filters[data.id](new Uint8ClampedArray(data.pixels), data.width, data.height);
    const response: FilterWorkerResponse = { status: 'complete', pixels: data.pixels };
    worker.postMessage(response, [response.pixels]);
  } catch {
    const response: FilterWorkerResponse = { status: 'failed' };
    worker.postMessage(response);
  }
};
