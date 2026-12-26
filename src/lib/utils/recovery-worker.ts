// Startup and transport errors use the regular IndexedDB path. A completed
// worker read (including a stale selection) is authoritative.
export async function runRecoveryWorker<T>(
  create: () => Worker, selection?: { key: string; savedAt: number },
): Promise<T | undefined> {
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const active = create();
    worker = active;
    return await new Promise<T | undefined>(resolve => {
      active.onmessage = event => resolve(event.data);
      active.onerror = event => { event.preventDefault(); resolve(undefined); };
      active.onmessageerror = () => resolve(undefined);
      timeout = setTimeout(() => resolve(undefined), 30_000);
      if (selection) active.postMessage(selection);
    });
  } catch {
    return;
  } finally {
    clearTimeout(timeout);
    worker?.terminate();
  }
}
