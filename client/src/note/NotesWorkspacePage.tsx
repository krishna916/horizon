import { Link } from '@tanstack/react-router';
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import type { AuthSessionPhase } from '@/user/session/AuthSessionProvider';
import { useNoteList } from './queries';
import { useNotesBrowse } from './NotesBrowseContext';
import { NoteCard } from './NoteCard';
import { NoteListRow } from './NoteListRow';
import type { NoteCollection, NoteSort, NoteSummary, NoteViewMode } from './types';
import { useNoteDraftRecovery } from './NoteDraftRecoveryProvider';
import { parseNoteId } from './noteNavigation';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { isValidFocusTarget } from '@/lib/focus';
import { resolveNotesFocusTarget } from './notesFocusTarget';
import type { PageArrival } from '@/lib/PageFocusContext';
import { useNoteFocus } from './NoteFocusContext';
import type { NoteNoticeFocusIntent } from './NoteFocusContext';

const skeletonIds = Array.from({ length: 8 }, (_, index) => `note-skeleton-${index + 1}`);
type NotesListQuery = ReturnType<typeof useNoteList>;

function incrementRetryRevision(revision: number): number {
  return revision + 1;
}

function getMain(element: HTMLElement | null): HTMLElement | null {
  return element?.closest('main') ?? null;
}

function findNoteLink(noteId: number): HTMLElement | null {
  for (const candidate of document.querySelectorAll<HTMLElement>('[data-note-id] a[href]')) {
    if (
      candidate.closest<HTMLElement>('[data-note-id]')?.dataset.noteId === String(noteId) &&
      isValidFocusTarget(candidate)
    )
      return candidate;
  }
  return null;
}

function stillOwnsFocus(origin: Element | null): boolean {
  return (
    document.activeElement === origin ||
    (document.activeElement === document.body && origin?.isConnected === false)
  );
}

