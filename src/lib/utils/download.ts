import { UserFacingError } from './limits';

// Recovery workers also load the project validator. Keep this module free of UI stores.
export const DOWNLOAD_RETRY_MESSAGE = 'Too many downloads at once. Try again in a moment.';

// Chromium can discard the eleventh download in a one-second burst without
// reporting an error. Save, Export and individual batch results share a frame.
// Keep the usual click synchronous and never retry a dispatched download.
const starts: number[] = [];
const burstSize = 10;
const windowMs = 1050;
let waiting = false;

function dispatch(file: Blob | string, filename: string): void {
  const link = document.createElement('a');
  const url = typeof file === 'string' ? file : URL.createObjectURL(file);
  try {
    link.download = filename;
    link.href = url;
    link.click();
    starts.push(performance.now());
    if (starts.length > burstSize) starts.shift();
  } finally {
    if (typeof file !== 'string') URL.revokeObjectURL(url);
  }
}

export function requestDownload(file: Blob | string, filename: string, signal?: AbortSignal): void | Promise<void> {
  signal?.throwIfAborted();
  // Retain at most one waiting file. A later click must not silently replace it.
  if (waiting) throw new UserFacingError(DOWNLOAD_RETRY_MESSAGE);
  const remaining = starts.length === burstSize ? starts[0] + windowMs - performance.now() : 0;
  if (remaining <= 0) return dispatch(file, filename);

  waiting = true;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      waiting = false;
      try {
        if (navigator.userActivation?.isActive === false) throw new UserFacingError(DOWNLOAD_RETRY_MESSAGE);
        dispatch(file, filename);
        resolve();
      } catch (error) {
        reject(error);
      }
    }, Math.ceil(remaining));
    function cancel() {
      clearTimeout(timer);
      waiting = false;
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}
