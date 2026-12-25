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
import { StrictMode, useEffect, useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { PageFocusProvider } from './PageFocusProvider';
import { usePageFocus, usePageFocusTarget } from './usePageFocusTarget';

function TargetPage({ name }: { readonly name: string }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget(() => headingRef.current);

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
  usePageFocusTarget(() => headingRef.current, ready);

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
  usePageFocusTarget(() => headingRef.current);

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

function OverrideSourcePage() {
  const { override } = usePageFocus();
  const navigate = useNavigate();
  const cancelOverrideRef = useRef<(() => void) | null>(null);

  return (
    <>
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

function RootHarness() {
  return (
    <PageFocusProvider>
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
    component: () => <TargetPage name="Source" />,
  });
  const overrideSourceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/override-source',
    component: OverrideSourcePage,
  });
  const targetRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/target',
    component: () => <TargetPage name="Target" />,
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
    component: () => <TargetPage name="Slow" />,
  });
  const modalRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/modal',
    component: ModalTargetPage,
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: () => <TargetPage name="Login" />,
  });
  const guardedRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/guarded',
    beforeLoad: () => {
      throw redirect({ href: '/login' });
    },
    component: () => <TargetPage name="Guarded" />,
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
