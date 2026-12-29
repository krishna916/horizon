import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AuthenticatedSessionBoundary } from '@/app/layout/AuthenticatedSessionBoundary';
import { SessionOwnedTree } from '@/app/SessionOwnedTree';
import { PageFocusProvider } from '@/lib/PageFocusProvider';
import { readHistoryLocationKey } from '@/lib/pageFocusNavigation';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import { userApi } from '../api';
import { AuthSessionProvider } from './AuthSessionProvider';
import { SESSION_MARKER_KEY } from './sessionMarker';
import { TaskDraftNavigationGuard, useTaskDraftGuard } from '@/task/TaskDraftNavigationGuard';
import { Route as AuthenticatedRoute } from '@/routes/_authenticated';
import * as sessionRuntime from './sessionRuntime';

vi.mock('../api', () => ({ userApi: { getCurrentUser: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

let sessionVerificationMarker = 0;

function startSessionVerification() {
  sessionVerificationMarker += 1;
  const marker = `focus-check-${sessionVerificationMarker}`;
  localStorage.setItem(SESSION_MARKER_KEY, marker);
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker }));
}

function DirtyDraft() {
  const guard = useTaskDraftGuard();
  useEffect(() => {
    guard?.register({
      id: 'field:1:41:title',
      kind: 'field',
      dirty: true,
      pending: false,
      discard() {},
    });
  }, [guard]);
  return (
    <>
      <button>Unsaved task title</button>
    </>
  );
}

function RouteLocation() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return <output data-testid="route-location">{pathname}</output>;
}

function DelayedFocusPage() {
  const [ready, setReady] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/notes', () => headingRef.current, ready);

  useEffect(() => {
    const registerTarget = () => setReady(true);
    window.addEventListener('page-focus-delayed-ready', registerTarget);
    return () => window.removeEventListener('page-focus-delayed-ready', registerTarget);
  }, []);

  return (
    <>
      <button type="button" aria-label="Independent focus target">
        Keep focus here
      </button>
      <AuthenticatedSessionBoundary>
        {ready ? (
          <h1 ref={headingRef} tabIndex={-1}>
            Notes heading
          </h1>
        ) : (
          <p>Loading Notes</p>
        )}
      </AuthenticatedSessionBoundary>
    </>
  );
}

function NotePromotionFocusPage() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const titleRef = useRef<HTMLInputElement>(null);
  usePageFocusTarget(pathname, () => titleRef.current);

  return (
    <AuthenticatedSessionBoundary>
      <label>
        Note title
        <input ref={titleRef} aria-label="Note title" defaultValue="Typed note" />
      </label>
    </AuthenticatedSessionBoundary>
  );
}

function NavigationFocusShell() {
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const openNavigationRef = useRef<HTMLButtonElement>(null);

  const navigateToNotes = () => {
    if (drawerOpen) {
      openNavigationRef.current?.focus();
      setDrawerOpen(false);
    }
    void navigate({ href: '/notes' });
  };

  return (
    <AuthenticatedSessionBoundary>
      <button
        ref={openNavigationRef}
        type="button"
        aria-label="Open navigation"
        onClick={() => setDrawerOpen(true)}
      >
        Menu
      </button>
      <button type="button" onClick={navigateToNotes}>
        Notes sidebar link
      </button>
      {drawerOpen && (
        <div data-navigation-drawer>
          <button type="button" onClick={navigateToNotes}>
            Notes
          </button>
        </div>
      )}
      <RouteLocation />
      <Outlet />
    </AuthenticatedSessionBoundary>
  );
}

function DelayedRouteFocusPage() {
  const [ready, setReady] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/notes', () => headingRef.current, ready);

  useEffect(() => {
    const registerTarget = () => setReady(true);
    window.addEventListener('page-focus-route-ready', registerTarget);
    return () => window.removeEventListener('page-focus-route-ready', registerTarget);
  }, []);

  return ready ? (
    <h1 ref={headingRef} tabIndex={-1}>
      Notes heading
    </h1>
  ) : (
    <p>Loading Notes</p>
  );
}

