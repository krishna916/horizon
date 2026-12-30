import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useContext, useEffect, useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { PageFocusProvider } from './PageFocusProvider';
import { usePageFocus, usePageFocusTarget } from './usePageFocusTarget';
import { PageFocusContext } from './PageFocusContext';
import { readHistoryLocationKey } from './pageFocusNavigation';
import type { PendingPageArrival } from './PageFocusContext';

function TargetPage({ name, pathname }: { readonly name: string; readonly pathname: string }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget(pathname, () => headingRef.current);

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} data-testid={`heading-${name}`}>
        {name}
      </h1>
      {name === 'Target' && <button data-testid="override-target">Override target</button>}
    </>
  );
}

function DelayedTargetPage() {
  const [ready, setReady] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/waiting', () => headingRef.current, ready);

  useEffect(() => {
    const markReady = () => setReady(true);
    window.addEventListener('page-focus-test-ready', markReady);
    return () => window.removeEventListener('page-focus-test-ready', markReady);
  }, []);

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} data-testid="heading-Delayed">
        Delayed
      </h1>
      <button data-testid="delayed-control">Delayed control</button>
    </>
  );
}

function ModalTargetPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/modal', () => headingRef.current);

  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} data-testid="heading-Outside modal">
        Outside modal
      </h1>
      <div role="dialog" data-state="open" aria-label="Test modal">
        <button>Inside modal</button>
      </div>
    </>
  );
}

function NotePromotionPage({ pathname }: { readonly pathname: string }) {
  const context = useContext(PageFocusContext);
  usePageFocusTarget(pathname, () => null);
  return <output data-testid="navigation-revision">{context?.getNavigationRevision()}</output>;
}

function NotesArrivalPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/notes', () => headingRef.current);
  return (
    <h1 ref={headingRef} tabIndex={-1} data-testid="notes-arrival-heading">
      Notes
    </h1>
  );
}

function RapidNavigationHarness() {
  const [pendingArrival, setPendingArrival] = useState<PendingPageArrival | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [notesReady, setNotesReady] = useState(false);

  useEffect(() => {
    const openNote = () => {
      setPendingArrival({ id: 1, from: '/notes', to: '/notes/7715', resolveOverride: null });
      setEditorReady(false);
    };
    const returnToNotes = () => {
      setPendingArrival({
        id: 2,
        from: '/notes/7715',
        to: '/notes',
        resolveOverride: null,
      });
      setEditorReady(true);
    };
    const notesReady = () => setNotesReady(true);
    window.addEventListener('page-focus-open-note', openNote);
    window.addEventListener('page-focus-return-to-notes', returnToNotes);
    window.addEventListener('page-focus-notes-ready', notesReady);
    return () => {
      window.removeEventListener('page-focus-open-note', openNote);
      window.removeEventListener('page-focus-return-to-notes', returnToNotes);
      window.removeEventListener('page-focus-notes-ready', notesReady);
    };
  }, []);

  const contextValue = {
    pathname: '/notes',
    pendingArrival,
    getNavigationRevision: () => 0,
    override: () => () => {},
    consumeArrival: (arrivalId: number) => {
      setPendingArrival((current) => (current?.id === arrivalId ? null : current));
    },
  };

  return (
    <PageFocusContext.Provider value={contextValue}>
      <OutgoingNoteTarget ready={editorReady} />
      <NotesListTarget ready={notesReady} />
    </PageFocusContext.Provider>
  );
}

function OutgoingNoteTarget({ ready }: { readonly ready: boolean }) {
  const targetRef = useRef<HTMLButtonElement>(null);
  usePageFocusTarget('/notes/7715', () => targetRef.current, ready);
  return (
    <button ref={targetRef} data-testid="outgoing-note-target" type="button" hidden={!ready}>
      Back to Notes
    </button>
  );
}

function NotesListTarget({ ready }: { readonly ready: boolean }) {
  const targetRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/notes', () => targetRef.current, ready);
  return (
    <h1 ref={targetRef} tabIndex={-1} hidden={!ready}>
      Notes list
    </h1>
  );
}

