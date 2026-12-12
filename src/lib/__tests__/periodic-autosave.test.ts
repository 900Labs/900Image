import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeriodicAutosave } from '../utils/periodic-autosave';

function deferredWrite() {
  let finish!: () => void;
  const completion = new Promise<void>(resolve => { finish = resolve; });
  return { completion, finish };
}

function exclusiveLocks() {
  let tail = Promise.resolve();
  return {
    request: vi.fn((_name: string, _options: LockOptions, save: () => Promise<void>) => {
      const current = tail.then(save);
      tail = current.catch(() => {});
      return current;
    }),
  };
}

function stalledLock() {
  const pending = deferredWrite();
  return { request: vi.fn((_name: string, _options: LockOptions, _save: () => Promise<void>) => pending.completion) };
}

afterEach(() => vi.useRealTimers());

describe('periodic autosave coordination', () => {
  it('holds one origin lock through persistence and captures the latest state of the second tab', async () => {
    const locks = exclusiveLocks();
    const write = deferredWrite();
    const first = vi.fn(() => write.completion);
    let version = 1;
    const savedVersions: number[] = [];
    const second = vi.fn(async () => { savedVersions.push(version); });
    const firstTab = new PeriodicAutosave(first, () => locks);
    const secondTab = new PeriodicAutosave(second, () => locks);

    const firstTick = firstTab.periodic();
    const secondTick = secondTab.periodic();
    await secondTab.periodic();
    expect(locks.request.mock.calls.map(([name]) => name)).toEqual([
      '900image:periodic-autosave', '900image:periodic-autosave',
    ]);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();

    version = 2;
    write.finish();
    await Promise.all([firstTick, secondTick]);
    expect(savedVersions).toEqual([2]);
  });

  it('coalesces ticks during a write into one follow-up and bounds only the wait for the lock', async () => {
    vi.useFakeTimers();
    const locks = exclusiveLocks();
    const write = deferredWrite();
    const checkpoint = vi.fn(async () => {}).mockReturnValueOnce(write.completion);
    const scheduler = new PeriodicAutosave(checkpoint, () => locks);

    const tick = scheduler.periodic();
    await vi.advanceTimersByTimeAsync(30_000);
    await scheduler.periodic();
    await scheduler.periodic();
    expect(locks.request).toHaveBeenCalledOnce();
    expect(locks.request.mock.calls[0][1].signal?.aborted).toBe(false);
    expect(checkpoint).toHaveBeenCalledOnce();

    write.finish();
    await tick;
    expect(locks.request).toHaveBeenCalledTimes(2);
    expect(checkpoint).toHaveBeenCalledTimes(2);
  });

  it.each(['missing', 'throws', 'rejects'])('writes once if the lock API is %s', async mode => {
    const checkpoint = vi.fn(async () => {});
    const scheduler = new PeriodicAutosave(checkpoint, () => {
      if (mode === 'missing') return undefined;
      return {
        request() {
          const error = new Error('lock API unavailable');
          if (mode === 'throws') throw error;
          return Promise.reject(error);
        },
      };
    });

    await scheduler.periodic();
    expect(checkpoint).toHaveBeenCalledOnce();
  });

  it('falls back once after its acquisition deadline and ignores a late grant', async () => {
    vi.useFakeTimers();
    const locks = stalledLock();
    const checkpoint = vi.fn(async () => {});
    const scheduler = new PeriodicAutosave(checkpoint, () => locks);

    const tick = scheduler.periodic();
    const [, options, grant] = locks.request.mock.calls[0];
    await vi.advanceTimersByTimeAsync(4999);
    expect(checkpoint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await tick;
    expect(options.signal?.aborted).toBe(true);
    await grant();
    expect(checkpoint).toHaveBeenCalledOnce();
  });

  it('cancels the queued lock to checkpoint immediately on a lifecycle event', async () => {
    const locks = stalledLock();
    const checkpoint = vi.fn(async () => {});
    const scheduler = new PeriodicAutosave(checkpoint, () => locks);

    const tick = scheduler.periodic();
    const [, options, grant] = locks.request.mock.calls[0];
    await Promise.all([scheduler.immediate(), tick]);
    expect(options.signal?.aborted).toBe(true);
    await grant();
    expect(checkpoint).toHaveBeenCalledOnce();
  });

  it('cancels a queued save on disposal and ignores future requests', async () => {
    const locks = stalledLock();
    const checkpoint = vi.fn(async () => {});
    const scheduler = new PeriodicAutosave(checkpoint, () => locks);

    const tick = scheduler.periodic();
    const [, options, grant] = locks.request.mock.calls[0];
    scheduler.dispose();
    await tick;
    expect(options.signal?.aborted).toBe(true);
    await Promise.all([grant(), scheduler.periodic(), scheduler.immediate()]);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(locks.request).toHaveBeenCalledOnce();
  });

  it('propagates a checkpoint rejection without retrying outside the lock', async () => {
    const locks = exclusiveLocks();
    const checkpoint = vi.fn().mockRejectedValue(new Error('persistence failed'));
    const scheduler = new PeriodicAutosave(checkpoint, () => locks);

    await expect(scheduler.periodic()).rejects.toThrow('persistence failed');
    expect(checkpoint).toHaveBeenCalledOnce();
  });
});
