const AUTOSAVE_LOCK = '900image:periodic-autosave';
const MAX_LOCK_WAIT_MS = 5000;

interface PeriodicLocks {
  request(name: string, options: LockOptions, save: () => Promise<void>): Promise<void>;
}

// Coordinate periodic work across tabs without delaying lifecycle saves.
export class PeriodicAutosave {
  private waiting?: AbortController;
  private running = false;
  private followUp = false;
  private disposed = false;

  constructor(
    private readonly checkpoint: () => Promise<void>,
    private readonly getLocks: () => PeriodicLocks | undefined = () => navigator.locks,
  ) {}

  async periodic(): Promise<void> {
    if (this.disposed || this.waiting) return;
    if (this.running) {
      this.followUp = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.followUp = false;
        await this.checkpointWithLock();
      } while (this.followUp);
    } finally {
      this.running = false;
    }
  }

  async immediate(): Promise<void> {
    this.cancelWaiting();
    if (!this.disposed) await this.checkpoint();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelWaiting();
  }

  private cancelWaiting(): void {
    this.followUp = false;
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.abort();
  }

  private async checkpointWithLock(): Promise<void> {
    const wait = new AbortController();
    this.waiting = wait;
    const aborted = new Promise<void>(resolve => wait.signal.addEventListener('abort', () => resolve(), { once: true }));
    const deadline = setTimeout(() => wait.abort(), MAX_LOCK_WAIT_MS);
    let started = false;

    const save = async () => {
      if (this.waiting !== wait) return;
      this.waiting = undefined;
      clearTimeout(deadline);
      started = true;
      await this.checkpoint();
    };

    try {
      await Promise.race([
        this.getLocks()?.request(AUTOSAVE_LOCK, { signal: wait.signal }, async () => {
          if (!wait.signal.aborted) await save();
        }),
        aborted,
      ]);
    } catch (error) {
      if (started) throw error;
    } finally {
      clearTimeout(deadline);
    }

    // Missing or rejected lock APIs and timeouts fall back once. A lifecycle
    // save, disposal or a granted lock has already consumed the waiting request.
    await save();
  }
}