function findNoticeAction(noteId: number, action: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-note-notice-note-id="${noteId}"] [data-note-notice-action="${action}"]`
  );
}

function recoveryHrefForId(recoveryId: string | null): '/notes/new' | '/notes/$id' | null {
  if (recoveryId === 'new') return '/notes/new';
  if (recoveryId && parseNoteId(recoveryId)) return '/notes/$id';
  return null;
}

function LoadingSkeleton({ view }: { readonly view: NoteViewMode }) {
  if (view === 'list') {
    return (
      <output className="block" aria-busy="true">
        <span className="sr-only">Loading notes…</span>
        <div aria-hidden="true" className="space-y-3">
          {skeletonIds.map((id) => (
            <div
              key={id}
              className="h-16 animate-pulse rounded-md bg-muted/50 motion-reduce:animate-none"
            />
          ))}
        </div>
      </output>
    );
  }

  return (
    <output className="block" aria-busy="true">
      <span className="sr-only">Loading notes…</span>
      <div
        aria-hidden="true"
        className="grid auto-rows-min grid-cols-1 items-start gap-5 min-[601px]:grid-cols-2 min-[1221px]:grid-cols-3 min-[1600px]:grid-cols-4"
      >
        {skeletonIds.map((id) => (
          <div
            key={id}
            className="h-52 animate-pulse rounded-xl border border-border bg-muted/50 motion-reduce:animate-none"
          />
        ))}
      </div>
    </output>
  );
}

function SessionStatus({
  phase,
  verifySession,
}: {
  readonly phase: AuthSessionPhase;
  readonly verifySession: () => Promise<void>;
}) {
  if (phase === 'retryable-error') {
    return (
      <section className="p-6 sm:p-8" aria-labelledby="notes-heading">
        <h1 id="notes-heading" className="text-3xl font-medium text-foreground">
          Notes
        </h1>
        <div role="alert" className="mt-8 flex flex-wrap items-center gap-3 text-sm">
          <p className="text-muted-foreground">
            We couldn’t verify your session. Please try again.
          </p>
          <button
            type="button"
            onClick={() => void verifySession()}
            className="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="p-6 sm:p-8" aria-labelledby="notes-heading">
      <h1 id="notes-heading" className="text-3xl font-medium text-foreground">
        Notes
      </h1>
      <output className="mt-8 block text-sm text-muted-foreground">Verifying your session…</output>
    </section>
  );
}

function SessionStatusSpacer({
  phase,
  verifySession,
}: {
  readonly phase: AuthSessionPhase;
  readonly verifySession: () => Promise<void>;
}) {
  const [minimumHeight, setMinimumHeight] = useState(0);

  useLayoutEffect(() => {
    const main = document.querySelector('main');
    if (!main) return;
    const preserveScrollRange = () => {
      const requiredHeight = main.scrollTop + main.clientHeight;
      setMinimumHeight((current) => Math.max(current, requiredHeight));
    };
    preserveScrollRange();
    main.addEventListener('scroll', preserveScrollRange, { passive: true });
    window.addEventListener('resize', preserveScrollRange);
    return () => {
      main.removeEventListener('scroll', preserveScrollRange);
      window.removeEventListener('resize', preserveScrollRange);
    };
  }, []);

  if (phase === 'verified') return null;
  return (
    <div style={{ minHeight: `${minimumHeight}px` }}>
      <SessionStatus phase={phase} verifySession={verifySession} />
    </div>
  );
}

function CollectionControls({
  collection,
  counts,
  setCollection,
}: {
  readonly collection: NoteCollection;
  readonly counts: { active: number; archived: number } | undefined;
  readonly setCollection: (collection: NoteCollection) => void;
}) {
  return (
    <fieldset data-note-collection-controls className="inline-flex flex-wrap gap-2">
      <legend className="sr-only">Note collection</legend>
      <button
        type="button"
        data-session-focus-key="notes-collection-active"
        aria-pressed={collection === 'active'}
        onClick={() => setCollection('active')}
        className="inline-flex min-h-9 scroll-m-2 items-center gap-2 rounded-md px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
      >
        Active <span className="text-xs text-muted-foreground">{counts?.active ?? 0}</span>
      </button>
      <button
        type="button"
        data-session-focus-key="notes-collection-archived"
        aria-pressed={collection === 'archived'}
        onClick={() => setCollection('archived')}
        className="inline-flex min-h-9 scroll-m-2 items-center gap-2 rounded-md px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
      >
        Archived <span className="text-xs text-muted-foreground">{counts?.archived ?? 0}</span>
      </button>
    </fieldset>
  );
}

function SortControl({
  sort,
  setSort,
}: {
  readonly sort: NoteSort;
  readonly setSort: (sort: NoteSort) => void;
}) {
  return (
    <div className="inline-flex items-center gap-2 text-sm">
      <label htmlFor="notes-sort" className="text-muted-foreground">
        Sort
      </label>
      <select
        id="notes-sort"
        data-session-focus-key="notes-sort"
        aria-label="Sort notes"
        value={sort}
        onChange={(event) => setSort(event.currentTarget.value as NoteSort)}
        className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="updated_desc">Recently updated</option>
        <option value="updated_asc">Least recently updated</option>
        <option value="title_asc">Title A–Z</option>
      </select>
    </div>
  );
}

function ViewControls({
  view,
  setView,
}: {
  readonly view: NoteViewMode;
  readonly setView: (view: NoteViewMode) => void;
}) {
  return (
    <fieldset className="relative inline-flex w-fit rounded-md border border-border p-1">
      <legend className="sr-only">Note view</legend>
      <button
        type="button"
        data-session-focus-key="notes-view-cards"
        aria-pressed={view === 'cards'}
        onClick={() => setView('cards')}
        className="min-h-8 rounded px-3 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
      >
        Cards
      </button>
      <button
        type="button"
        data-session-focus-key="notes-view-list"
        aria-pressed={view === 'list'}
        onClick={() => setView('list')}
        className="min-h-8 rounded px-3 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted"
      >
        List
      </button>
    </fieldset>
  );
}

function EmptyCollection({ collection }: { readonly collection: NoteCollection }) {
  const title = collection === 'active' ? 'No active notes yet' : 'No archived notes';
  const description =
    collection === 'active' ? 'Your notes will appear here.' : 'Archived notes will appear here.';
  return (
    <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center">
      <h2 className="text-lg font-medium text-foreground">{title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

function InitialLoadError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 py-8 text-sm">
      <p className="text-muted-foreground">We couldn’t load your notes. Please try again.</p>
      <button
        type="button"
        data-note-list-retry
        onClick={onRetry}
        className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Retry
      </button>
    </div>
  );
}

function NoteItems({
  notes,
  view,
}: {
  readonly notes: NoteSummary[];
  readonly view: NoteViewMode;
}) {
  if (view === 'list') {
    return (
      <ul aria-label="Notes list" className="divide-y divide-border">
        {notes.map((note) => (
          <NoteListRow key={note.id} note={note} />
        ))}
      </ul>
    );
  }

  return (
    <ul
      aria-label="Notes cards"
      className="grid auto-rows-min grid-cols-1 items-start gap-5 min-[601px]:grid-cols-2 min-[1221px]:grid-cols-3 min-[1600px]:grid-cols-4"
    >
      {notes.map((note) => (
        <li key={note.id} data-note-row className="min-w-0 self-start">
          <NoteCard note={note} />
        </li>
      ))}
    </ul>
  );
}

function getLoadMoreLabel(isFetchNextPageError: boolean, isFetchingNextPage: boolean): string {
  if (isFetchNextPageError) return 'Retry loading more notes';
  if (isFetchingNextPage) return 'Loading more…';
  return 'Load more notes';
}

function NoteResults({
  query,
  notes,
  collection,
  view,
  onLoadMore,
  onRetryInitialLoad,
}: {
  readonly query: NotesListQuery;
  readonly notes: NoteSummary[];
  readonly collection: NoteCollection;
  readonly view: NoteViewMode;
  readonly onLoadMore: (source: HTMLButtonElement) => void;
  readonly onRetryInitialLoad: () => void;
}) {
  if (query.isPending) return <LoadingSkeleton view={view} />;
  if (query.isError && !query.data) return <InitialLoadError onRetry={onRetryInitialLoad} />;
  if (notes.length === 0) return <EmptyCollection collection={collection} />;

  return (
    <>
      <NoteItems notes={notes} view={view} />
      {(query.hasNextPage || query.isFetchingNextPage || query.isFetchNextPageError) && (
        <div
          role={query.isFetchNextPageError ? 'alert' : undefined}
          className={
            query.isFetchNextPageError
              ? 'mt-6 flex flex-wrap items-center gap-3 text-sm'
              : 'mt-8 flex justify-center'
          }
        >
          {query.isFetchNextPageError && (
            <p className="text-muted-foreground">We couldn’t load more notes. Please try again.</p>
          )}
          <button
            type="button"
            data-session-focus-key="notes-load-more"
            aria-disabled={query.isFetchingNextPage}
            onClick={(event) => onLoadMore(event.currentTarget)}
            className="min-h-10 rounded-md border border-border px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-wait aria-disabled:opacity-60"
          >
            {getLoadMoreLabel(query.isFetchNextPageError, query.isFetchingNextPage)}
          </button>
        </div>
      )}
    </>
  );
}

export function NotesWorkspacePage() {
  const { phase, verifiedUserId, verifySession } = useAuthSession();
  const recoveryContext = useNoteDraftRecovery();
  const noteFocus = useNoteFocus();
  const { state, setCollection, setSort, setView, getScrollTop, rememberScroll } = useNotesBrowse();
  const userId = phase === 'verified' ? (verifiedUserId ?? undefined) : undefined;
  const query = useNoteList(userId, state.collection, state.sort);
  const rootRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const restoredRef = useRef(false);
  const browseKeyRef = useRef<string | null>(null);
  const loadMorePendingRef = useRef(false);
  const initialRetryPendingRef = useRef(false);
  const initialRetryFailedRef = useRef(false);
  const listFetchingRef = useRef(query.isFetching);
  const [, incrementInitialRetryRevision] = useReducer(incrementRetryRevision, 0);
  const notes = useMemo(
    () => query.data?.pages.flatMap((page) => page.data.items) ?? [],
    [query.data]
  );
  const counts = query.data?.pages[0]?.data.counts;
  const recovery = userId === undefined ? null : recoveryContext.peekForVerifiedOwner(userId);
  const recoveryId = recovery?.editorRoute.startsWith('/notes/')
    ? recovery.editorRoute.slice('/notes/'.length)
    : null;
  const recoveryHref = recoveryHrefForId(recoveryId);

  useLayoutEffect(() => {
    listFetchingRef.current = query.isFetching;
  }, [query.isFetching]);
  const { request } = useFocusHandoff();

  const focusAfterRemoval = useCallback(
    (candidateNoteIds: readonly number[], origin: Element | null) => {
      const activeElement = document.activeElement;
      if (
        activeElement !== origin &&
        !(activeElement === document.body && origin?.isConnected === false)
      )
        return;

      request(() => {
        for (const noteId of candidateNoteIds) {
          const target = findNoteLink(noteId);
          if (target) return target;
        }

        const collectionButton = document.querySelector<HTMLElement>(
          '[data-note-collection-controls] button'
        );
        return collectionButton && isValidFocusTarget(collectionButton) ? collectionButton : null;
      });
    },
    [request]
  );

  const focusAfterNoticeAction = useCallback(
    (intent: NoteNoticeFocusIntent, origin: Element | null) => {
      if (!stillOwnsFocus(origin)) return;
      request(() => {
        if (initialRetryPendingRef.current) return null;
        if (intent.kind === 'delete-retry') {
          return findNoticeAction(intent.noteId, 'undo') ?? resolveNotesFocusTarget();
        }
        if (intent.kind === 'restored-note') {
          const restoredNote = findNoteLink(intent.noteId);
          if (restoredNote) return restoredNote;
          if (intent.waitForNote && listFetchingRef.current) return null;
        }
        return resolveNotesFocusTarget();
      });
    },
    [request]
  );

  useLayoutEffect(
    () => noteFocus?.registerWorkspaceFocus(focusAfterRemoval),
    [focusAfterRemoval, noteFocus]
  );

  useLayoutEffect(
    () => noteFocus?.registerNoticeFocus(focusAfterNoticeAction),
    [focusAfterNoticeAction, noteFocus]
  );

  const loadMore = useCallback(
    async (source: HTMLButtonElement) => {
      if (loadMorePendingRef.current || query.isFetchingNextPage) return;
      loadMorePendingRef.current = true;
      const previouslyLoadedIds = new Set(notes.map((note) => note.id));
      try {
        const result = await query.fetchNextPage();
        if (!result.data || result.isFetchNextPageError || !stillOwnsFocus(source)) return;
        const lastPage = result.data.pages.at(-1);
        if (!lastPage) return;
        const firstNewNote = result.data.pages
          .flatMap((loadedPage) => loadedPage.data.items)
          .find((note) => !previouslyLoadedIds.has(note.id));
        request(() => (firstNewNote && findNoteLink(firstNewNote.id)) ?? resolveNotesFocusTarget());
      } finally {
        loadMorePendingRef.current = false;
      }
    },
    [notes, query, request]
  );

  const retryInitialLoad = useCallback(() => {
    if (initialRetryPendingRef.current) return;
    initialRetryPendingRef.current = true;
    incrementInitialRetryRevision();
    request(() => {
      if (initialRetryPendingRef.current) return null;
      if (initialRetryFailedRef.current)
        return document.querySelector<HTMLElement>('[data-note-list-retry]');
      return resolveNotesFocusTarget();
    });
    void query
      .refetch()
      .then((result) => {
        initialRetryFailedRef.current = result.isError && !result.data;
      })
      .finally(() => {
        initialRetryPendingRef.current = false;
        incrementInitialRetryRevision();
      });
  }, [query, request]);

  useLayoutEffect(() => {
    const main = getMain(rootRef.current);
    if (main !== null) mainRef.current = main;
    return () => {
      if (mainRef.current) rememberScroll(mainRef.current.scrollTop);
    };
  }, [rememberScroll]);

  useLayoutEffect(() => {
    if (!(query.isSuccess || query.isError) || restoredRef.current) return;
    const main = getMain(rootRef.current);
    if (!main) return;
    mainRef.current = main;
    if (main.scrollTop !== getScrollTop()) main.scrollTop = getScrollTop();
    restoredRef.current = true;
  }, [getScrollTop, query.isError, query.isSuccess]);

  useLayoutEffect(() => {
    const browseKey = `${state.collection}:${state.sort}`;
    if (browseKeyRef.current === null) {
      browseKeyRef.current = browseKey;
      return;
    }
    if (browseKeyRef.current !== browseKey) {
      browseKeyRef.current = browseKey;
      if (mainRef.current) mainRef.current.scrollTop = 0;
    }
  }, [state.collection, state.sort]);

  useLayoutEffect(() => {
    const main = mainRef.current;

    if (phase !== 'verified') {
      if (main !== null) rememberScroll(main.scrollTop);
      return;
    }

    if (main !== null) main.scrollTop = getScrollTop();
  }, [getScrollTop, phase, rememberScroll]);

  const resolvePageFocusTarget = useCallback((arrival: PageArrival): HTMLElement | null => {
    const noteId =
      arrival.preferredNoteId ?? /^\/notes\/([1-9]\d*)\/?$/.exec(arrival.from)?.[1] ?? null;
    return resolveNotesFocusTarget(noteId);
  }, []);
  usePageFocusTarget(
    '/notes',
    resolvePageFocusTarget,
    phase === 'verified' &&
      userId !== undefined &&
      (query.isSuccess || query.isError) &&
      !query.isFetching
  );

  return (
    <>
      {phase === 'verified' && userId !== undefined && (
        <section ref={rootRef} className="mx-auto w-full max-w-[1600px] p-6 sm:p-8 lg:p-10">
          <header className="mb-8 flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1
                id="notes-heading"
                tabIndex={-1}
                className="scroll-m-2 text-4xl font-medium leading-tight tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Notes
              </h1>
              <p className="mt-2 text-base text-muted-foreground">Keep what matters close.</p>
            </div>
            <Link
              to="/notes/new"
              data-session-focus-key="notes-new"
              state={{ horizonNoteNavigation: { kind: 'from-workspace' } }}
              className="inline-flex min-h-10 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              New note
            </Link>
          </header>

          {recovery && recoveryHref && (
            <aside
              className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-4"
              aria-label="Unsaved note draft"
            >
              <div>
                <p className="text-sm font-medium">You have an unsaved note draft.</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Resume where you left off or discard this draft.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  to={recoveryHref}
                  params={recoveryHref === '/notes/$id' ? { id: recoveryId! } : undefined}
                  state={{
                    horizonNoteNavigation: {
                      kind: 'from-workspace',
                      noteId: recovery.persistedVersion?.id,
                    },
                  }}
                  className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
                >
                  Resume unsaved note
                </Link>
                <button
                  type="button"
                  onClick={recoveryContext.discard}
                  className="rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  Discard draft
                </button>
              </div>
            </aside>
          )}

          <div className="mb-6 flex flex-col gap-4 border-b border-border pb-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <CollectionControls
                collection={state.collection}
                counts={counts}
                setCollection={setCollection}
              />
              <SortControl sort={state.sort} setSort={setSort} />
            </div>
            <ViewControls view={state.view} setView={setView} />
          </div>

          <NoteResults
            query={query}
            notes={notes}
            collection={state.collection}
            view={state.view}
            onLoadMore={(source) => void loadMore(source)}
            onRetryInitialLoad={retryInitialLoad}
          />
        </section>
      )}
      <SessionStatusSpacer phase={phase} verifySession={verifySession} />
    </>
  );
}
