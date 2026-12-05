import { describe, expect, it, vi } from 'vitest';
import { NoteFileUploadQueue } from './NoteFileUploadQueue';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('NoteFileUploadQueue', () => {
  it('limits active file pipelines across users of the shared queue', async () => {
    const queue = new NoteFileUploadQueue(2);
    const first = deferred<string>();
    const second = deferred<string>();
    const third = deferred<string>();
    const fourth = deferred<string>();
    const started: number[] = [];
    const signals = Array.from({ length: 4 }, () => new AbortController().signal);
    const tasks = [first, second, third, fourth].map((result, index) =>
      queue.run(signals[index]!, async () => {
        started.push(index);
        return result.promise;
      })
    );

    expect(started).toEqual([0, 1]);
    first.resolve('first');
    await expect(tasks[0]).resolves.toBe('first');
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    second.resolve('second');
    third.resolve('third');
    await Promise.all(tasks.slice(1, 3));
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3]);
    fourth.resolve('fourth');
    await expect(tasks[3]).resolves.toBe('fourth');
    await queue.waitForIdle();
    queue.dispose();
  });

  it('removes an aborted queued pipeline without starting it', async () => {
    const queue = new NoteFileUploadQueue(1);
    const active = deferred<void>();
    const activeController = new AbortController();
    const queuedController = new AbortController();
    const queuedOperation = vi.fn(async () => 'unexpected');
    const activeTask = queue.run(activeController.signal, () => active.promise);
    const queuedTask = queue.run(queuedController.signal, queuedOperation);

    queuedController.abort();
    await expect(queuedTask).rejects.toMatchObject({ name: 'AbortError' });
    expect(queuedOperation).not.toHaveBeenCalled();
    active.resolve();
    await activeTask;
    await queue.waitForIdle();
    queue.dispose();
  });

  it('serializes incremental hashes shared by separate coordinators', async () => {
    const queue = new NoteFileUploadQueue();
    const first = deferred<string>();
    const second = deferred<string>();
    const started: string[] = [];
    const signal = new AbortController().signal;
    const hashFile = vi.fn((file: Blob) => {
      const name = (file as File).name;
      started.push(name);
      return name === 'first.png' ? first.promise : second.promise;
    });
    const firstHash = queue.hash(new File(['a'], 'first.png'), signal, hashFile);
    const secondHash = queue.hash(new File(['b'], 'second.png'), signal, hashFile);

    await Promise.resolve();
    expect(started).toEqual(['first.png']);
    first.resolve('a'.repeat(64));
    await expect(firstHash).resolves.toBe('a'.repeat(64));
    await Promise.resolve();
    expect(started).toEqual(['first.png', 'second.png']);
    second.resolve('b'.repeat(64));
    await expect(secondHash).resolves.toBe('b'.repeat(64));
    queue.dispose();
  });
});
