import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '../api';
import { AuthSessionProvider, useAuthSession } from '../session/AuthSessionProvider';
import { useCurrentUser } from './useCurrentUser';

vi.mock('../api', () => ({
  userApi: { getCurrentUser: vi.fn() },
}));

function response() {
  return { data: { id: 1, email: 'one@example.com' } } as Awaited<
    ReturnType<typeof userApi.getCurrentUser>
  >;
}

function CurrentUserProbe({ label }: { readonly label: string }) {
  const currentUser = useCurrentUser();
  return <output data-testid={label}>{currentUser.data?.email ?? 'missing'}</output>;
}

function SessionPhaseProbe() {
  const session = useAuthSession();
  return <output data-testid="session-phase">{session.phase}</output>;
}

describe('useCurrentUser', () => {
  afterEach(() => {
    vi.mocked(userApi.getCurrentUser).mockReset();
  });

  it('does not refetch when another current-user observer mounts inside the session provider', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(response());
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (children: ReactNode) => (
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionPhaseProbe />
          {children}
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    const view = render(tree(null));
    await waitFor(() => expect(screen.getByTestId('session-phase')).toHaveTextContent('verified'));
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);

    const cachedUser = response().data;
    queryClient.setQueryData(['me'], cachedUser, { updatedAt: Date.now() + 60_000 });
    view.rerender(tree(<CurrentUserProbe label="first-observer" />));
    expect(screen.getByTestId('first-observer')).toHaveTextContent('one@example.com');

    queryClient.setQueryData(['me'], cachedUser, { updatedAt: Date.now() - 10_000 });
    view.rerender(
      tree(
        <>
          <CurrentUserProbe label="first-observer" />
          <CurrentUserProbe label="second-observer" />
        </>
      )
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);
  });

  it('still refetches a stale current-user query outside the session provider', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(response());
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['me'], response().data, { updatedAt: Date.now() - 10_000 });

    render(
      <QueryClientProvider client={queryClient}>
        <CurrentUserProbe label="outside-observer" />
      </QueryClientProvider>
    );

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('outside-observer')).toHaveTextContent('one@example.com');
  });
});
