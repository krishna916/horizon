import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { consumeLogoutFailure, saveLogoutFailure } from '../logoutNavigation';
import { LOGOUT_MUTATION_KEY } from './useLogoutUser';
import { useSignOutPending } from './useSignOutPending';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface TestRouterOptions {
  readonly logoutPromise: Promise<void>;
  readonly unrelatedPromise: Promise<void>;
  readonly navigationPromise: Promise<void>;
}

function PendingProbe({ logoutPromise, unrelatedPromise }: TestRouterOptions) {
  const isPending = useSignOutPending();
  const logout = useMutation<void>({
    mutationKey: LOGOUT_MUTATION_KEY,
    mutationFn: () => logoutPromise,
  });
  const unrelated = useMutation<void>({
    mutationKey: ['auth', 'refresh'],
    mutationFn: () => unrelatedPromise,
  });

  return (
    <>
      <output data-testid="sign-out-pending">{String(isPending)}</output>
      <button onClick={() => logout.mutate()}>Start logout</button>
      <button onClick={() => unrelated.mutate()}>Start unrelated mutation</button>
      <Outlet />
    </>
  );
}

function renderPendingProbe(options: TestRouterOptions) {
  const rootRoute = createRootRoute({
    component: () => <PendingProbe {...options} />,
  });
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: () => <p>Login route</p>,
  });
  const previousRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    beforeLoad: () => options.navigationPromise,
    component: () => <p>Previous route</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([loginRoute, previousRoute]),
    history: createMemoryHistory({ initialEntries: ['/login'] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return { router, queryClient };
}

describe('useSignOutPending', () => {
  afterEach(() => {
    consumeLogoutFailure();
  });

  it('is false at rest and follows the logout mutation through success', async () => {
    const logout = deferred<void>();
    const { logoutPromise, unrelatedPromise, navigationPromise } = {
      logoutPromise: logout.promise,
      unrelatedPromise: Promise.resolve(),
      navigationPromise: Promise.resolve(),
    };
    renderPendingProbe({ logoutPromise, unrelatedPromise, navigationPromise });

    await screen.findByText('Login route');
    expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('false');
    fireEvent.click(screen.getByRole('button', { name: 'Start logout' }));
    await waitFor(() => expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('true'));

    await act(async () => logout.resolve(undefined));

    await waitFor(() => expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('false'));
  });

  it('stays pending for a stored logout failure only until the router navigation settles', async () => {
    const navigation = deferred<void>();
    const { router } = renderPendingProbe({
      logoutPromise: Promise.resolve(),
      unrelatedPromise: Promise.resolve(),
      navigationPromise: navigation.promise,
    });
    await screen.findByText('Login route');
    saveLogoutFailure();
    expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('false');

    let navigationResult: Promise<void> | undefined;
    act(() => {
      navigationResult = router.navigate({ to: '/settings' });
    });
    await waitFor(() => expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('true'));
    expect(router.state.isLoading).toBe(true);

    await act(async () => {
      navigation.resolve(undefined);
      await navigationResult;
    });

    await waitFor(() => expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('false'));
    expect(router.state.isLoading).toBe(false);
    expect(consumeLogoutFailure()).toBe('Sign out failed. Please try again.');
  });

  it('ignores an unrelated pending mutation', async () => {
    const unrelated = deferred<void>();
    renderPendingProbe({
      logoutPromise: Promise.resolve(),
      unrelatedPromise: unrelated.promise,
      navigationPromise: Promise.resolve(),
    });
    await screen.findByText('Login route');

    fireEvent.click(screen.getByRole('button', { name: 'Start unrelated mutation' }));

    await waitFor(() => expect(screen.getByTestId('sign-out-pending')).toHaveTextContent('false'));
    await act(async () => unrelated.resolve(undefined));
  });
});
