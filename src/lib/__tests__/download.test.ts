import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const file = new Blob(['pixels']);
const click = vi.fn();
const create = vi.fn(() => 'blob:download');
const revoke = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    click(this.download);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function burst() {
  const { requestDownload } = await import('../utils/download');
  for (let i = 0; i < 10; i++) {
    expect(requestDownload(file, i % 2 ? 'export.png' : 'project.json')).toBeUndefined();
  }
  expect(click).toHaveBeenCalledTimes(10);
  expect(revoke).toHaveBeenCalledTimes(10);
  return requestDownload;
}

describe('download bursts', () => {
  it('paces the observed 931 ms burst across projects and images without repeating a click', async () => {
    const request = await burst();
    vi.advanceTimersByTime(931);
    const late = request(file, 'next.png');
    expect(create).toHaveBeenCalledTimes(10);
    expect(() => request(file, 'extra.png')).toThrow(/Try again/);
    vi.advanceTimersByTime(118);
    expect(click).toHaveBeenCalledTimes(10);
    vi.advanceTimersByTime(1);
    await late;
    expect(click).toHaveBeenCalledTimes(11);
    expect(click).toHaveBeenLastCalledWith('next.png');
    expect(revoke).toHaveBeenCalledTimes(11);
    vi.advanceTimersByTime(2000);
    expect(request(file, 'later.png')).toBeUndefined();
    expect(click).toHaveBeenCalledTimes(12);
  });

  it('reports the retry in the active language without loading a UI store in the worker import path', async () => {
    vi.doMock('../utils/i18n.svelte', () => { throw new Error('UI store loaded in download code'); });
    try {
      const request = await burst();
      const { getErrorMessage } = await import('../utils/limits');
      const { setDiagnosticLocale } = await import('../utils/diagnostics');
      setDiagnosticLocale('fr');
      const pending = request(file, 'waiting.png');
      let message = '';
      try {
        request(file, 'extra.png');
      } catch (error) {
        message = getErrorMessage(error);
      }
      expect(message).toBe('Trop de téléchargements simultanés. Réessayez dans un instant.');
      vi.advanceTimersByTime(1100);
      await pending;
    } finally {
      vi.doUnmock('../utils/i18n.svelte');
    }
  });

  it('drops a closed dialog’s pending action and releases its slot', async () => {
    const request = await burst();
    const lifetime = new AbortController();
    const pending = request(file, 'canceled.png', lifetime.signal);
    lifetime.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => request(file, 'stale.png', lifetime.signal)).toThrow();
    const replacement = request(file, 'replacement.png');
    vi.advanceTimersByTime(1100);
    await replacement;
    expect(click).toHaveBeenCalledTimes(11);
    expect(click).toHaveBeenLastCalledWith('replacement.png');
    expect(create).toHaveBeenCalledTimes(11);
  });

  it('refuses a delayed click after activation expires and allows a fresh gesture', async () => {
    const request = await burst();
    const activation = { isActive: true };
    vi.stubGlobal('navigator', { userActivation: activation });
    const pending = request(file, 'expired.png');
    activation.isActive = false;
    vi.advanceTimersByTime(1100);
    await expect(pending).rejects.toThrow(/Try again/);
    expect(create).toHaveBeenCalledTimes(10);
    activation.isActive = true;
    expect(request(file, 'retry.png')).toBeUndefined();
    expect(click).toHaveBeenCalledTimes(11);
  });

  it('propagates a delayed click failure and revokes the temporary URL', async () => {
    const request = await burst();
    click.mockImplementationOnce(() => { throw new Error('Rejected'); });
    const pending = request(file, 'rejected.png');
    vi.advanceTimersByTime(1100);
    await expect(pending).rejects.toThrow('Rejected');
    expect(revoke).toHaveBeenCalledTimes(11);
    expect(request(file, 'next.png')).toBeUndefined();
  });
});