function TaskIdTarget({ id, ready }: { readonly id: number; readonly ready: boolean }) {
  const targetRef = useRef<HTMLButtonElement>(null);
  usePageFocusTarget(`/tasks/${id}`, () => targetRef.current, ready);
  return (
    <button ref={targetRef} data-testid={`task-target-${id}`} type="button" hidden={!ready}>
      Task {id}
    </button>
  );
}

function TaskIdTransitionHarness() {
  const [pendingArrival, setPendingArrival] = useState<PendingPageArrival | null>({
    id: 3,
    from: '/tasks/41',
    to: '/tasks/42',
    resolveOverride: null,
  });
  const [destinationReady, setDestinationReady] = useState(false);

  useEffect(() => {
    const makeDestinationReady = () => setDestinationReady(true);
    window.addEventListener('page-focus-task-destination-ready', makeDestinationReady);
    return () => {
      window.removeEventListener('page-focus-task-destination-ready', makeDestinationReady);
    };
  }, []);

  const contextValue = {
    pathname: '/tasks/42',
    pendingArrival,
    getNavigationRevision: () => 0,
    override: () => () => {},
    consumeArrival: (arrivalId: number) => {
      setPendingArrival((current) => (current?.id === arrivalId ? null : current));
    },
  };

  return (
    <PageFocusContext.Provider value={contextValue}>
      <TaskIdTarget id={41} ready />
      <TaskIdTarget id={42} ready={destinationReady} />
    </PageFocusContext.Provider>
  );
}

function OverrideSourcePage() {
  const { override } = usePageFocus();
  const navigate = useNavigate();
  const cancelOverrideRef = useRef<(() => void) | null>(null);

  return (
    <>
      <button
        data-testid="arm-override-only"
        onClick={() => {
          cancelOverrideRef.current = override(() =>
            document.querySelector<HTMLElement>('[data-testid="override-target"]')
          );
        }}
      >
        Arm override
      </button>
      <button
        data-testid="request-override"
        onClick={() => {
          cancelOverrideRef.current = override(() =>
            document.querySelector<HTMLElement>('[data-testid="override-target"]')
          );
          void navigate({ href: '/target' });
        }}
      >
        Request override
      </button>
      <button
        data-testid="request-search-override"
        onClick={() => {
          cancelOverrideRef.current = override(() =>
            document.querySelector<HTMLElement>('[data-testid="override-target"]')
          );
          void navigate({ href: '/override-source?view=changed' });
        }}
      >
        Request search-only override
      </button>
      <button data-testid="cancel-override" onClick={() => cancelOverrideRef.current?.()}>
        Cancel navigation
      </button>
    </>
  );
}

function PendingArrivalProbe() {
  const arrival = useContext(PageFocusContext)?.pendingArrival ?? null;
  return (
    <output
      data-testid="pending-arrival-probe"
      data-from={arrival?.from ?? ''}
      data-to={arrival?.to ?? ''}
      data-has-override={String(Boolean(arrival?.resolveOverride))}
    />
  );
}

function RegisteredTargetProbe() {
  const context = useContext(PageFocusContext);
  const target = context?.resolveCurrentTarget?.('/source') ?? null;
  return (
    <output data-testid="registered-target-probe">
      {target?.getAttribute('data-testid') ?? 'null'}
    </output>
  );
}

function RootHarness() {
  return (
    <PageFocusProvider>
      <PendingArrivalProbe />
      <RegisteredTargetProbe />
      <button data-testid="persistent-control">Persistent control</button>
      <Outlet />
    </PageFocusProvider>
  );
}

function RemountingRootHarness() {
  const [providerKey, setProviderKey] = useState(0);

  return (
    <>
      <button data-testid="remount-provider" onClick={() => setProviderKey((key) => key + 1)}>
        Remount provider
      </button>
      <PageFocusProvider key={providerKey}>
        <Outlet />
      </PageFocusProvider>
    </>
  );
}

