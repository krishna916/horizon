import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteApi } from './api';
import type { NoteDetail, NoteListResponse, NoteSummary } from './types';
import { NotesBrowseProvider } from './NotesBrowseContext';
import { NoteFocusProvider } from './NoteFocusContext';
import { NotesWorkspacePage } from './NotesWorkspacePage';
import { NoteLifecycleProvider } from './NoteLifecycleProvider';
import { NoteLifecycleNoticeList } from './NoteLifecycleNoticeList';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';

const session = vi.hoisted(() => ({
  value: {
    phase: 'verified',
    verifiedUserId: 1,
    verifySession: vi.fn(),
  },
}));
const retainedRecovery = vi.hoisted(() => ({
  entry: null as null | {
    ownerId: number;
    editorRoute: string;
    draft: { title: string; content: null };
    persistedVersion?: { id: number; version: number };
  },
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => session.value,
  useOptionalAuthSession: () => session.value,
}));

vi.mock('./NoteDraftRecoveryProvider', () => ({
  useNoteDraftRecovery: () => ({
    peekForVerifiedOwner: (ownerId: number) =>
      retainedRecovery.entry?.ownerId === ownerId ? retainedRecovery.entry : null,
    discard: vi.fn(),
  }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
    className,
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
    className?: string;
  }) => (
    <a className={className} href={to.replace('$id', params?.id ?? '')}>
      {children}
    </a>
  ),
}));

function summary(id: number, title: string | null = `Note ${id}`): NoteSummary {
  return {
    id,
    title,
    preview: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `Preview ${id}` }] }],
    },
    tags: [],
    attachmentCount: 0,
    imageCount: 0,
    version: 1,
    inbox: false,
    archivedAt: null,
    createdAt: '2026-11-09T10:00:00Z',
    updatedAt: '2026-11-09T10:00:00Z',
  };
}

function page(
  items: NoteSummary[],
  pageNumber: number,
  hasNext: boolean
): AxiosResponse<NoteListResponse> {
  return {
    data: {
      items,
      page: pageNumber,
      size: 20,
      hasNext,
      counts: { active: 21, archived: 3 },
    },
  } as AxiosResponse<NoteListResponse>;
}

function renderWorkspace(arrivalFrom?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const focusContext: PageFocusContextValue = {
    pathname: '/notes',
    pendingArrival: arrivalFrom
      ? { id: 1, from: arrivalFrom, to: '/notes', resolveOverride: null }
      : null,
    getNavigationRevision: () => 0,
    override: () => () => {},
    consumeArrival: vi.fn(),
  };
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <PageFocusContext.Provider value={focusContext}>
          <NotesBrowseProvider userId={1}>
            <NoteLifecycleProvider ownerId={1}>
              <NoteFocusProvider>
                <NoteLifecycleNoticeList />
                <main className="overflow-y-auto">{children}</main>
              </NoteFocusProvider>
            </NoteLifecycleProvider>
          </NotesBrowseProvider>
        </PageFocusContext.Provider>
      </QueryClientProvider>
    );
  }
  const view = render(<NotesWorkspacePage />, { wrapper: Wrapper });
  return { ...view, queryClient };
}