function DelayedTaskOverlayFocusPage() {
  const [titleReady, setTitleReady] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  usePageFocusTarget('/tasks', () => titleRef.current, titleReady);

  useEffect(() => {
    const registerTitle = () => setTitleReady(true);
    window.addEventListener('task-overlay-title-ready', registerTitle);
    return () => window.removeEventListener('task-overlay-title-ready', registerTitle);
  }, []);

  return (
    <AuthenticatedSessionBoundary>
      <button type="button">Open Task row</button>
      <div role="dialog" aria-modal="true" aria-label="Task details">
        <button type="button">Close task details</button>
        {titleReady ? (
          <button ref={titleRef} type="button" data-task-field-read="title">
            Task title
          </button>
        ) : (
          <p>Loading Task details</p>
        )}
      </div>
    </AuthenticatedSessionBoundary>
  );
}

function createFocusTestRouter(
  routePath: string,
  component: () => ReactElement,
  initialPath = routePath
) {
  const rootRoute = createRootRoute({
    component: () => (
      <PageFocusProvider>
        <Outlet />
      </PageFocusProvider>
    ),
  });
  const pageRoute = createRoute({ getParentRoute: () => rootRoute, path: routePath, component });
  const router = createRouter({
    routeTree: rootRoute.addChildren([pageRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <SessionOwnedTree>
          <RouterProvider router={router} />
        </SessionOwnedTree>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return router;
}

function createGuardFocusTestRouter() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <PageFocusProvider>
        <NavigationFocusShell />
      </PageFocusProvider>
    ),
  });
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: () => <h1 tabIndex={-1}>Tasks heading</h1>,
  });
  const notesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes',
    beforeLoad: (args) => AuthenticatedRoute.options.beforeLoad?.(args as never),
    component: DelayedRouteFocusPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([tasksRoute, notesRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
    context: { queryClient },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <SessionOwnedTree>
          <RouterProvider router={router} />
        </SessionOwnedTree>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return router;
}

describe('session loss with a dirty task draft', () => {
  it('releases the old draft blocker and reaches Login after confirmed 401', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    const unauthorized = deferred<never>();
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(unauthorized.promise as never);

    const rootRoute = createRootRoute({
      component: () => (
        <>
          <RouteLocation />
          <Outlet />
        </>
      ),
    });
    const tasksRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/tasks',
      component: () => (
        <AuthenticatedSessionBoundary>
          <TaskDraftNavigationGuard>
            <DirtyDraft />
          </TaskDraftNavigationGuard>
        </AuthenticatedSessionBoundary>
      ),
    });
    const loginRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/login',
      component: () => <p>Login page</p>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([tasksRoute, loginRoute]),
      history: createMemoryHistory({ initialEntries: ['/tasks?task=41'] }),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionOwnedTree>
            <RouterProvider router={router} />
          </SessionOwnedTree>
        </AuthSessionProvider>
      </QueryClientProvider>
    );

    await screen.findByRole('button', { name: 'Unsaved task title' });
    act(() => {
      localStorage.setItem(SESSION_MARKER_KEY, 'logged-out');
      window.dispatchEvent(
        new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: 'logged-out' })
      );
    });

    expect(screen.getByText(/verifying session/i)).toBeInTheDocument();
    expect(screen.getByTestId('private-content')).toHaveAttribute('inert');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => unauthorized.reject({ response: { status: 401 } }));

    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('/login'));
    expect(screen.getByText('Login page')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  // @covers BUG-163.8
  it('keeps the active navigation behind the session screen after an earlier navigation is superseded', async () => {
    const failureSignal = vi.spyOn(sessionRuntime, 'notifySessionNavigationCheckFailed');
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);

    const rootRoute = createRootRoute({
      component: () => (
        <>
          <RouteLocation />
          <Outlet />
        </>
      ),
    });
    const sourceRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/source',
      component: () => (
        <AuthenticatedSessionBoundary>
          <p>Source page</p>
        </AuthenticatedSessionBoundary>
      ),
    });
    const guardedRoute = (path: '/notes' | '/inbox', title: string) =>
      createRoute({
        getParentRoute: () => rootRoute,
        path,
        beforeLoad: (args) => AuthenticatedRoute.options.beforeLoad?.(args as never),
        component: () => (
          <AuthenticatedSessionBoundary>
            <h1>{title}</h1>
          </AuthenticatedSessionBoundary>
        ),
      });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        sourceRoute,
        guardedRoute('/notes', 'Notes'),
        guardedRoute('/inbox', 'Inbox'),
      ]),
      history: createMemoryHistory({ initialEntries: ['/source'] }),
      context: { queryClient },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionOwnedTree>
            <RouterProvider router={router} />
          </SessionOwnedTree>
        </AuthSessionProvider>
      </QueryClientProvider>
    );

    await screen.findByText('Source page');
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    const firstGuardRequest = deferred<never>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser).mockReset();
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(firstGuardRequest.promise as never)
      .mockRejectedValueOnce(unavailable);
    let supersededNavigation!: Promise<unknown>;
    act(() => {
      supersededNavigation = router.navigate({ to: '/notes' });
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    let activeNavigation!: Promise<unknown>;
    act(() => {
      activeNavigation = router.navigate({ to: '/inbox' });
    });

    await act(async () => {
      firstGuardRequest.reject(unavailable);
      await Promise.allSettled([supersededNavigation, activeNavigation]);
    });

    await waitFor(() => expect(screen.getByTestId('route-location')).toHaveTextContent('/inbox'));
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't verify your session/i);
    expect(screen.getByTestId('private-content')).toHaveAttribute('inert');
    expect(screen.getByText('Inbox')).toBeInTheDocument();
    expect(failureSignal).toHaveBeenCalledTimes(1);
    failureSignal.mockRestore();
  });
});

