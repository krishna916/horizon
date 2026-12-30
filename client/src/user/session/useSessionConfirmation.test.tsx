import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '../api';
import type { CurrentUserResponse } from '../types';
import { AuthSessionProvider, useAuthSession } from './AuthSessionProvider';
import { SESSION_NAVIGATION_CHECK_QUERY_KEY } from './sessionRuntime';
import { useSessionConfirmation } from './useSessionConfirmation';

vi.mock('../api', () => ({ userApi: { getCurrentUser: vi.fn() } }));

let capturedIsConfirmedFor: ((userId: number) => boolean) | undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function ConfirmationState({ userId = 1 }: { readonly userId?: number }) {
  const confirmation = useSessionConfirmation();
  useEffect(() => {
    capturedIsConfirmedFor = confirmation.isConfirmedFor;
  }, [confirmation.isConfirmedFor]);
  return (
    <div>
      <output data-testid="confirmed">{String(confirmation.confirmed)}</output>
      <output data-testid="for-user">{String(confirmation.isConfirmedFor(userId))}</output>
    </div>
  );
}

function VerifySessionControl() {
  const session = useAuthSession();
  return <button onClick={() => void session.verifySession()}>Verify session</button>;
}

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

function currentUser(id: number): CurrentUserResponse {
  return { id, email: `${id}@example.com` };
}

beforeEach(() => {
  vi.mocked(userApi.getCurrentUser).mockReset();
});

afterEach(() => {
  capturedIsConfirmedFor = undefined;
  vi.restoreAllMocks();
});

describe('useSessionConfirmation', () => {
  it('confirms the cached owner when idle, including in StrictMode', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ConfirmationState />
        </QueryClientProvider>
      </StrictMode>
    );

    expect(screen.getByTestId('confirmed')).toHaveTextContent('true');
    expect(screen.getByTestId('for-user')).toHaveTextContent('true');
  });

  it('does not confirm during a current-user fetch and confirms after it succeeds', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const request = deferred<CurrentUserResponse>();
    const fetch = queryClient.fetchQuery({
      queryKey: ['me'],
      queryFn: () => request.promise,
      staleTime: 0,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ConfirmationState />
      </QueryClientProvider>
    );

    expect(screen.getByTestId('confirmed')).toHaveTextContent('false');
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    await act(async () => {
      request.resolve(currentUser(1));
      await fetch;
    });
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
  });

  it('does not confirm during a page-change check and confirms after it succeeds', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const request = deferred<CurrentUserResponse>();
    const fetch = queryClient.fetchQuery({
      queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, 1],
      queryFn: () => request.promise,
      staleTime: 0,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ConfirmationState />
      </QueryClientProvider>
    );

    expect(screen.getByTestId('confirmed')).toHaveTextContent('false');
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    await act(async () => {
      request.resolve(currentUser(1));
      await fetch;
    });
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
    expect(screen.getByTestId('for-user')).toHaveTextContent('true');
  });

  it('does not confirm a cached user while AuthSessionProvider is verifying', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const request = deferred<{ data: CurrentUserResponse }>();
    vi.mocked(userApi.getCurrentUser).mockReturnValue(request.promise as never);
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <ConfirmationState />
        </AuthSessionProvider>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('confirmed')).toHaveTextContent('false');
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    await act(async () => request.resolve({ data: currentUser(1) }));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
  });

  it('reads the latest provider phase from an already captured isConfirmedFor callback', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const verification = deferred<{ data: CurrentUserResponse }>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: currentUser(1) } as never)
      .mockReturnValueOnce(verification.promise as never);
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <ConfirmationState />
          <VerifySessionControl />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
    const captured = capturedIsConfirmedFor;
    expect(captured?.(1)).toBe(true);

    act(() => screen.getByRole('button', { name: 'Verify session' }).click());
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('false'));

    expect(captured?.(1)).toBe(false);
    await act(async () => verification.resolve({ data: currentUser(1) }));
  });

  it('rejects a cached owner id that differs from the form owner', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(2));
    render(
      <QueryClientProvider client={queryClient}>
        <ConfirmationState userId={1} />
      </QueryClientProvider>
    );

    expect(screen.getByTestId('confirmed')).toHaveTextContent('true');
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
  });

  it('stays unconfirmed when verification cancels a current-user fetch and restarts the check', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const verification = deferred<{ data: CurrentUserResponse }>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: currentUser(1) } as never)
      .mockReturnValueOnce(verification.promise as never);
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <ConfirmationState />
          <VerifySessionControl />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
    const oldQuery = deferred<CurrentUserResponse>();
    let oldQueryPromise!: Promise<CurrentUserResponse | undefined>;
    act(() => {
      oldQueryPromise = queryClient
        .fetchQuery({ queryKey: ['me'], queryFn: () => oldQuery.promise, staleTime: 0 })
        .catch(() => undefined);
    });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['me'], exact: true })).toBe(1));

    act(() => screen.getByRole('button', { name: 'Verify session' }).click());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('confirmed')).toHaveTextContent('false');
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    await oldQueryPromise;

    await act(async () => {
      verification.resolve({ data: currentUser(1) });
    });
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
  });

  it('does not confirm stale cached data after a failed session check', async () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(['me'], currentUser(1));
    const failedCheck = deferred<{ data: CurrentUserResponse }>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: currentUser(1) } as never)
      .mockReturnValueOnce(failedCheck.promise as never);
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <ConfirmationState />
          <VerifySessionControl />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));

    act(() => screen.getByRole('button', { name: 'Verify session' }).click());
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('false'));
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    await act(async () => failedCheck.reject(new Error('network error')));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('false'));
    expect(screen.getByTestId('for-user')).toHaveTextContent('false');
    expect(queryClient.getQueryState(['me'])?.status).toBe('success');
  });
});