describe('NotesWorkspacePage', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    session.value = { phase: 'verified', verifiedUserId: 1, verifySession: vi.fn() };
    retainedRecovery.entry = null;
  });

  it('gives focusable Notes page targets scroll margin for their focus outline', async () => {
    vi.spyOn(noteApi, 'list').mockResolvedValue(page([summary(1)], 0, false));
    renderWorkspace();

    const heading = await screen.findByRole('heading', { name: 'Notes', level: 1 });
    const active = document.querySelector<HTMLElement>(
      '[data-session-focus-key="notes-collection-active"]'
    );
    if (!active) throw new Error('The Active collection control should be rendered.');
    expect(heading).toHaveClass('scroll-m-2');
    expect(active).toHaveClass('scroll-m-2');
  });

  // @covers AC-70.1, AC-70.8
  it('starts in Cards, switches views without refetching, and uses server filters', async () => {
    const listSpy = vi.spyOn(noteApi, 'list').mockResolvedValue(page([summary(1)], 0, false));
    const detailSpy = vi.spyOn(noteApi, 'get');
    renderWorkspace();

    const cardsButton = screen.getByRole('button', { name: 'Cards' });
    expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Note 1/ })).toHaveAttribute('href', '/notes/1')
    );
    expect(screen.getByRole('button', { name: /Active/ })).toHaveTextContent('21');
    expect(screen.getByRole('button', { name: /Archived/ })).toHaveTextContent('3');
    expect(listSpy).toHaveBeenCalledWith('active', 'updated_desc', 0, 20, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    expect(listSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cards' }));
    expect(listSpy).toHaveBeenCalledTimes(1);

    listSpy.mockResolvedValue(page([summary(9)], 0, false));
    const main = document.querySelector('main')!;
    main.scrollTop = 250;
    fireEvent.click(screen.getByRole('button', { name: /Archived/ }));
    expect(main.scrollTop).toBe(0);
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(
        'archived',
        'updated_desc',
        0,
        20,
        expect.any(AbortSignal)
      )
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort notes' }), {
      target: { value: 'title_asc' },
    });
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(
        'archived',
        'title_asc',
        0,
        20,
        expect.any(AbortSignal)
      )
    );
    expect(detailSpy).not.toHaveBeenCalled();
  });

  it('loads 20 notes at a time and appends the next page in order', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => summary(index + 1));
    const secondPage = Array.from({ length: 20 }, (_, index) => summary(index + 21));
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(firstPage, 0, true))
      .mockResolvedValueOnce(page(secondPage, 1, false));
    renderWorkspace();

    await waitFor(() => expect(screen.getByRole('link', { name: /Note 20/ })).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: /Note 21/ })).toBeNull();
    const loadMore = screen.getByRole('button', { name: 'Load more notes' });
    expect(loadMore).toBeEnabled();
    fireEvent.click(loadMore);

    await waitFor(() => expect(screen.getByRole('link', { name: /Note 40/ })).toBeInTheDocument());
    expect(listSpy).toHaveBeenNthCalledWith(
      2,
      'active',
      'updated_desc',
      1,
      20,
      expect.any(AbortSignal)
    );
    expect(screen.queryByRole('button', { name: 'Load more notes' })).toBeNull();
    const grid = screen.getByRole('list', { name: 'Notes cards' });
    const titles = within(grid)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(titles[0]).toBe('Note 1');
    expect(titles[19]).toBe('Note 20');
    expect(titles[20]).toBe('Note 21');
  });

  it('keeps one Load more control through pending and focuses the first new Note on the final page', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => summary(index + 1));
    let resolveNext!: (value: AxiosResponse<NoteListResponse>) => void;
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(firstPage, 0, true))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNext = resolve)) as never);
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 20/ });
    const loadMore = screen.getByRole('button', { name: 'Load more notes' });
    loadMore.focus();
    fireEvent.click(loadMore);
    fireEvent.click(loadMore);
    await waitFor(() => expect(resolveNext).toBeTypeOf('function'));

    const loading = screen.getByRole('button', { name: 'Loading more…' });
    expect(loading).toBe(loadMore);
    expect(loading).toHaveAttribute('aria-disabled', 'true');
    expect((loading as HTMLButtonElement).disabled).toBe(false);
    expect(listSpy).toHaveBeenCalledTimes(2);

    await act(async () =>
      resolveNext(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 21)),
          1,
          false
        )
      )
    );

    const firstNewNote = await screen.findByRole('link', { name: /Note 21/ });
    await waitFor(() => expect(firstNewNote).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Loading more…' })).toBeNull();
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it('focuses the first newly loaded Note when more pages remain', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => summary(index + 1));
    let resolveNext!: (value: AxiosResponse<NoteListResponse>) => void;
    vi.spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(firstPage, 0, true))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNext = resolve)) as never);
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 20/ });
    const loadMore = screen.getByRole('button', { name: 'Load more notes' });
    loadMore.focus();
    fireEvent.click(loadMore);
    await waitFor(() => expect(resolveNext).toBeTypeOf('function'));
    await act(async () =>
      resolveNext(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 21)),
          1,
          true
        )
      )
    );

    const firstNewNote = await screen.findByRole('link', { name: /Note 21/ });
    await waitFor(() => expect(firstNewNote).toHaveFocus());
  });

  it('does not move focus to a new Note when the user leaves Load more during the request', async () => {
    let resolveNext!: (value: AxiosResponse<NoteListResponse>) => void;
    vi.spyOn(noteApi, 'list')
      .mockResolvedValueOnce(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 1)),
          0,
          true
        )
      )
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNext = resolve)) as never);
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 20/ });
    const loadMore = screen.getByRole('button', { name: 'Load more notes' });
    loadMore.focus();
    fireEvent.click(loadMore);
    await waitFor(() => expect(resolveNext).toBeTypeOf('function'));
    const sort = screen.getByRole('combobox', { name: 'Sort notes' });
    sort.focus();

    await act(async () =>
      resolveNext(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 21)),
          1,
          false
        )
      )
    );
    await screen.findByRole('link', { name: /Note 21/ });
    expect(sort).toHaveFocus();
  });

  it('does not steal focus when an archived Note leaves after the user moves on', async () => {
    let listedNotes = [summary(1), summary(2), summary(3)];
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    let resolveArchive!: (response: AxiosResponse<NoteSummary & { content: null }>) => void;
    vi.spyOn(noteApi, 'archive').mockImplementation(
      () => new Promise((resolve) => (resolveArchive = resolve)) as never
    );
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    const menu = screen.getByRole('button', { name: 'More actions for Note 2' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(resolveArchive).toBeTypeOf('function'));

    const sort = screen.getByRole('combobox', { name: 'Sort notes' });
    sort.focus();
    expect(sort).toHaveFocus();
    listedNotes = [summary(1), summary(3)];
    await act(async () =>
      resolveArchive({
        data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
      } as never)
    );

    await waitFor(() => expect(screen.queryByRole('link', { name: /Note 2/ })).toBeNull());
    expect(sort).toHaveFocus();
  });

  it('resolves the previous Note when the captured next Note disappears before handoff', async () => {
    let listedNotes = [summary(1), summary(2), summary(3), summary(4)];
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    let resolveArchive!: (response: AxiosResponse<NoteSummary & { content: null }>) => void;
    vi.spyOn(noteApi, 'archive').mockImplementation(
      () => new Promise((resolve) => (resolveArchive = resolve)) as never
    );
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 4/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(resolveArchive).toBeTypeOf('function'));

    listedNotes = [summary(1), summary(4)];
    await act(async () =>
      resolveArchive({
        data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
      } as never)
    );

    const previousNote = await screen.findByRole('link', { name: /Note 1/ });
    await waitFor(() => expect(previousNote).toHaveFocus());
  });

  it('keeps More actions focused during a card Retry and returns to Retry after another failure', async () => {
    let rejectRetry!: (reason?: unknown) => void;
    const pendingRetry = new Promise<AxiosResponse<NoteDetail>>((_, reject) => {
      rejectRetry = reject;
    });
    const archive = vi
      .spyOn(noteApi, 'archive')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(pendingRetry as never);
    vi.spyOn(noteApi, 'list').mockResolvedValue(
      page([summary(1), summary(2), summary(3)], 0, false)
    );
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const moreActions = screen.getByRole('button', { name: 'More actions for Note 2' });

    fireEvent.click(retry);
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(moreActions).toHaveFocus());
    expect(moreActions).toHaveAttribute('aria-disabled', 'true');
    expect((moreActions as HTMLButtonElement).disabled).toBe(false);

    await act(async () => rejectRetry(new Error('timeout')));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus());
  });

  it('ignores a second card Retry and keeps focus where the user moved during the save', async () => {
    let listedNotes = [summary(1), summary(2), summary(3)];
    let resolveRetry!: (response: AxiosResponse<NoteDetail>) => void;
    const pendingRetry = new Promise<AxiosResponse<NoteDetail>>((resolve) => {
      resolveRetry = resolve;
    });
    const archive = vi
      .spyOn(noteApi, 'archive')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(pendingRetry as never);
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));

    const moreActions = screen.getByRole('button', { name: 'More actions for Note 2' });
    await waitFor(() => expect(moreActions).toHaveFocus());
    expect(moreActions).toHaveAttribute('aria-disabled', 'true');
    expect((moreActions as HTMLButtonElement).disabled).toBe(false);

    const sort = screen.getByRole('combobox', { name: 'Sort notes' });
    sort.focus();
    listedNotes = [summary(1), summary(3)];
    await act(async () =>
      resolveRetry({
        data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
      } as never)
    );

    await waitFor(() => expect(screen.queryByRole('link', { name: /Note 2/ })).toBeNull());
    expect(sort).toHaveFocus();
    expect(archive).toHaveBeenCalledTimes(2);
  });

  it('focuses the next Note when a successful card Retry removes its Note', async () => {
    let listedNotes = [summary(1), summary(2), summary(3)];
    let resolveRetry!: (response: AxiosResponse<NoteDetail>) => void;
    const pendingRetry = new Promise<AxiosResponse<NoteDetail>>((resolve) => {
      resolveRetry = resolve;
    });
    const archive = vi
      .spyOn(noteApi, 'archive')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(pendingRetry as never);
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(2));

    listedNotes = [summary(1), summary(3)];
    await act(async () =>
      resolveRetry({
        data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
      } as never)
    );

    await waitFor(() => expect(screen.queryByRole('link', { name: /Note 2/ })).toBeNull());
    await waitFor(() => expect(screen.getByRole('link', { name: /Note 3/ })).toHaveFocus());
  });

  it('does not restore the old scroll position again when another page is appended', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => summary(index + 1));
    let resolveNext!: (value: AxiosResponse<NoteListResponse>) => void;
    vi.spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(firstPage, 0, true))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveNext = resolve)) as never);
    renderWorkspace();

    await waitFor(() => expect(screen.getByRole('link', { name: /Note 20/ })).toBeInTheDocument());
    const main = document.querySelector('main')!;
    main.scrollTop = 410;
    fireEvent.click(screen.getByRole('button', { name: 'Load more notes' }));
    await waitFor(() => expect(resolveNext).toBeTypeOf('function'));
    await act(async () =>
      resolveNext(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 21)),
          1,
          false
        )
      )
    );
    await waitFor(() => expect(screen.getByRole('link', { name: /Note 40/ })).toBeInTheDocument());
    expect(main.scrollTop).toBe(410);
  });

  it('keeps loaded notes after a next-page error and lets the user retry', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => summary(index + 1));
    const secondPage = Array.from({ length: 20 }, (_, index) => summary(index + 21));
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockResolvedValueOnce(page(firstPage, 0, true))
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce(page(secondPage, 1, false));
    renderWorkspace();

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Note 1' })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Load more notes' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/couldn.t load more/i));
    expect(screen.getByRole('heading', { name: 'Note 1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading more notes' }));

    await waitFor(() => expect(screen.getByRole('link', { name: /Note 40/ })).toBeInTheDocument());
    expect(listSpy).toHaveBeenCalledTimes(3);
  });

  it('focuses a restored Note after Undo when the active collection refetches it', async () => {
    let listedNotes = [summary(1), summary(2), summary(3)];
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
    } as never);
    vi.spyOn(noteApi, 'restoreArchived').mockImplementation(
      async () =>
        ({
          data: { ...summary(2), version: 3, content: null },
        }) as never
    );
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 2 archive' });
    listedNotes = [summary(1), summary(2), summary(3)];
    undo.focus();
    fireEvent.click(undo);

    const restoredLink = await screen.findByRole('link', { name: /Note 2/ });
    await waitFor(() => expect(restoredLink).toHaveFocus());
  });

  it('leaves focus on Sort when a held notice Undo succeeds after the user moved on', async () => {
    let listedNotes = [summary(1), summary(2), summary(3)];
    vi.spyOn(noteApi, 'list').mockImplementation(async () => page(listedNotes, 0, false));
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: { ...summary(2), archivedAt: '2026-11-21T11:00:00Z', content: null },
    } as never);
    let resolveUndo!: (response: AxiosResponse<NoteDetail>) => void;
    const restoreArchived = vi
      .spyOn(noteApi, 'restoreArchived')
      .mockImplementation(() => new Promise((resolve) => (resolveUndo = resolve)) as never);
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Note 2' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 2 archive' });
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() => expect(restoreArchived).toHaveBeenCalledOnce());

    const sort = screen.getByRole('combobox', { name: 'Sort notes' });
    sort.focus();
    listedNotes = [summary(1), summary(2), summary(3)];
    await act(async () =>
      resolveUndo({ data: { ...summary(2), version: 3, content: null } as NoteDetail } as never)
    );

    await screen.findByRole('link', { name: /Note 2/ });
    expect(sort).toHaveFocus();
  });

  it('dismisses to the next notice, then the previous visible notice', async () => {
    vi.spyOn(noteApi, 'list').mockResolvedValue(
      page([summary(1), summary(2), summary(3), summary(4)], 0, false)
    );
    vi.spyOn(noteApi, 'archive').mockImplementation(
      async (id) =>
        ({ data: { ...summary(id), archivedAt: '2026-11-21T11:00:00Z', content: null } }) as never
    );
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 3/ });
    for (const noteId of [2, 3, 4]) {
      fireEvent.keyDown(screen.getByRole('button', { name: `More actions for Note ${noteId}` }), {
        key: 'Enter',
      });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
      await screen.findByRole('button', { name: `Dismiss Note ${noteId} notice` });
    }

    const middleDismiss = screen.getByRole('button', { name: 'Dismiss Note 3 notice' });
    middleDismiss.focus();
    fireEvent.click(middleDismiss);
    const nextDismiss = screen.getByRole('button', { name: 'Dismiss Note 4 notice' });
    await waitFor(() => expect(nextDismiss).toHaveFocus());

    nextDismiss.focus();
    fireEvent.click(nextDismiss);
    const previousDismiss = screen.getByRole('button', { name: 'Dismiss Note 2 notice' });
    await waitFor(() => expect(previousDismiss).toHaveFocus());

    previousDismiss.focus();
    fireEvent.click(previousDismiss);
    const heading = screen.getByRole('heading', { name: 'Notes', level: 1 });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('keeps Load more focused on failure and the same control becomes retry', async () => {
    let rejectNext!: (reason?: unknown) => void;
    const pending = new Promise<AxiosResponse<NoteListResponse>>((_, reject) => {
      rejectNext = reject;
    });
    vi.spyOn(noteApi, 'list')
      .mockResolvedValueOnce(
        page(
          Array.from({ length: 20 }, (_, index) => summary(index + 1)),
          0,
          true
        )
      )
      .mockReturnValueOnce(pending as never);
    renderWorkspace();

    await screen.findByRole('link', { name: /Note 20/ });
    const loadMore = screen.getByRole('button', { name: 'Load more notes' });
    loadMore.focus();
    fireEvent.click(loadMore);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Loading more…' })).toBe(loadMore)
    );

    await act(async () => rejectNext(new Error('offline')));
    const retry = await screen.findByRole('button', { name: 'Retry loading more notes' });
    expect(retry).toBe(loadMore);
    await waitFor(() => expect(retry).toHaveFocus());
    expect(retry).toHaveAttribute('aria-disabled', 'false');
    expect((retry as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an accessible loading state, empty state, and retryable initial error', async () => {
    let resolveList!: (value: AxiosResponse<NoteListResponse>) => void;
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockImplementationOnce(() => new Promise((resolve) => (resolveList = resolve)) as never);
    const view = renderWorkspace();
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    await act(async () => resolveList(page([], 0, false)));
    await waitFor(() => expect(screen.getByText('No active notes yet')).toBeInTheDocument());
    view.unmount();

    listSpy.mockRejectedValueOnce(new Error('offline'));
    renderWorkspace();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/couldn.t load your notes/i)
    );
    listSpy.mockResolvedValueOnce(page([summary(1, null)], 0, false));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Untitled note' })).toBeInTheDocument()
    );
  });

  it('hands first-load Retry focus to the Notes target after success or the new Retry after failure', async () => {
    const listSpy = vi
      .spyOn(noteApi, 'list')
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValueOnce(page([summary(1)], 0, false));
    renderWorkspace();

    const retry = await screen.findByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    const failedRetry = await screen.findByRole('button', { name: 'Retry' });
    await waitFor(() => expect(failedRetry).toHaveFocus());

    fireEvent.click(failedRetry);
    await screen.findByRole('link', { name: /Note 1/ });
    const heading = screen.getByRole('heading', { name: 'Notes', level: 1 });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('shows a Resume entry only to the verified draft owner without exposing draft text', async () => {
    retainedRecovery.entry = {
      ownerId: 1,
      editorRoute: '/notes/6',
      draft: { title: 'Private unsaved text', content: null },
      persistedVersion: { id: 6, version: 2 },
    };
    vi.spyOn(noteApi, 'list').mockResolvedValue(page([], 0, false));
    const view = renderWorkspace();

    expect(await screen.findByRole('link', { name: 'Resume unsaved note' })).toHaveAttribute(
      'href',
      '/notes/6'
    );
    expect(screen.queryByText('Private unsaved text')).toBeNull();

    session.value.verifiedUserId = 2;
    view.rerender(<NotesWorkspacePage />);
    expect(screen.queryByRole('link', { name: 'Resume unsaved note' })).toBeNull();
  });

  it('focuses and scrolls the returned Note card when it falls below the list viewport', async () => {
    vi.spyOn(noteApi, 'list').mockResolvedValue(page([summary(7)], 0, false));
    const scrollIntoView = vi.fn();
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView'
    );
    const boundsDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'getBoundingClientRect'
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: function (this: HTMLElement) {
        const top = this.tagName === 'MAIN' ? 0 : this.closest('[data-note-id="7"]') ? 410 : 0;
        return {
          top,
          bottom: top + 50,
          left: 0,
          right: 600,
          width: 600,
          height: 50,
          x: 0,
          y: top,
          toJSON: () => ({}),
        } as DOMRect;
      },
    });
    try {
      renderWorkspace('/notes/7');
      const cardLink = await screen.findByRole('link', { name: /Note 7/ });
      await waitFor(() => expect(cardLink).toHaveFocus());
      expect(cardLink.closest('[data-note-id="7"]')).toBeInTheDocument();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollDescriptor);
      } else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      if (boundsDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', boundsDescriptor);
      } else Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
    }
  });

  it('focuses the Notes heading when the returned Note is no longer in the collection', async () => {
    vi.spyOn(noteApi, 'list').mockResolvedValue(page([], 0, false));
    renderWorkspace('/notes/404');

    const heading = await screen.findByRole('heading', { name: 'Notes', level: 1 });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(heading).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring');
  });
});