function createTestRouter(
  initialEntry = '/source',
  slowBeforeLoad?: () => Promise<void>,
  rootComponent: typeof RootHarness | typeof RemountingRootHarness = RootHarness
) {
  const rootRoute = createRootRoute({ component: rootComponent });
  const sourceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/source',
    component: () => <TargetPage name="Source" pathname="/source" />,
  });
  const overrideSourceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/override-source',
    component: OverrideSourcePage,
  });
  const targetRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/target',
    component: () => <TargetPage name="Target" pathname="/target" />,
  });
  const waitingRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/waiting',
    component: DelayedTargetPage,
  });
  const slowRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/slow',
    beforeLoad: slowBeforeLoad,
    component: () => <TargetPage name="Slow" pathname="/slow" />,
  });
  const modalRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/modal',
    component: ModalTargetPage,
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: () => <TargetPage name="Login" pathname="/login" />,
  });
  const guardedRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/guarded',
    beforeLoad: () => {
      throw redirect({ href: '/login' });
    },
    component: () => <TargetPage name="Guarded" pathname="/guarded" />,
  });
  const newNoteRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes/new',
    component: () => <NotePromotionPage pathname="/notes/new" />,
  });
  const notesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes',
    component: NotesArrivalPage,
  });
  const savedNoteRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes/$noteId',
    component: () => <NotePromotionPage pathname="/notes/123" />,
  });
  const routeTree = rootRoute.addChildren([
    sourceRoute,
    overrideSourceRoute,
    targetRoute,
    waitingRoute,
    slowRoute,
    modalRoute,
    loginRoute,
    guardedRoute,
    notesRoute,
    newNoteRoute,
    savedNoteRoute,
  ]);

  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

function renderRouter(router: ReturnType<typeof createTestRouter>, strict = false) {
  return render(
    strict ? (
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>
    ) : (
      <RouterProvider router={router} />
    )
  );
}

