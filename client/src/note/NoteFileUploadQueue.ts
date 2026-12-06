interface QueueJob<T> {
  readonly signal: AbortSignal;
  readonly run: () => Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
  abortListener: (() => void) | null;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The file operation was canceled.', 'AbortError');
}

/** A Note-editor-local limit shared by image and attachment transfers. */
export class NoteFileUploadQueue {
  private readonly maxActive: number;
  private readonly queued: QueueJob<unknown>[] = [];
  private active = 0;
  private disposed = false;
  private hashTail: Promise<void> = Promise.resolve();
  private idleWaiters: Array<() => void> = [];

  constructor(maxActive = 3) {
    this.maxActive = Math.max(1, Math.floor(maxActive));
  }

  run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('The Note file queue is closed.'));
    if (signal.aborted) return Promise.reject(abortError(signal));

    return new Promise<T>((resolve, reject) => {
      const job: QueueJob<T> = { signal, run: operation, resolve, reject, abortListener: null };
      job.abortListener = () => {
        const index = this.queued.indexOf(job as QueueJob<unknown>);
        if (index < 0) return;
        this.queued.splice(index, 1);
        signal.removeEventListener('abort', job.abortListener!);
        reject(abortError(signal));
        this.pump();
        this.resolveIdleIfNeeded();
      };
      signal.addEventListener('abort', job.abortListener, { once: true });
      this.queued.push(job as QueueJob<unknown>);
      this.pump();
    });
  }

  async hash<T extends Blob>(
    file: T,
    signal: AbortSignal,
    hashFile: (file: T, signal?: AbortSignal) => Promise<string>
  ): Promise<string> {
    const previous = this.hashTail;
    let release!: () => void;
    this.hashTail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      if (signal.aborted) throw abortError(signal);
      return await hashFile(file, signal);
    } finally {
      release();
    }
  }

  waitForIdle(): Promise<void> {
    if (this.active === 0 && this.queued.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const job of this.queued.splice(0)) {
      if (job.abortListener) job.signal.removeEventListener('abort', job.abortListener);
      job.reject(new Error('The Note file queue is closed.'));
    }
    this.resolveIdleIfNeeded();
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.active < this.maxActive && this.queued.length > 0) {
      const job = this.queued.shift();
      if (!job) continue;
      if (job.abortListener) job.signal.removeEventListener('abort', job.abortListener);
      if (job.signal.aborted) {
        job.reject(abortError(job.signal));
        continue;
      }
      this.active += 1;
      void job
        .run()
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active = Math.max(0, this.active - 1);
          this.pump();
          this.resolveIdleIfNeeded();
        });
    }
    this.resolveIdleIfNeeded();
  }

  private resolveIdleIfNeeded(): void {
    if (this.active !== 0 || this.queued.length !== 0) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}
