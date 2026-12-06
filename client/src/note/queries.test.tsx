import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteApi } from './api';
import type { NoteDetail, NoteListResponse } from './types';
import { noteAttachmentApi } from './attachments/attachmentApi';
import {
  noteAttachmentQueryKeys,
  noteQueryKeys,
  useNoteAttachments,
  useNoteDetail,
  useNoteList,
  useNoteUploadPolicy,
} from './queries';

const page = (
  pageNumber: number,
  hasNext: boolean,
  title: string
): AxiosResponse<NoteListResponse> =>
  ({
    data: {
      items: [
        {
          id: pageNumber + 1,
          title,
          preview: null,
          version: 1,
          inbox: false,
          archivedAt: null,
          createdAt: '2026-11-09T10:00:00Z',
          updatedAt: '2026-11-09T10:00:00Z',
        },
      ],
      page: pageNumber,
      size: 20,
      hasNext,
      counts: { active: 21, archived: 0 },
    },
  }) as AxiosResponse<NoteListResponse>;

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return { Wrapper, queryClient };
}

function detail(version: number): AxiosResponse<NoteDetail> {
  return {
    data: {
      id: 7,
      title: `Version ${version}`,
      content: null,
      tags: [],
      attachmentCount: 0,
      imageCount: 0,
      version,
      inbox: false,
      archivedAt: null,
      createdAt: '2026-11-09T10:00:00Z',
      updatedAt: '2026-11-09T10:00:00Z',
    },
  } as unknown as AxiosResponse<NoteDetail>;
}

describe('Note detail query', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not replace a newer detail cache with a request that started before a mutation', async () => {
    let resolveStale!: (response: AxiosResponse<NoteDetail>) => void;
    const staleResponse = new Promise<AxiosResponse<NoteDetail>>((resolve) => {
      resolveStale = resolve;
    });
    vi.spyOn(noteApi, 'get').mockReturnValue(staleResponse);
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useNoteDetail(1, 7), { wrapper: Wrapper });

    await waitFor(() => expect(noteApi.get).toHaveBeenCalledWith(7, expect.any(AbortSignal)));
    queryClient.setQueryData(noteQueryKeys.detail(1, 7), detail(4));
    resolveStale(detail(3));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      queryClient.getQueryData<AxiosResponse<NoteDetail>>(noteQueryKeys.detail(1, 7))?.data
    ).toMatchObject({
      version: 4,
      title: 'Version 4',
    });
  });
});

describe('Notes list query', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not request notes until an owner is available', () => {
    const listSpy = vi.spyOn(noteApi, 'list');
    const { Wrapper } = createWrapper();
    const { result } = renderHook(() => useNoteList(undefined, 'active', 'updated_desc'), {
      wrapper: Wrapper,
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('loads 20-item pages under owner, collection, and sort specific keys', async () => {
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(0, true, 'First page'))
      .mockResolvedValueOnce(page(1, false, 'Second page'));
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useNoteList(1, 'active', 'updated_desc'), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    expect(listSpy).toHaveBeenNthCalledWith(
      1,
      'active',
      'updated_desc',
      0,
      20,
      expect.any(AbortSignal)
    );
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(listSpy).toHaveBeenNthCalledWith(
      2,
      'active',
      'updated_desc',
      1,
      20,
      expect.any(AbortSignal)
    );
    expect(result.current.data?.pages.map(({ data }) => data.items[0]?.title)).toEqual([
      'First page',
      'Second page',
    ]);
    expect(
      queryClient.getQueryCache().find({ queryKey: ['notes', 1, 'list', 'active', 'updated_desc'] })
    ).toBeDefined();
    expect(
      queryClient.getQueryCache().find({ queryKey: ['notes', 2, 'list', 'active', 'updated_desc'] })
    ).toBeUndefined();
  });

  it('keeps inactive Notes pages for the same-owner session', async () => {
    vi.spyOn(noteApi, 'list').mockResolvedValue(page(0, false, 'Cached'));
    const { Wrapper, queryClient } = createWrapper();
    const { unmount } = renderHook(() => useNoteList(1, 'active', 'updated_desc'), {
      wrapper: Wrapper,
    });
    await waitFor(() =>
      expect(queryClient.getQueryData(['notes', 1, 'list', 'active', 'updated_desc'])).toBeDefined()
    );
    unmount();
    const cachedList = queryClient.getQueryCache().find({
      queryKey: ['notes', 1, 'list', 'active', 'updated_desc'],
    });
    expect(cachedList?.options.gcTime).toBe(Infinity);
    const refetchOnMount = (
      cachedList?.options as
        { refetchOnMount?: (query: { state: { isInvalidated: boolean } }) => boolean } | undefined
    )?.refetchOnMount;
    expect(refetchOnMount?.(cachedList!)).toBe(false);
    expect(queryClient.getQueryData(['notes', 1, 'list', 'active', 'updated_desc'])).toBeDefined();
  });

  it('refreshes invalidated cached pages on return without dropping loaded pagination', async () => {
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(0, true, 'Old first'))
      .mockResolvedValueOnce(page(1, false, 'Old second'));
    const { Wrapper, queryClient } = createWrapper();
    const renderList = () =>
      renderHook(() => useNoteList(1, 'active', 'title_asc'), { wrapper: Wrapper });
    const firstVisit = renderList();
    await waitFor(() => expect(firstVisit.result.current.data?.pages).toHaveLength(1));
    await act(async () => firstVisit.result.current.fetchNextPage());
    await waitFor(() => expect(firstVisit.result.current.data?.pages).toHaveLength(2));
    firstVisit.unmount();

    await queryClient.invalidateQueries({ queryKey: ['notes', 1, 'list', 'active', 'title_asc'] });
    listSpy
      .mockResolvedValueOnce(page(0, true, 'Fresh first'))
      .mockResolvedValueOnce(page(1, false, 'Fresh second'));
    const returning = renderList();
    expect(returning.result.current.data?.pages).toHaveLength(2);
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(4));
    await waitFor(() =>
      expect(returning.result.current.data?.pages.map(({ data }) => data.items[0]?.title)).toEqual([
        'Fresh first',
        'Fresh second',
      ])
    );
    returning.unmount();
  });
});