describe('PageFocusProvider', () => {
  it('keeps an unclaimed same-path arrival and its override', async () => {
    const router = createTestRouter('/override-source');
    renderRouter(router);
    fireEvent.click(await screen.findByTestId('arm-override-only'));
    const sourceLocation = router.state.resolvedLocation;
    if (!sourceLocation) throw new Error('The override source route must be resolved');
    const targetLocation = router.buildLocation({ to: '/target' as never });

    act(() => {
      router.emit({
        type: 'onBeforeLoad',
        fromLocation: sourceLocation,
        toLocation: targetLocation,
        pathChanged: true,
        hrefChanged: true,
        hashChanged: false,
      });
      router.emit({
        type: 'onBeforeLoad',
        fromLocation: targetLocation,
        toLocation: targetLocation,
        pathChanged: false,
        hrefChanged: false,
        hashChanged: false,
      });
    });

    const arrival = screen.getByTestId('pending-arrival-probe');
    expect(arrival).toHaveAttribute('data-from', '/override-source');
    expect(arrival).toHaveAttribute('data-to', '/target');
    expect(arrival).toHaveAttribute('data-has-override', 'true');
  });

  it('does not create an arrival for a same-path navigation without a pending arrival', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');
    const sourceLocation = router.state.resolvedLocation;
    if (!sourceLocation) throw new Error('The source route must be resolved');

    act(() => {
      router.emit({
        type: 'onBeforeLoad',
        fromLocation: sourceLocation,
        toLocation: sourceLocation,
        pathChanged: false,
        hrefChanged: false,
        hashChanged: false,
      });
    });

    expect(screen.getByTestId('pending-arrival-probe')).toHaveAttribute('data-to', '');
  });

  it.each([false, true])(
    'tracks the destination across a quick return when StrictMode is %s',
    async (strict) => {
      const router = createTestRouter('/notes');
      renderRouter(router, strict);
      const notesHeading = await screen.findByTestId('notes-arrival-heading');
      notesHeading.blur();
      expect(document.body).toHaveFocus();

      const notesLocation = router.state.resolvedLocation;
      if (!notesLocation) throw new Error('The Notes route must be resolved');
      const noteLocation = router.buildLocation({
        to: '/notes/$id',
        params: { id: '8578' },
      });
      expect(noteLocation.pathname).toBe('/notes/8578');

      act(() => {
        router.emit({
          type: 'onBeforeLoad',
          fromLocation: notesLocation,
          toLocation: noteLocation,
          pathChanged: true,
          hrefChanged: true,
          hashChanged: false,
        });
      });

      expect(notesHeading).not.toHaveFocus();

      act(() => {
        router.emit({
          type: 'onBeforeLoad',
          fromLocation: notesLocation,
          toLocation: notesLocation,
          pathChanged: false,
          hrefChanged: false,
          hashChanged: false,
        });
      });

      expect(notesHeading).toHaveFocus();
    }
  );

  it('lets only the destination claim after two quick navigations with the outgoing page mounted', async () => {
    render(<RapidNavigationHarness />);

    await act(async () => window.dispatchEvent(new Event('page-focus-open-note')));
    await act(async () => window.dispatchEvent(new Event('page-focus-return-to-notes')));

    const outgoingTarget = screen.getByTestId('outgoing-note-target');
    expect(outgoingTarget).toBeInTheDocument();
    expect(outgoingTarget).not.toHaveFocus();

    await act(async () => window.dispatchEvent(new Event('page-focus-notes-ready')));

    expect(screen.getByRole('heading', { name: 'Notes list' })).toHaveFocus();
  });

  it('does not let a Task page claim an arrival for a different Task id', async () => {
    render(<TaskIdTransitionHarness />);

    expect(screen.getByTestId('task-target-41')).not.toHaveFocus();
    expect(document.body).toHaveFocus();

    await act(async () => {
      window.dispatchEvent(new Event('page-focus-task-destination-ready'));
    });

    expect(screen.getByTestId('task-target-42')).toHaveFocus();
  });

  it('ignores the first load and search-only changes', async () => {
    const router = createTestRouter('/target');
    renderRouter(router, true);
    const heading = await screen.findByTestId('heading-Target');
    expect(heading).not.toHaveFocus();

    const persistentControl = screen.getByTestId('persistent-control');
    persistentControl.focus();
    await act(async () => {
      router.history.push('/target?view=changed');
    });

    expect(persistentControl).toHaveFocus();
  });

  it('does not record a marked new Note save promotion as another page arrival', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/notes/new' });
    });
    const revisionBeforePromotion = screen.getByTestId('navigation-revision').textContent;
    const newNoteLocationKey = readHistoryLocationKey(router.state.location.state);
    if (newNoteLocationKey === null)
      throw new Error('The new Note history entry should have a key');

    await act(async () => {
      await router.navigate({
        href: '/notes/123',
        state: { horizonNotePromotion: { noteId: 123, fromLocationKey: newNoteLocationKey } },
      });
    });

    expect(screen.getByTestId('navigation-revision')).toHaveTextContent(
      revisionBeforePromotion ?? ''
    );
  });

  it('records an unmarked navigation from New note to an existing Note as a page arrival', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/notes/new' });
    });
    const revisionBeforeExistingNote = Number(
      screen.getByTestId('navigation-revision').textContent
    );

    await act(async () => {
      await router.navigate({ href: '/notes/123' });
    });

    expect(screen.getByTestId('navigation-revision')).toHaveTextContent(
      String(revisionBeforeExistingNote + 1)
    );
  });

  it('does not accept a stale promotion marker when navigating to an existing Note', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/notes/new' });
    });
    const revisionBeforeExistingNote = Number(
      screen.getByTestId('navigation-revision').textContent
    );

    await act(async () => {
      await router.navigate({
        href: '/notes/123',
        state: { horizonNotePromotion: { noteId: 123, fromLocationKey: 'old-new-note-entry' } },
      });
    });

    expect(screen.getByTestId('navigation-revision')).toHaveTextContent(
      String(revisionBeforeExistingNote + 1)
    );
  });

  it('focuses the resolved page after the provider is remounted under StrictMode', async () => {
    const router = createTestRouter('/source', undefined, RemountingRootHarness);
    renderRouter(router, true);
    const sourceHeading = await screen.findByTestId('heading-Source');
    expect(sourceHeading).not.toHaveFocus();

    fireEvent.click(screen.getByTestId('remount-provider'));

    expect(await screen.findByTestId('heading-Source')).toHaveFocus();
  });

  it('claims a changed path when a target is ready', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/target' });
    });

    expect(await screen.findByTestId('heading-Target')).toHaveFocus();
  });

  it('waits until ready and focuses only if focus is still lost', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/waiting' });
    });
    const target = await screen.findByTestId('heading-Delayed');
    expect(target).not.toHaveFocus();

    await act(async () => {
      window.dispatchEvent(new Event('page-focus-test-ready'));
    });
    expect(target).toHaveFocus();
  });

  it('returns null from a registered page target until its ready flag is true', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/waiting' });
    });

    const resolvedTarget = screen.getByTestId('registered-target-probe');
    expect(resolvedTarget).toHaveTextContent('null');

    await act(async () => {
      window.dispatchEvent(new Event('page-focus-test-ready'));
    });

    expect(resolvedTarget).toHaveTextContent('heading-Delayed');
  });

  it('does not steal connected focus when a delayed page becomes ready', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/waiting' });
    });
    const delayedControl = await screen.findByTestId('delayed-control');
    delayedControl.focus();

    await act(async () => {
      window.dispatchEvent(new Event('page-focus-test-ready'));
    });

    expect(delayedControl).toHaveFocus();
  });

  it('uses only the newest arrival when another page replaces a pending one', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/waiting' });
    });
    await act(async () => {
      await router.navigate({ href: '/target' });
    });

    expect(await screen.findByTestId('heading-Target')).toHaveFocus();
  });

  it('does not let the departing page claim an arrival while the next page is loading', async () => {
    let finishLoading = () => {};
    let markLoadingStarted = () => {};
    const loadStarted = new Promise<void>((resolve) => {
      markLoadingStarted = resolve;
    });
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    const router = createTestRouter('/source', async () => {
      markLoadingStarted();
      await loading;
    });
    renderRouter(router);
    const sourceHeading = await screen.findByTestId('heading-Source');

    let navigation!: Promise<unknown>;
    await act(async () => {
      navigation = router.navigate({ href: '/slow' });
      await loadStarted;
    });

    expect(sourceHeading).toBeInTheDocument();
    expect(sourceHeading).not.toHaveFocus();

    await act(async () => {
      finishLoading();
      await navigation;
    });

    expect(await screen.findByTestId('heading-Slow')).toHaveFocus();
  });

  it('does not focus a target behind an open modal', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/modal' });
    });

    expect(await screen.findByRole('dialog', { name: 'Test modal' })).toBeInTheDocument();
    expect(screen.getByTestId('heading-Outside modal')).not.toHaveFocus();
  });

  it('redirects a changed path to the final Login target', async () => {
    const router = createTestRouter('/source');
    renderRouter(router);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/guarded' });
    });

    expect(await screen.findByTestId('heading-Login')).toHaveFocus();
  });

  it('applies a one-shot override to the arriving page', async () => {
    const router = createTestRouter('/override-source');
    renderRouter(router);
    fireEvent.click(await screen.findByTestId('request-override'));
    await waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe('/target'));

    expect(await screen.findByTestId('override-target')).toHaveFocus();
  });

  it('does not apply an override from a blocked navigation to a later navigation', async () => {
    const router = createTestRouter('/override-source');
    renderRouter(router);
    let wasBlocked = false;
    const unblock = router.history.block({
      blockerFn: () => {
        wasBlocked = true;
        return true;
      },
    });

    fireEvent.click(await screen.findByTestId('request-override'));
    await waitFor(() => expect(wasBlocked).toBe(true));
    fireEvent.click(screen.getByTestId('cancel-override'));
    unblock();

    await act(async () => {
      await router.navigate({ href: '/target' });
    });

    expect(await screen.findByTestId('heading-Target')).toHaveFocus();
    expect(screen.getByTestId('override-target')).not.toHaveFocus();
  });

  it('drops an override when its navigation changes only the search', async () => {
    const router = createTestRouter('/override-source');
    renderRouter(router);
    fireEvent.click(await screen.findByTestId('request-search-override'));
    await waitFor(() => expect(router.state.location.href).toContain('view=changed'));

    await act(async () => {
      await router.navigate({ href: '/target' });
    });

    expect(await screen.findByTestId('heading-Target')).toHaveFocus();
    expect(screen.getByTestId('override-target')).not.toHaveFocus();
  });

  it('keeps the handoff under StrictMode', async () => {
    const router = createTestRouter('/source');
    renderRouter(router, true);
    await screen.findByTestId('heading-Source');

    await act(async () => {
      await router.navigate({ href: '/target' });
    });

    expect(await screen.findByTestId('heading-Target')).toHaveFocus();
  });
});