describe('session return focus with the real page focus provider', () => {
  it('focuses Retry on first load and then focuses a page target registered after Retry', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockRejectedValueOnce(unavailable)
      .mockReturnValueOnce(retry.promise);
    createFocusTestRouter('/notes', DelayedFocusPage);

    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());
    expect(retryButton).toHaveAttribute('data-variant', 'outline');

    act(() => retryButton.click());
    await waitFor(() => expect(screen.getByText(/verifying session/i)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Retry session verification' })).toBeNull();
    expect(document.body).toHaveFocus();

    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    expect(screen.queryByRole('heading', { name: 'Notes heading' })).toBeNull();

    act(() => window.dispatchEvent(new Event('page-focus-delayed-ready')));
    expect(await screen.findByRole('heading', { name: 'Notes heading' })).toHaveFocus();
  });

  it('does not steal focus from a connected control when the delayed page target registers', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockRejectedValueOnce(unavailable)
      .mockReturnValueOnce(retry.promise);
    createFocusTestRouter('/notes', DelayedFocusPage);

    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());
    act(() => retryButton.click());
    await waitFor(() => expect(screen.getByText(/verifying session/i)).toBeInTheDocument());

    const independentTarget = screen.getByRole('button', { name: 'Independent focus target' });
    independentTarget.focus();
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));

    act(() => window.dispatchEvent(new Event('page-focus-delayed-ready')));
    await screen.findByRole('heading', { name: 'Notes heading' });
    expect(independentTarget).toHaveFocus();
  });

  it('does not focus a delayed page target after a normal first load', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);
    createFocusTestRouter('/notes', DelayedFocusPage);

    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    act(() => window.dispatchEvent(new Event('page-focus-delayed-ready')));

    const heading = await screen.findByRole('heading', { name: 'Notes heading' });
    expect(heading).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  // @covers BUG-163.4
  it('waits for a late Task title after Retry instead of focusing the first overlay control', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce(unavailable)
      .mockReturnValueOnce(retry.promise);
    createFocusTestRouter('/tasks', DelayedTaskOverlayFocusPage);

    await screen.findByRole('button', { name: 'Open Task row' });
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    document.body.focus();
    expect(document.body).toHaveFocus();
    act(() => startSessionVerification());
    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());

    act(() => retryButton.click());
    await waitFor(() => expect(screen.getByText(/verifying session/i)).toBeInTheDocument());
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));

    const close = screen.getByRole('button', { name: 'Close task details' });
    expect(close).not.toHaveFocus();
    act(() => window.dispatchEvent(new Event('task-overlay-title-ready')));
    const title = await screen.findByRole('button', { name: 'Task title' });
    await waitFor(() => expect(title).toHaveFocus());
  });

  it('focuses the destination heading instead of the navigation trigger after a drawer failure', async () => {
    const firstGuardCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const secondGuardCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(firstGuardCheck.promise)
      .mockReturnValueOnce(secondGuardCheck.promise)
      .mockReturnValueOnce(retry.promise);
    const router = createGuardFocusTestRouter();
    await screen.findByRole('heading', { name: 'Tasks heading' });
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawerNotes = screen.getByRole('button', { name: 'Notes' });
    drawerNotes.focus();
    fireEvent.click(drawerNotes);
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    const navigationTrigger = screen.getByRole('button', { name: 'Open navigation' });
    await waitFor(() => expect(navigationTrigger).toHaveFocus());
    await act(async () => firstGuardCheck.reject(unavailable));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(navigationTrigger).toHaveFocus();
    await act(async () => secondGuardCheck.reject(unavailable));

    await screen.findByRole('button', { name: 'Retry session verification' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry session verification' })).toHaveFocus()
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/notes'));
    await waitFor(() => expect(document.querySelector('[data-navigation-drawer]')).toBeNull());
    expect(screen.getByTestId('private-content')).toHaveAttribute('inert');

    act(() => screen.getByRole('button', { name: 'Retry session verification' }).click());
    await waitFor(() => expect(screen.getByText(/verifying session/i)).toBeInTheDocument());
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    act(() => window.dispatchEvent(new Event('page-focus-route-ready')));

    expect(await screen.findByRole('heading', { name: 'Notes heading' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Open navigation' })).not.toHaveFocus();
  });

  it('does not restore a connected shell link before a delayed destination heading', async () => {
    const firstGuardCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const secondGuardCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(firstGuardCheck.promise)
      .mockReturnValueOnce(secondGuardCheck.promise)
      .mockReturnValueOnce(retry.promise);
    const router = createGuardFocusTestRouter();
    await screen.findByRole('heading', { name: 'Tasks heading' });
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));

    const shellLink = screen.getByRole('button', { name: 'Notes sidebar link' });
    shellLink.focus();
    fireEvent.click(shellLink);
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(shellLink).toHaveFocus();
    await act(async () => firstGuardCheck.reject(unavailable));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(shellLink).toHaveFocus();
    await act(async () => secondGuardCheck.reject(unavailable));

    await screen.findByRole('button', { name: 'Retry session verification' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry session verification' })).toHaveFocus()
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/notes'));

    act(() => screen.getByRole('button', { name: 'Retry session verification' }).click());
    await waitFor(() => expect(screen.getByText(/verifying session/i)).toBeInTheDocument());
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    act(() => window.dispatchEvent(new Event('page-focus-route-ready')));

    expect(await screen.findByRole('heading', { name: 'Notes heading' })).toHaveFocus();
    expect(shellLink).not.toHaveFocus();
  });

  // @covers BUG-163.6
  it('preserves a New Note field and caret through a failed Retry and its promotion', async () => {
    const quietCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReset()
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(quietCheck.promise)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);
    const router = createFocusTestRouter('/notes/$noteId', NotePromotionFocusPage, '/notes/new');

    const title = (await screen.findByRole('textbox', { name: 'Note title' })) as HTMLInputElement;
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    title.focus();
    fireEvent.change(title, { target: { value: 'Typed through the failed check' } });
    title.setSelectionRange(7, 7);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => quietCheck.reject(unavailable));

    const firstRetry = await screen.findByRole('button', { name: 'Retry session verification' });
    await waitFor(() => expect(firstRetry).toHaveFocus());
    act(() => firstRetry.click());
    const secondRetry = await screen.findByRole('button', { name: 'Retry session verification' });
    await waitFor(() => expect(secondRetry).toHaveFocus());

    const newNoteLocationKey = readHistoryLocationKey(router.state.location.state);
    if (newNoteLocationKey === null) throw new Error('The new Note history entry needs a key');
    await act(async () => {
      await router.navigate({
        href: '/notes/123',
        state: {
          horizonNotePromotion: { noteId: 123, fromLocationKey: newNoteLocationKey },
        },
      });
    });
    expect(title).toHaveValue('Typed through the failed check');

    act(() => secondRetry.click());
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveValue('Typed through the failed check');
    expect(title.selectionStart).toBe(7);
    expect(title.selectionEnd).toBe(7);
  });
});
