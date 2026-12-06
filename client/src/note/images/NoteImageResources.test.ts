import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteImageResources } from './NoteImageResources';
import type { NoteImageResourceRequest } from './NoteImageResources';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function request(overrides: Partial<NoteImageResourceRequest> = {}): NoteImageResourceRequest {
  return {
    ownerId: 7,
    epoch: 3,
    noteId: 42,
    fileId: '550e8400-e29b-41d4-a716-446655440000',
    variant: 'original',
    load: vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' })),
    ...overrides,
  };
}

describe('NoteImageResources', () => {
  afterEach(() => vi.restoreAllMocks());

  it('deduplicates same Note reads while keeping original and thumbnail variants separate', async () => {
    const original = deferred<Blob>();
    const thumbnail = deferred<Blob>();
    const createObjectUrl = vi.fn((blob: Blob) => `blob:${blob.type}:${Math.random()}`);
    const resources = new NoteImageResources({ maxActive: 3, createObjectUrl });
    const originalLoad = vi.fn(() => original.promise);
    const thumbnailLoad = vi.fn(() => thumbnail.promise);
    const first = resources.acquire(request({ load: originalLoad }));
    const duplicate = resources.acquire(request({ load: originalLoad }));
    const small = resources.acquire(request({ variant: 'thumbnail', load: thumbnailLoad }));

    expect(originalLoad).toHaveBeenCalledOnce();
    expect(thumbnailLoad).toHaveBeenCalledOnce();
    original.resolve(new Blob(['original'], { type: 'image/webp' }));
    thumbnail.resolve(new Blob(['thumbnail'], { type: 'image/png' }));
    await Promise.resolve();
    await Promise.resolve();

    expect(first.snapshot).toMatchObject({ status: 'ready' });
    expect(duplicate.snapshot).toEqual(first.snapshot);
    expect(small.snapshot).toMatchObject({ status: 'ready' });
    expect(first.snapshot.url).not.toBe(small.snapshot.url);
    first.release();
    duplicate.release();
    small.release();
    resources.dispose();
  });

  it('limits concurrent reads to three and starts the next visible request when one completes', async () => {
    const pending = Array.from({ length: 4 }, () => deferred<Blob>());
    const loads = pending.map((item) => vi.fn(() => item.promise));
    const resources = new NoteImageResources({ maxActive: 3 });
    const leases = loads.map((load, index) =>
      resources.acquire(request({ fileId: `file-${index}`, load }))
    );

    expect(loads.slice(0, 3).every((load) => load.mock.calls.length === 1)).toBe(true);
    expect(loads[3]).not.toHaveBeenCalled();
    pending[0]!.resolve(new Blob(['0'], { type: 'image/png' }));
    await vi.waitFor(() => expect(loads[3]).toHaveBeenCalledOnce());

    pending
      .slice(1)
      .forEach((item, index) => item.resolve(new Blob([String(index)], { type: 'image/png' })));
    leases.forEach((lease) => lease.release());
    resources.dispose();
  });

  it('aborts and revokes on final release and ignores a late response', async () => {
    const pending = deferred<Blob>();
    const createObjectUrl = vi.fn(() => 'blob:should-not-exist');
    const revokeObjectUrl = vi.fn();
    const resources = new NoteImageResources({ createObjectUrl, revokeObjectUrl });
    let signal: AbortSignal | undefined;
    const lease = resources.acquire(
      request({
        load: vi.fn((nextSignal) => {
          signal = nextSignal;
          return pending.promise;
        }),
      })
    );

    lease.release();
    expect(signal?.aborted).toBe(true);
    pending.resolve(new Blob(['late'], { type: 'image/png' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(revokeObjectUrl).not.toHaveBeenCalled();
    resources.dispose();
  });

  it('notifies every mounted lease when a Note file is invalidated and rejects retry from that lease', async () => {
    const load = vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    const revokeObjectUrl = vi.fn();
    const resources = new NoteImageResources({
      createObjectUrl: () => 'blob:invalidated-image',
      revokeObjectUrl,
    });
    const first = resources.acquire(request({ load }));
    const second = resources.acquire(request({ load }));
    const snapshots: string[] = [];
    const unsubscribe = first.subscribe((snapshot) => snapshots.push(snapshot.status));
    await vi.waitFor(() => expect(first.snapshot.status).toBe('ready'));

    resources.invalidateFile(7, 42, '550e8400-e29b-41d4-a716-446655440000');

    expect(first.snapshot).toEqual({ status: 'unavailable' });
    expect(second.snapshot).toEqual({ status: 'unavailable' });
    expect(snapshots).toContain('unavailable');
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:invalidated-image');
    first.retry();
    expect(load).toHaveBeenCalledOnce();
    unsubscribe();
    first.release();
    second.release();
    resources.dispose();
  });

  it('rejects unsafe media types and supports an explicit retry', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(new Blob(['html'], { type: 'text/html' }))
      .mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));
    const resources = new NoteImageResources({ createObjectUrl: () => 'blob:retry-success' });
    const lease = resources.acquire(request({ variant: 'thumbnail', load }));
    await vi.waitFor(() => expect(lease.snapshot.status).toBe('unavailable'));

    lease.retry();
    await vi.waitFor(() => expect(lease.snapshot.status).toBe('ready'));
    lease.release();
    resources.dispose();
  });

  it('invalidates a decoded resource through its lease and reloads it after an explicit retry', async () => {
    const load = vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    const resources = new NoteImageResources({ createObjectUrl: () => 'blob:decoded-again' });
    const lease = resources.acquire(request({ load }));
    await vi.waitFor(() => expect(lease.snapshot.status).toBe('ready'));

    lease.reportDecodeFailure();

    expect(lease.snapshot).toEqual({ status: 'unavailable' });
    lease.retry();
    await vi.waitFor(() => expect(lease.snapshot).toMatchObject({ status: 'ready' }));
    expect(load).toHaveBeenCalledTimes(2);
    lease.release();
    resources.dispose();
  });

  it('keeps an aborted read slot until the request actually settles', async () => {
    const pending = Array.from({ length: 4 }, () => deferred<Blob>());
    let firstSignal: AbortSignal | undefined;
    const loads = pending.map((item, index) =>
      vi.fn((signal: AbortSignal) => {
        if (index === 0) firstSignal = signal;
        return item.promise;
      })
    );
    const resources = new NoteImageResources({ maxActive: 3 });
    const leases = loads.map((load, index) =>
      resources.acquire(request({ fileId: `active-${index}`, load }))
    );

    expect(loads.slice(0, 3).every((load) => load.mock.calls.length === 1)).toBe(true);
    expect(loads[3]).not.toHaveBeenCalled();
    resources.invalidateFile(7, 42, 'active-0');

    expect(firstSignal?.aborted).toBe(true);
    expect(loads[3]).not.toHaveBeenCalled();
    pending[0]!.reject(new Error('aborted read settled'));
    await vi.waitFor(() => expect(loads[3]).toHaveBeenCalledOnce());

    pending.slice(1).forEach((item, index) => {
      item.resolve(new Blob([String(index)], { type: 'image/png' }));
    });
    pending[3]!.resolve(new Blob(['3'], { type: 'image/png' }));
    leases.forEach((lease) => lease.release());
    resources.dispose();
  });

  it('accepts a fresh lease after provider cleanup is replayed', async () => {
    const resources = new NoteImageResources({ createObjectUrl: () => 'blob:replayed-resource' });
    const first = resources.acquire(request());
    resources.dispose();

    expect(first.snapshot).toEqual({ status: 'unavailable' });

    const load = vi.fn().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    const replayed = resources.acquire(request({ fileId: 'replayed-file', load }));
    await vi.waitFor(() => expect(replayed.snapshot.status).toBe('ready'));

    expect(load).toHaveBeenCalledOnce();
    replayed.release();
    resources.dispose();
  });
});
