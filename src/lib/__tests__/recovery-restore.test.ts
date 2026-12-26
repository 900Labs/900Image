import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitmapRecovery, projectPngMode, type ProjectFile, type ProjectLayerData } from '../utils/project';
import { loadRecovery } from '../utils/recovery-restore';
import { loadAutosave, type AutosaveEntry } from '../utils/storage';

vi.mock('../utils/project', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/project')>(),
  projectPngMode: vi.fn(),
}));

vi.mock('../utils/storage', () => ({ loadAutosave: vi.fn() }));

const entry: AutosaveEntry = {
  key: 'autosave:test',
  savedAt: 412,
  canvasWidth: 4000,
  canvasHeight: 2000,
  layerCount: 1,
};

const layer: Omit<ProjectLayerData, 'dataUrl' | 'maskDataUrl'> = {
  id: 'foreground',
  name: 'Färg "夜" 🎨',
  width: 4000,
  height: 2000,
  x: -4,
  y: 7,
  opacity: 0.6,
  visible: true,
  blendMode: 'multiply',
  maskEnabled: true,
  isAdjustment: false,
  adjustmentValues: null,
};

const savedProject: ProjectFile = {
  version: 1,
  savedAt: entry.savedAt,
  canvasWidth: entry.canvasWidth,
  canvasHeight: entry.canvasHeight,
  activeLayerId: layer.id,
  layers: [{ ...layer, dataUrl: 'data:image/png;base64,paint', maskDataUrl: 'data:image/png;base64,mask' }],
};

const directLoad = vi.mocked(loadAutosave);
const workers: RecoveryWorker[] = [];
const postMessage = vi.fn<(request: { key: string; savedAt: number }) => void>();

class RecoveryWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = postMessage;
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }

  respond(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}

class RecoveryBitmap implements ImageBitmap {
  readonly width = layer.width;
  readonly height = layer.height;
  close = vi.fn();
}

function bitmapReply(savedAt = entry.savedAt) {
  const paint = new RecoveryBitmap();
  const mask = new RecoveryBitmap();
  return {
    ...savedProject,
    savedAt,
    layers: [{ ...layer, paint, mask }],
  };
}

async function postedWorker(): Promise<RecoveryWorker> {
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
  expect(postMessage).toHaveBeenCalledWith({ key: entry.key, savedAt: entry.savedAt });
  expect(directLoad).not.toHaveBeenCalled();
  expect(workers).toHaveLength(1);
  return workers[0];
}

function expectDirectLoad(): void {
  expect(directLoad.mock.calls).toEqual([[entry.key, entry.savedAt]]);
}

beforeEach(() => {
  workers.length = 0;
  postMessage.mockReset();
  directLoad.mockReset().mockResolvedValue(savedProject);
  vi.mocked(projectPngMode).mockReset().mockResolvedValue('native');
  vi.stubGlobal('Worker', RecoveryWorker);
  vi.stubGlobal('ImageBitmap', RecoveryBitmap);
  vi.stubGlobal('createImageBitmap', vi.fn(async () => new RecoveryBitmap()));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('selected recovery worker', () => {
  it.each(['Worker', 'createImageBitmap', 'ImageBitmap'])('uses a timestamp-checked read without %s', async feature => {
    vi.stubGlobal(feature, undefined);
    await expect(loadRecovery(entry)).resolves.toBe(savedProject);
    expectDirectLoad();
    expect(workers).toHaveLength(0);
  });

  it('uses a timestamp-checked read below eight million canvas pixels', async () => {
    await expect(loadRecovery({ ...entry, canvasHeight: 1999 })).resolves.toBe(savedProject);
    expectDirectLoad();
    expect(workers).toHaveLength(0);
  });

  it.each(['direct', 'rounds-up'] as const)('uses the ordinary reader when PNG mode is %s', async mode => {
    vi.mocked(projectPngMode).mockResolvedValue(mode);
    await expect(loadRecovery(entry)).resolves.toBe(savedProject);
    expectDirectLoad();
    expect(workers).toHaveLength(0);
  });

  it('transfers bitmap ownership at the inclusive size threshold without requiring browser activation', async () => {
    vi.stubGlobal('navigator', { userActivation: undefined });
    const recovery = loadRecovery(entry);
    const worker = await postedWorker();
    const reply = bitmapReply();
    const [{ paint, mask }] = reply.layers;
    worker.respond(reply);

    const result = await recovery;
    expect(result).toBeInstanceOf(BitmapRecovery);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(directLoad).not.toHaveBeenCalled();
    expect(paint.close).not.toHaveBeenCalled();
    expect(mask.close).not.toHaveBeenCalled();

    if (result instanceof BitmapRecovery) {
      expect(result.project).toMatchObject(reply);
      expect(result.project.layers[0].paint).toBe(paint);
      expect(result.project.layers[0].mask).toBe(mask);
      result.close();
    }
    expect(paint.close).toHaveBeenCalledOnce();
    expect(mask.close).toHaveBeenCalledOnce();
  });

  it('honors an explicit stale result without reading the record again', async () => {
    const recovery = loadRecovery(entry);
    const worker = await postedWorker();
    worker.respond(null);

    await expect(recovery).resolves.toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(directLoad).not.toHaveBeenCalled();
  });

  it('releases bitmaps without rereading if the returned checkpoint has a different timestamp', async () => {
    const recovery = loadRecovery(entry);
    const worker = await postedWorker();
    const reply = bitmapReply(entry.savedAt + 1);
    worker.respond(reply);

    await expect(recovery).resolves.toBeNull();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(reply.layers[0].paint.close).toHaveBeenCalledOnce();
    expect(reply.layers[0].mask.close).toHaveBeenCalledOnce();
    expect(directLoad).not.toHaveBeenCalled();
  });

  it('uses a timestamp-checked read if construction throws', async () => {
    vi.stubGlobal('Worker', class {
      constructor() { throw new Error('Worker startup denied'); }
    });
    await expect(loadRecovery(entry)).resolves.toBe(savedProject);
    expectDirectLoad();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('terminates before the fallback read if posting the selection throws', async () => {
    postMessage.mockImplementationOnce(() => { throw new Error('Worker message denied'); });
    await expect(loadRecovery(entry)).resolves.toBe(savedProject);
    expectDirectLoad();
    expect(workers[0].terminate).toHaveBeenCalledBefore(directLoad);
  });

  it.each(['error', 'messageerror', 'fallback'] as const)(
    'terminates before the timestamp-checked read on %s',
    async failure => {
      const recovery = loadRecovery(entry);
      const worker = await postedWorker();
      if (failure === 'error') {
        worker.onerror?.(new ErrorEvent('error', { cancelable: true }));
      } else if (failure === 'messageerror') {
        worker.onmessageerror?.(new MessageEvent('messageerror'));
      } else {
        worker.respond('fallback');
      }

      await expect(recovery).resolves.toBe(savedProject);
      expectDirectLoad();
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(worker.terminate).toHaveBeenCalledBefore(directLoad);
    },
  );

  it('terminates a stalled worker after 30 seconds and rereads only the same timestamp', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    directLoad.mockResolvedValueOnce(null);
    const recovery = loadRecovery(entry);
    await vi.advanceTimersByTimeAsync(0);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ key: entry.key, savedAt: entry.savedAt });
    expect(workers).toHaveLength(1);
    const [worker] = workers;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(directLoad).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(recovery).resolves.toBeNull();
    expectDirectLoad();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledBefore(directLoad);
    expect(vi.getTimerCount()).toBe(0);
  });
});
