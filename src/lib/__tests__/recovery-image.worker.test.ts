import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile, ProjectLayerData } from '../utils/project';

const mocks = vi.hoisted(() => ({
  openExistingDB: vi.fn<() => Promise<IDBDatabase>>(),
  readProject: vi.fn<(db: IDBDatabase, key: string, savedAt: number) => Promise<ProjectFile | null>>(),
  projectPngBlob: vi.fn<(url: string) => { blob: Blob; plainRgba: boolean } | undefined>(),
}));

vi.mock('../utils/recovery-db', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/recovery-db')>(),
  openExistingDB: mocks.openExistingDB,
  readProject: mocks.readProject,
}));

vi.mock('../utils/project-native-png', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/project-native-png')>(),
  projectPngBlob: mocks.projectPngBlob,
}));

const key = 'autosave:worker-test';
const savedAt = 42;

function pngUrl(firstChunk: string, large: boolean): string {
  // Only header classification is real here. Blob assembly and decoding are mocked.
  const header = [
    137, 80, 78, 71, 13, 10, 26, 10,
    0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 15, 160, 0, 0, 7, 208, 8, 6, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 1, ...Array.from(firstChunk, char => char.charCodeAt(0)),
    0,
  ];
  return 'data:image/png;base64,' + btoa(String.fromCharCode(...header)) + (large ? 'QUFB'.repeat(1024 * 1024) : '');
}

const plain = pngUrl('IDAT', true);
const small = pngUrl('IDAT', false);
const profiled = pngUrl('iCCP', true);

function layer(overrides: Partial<ProjectLayerData> = {}): ProjectLayerData {
  return {
    id: 'foreground', name: 'Färg 夜', dataUrl: plain, maskDataUrl: null,
    width: 4000, height: 2000, x: -4, y: 7, opacity: 0.6, visible: true,
    blendMode: 'multiply', maskEnabled: true, isAdjustment: false, adjustmentValues: null,
    ...overrides,
  };
}

function project(...layers: ProjectLayerData[]): ProjectFile {
  return { version: 1, savedAt, canvasWidth: 4000, canvasHeight: 4000, activeLayerId: layers[0].id, layers };
}

function bitmap() {
  return { width: 4000, height: 2000, close: vi.fn() } satisfies ImageBitmap;
}

const closeDatabase = vi.fn();
const db = { close: closeDatabase } as unknown as IDBDatabase;
const createImageBitmap = vi.fn<(blob: Blob) => Promise<ImageBitmap>>();
const postMessage = vi.fn<(result: unknown, transfer?: Transferable[]) => void>();
const close = vi.fn();

type Selection = { key: string; savedAt: number };
const worker: {
  onmessage?: (event: MessageEvent<Selection>) => Promise<void>;
  onmessageerror?: () => void;
  postMessage: typeof postMessage;
  close: typeof close;
} = { postMessage, close };

async function select(selection: Selection = { key, savedAt }): Promise<void> {
  if (!worker.onmessage) throw new Error('Recovery worker did not register a handler');
  await worker.onmessage(new MessageEvent('message', { data: selection }));
}

beforeEach(async () => {
  vi.resetModules();
  delete worker.onmessage;
  delete worker.onmessageerror;
  closeDatabase.mockReset();
  close.mockReset();
  postMessage.mockReset();
  createImageBitmap.mockReset();
  mocks.openExistingDB.mockReset().mockResolvedValue(db);
  mocks.readProject.mockReset().mockResolvedValue(project(layer()));
  mocks.projectPngBlob.mockReset().mockReturnValue({ blob: new Blob(['mock PNG'], { type: 'image/png' }), plainRgba: true });
  vi.stubGlobal('self', worker);
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  await import('../utils/recovery-image.worker');
});

afterEach(() => vi.unstubAllGlobals());

