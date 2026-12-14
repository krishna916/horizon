import type { AxiosProgressEvent, AxiosResponse } from 'axios';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteAttachmentApi } from '../attachmentApi';
import type { Attachment, FileFormat } from '../../types';
import { setCurrentOwnerRevision, setCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { useAttachmentPreview } from './useAttachmentPreview';
import type { PreviewRequest } from './useAttachmentPreview';

const PNG_FILE_ID = '488aee42-c020-43b5-8d04-a7514dd1027c';

function attachment(format: FileFormat = 'PNG', fileId = PNG_FILE_ID): Attachment {
  return {
    fileId,
    originalFilename: `example.${format.toLowerCase()}`,
    format,
    sizeBytes: 4,
    attachedAt: '2026-12-13T12:00:00Z',
  };
}

function request(overrides: Partial<PreviewRequest> = {}): PreviewRequest {
  return {
    noteId: 42,
    attachment: attachment(),
    open: true,
    epoch: 7,
    ownerRevision: 3,
    verified: true,
    ...overrides,
  };
}

function response(blob: Blob, contentType = blob.type): AxiosResponse<Blob> {
  return {
    data: blob,
    headers: { 'content-type': contentType },
  } as AxiosResponse<Blob>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('useAttachmentPreview', () => {
  let createObjectURL: ReturnType<typeof vi.fn<(blob: Blob) => string>>;
  let revokeObjectURL: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    setCurrentSessionEpoch(7);
    setCurrentOwnerRevision(3);
    createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:preview-one');
    revokeObjectURL = vi.fn<(url: string) => void>();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setCurrentSessionEpoch(0);
    setCurrentOwnerRevision(0);
  });

  it.each([['PNG', 'image/png', 'image'] as const, ['PDF', 'application/pdf', 'pdf'] as const])(
    'fetches and owns one verified %s object URL',
    async (format, mediaType, payloadKind) => {
      const api = vi
        .spyOn(noteAttachmentApi, 'preview')
        .mockResolvedValue(response(new Blob(['data'], { type: mediaType })));
      const { result, unmount } = renderHook(() =>
        useAttachmentPreview(
          request({
            attachment: attachment(format),
          })
        )
      );

      await waitFor(() => expect(result.current.state.status).toBe('ready'));

      expect(api).toHaveBeenCalledTimes(1);
      expect(api.mock.calls[0]?.[0]).toBe(42);
      expect(api.mock.calls[0]?.[1]).toBe(PNG_FILE_ID);
      expect(api.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal);
      expect(api.mock.calls[0]?.[3]).toEqual(expect.any(Function));
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(result.current.state).toMatchObject({
        status: 'ready',
        identity: { noteId: 42, fileId: PNG_FILE_ID, sessionEpoch: 7, ownerRevision: 3 },
        payload: { kind: payloadKind, url: 'blob:preview-one' },
      });

      unmount();
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-one');
    }
  );

  it.each([
    ['MD', 'markdown', '# Safe note ✓'],
    ['MERMAID', 'mermaid', 'flowchart TD\n  A-->B'],
  ] as const)(
    'decodes verified %s bytes into text without creating an object URL',
    async (format, payloadKind, source) => {
      const api = vi
        .spyOn(noteAttachmentApi, 'preview')
        .mockResolvedValue(
          response(new Blob([source], { type: 'text/plain' }), 'text/plain; charset=UTF-8')
        );
      const file = { ...attachment(format), sizeBytes: new TextEncoder().encode(source).length };
      const { result, unmount } = renderHook(() =>
        useAttachmentPreview(request({ attachment: file }))
      );

      await waitFor(() => expect(result.current.state.status).toBe('ready'));

      expect(result.current.state).toMatchObject({
        status: 'ready',
        payload: { kind: payloadKind, source },
      });
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(api).toHaveBeenCalledTimes(1);
      unmount();
      expect(revokeObjectURL).not.toHaveBeenCalled();
    }
  );

  it('does not request bytes while closed, unverified, or missing an attachment', () => {
    const api = vi.spyOn(noteAttachmentApi, 'preview');
    const { result, rerender } = renderHook(({ input }) => useAttachmentPreview(input), {
      initialProps: { input: request({ open: false }) },
    });

    expect(result.current.state).toEqual({ status: 'idle' });
    rerender({ input: request({ verified: false }) });
    expect(result.current.state).toEqual({ status: 'idle' });
    rerender({ input: request({ attachment: null }) });
    expect(result.current.state).toEqual({ status: 'idle' });
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    ['download-only format', attachment('DOCX'), 'download-only'],
    [
      'metadata over the preview limit',
      { ...attachment('MD'), sizeBytes: 1_048_577 },
      'size-limit',
    ],
  ] as const)('rejects %s locally without requesting preview bytes', async (_label, file, kind) => {
    const api = vi.spyOn(noteAttachmentApi, 'preview');
    const { result } = renderHook(() => useAttachmentPreview(request({ attachment: file })));

    await waitFor(() => expect(result.current.state.status).toBe('failed'));
    expect(result.current.state).toMatchObject({
      status: 'failed',
      failure: { kind, retryable: false },
    });
    expect(api).not.toHaveBeenCalled();
  });

  it('aborts and revokes synchronously when the dialog closes', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(response(new Blob(['data'], { type: 'image/png' })));
    const { result, rerender } = renderHook(({ input }) => useAttachmentPreview(input), {
      initialProps: { input: request() },
    });
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    const signal = api.mock.calls[0]?.[2];

    rerender({ input: request({ open: false }) });

    expect(signal?.aborted).toBe(true);
    expect(result.current.state).toEqual({ status: 'idle' });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-one');
  });

  it('reopens the same Note and File with a fresh authorized request and URL', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(response(new Blob(['data'], { type: 'image/png' })));
    createObjectURL.mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    const { result, rerender, unmount } = renderHook(({ input }) => useAttachmentPreview(input), {
      initialProps: { input: request() },
    });
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    const firstSignal = api.mock.calls[0]?.[2];

    rerender({ input: request({ open: false }) });
    rerender({ input: request({ open: true }) });
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'ready',
        payload: { url: 'blob:second' },
      })
    );

    expect(api).toHaveBeenCalledTimes(2);
    expect(firstSignal?.aborted).toBe(true);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:first');
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:second');
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ignores a late response for attachment A after switching to B even when transport ignores abort', async () => {
    const pendingA = deferred<AxiosResponse<Blob>>();
    const fileA = attachment('PNG', PNG_FILE_ID);
    const fileB = attachment('GIF', '588aee42-c020-43b5-8d04-a7514dd1027c');
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockImplementationOnce(() => pendingA.promise)
      .mockResolvedValueOnce(response(new Blob(['bbbb'], { type: 'image/gif' })));
    createObjectURL.mockReturnValue('blob:attachment-b');
    const { result, rerender } = renderHook(({ input }) => useAttachmentPreview(input), {
      initialProps: { input: request({ attachment: fileA }) },
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const signalA = api.mock.calls[0]?.[2];

    rerender({ input: request({ attachment: fileB }) });
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'ready',
        identity: { fileId: fileB.fileId },
        payload: { url: 'blob:attachment-b' },
      })
    );
    expect(signalA?.aborted).toBe(true);

    await act(async () => {
      pendingA.resolve(response(new Blob(['aaaa'], { type: 'image/png' })));
      await pendingA.promise;
    });

    expect(result.current.state).toMatchObject({
      status: 'ready',
      identity: { fileId: fileB.fileId },
      payload: { url: 'blob:attachment-b' },
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it.each(['epoch', 'ownerRevision'] as const)(
    'invalidates and does not refetch when the %s changes during an open preview',
    async (changedIdentity) => {
      const pending = deferred<AxiosResponse<Blob>>();
      const api = vi.spyOn(noteAttachmentApi, 'preview').mockImplementation(() => pending.promise);
      const { result, rerender } = renderHook(({ input }) => useAttachmentPreview(input), {
        initialProps: { input: request() },
      });
      await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
      const signal = api.mock.calls[0]?.[2];
      const next =
        changedIdentity === 'epoch' ? request({ epoch: 8 }) : request({ ownerRevision: 4 });
      setCurrentSessionEpoch(next.epoch);
      setCurrentOwnerRevision(next.ownerRevision);

      rerender({ input: next });

      expect(signal?.aborted).toBe(true);
      expect(result.current.state).toEqual({ status: 'idle' });
      expect(api).toHaveBeenCalledTimes(1);
      await act(async () => {
        pending.resolve(response(new Blob(['data'], { type: 'image/png' })));
        await pending.promise;
      });
      expect(result.current.state).toEqual({ status: 'idle' });
      expect(createObjectURL).not.toHaveBeenCalled();
    }
  );

  it('aborts on progress beyond the byte budget and still validates the final Blob independently', async () => {
    const pending = deferred<AxiosResponse<Blob>>();
    let progress: ((event: AxiosProgressEvent) => void) | undefined;
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockImplementation((_noteId, _fileId, _signal, onDownloadProgress) => {
        progress = onDownloadProgress;
        return pending.promise;
      });
    const { result } = renderHook(() => useAttachmentPreview(request()));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const signal = api.mock.calls[0]?.[2];

    act(() => progress?.({ loaded: 20_971_521, total: 20_971_521 } as AxiosProgressEvent));

    expect(signal?.aborted).toBe(true);
    expect(result.current.state).toMatchObject({
      status: 'failed',
      failure: { kind: 'size-limit', retryable: false },
    });
    await act(async () => {
      pending.resolve(response(new Blob(['data'], { type: 'image/png' })));
      await pending.promise;
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('rejects a final response whose byte length disagrees with verified metadata', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(response(new Blob(['wrong'], { type: 'image/png' })));
    const { result } = renderHook(() => useAttachmentPreview(request()));

    await waitFor(() => expect(result.current.state.status).toBe('failed'));

    expect(result.current.state).toMatchObject({
      status: 'failed',
      failure: { kind: 'invalid-content', retryable: false },
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('clears the private view for a 401 and leaves authentication handling to the shared client', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValueOnce(response(new Blob(['data'], { type: 'image/png' })))
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 401 } });
    const { result } = renderHook(() => useAttachmentPreview(request()));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));

    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state).toEqual({ status: 'idle' }));

    expect(api).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-one');
  });

  it('keeps Strict Mode cleanup idempotent across effect replay and unmount', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(response(new Blob(['data'], { type: 'image/png' })));
    const { result, unmount } = renderHook(() => useAttachmentPreview(request()), {
      reactStrictMode: true,
    });

    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    expect(api.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(api.mock.calls[0]?.[2]?.aborted).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview-one');
  });

  it('drops preview bytes on persisted pagehide and reauthorizes on persisted pageshow', async () => {
    const firstResponse = deferred<AxiosResponse<Blob>>();
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockImplementationOnce(() => firstResponse.promise)
      .mockResolvedValueOnce(response(new Blob(['new!'], { type: 'image/png' })));
    createObjectURL.mockReturnValue('blob:after-pageshow');
    const { result } = renderHook(() => useAttachmentPreview(request()));

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const firstSignal = api.mock.calls[0]?.[2];
    const pagehide = new Event('pagehide');
    Object.defineProperty(pagehide, 'persisted', { value: true });

    act(() => window.dispatchEvent(pagehide));

    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.state).toEqual({ status: 'idle' });

    const pageshow = new Event('pageshow');
    Object.defineProperty(pageshow, 'persisted', { value: true });
    act(() => window.dispatchEvent(pageshow));

    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'ready',
        payload: { kind: 'image', url: 'blob:after-pageshow' },
      })
    );
    expect(api).toHaveBeenCalledTimes(2);
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstResponse.resolve(response(new Blob(['old!'], { type: 'image/png' })));
      await firstResponse.promise;
    });
    expect(result.current.state).toMatchObject({
      status: 'ready',
      payload: { kind: 'image', url: 'blob:after-pageshow' },
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('revokes an already-published object URL on pagehide before loading fresh bytes on restore', async () => {
    const api = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValueOnce(response(new Blob(['old!'], { type: 'image/png' })))
      .mockResolvedValueOnce(response(new Blob(['new!'], { type: 'image/png' })));
    createObjectURL
      .mockReturnValueOnce('blob:before-pagehide')
      .mockReturnValueOnce('blob:after-pageshow');
    const { result, unmount } = renderHook(() => useAttachmentPreview(request()));

    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'ready',
        payload: { kind: 'image', url: 'blob:before-pagehide' },
      })
    );

    const pagehide = new Event('pagehide');
    Object.defineProperty(pagehide, 'persisted', { value: true });
    act(() => window.dispatchEvent(pagehide));
    expect(result.current.state).toEqual({ status: 'idle' });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:before-pagehide');

    const pageshow = new Event('pageshow');
    Object.defineProperty(pageshow, 'persisted', { value: true });
    act(() => window.dispatchEvent(pageshow));
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'ready',
        payload: { kind: 'image', url: 'blob:after-pageshow' },
      })
    );
    expect(api).toHaveBeenCalledTimes(2);

    unmount();
    expect(revokeObjectURL).toHaveBeenNthCalledWith(2, 'blob:after-pageshow');
  });
});