describe('Note attachment query keys', () => {
  it('scopes cached attachment data by owner and Note', () => {
    expect(noteAttachmentQueryKeys.list(4, 7)).not.toEqual(noteAttachmentQueryKeys.list(5, 7));
    expect(noteAttachmentQueryKeys.list(4, 7)).not.toEqual(noteAttachmentQueryKeys.list(4, 8));
  });

  afterEach(() => vi.restoreAllMocks());

  it('waits for both owner and Note before loading attachment lists', async () => {
    const listSpy = vi
      .spyOn(noteAttachmentApi, 'list')
      .mockResolvedValue({ data: { items: [] } } as never);
    const { Wrapper, queryClient } = createWrapper();
    const { result, rerender } = renderHook(
      ({ userId, noteId }) => useNoteAttachments(userId, noteId),
      {
        initialProps: { userId: undefined as number | undefined, noteId: null as number | null },
        wrapper: Wrapper,
      }
    );

    expect(result.current.fetchStatus).toBe('idle');
    rerender({ userId: 4, noteId: null });
    expect(result.current.fetchStatus).toBe('idle');
    expect(listSpy).not.toHaveBeenCalled();

    rerender({ userId: 4, noteId: 7 });
    await waitFor(() => expect(listSpy).toHaveBeenCalledWith(7, expect.any(AbortSignal)));
    await waitFor(() =>
      expect(queryClient.getQueryData(noteAttachmentQueryKeys.list(4, 7))).toEqual({
        data: { items: [] },
      })
    );
  });

  it('loads upload policy only after an owner is available', async () => {
    const policySpy = vi
      .spyOn(noteAttachmentApi, 'policy')
      .mockResolvedValue({ data: { maxFileSizeBytes: 1024, supportedFormats: ['PDF'] } } as never);
    const { Wrapper, queryClient } = createWrapper();
    const { result, rerender } = renderHook(({ userId }) => useNoteUploadPolicy(userId), {
      initialProps: { userId: undefined as number | undefined },
      wrapper: Wrapper,
    });

    expect(result.current.fetchStatus).toBe('idle');
    rerender({ userId: 4 });
    await waitFor(() => expect(policySpy).toHaveBeenCalledWith(expect.any(AbortSignal)));
    await waitFor(() =>
      expect(queryClient.getQueryData(noteAttachmentQueryKeys.policy(4))).toEqual({
        data: { maxFileSizeBytes: 1024, supportedFormats: ['PDF'] },
      })
    );
  });

  it('shares an in-flight upload policy request with attachment preflight', async () => {
    let resolvePolicy!: (value: never) => void;
    const policyResponse = new Promise<never>((resolve) => {
      resolvePolicy = resolve;
    });
    const policySpy = vi.spyOn(noteAttachmentApi, 'policy').mockReturnValue(policyResponse);
    const { Wrapper, queryClient } = createWrapper();
    const { result } = renderHook(() => useNoteUploadPolicy(4), { wrapper: Wrapper });
    await waitFor(() => expect(policySpy).toHaveBeenCalledOnce());

    let preflightRequest!: Promise<unknown>;
    act(() => {
      preflightRequest = queryClient.fetchQuery({
        queryKey: noteAttachmentQueryKeys.policy(4),
        queryFn: ({ signal }) => noteAttachmentApi.policy(signal),
      });
    });
    expect(policySpy).toHaveBeenCalledOnce();

    resolvePolicy({
      data: { maxFileSizeBytes: 1024, supportedFormats: ['PDF'] },
    } as never);
    await act(async () => preflightRequest);
    await waitFor(() => expect(result.current.data?.data.supportedFormats).toEqual(['PDF']));
  });
});