describe('recovery image worker', () => {
  it('reads the selected timestamp and transfers bitmaps with metadata only', async () => {
    const masked = layer({ height: 4000, maskDataUrl: plain, maskEnabled: false });
    const record = project(masked);
    const paint = { ...bitmap(), height: 4000 };
    const mask = { ...bitmap(), height: 4000 };
    mocks.readProject.mockResolvedValue(record);
    createImageBitmap.mockResolvedValueOnce(paint).mockResolvedValueOnce(mask);

    await select();

    expect(mocks.openExistingDB).toHaveBeenCalledOnce();
    expect(mocks.readProject).toHaveBeenCalledExactlyOnceWith(db, key, savedAt);
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(closeDatabase.mock.invocationCallOrder[0]).toBeLessThan(createImageBitmap.mock.invocationCallOrder[0]);
    const { dataUrl, maskDataUrl, ...metadata } = masked;
    expect(mocks.projectPngBlob.mock.calls).toEqual([[dataUrl], [maskDataUrl]]);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ ...record, layers: [{ ...metadata, paint, mask }] }, [paint, mask]);
    expect(paint.close).toHaveBeenCalledOnce();
    expect(mask.close).toHaveBeenCalledOnce();
    expect(postMessage.mock.invocationCallOrder[0]).toBeLessThan(paint.close.mock.invocationCallOrder[0]);
    expect(mask.close.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([{ label: 'small', url: small }, { label: 'profiled', url: profiled }])(
    'falls back before decoding any paint when a later mask is $label', async ({ url }) => {
      mocks.readProject.mockResolvedValue(project(layer(), layer({ id: 'later', maskDataUrl: url })));
      await select();

      expect(mocks.projectPngBlob).not.toHaveBeenCalled();
      expect(createImageBitmap).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledExactlyOnceWith('fallback', []);
      expect(closeDatabase).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    },
  );

  it('counts disabled mask pixels toward the 32 million pixel ceiling', async () => {
    mocks.readProject.mockResolvedValue(project(
      layer({ height: 4000, maskDataUrl: plain, maskEnabled: false }),
      layer({ id: 'extra', width: 1, height: 1 }),
    ));
    await select();

    expect(mocks.projectPngBlob).not.toHaveBeenCalled();
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith('fallback', []);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['decode rejected', 'Blob unavailable'])('closes earlier images when the mask %s', async failure => {
    const paint = bitmap();
    mocks.readProject.mockResolvedValue(project(layer({ maskDataUrl: plain })));
    createImageBitmap.mockResolvedValueOnce(paint).mockRejectedValueOnce(new Error('Decode rejected'));
    if (failure === 'Blob unavailable') {
      mocks.projectPngBlob.mockReturnValueOnce({ blob: new Blob(), plainRgba: true }).mockReturnValueOnce(undefined);
    }
    await select();

    expect(postMessage).toHaveBeenCalledOnce();
    expect(postMessage.mock.calls[0][0]).toBe('fallback');
    expect(postMessage.mock.calls[0][1] ?? []).toEqual([]);
    expect(paint.close).toHaveBeenCalledOnce();
    expect(paint.close.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns an authoritative null for a stale selection', async () => {
    mocks.readProject.mockResolvedValue(null);
    await select();

    expect(mocks.readProject).toHaveBeenCalledExactlyOnceWith(db, key, savedAt);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(null, []);
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('falls back on read rejection instead of sending a stale reply', async () => {
    mocks.readProject.mockRejectedValue(new Error('Read failed'));
    await select();

    expect(postMessage.mock.calls).toEqual([['fallback']]);
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([{ key: 'invalid-key', savedAt }, { key, savedAt: NaN }])('rejects invalid selection metadata before opening the database', async selection => {
    await select(selection);

    expect(mocks.openExistingDB).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(null, []);
    expect(close).toHaveBeenCalledOnce();
  });

  it('shuts down after a message error without opening the database', () => {
    if (!worker.onmessageerror) throw new Error('Recovery worker did not register a message error handler');
    worker.onmessageerror();

    expect(mocks.openExistingDB).not.toHaveBeenCalled();
    expect(postMessage.mock.calls).toEqual([['fallback']]);
    expect(close).toHaveBeenCalledOnce();
  });
});
