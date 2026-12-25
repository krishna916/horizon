import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NoteImageResourceLease,
  NoteImageResourceRequest,
  NoteImageResourceSnapshot,
} from './NoteImageResources';
import { useNoteImageResource } from './useNoteImageResource';

const state = vi.hoisted(() => ({
  session: {
    phase: 'verified',
    verifiedUserId: 7 as number | null,
    ownerRevision: 3,
    epoch: 11,
  },
  api: {
    getOriginal: vi.fn(),
    getThumbnail: vi.fn(),
  },
  resources: {
    acquire: vi.fn(),
  },
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => state.session,
  useOptionalAuthSession: () => state.session,
}));

vi.mock('@/user/session/sessionRuntime', () => ({
  getCurrentOwnerRevision: () => state.session.ownerRevision,
  getCurrentSessionEpoch: () => state.session.epoch,
}));

vi.mock('./noteImageApi', () => ({ noteImageApi: state.api }));
vi.mock('./NoteImageResourcesContext', () => ({ useNoteImageResources: () => state.resources }));

function createLease() {
  const listeners = new Set<(snapshot: NoteImageResourceSnapshot, invalidated: boolean) => void>();
  let currentSnapshot: NoteImageResourceSnapshot = { status: 'loading' };
  const lease: NoteImageResourceLease = {
    get snapshot() {
      return currentSnapshot;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry: vi.fn(),
    reportDecodeFailure: vi.fn(),
    release: vi.fn(),
  };
  return {
    lease,
    publish(snapshot: NoteImageResourceSnapshot) {
      currentSnapshot = snapshot;
      for (const listener of listeners) listener(snapshot, false);
    },
  };
}

function acquireRequest(): NoteImageResourceRequest {
  return state.resources.acquire.mock.calls[0]?.[0] as NoteImageResourceRequest;
}

beforeEach(() => {
  state.session = { phase: 'verified', verifiedUserId: 7, ownerRevision: 3, epoch: 11 };
  state.api.getOriginal.mockReset();
  state.api.getThumbnail.mockReset();
  state.resources.acquire.mockReset();
  vi.stubGlobal('IntersectionObserver', undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useNoteImageResource', () => {
  it('acquires the visible owner-scoped original and releases it on unmount', async () => {
    const resource = createLease();
    const blob = new Blob(['image bytes'], { type: 'image/png' });
    state.resources.acquire.mockReturnValue(resource.lease);
    state.api.getOriginal.mockResolvedValue({
      headers: { 'content-type': 'image/png; charset=binary' },
      data: blob,
    });

    const { result, unmount } = renderHook(() =>
      useNoteImageResource({
        ownerId: 7,
        noteId: 42,
        fileId: 'image-file',
        variant: 'original',
      })
    );

    expect(result.current.visible).toBe(false);
    expect(state.resources.acquire).not.toHaveBeenCalled();
    act(() => result.current.ref(document.createElement('div')));
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());

    const request = acquireRequest();
    expect(request).toMatchObject({
      ownerId: 7,
      epoch: 11,
      noteId: 42,
      fileId: 'image-file',
      variant: 'original',
    });
    await expect(request.load(new AbortController().signal)).resolves.toMatchObject({ blob });
    expect(state.api.getOriginal).toHaveBeenCalledWith(42, 'image-file', expect.any(AbortSignal));

    act(() => resource.publish({ status: 'ready', url: 'blob:private-image' }));
    expect(result.current.snapshot).toEqual({ status: 'ready', url: 'blob:private-image' });
    act(() => result.current.retry());
    expect(resource.lease.retry).toHaveBeenCalledOnce();

    unmount();
    expect(resource.lease.release).toHaveBeenCalledOnce();
  });

  it('waits for an intersection before acquiring and disconnects its observer', async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    const observer = {
      observe: vi.fn(),
      disconnect: vi.fn(),
      unobserve: vi.fn(),
      takeRecords: vi.fn(() => []),
      root: null,
      rootMargin: '0px',
      thresholds: [],
    };
    class TestIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
      observe = observer.observe;
      disconnect = observer.disconnect;
    }
    vi.stubGlobal('IntersectionObserver', TestIntersectionObserver);
    state.resources.acquire.mockReturnValue(createLease().lease);

    const { result, unmount } = renderHook(() =>
      useNoteImageResource({ noteId: 42, fileId: 'image-file', variant: 'thumbnail' })
    );
    const element = document.createElement('div');
    act(() => result.current.ref(element));

    expect(result.current.visible).toBe(false);
    expect(observer.observe).toHaveBeenCalledWith(element);
    expect(state.resources.acquire).not.toHaveBeenCalled();

    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver
      );
    });
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());
    expect(result.current.visible).toBe(true);

    unmount();
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it('does not acquire when disabled, detached from a Note, or not owned by the verified user', async () => {
    const initialProps: { ownerId: number | null; noteId: number | null; enabled: boolean } = {
      ownerId: 7,
      noteId: 42,
      enabled: false,
    };
    const { result, rerender } = renderHook(
      ({
        ownerId,
        noteId,
        enabled,
      }: {
        ownerId: number | null;
        noteId: number | null;
        enabled: boolean;
      }) =>
        useNoteImageResource({
          ownerId,
          noteId,
          fileId: 'image-file',
          variant: 'original',
          enabled,
        }),
      { initialProps }
    );
    act(() => result.current.ref(document.createElement('div')));
    expect(result.current.visible).toBe(false);
    expect(state.resources.acquire).not.toHaveBeenCalled();

    rerender({ ownerId: 7, noteId: null, enabled: true });
    expect(state.resources.acquire).not.toHaveBeenCalled();
    rerender({ ownerId: 8, noteId: 42, enabled: true });
    expect(state.resources.acquire).not.toHaveBeenCalled();
    rerender({ ownerId: null, noteId: 42, enabled: true });
    expect(state.resources.acquire).not.toHaveBeenCalled();
  });

  it.each(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])(
    'accepts the validated %s original response type',
    async (contentType) => {
      const blob = new Blob(['image bytes'], { type: contentType });
      state.resources.acquire.mockReturnValue(createLease().lease);
      state.api.getOriginal.mockResolvedValue({
        headers: { 'content-type': contentType },
        data: blob,
      });
      const { result } = renderHook(() =>
        useNoteImageResource({ ownerId: 7, noteId: 42, fileId: 'image-file', variant: 'original' })
      );
      act(() => result.current.ref(document.createElement('div')));
      await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());

      await expect(acquireRequest().load(new AbortController().signal)).resolves.toMatchObject({
        blob,
      });
    }
  );

  it('loads thumbnails from the PNG endpoint and rejects an unsafe response MIME type', async () => {
    const blob = new Blob(['thumbnail'], { type: 'image/png' });
    state.resources.acquire.mockReturnValue(createLease().lease);
    state.api.getThumbnail.mockResolvedValue({
      headers: { 'content-type': 'image/png' },
      data: blob,
    });
    const initialProps: { variant: 'original' | 'thumbnail' } = { variant: 'thumbnail' };
    const { result, rerender } = renderHook(
      ({ variant }: { variant: 'original' | 'thumbnail' }) =>
        useNoteImageResource({ ownerId: 7, noteId: 42, fileId: 'image-file', variant }),
      { initialProps }
    );
    act(() => result.current.ref(document.createElement('div')));
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());
    await expect(acquireRequest().load(new AbortController().signal)).resolves.toBe(blob);
    expect(state.api.getThumbnail).toHaveBeenCalledWith(42, 'image-file', expect.any(AbortSignal));

    state.resources.acquire.mockClear();
    rerender({ variant: 'original' });
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());
    state.api.getOriginal.mockResolvedValue({
      headers: { 'content-type': 'text/html' },
      data: new Blob(['unsafe'], { type: 'text/html' }),
    });
    await expect(acquireRequest().load(new AbortController().signal)).rejects.toThrow(
      'unsupported media type'
    );
  });

  it.each([
    ['inline; filename="safe map.png"', 'safe map.png'],
    ['inline; filename="../private.png"', undefined],
    ['inline; filename="bad\\r\\nname.png"', undefined],
  ])(
    'keeps only a safe original response filename from %s',
    async (contentDisposition, filename) => {
      const blob = new Blob(['image bytes'], { type: 'image/png' });
      state.resources.acquire.mockReturnValue(createLease().lease);
      state.api.getOriginal.mockResolvedValue({
        headers: {
          'content-type': 'image/png',
          'content-disposition': contentDisposition,
        },
        data: blob,
      });
      const { result } = renderHook(() =>
        useNoteImageResource({ ownerId: 7, noteId: 42, fileId: 'image-file', variant: 'original' })
      );
      act(() => result.current.ref(document.createElement('div')));
      await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());

      const loaded = await acquireRequest().load(new AbortController().signal);
      expect(loaded).toMatchObject({ blob });
      if (filename) expect(loaded).toMatchObject({ filename });
      else expect(loaded).not.toHaveProperty('filename');
    }
  );

  it('rejects a response that arrives after the session epoch changes', async () => {
    let resolveResponse!: (response: { headers: { 'content-type': string }; data: Blob }) => void;
    const pending = new Promise<{ headers: { 'content-type': string }; data: Blob }>((resolve) => {
      resolveResponse = resolve;
    });
    state.resources.acquire.mockReturnValue(createLease().lease);
    state.api.getOriginal.mockReturnValue(pending);
    const { result, rerender } = renderHook(() =>
      useNoteImageResource({ ownerId: 7, noteId: 42, fileId: 'image-file', variant: 'original' })
    );
    act(() => result.current.ref(document.createElement('div')));
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());
    const load = acquireRequest().load(new AbortController().signal);

    state.session = { ...state.session, epoch: 12 };
    rerender();
    resolveResponse({
      headers: { 'content-type': 'image/png' },
      data: new Blob(['late'], { type: 'image/png' }),
    });

    await expect(load).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not let a stale thumbnail error invalidate the current resource URL', async () => {
    const resource = createLease();
    state.resources.acquire.mockReturnValue(resource.lease);
    const { result } = renderHook(() =>
      useNoteImageResource({ noteId: 42, fileId: 'image-file', variant: 'thumbnail' })
    );
    act(() => result.current.ref(document.createElement('img')));
    await waitFor(() => expect(state.resources.acquire).toHaveBeenCalledOnce());

    act(() => resource.publish({ status: 'ready', url: 'blob:old-thumbnail' }));
    const staleErrorHandler = result.current.reportDecodeFailure;
    act(() => resource.publish({ status: 'ready', url: 'blob:current-thumbnail' }));

    act(() => staleErrorHandler('blob:old-thumbnail'));
    expect(resource.lease.reportDecodeFailure).not.toHaveBeenCalled();

    act(() => result.current.reportDecodeFailure('blob:current-thumbnail'));
    expect(resource.lease.reportDecodeFailure).toHaveBeenCalledOnce();
  });
});
