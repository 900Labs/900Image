import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecoverySession } from '../utils/recovery';
import { writeAutosave, type AutosaveWriteResult } from '../utils/storage';
import type { ProjectFile } from '../utils/project';

vi.mock('../utils/storage', () => ({ writeAutosave: vi.fn() }));

const stored = { key: 'autosave:original', savedAt: 12, canvasWidth: 3, canvasHeight: 4, layerCount: 1 };

function project(): ProjectFile {
  return { version: 1, savedAt: 10, canvasWidth: 3, canvasHeight: 4, activeLayerId: null, layers: [] };
}

function documentSource() {
  return {
    documentVersion: 1, changeVersion: 1, isDocumentEditPending: false,
    recoverySnapshot: vi.fn(async (): Promise<ProjectFile | null> => project()),
  };
}

afterEach(() => vi.resetAllMocks());

describe('recovery session ownership', () => {
  it('creates independent keys and skips unchanged, empty and provisional states', async () => {
    const save = vi.mocked(writeAutosave).mockResolvedValue('written');
    const session = new RecoverySession();
    const source = documentSource();
    source.isDocumentEditPending = true;
    await session.checkpoint(source);
    expect(source.recoverySnapshot).not.toHaveBeenCalled();
    source.isDocumentEditPending = false;
    source.recoverySnapshot.mockResolvedValueOnce(null);
    await session.checkpoint(source);
    expect(save).not.toHaveBeenCalled();
    await session.checkpoint(source);
    await session.checkpoint(source);
    expect(save).toHaveBeenCalledOnce();
    await new RecoverySession().checkpoint(source);
    source.documentVersion++;
    await session.checkpoint(source);
    const keys = save.mock.calls.map(([, key]) => key);
    expect(keys.every(key => key.startsWith('autosave:'))).toBe(true);
    expect(new Set(keys).size).toBe(3);
  });

  it('serializes overlapping writes, coalesces a repeated edit and handles clock rollback', async () => {
    let finish!: (result: AutosaveWriteResult) => void;
    const save = vi.mocked(writeAutosave).mockResolvedValue('written')
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const session = new RecoverySession();
    const source = documentSource();
    const first = session.checkpoint(source);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    source.changeVersion++;
    const second = session.checkpoint(source);
    const third = session.checkpoint(source);
    expect(source.recoverySnapshot).toHaveBeenCalledOnce();
    finish('written');
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]).toEqual([{ ...project(), savedAt: 11 }, save.mock.calls[0][1], 10]);
  });

  it('forks a stale restored copy without overwriting the newer record', async () => {
    const save = vi.mocked(writeAutosave).mockResolvedValue('written').mockResolvedValueOnce('stale');
    const session = new RecoverySession();
    const source = documentSource();
    session.resume(source, stored);
    await session.checkpoint(source);
    expect(save).not.toHaveBeenCalled();
    source.changeVersion++;
    await session.checkpoint(source);
    expect(save.mock.calls[0]).toEqual([{ ...project(), savedAt: 13 }, stored.key, 12]);
    const fork = save.mock.calls[1][1];
    expect(fork).not.toBe(stored.key);
    source.changeVersion++;
    await session.checkpoint(source);
    expect(save.mock.calls[2]).toEqual([{ ...project(), savedAt: 14 }, fork, 13]);
  });

  it('retains the legacy key and respects a selected discard until another edit', async () => {
    const save = vi.mocked(writeAutosave).mockResolvedValue('written');
    const session = new RecoverySession();
    const source = documentSource();
    session.resume(source, { ...stored, key: 'autosave' });
    source.changeVersion++;
    await session.checkpoint(source);
    const key = save.mock.calls[0][1];
    expect(key).not.toBe('autosave');
    session.discarded(source, { ...stored, key });
    await session.checkpoint(source);
    expect(save).toHaveBeenCalledOnce();
    source.changeVersion++;
    await session.checkpoint(source);
    expect(save.mock.calls[1][1]).not.toBe(key);
  });

  it('retries failed encoding and storage without advancing the saved version', async () => {
    const save = vi.mocked(writeAutosave).mockResolvedValue('written').mockResolvedValueOnce('failed');
    const session = new RecoverySession();
    const source = documentSource();
    source.recoverySnapshot.mockRejectedValueOnce(new Error('encoding'));
    await expect(session.checkpoint(source)).rejects.toThrow('encoding');
    await expect(session.checkpoint(source)).resolves.toBe(false);
    await expect(session.checkpoint(source)).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    session.resume(source, stored);
    source.changeVersion++;
    save.mockResolvedValueOnce('failed');
    await expect(session.checkpoint(source)).resolves.toBe(false);
    expect(save).toHaveBeenCalledTimes(3);
    expect(save.mock.calls[2]).toEqual([{ ...project(), savedAt: 13 }, stored.key, 12]);
    await expect(session.checkpoint(source)).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(4);
    expect(save.mock.calls[3]).toEqual(save.mock.calls[2]);
  });
});
