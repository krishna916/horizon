import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '@/user/api';
import {
  getCurrentSessionDecisionSequence,
  recordSessionCheckDecision,
  SESSION_NAVIGATION_CHECK_QUERY_KEY,
  subscribeToSessionNavigationCheckFailed,
} from '@/user/session/sessionRuntime';
import { Route } from './_authenticated';

vi.mock('@/user/api', () => ({
  userApi: { getCurrentUser: vi.fn() },
}));

describe('authenticated route session guard', () => {
  beforeEach(() => {
    vi.mocked(userApi.getCurrentUser).mockReset();
  });

  it('revalidates a cached current user with the server before allowing the route', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['me'], { id: 1, email: 'account-a@example.com' });
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 2, email: 'account-b@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);

    await Route.options.beforeLoad?.({
      context: { queryClient },
      abortController: new AbortController(),
    } as never);

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['me'])).toEqual({
      id: 2,
      email: 'account-b@example.com',
    });
  });

  it.each(['late failure', 'late old user'])(
    'starts a separate request when a session decision lands between navigations and ignores the first navigation’s %s',
    async (lateResult) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
      let resolveFirst!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
      let rejectFirst!: (error: unknown) => void;
      let resolveSecond!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
      const firstRequest = new Promise<Awaited<ReturnType<typeof userApi.getCurrentUser>>>(
        (resolve, reject) => {
          resolveFirst = resolve;
          rejectFirst = reject;
        }
      );
      const secondRequest = new Promise<Awaited<ReturnType<typeof userApi.getCurrentUser>>>(
        (resolve) => {
          resolveSecond = resolve;
        }
      );
      const unavailable = Object.assign(new Error('Unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      });
      vi.mocked(userApi.getCurrentUser)
        .mockReturnValueOnce(firstRequest)
        .mockReturnValueOnce(secondRequest)
        .mockRejectedValueOnce(unavailable);
      const failures = vi.fn();
      const unsubscribe = subscribeToSessionNavigationCheckFailed(failures);
      const firstSequence = getCurrentSessionDecisionSequence();

      try {
        const firstNavigation = Route.options.beforeLoad?.({
          context: { queryClient },
          abortController: new AbortController(),
        } as never);
        await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));

        recordSessionCheckDecision();
        const secondNavigation = Route.options.beforeLoad?.({
          context: { queryClient },
          abortController: new AbortController(),
        } as never);
        await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));

        if (lateResult === 'late failure') {
          rejectFirst(unavailable);
          await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
          await vi.waitFor(() =>
            expect(
              queryClient.getQueryState([...SESSION_NAVIGATION_CHECK_QUERY_KEY, firstSequence])
                ?.status
            ).toBe('error')
          );
        } else {
          resolveFirst({ data: { id: 1, email: 'old@example.com' } } as Awaited<
            ReturnType<typeof userApi.getCurrentUser>
          >);
          await vi.waitFor(() =>
            expect(
              queryClient.getQueryState([...SESSION_NAVIGATION_CHECK_QUERY_KEY, firstSequence])
                ?.status
            ).toBe('success')
          );
        }

        await Promise.resolve();
        expect(queryClient.getQueryData(['me'])).toBeUndefined();
        expect(failures).not.toHaveBeenCalled();
        resolveSecond({ data: { id: 2, email: 'new@example.com' } } as Awaited<
          ReturnType<typeof userApi.getCurrentUser>
        >);

        await expect(Promise.all([firstNavigation, secondNavigation])).resolves.toEqual([
          undefined,
          undefined,
        ]);
        expect(queryClient.getQueryData(['me'])).toEqual({
          id: 2,
          email: 'new@example.com',
        });
        expect(getCurrentSessionDecisionSequence()).toBe(firstSequence + 1);
      } finally {
        unsubscribe();
      }
    }
  );

  it('shares one request between two navigations under the same session decision', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveRequest!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      })
    );
    const decisionSequence = getCurrentSessionDecisionSequence();
    const runNavigation = () =>
      Route.options.beforeLoad?.({
        context: { queryClient },
        abortController: new AbortController(),
      } as never);

    const firstNavigation = runNavigation();
    await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    const secondNavigation = runNavigation();

    expect(
      queryClient.getQueryCache().find({
        queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, decisionSequence],
        exact: true,
      })?.options.gcTime
    ).toBe(1_000);
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);
    resolveRequest({ data: { id: 1, email: 'same@example.com' } } as Awaited<
      ReturnType<typeof userApi.getCurrentUser>
    >);

    await expect(Promise.all([firstNavigation, secondNavigation])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);
  });

  // @covers BUG-163.8
  it('rechecks when a session decision lands during its in-flight request', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveFirstRequest!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstRequest = resolve;
        })
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('Unauthorized'), {
          isAxiosError: true,
          response: { status: 401 },
        })
      );

    const routeCheck = Route.options.beforeLoad?.({
      context: { queryClient },
      abortController: new AbortController(),
    } as never);
    await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    recordSessionCheckDecision();
    resolveFirstRequest({ data: { id: 1, email: 'account-a@example.com' } } as Awaited<
      ReturnType<typeof userApi.getCurrentUser>
    >);

    await expect(routeCheck).rejects.toMatchObject({ options: { to: '/login' } });
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(['me'])).toBeUndefined();
  });

  // @covers BUG-163.8
  it('reports a failed recheck with the current decision sequence after a stale success', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    let resolveFirstRequest!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstRequest = resolve;
        })
      )
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable);
    const failures = vi.fn();
    const unsubscribe = subscribeToSessionNavigationCheckFailed(failures);
    const requestSequence = getCurrentSessionDecisionSequence();

    try {
      const routeCheck = Route.options.beforeLoad?.({
        context: { queryClient },
        abortController: new AbortController(),
      } as never);
      await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
      recordSessionCheckDecision();
      resolveFirstRequest({ data: { id: 1, email: 'previous@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);

      await expect(routeCheck).resolves.toBeUndefined();
      expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3);
      expect(failures).toHaveBeenCalledTimes(1);
      expect(failures).toHaveBeenCalledWith(getCurrentSessionDecisionSequence());
    } finally {
      unsubscribe();
    }
    expect(getCurrentSessionDecisionSequence()).toBe(requestSequence + 1);
  });

  // @covers BUG-163.8
  it('does not start a second check cycle for a stale non-authorization failure', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
    });
    let rejectFirstRequest!: (error: unknown) => void;
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectFirstRequest = reject;
        })
      )
      .mockRejectedValue(unavailable);
    const failures = vi.fn();
    const unsubscribe = subscribeToSessionNavigationCheckFailed(failures);

    try {
      const routeCheck = Route.options.beforeLoad?.({
        context: { queryClient },
        abortController: new AbortController(),
      } as never);
      await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
      recordSessionCheckDecision();
      rejectFirstRequest(unavailable);

      await expect(routeCheck).resolves.toBeUndefined();
      // The two calls are the guard's one query cycle and its existing single retry.
      expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
      expect(failures).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it.each([401, 403])('does not retry an authorization failure with status %s', async (status) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
    });
    vi.mocked(userApi.getCurrentUser).mockRejectedValue(
      Object.assign(new Error('Unauthorized'), {
        isAxiosError: true,
        response: { status },
      })
    );

    await expect(
      Route.options.beforeLoad?.({
        context: { queryClient },
        abortController: new AbortController(),
      } as never)
    ).rejects.toMatchObject({ options: { to: '/login' } });
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1);
  });

  // @covers BUG-163.1
  it('retries a service failure once', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
    });
    queryClient.setQueryData(['me'], { id: 1, email: 'account-a@example.com' });
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable);

    const failures = vi.fn();
    const unsubscribe = subscribeToSessionNavigationCheckFailed(failures);
    const requestSequence = getCurrentSessionDecisionSequence();
    try {
      await expect(
        Route.options.beforeLoad?.({
          context: { queryClient },
          abortController: new AbortController(),
        } as never)
      ).resolves.toBeUndefined();
      expect(failures).toHaveBeenCalledWith(requestSequence);
    } finally {
      unsubscribe();
    }
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(['me'])?.status).toBe('success');
    expect(
      queryClient.getQueryState([...SESSION_NAVIGATION_CHECK_QUERY_KEY, requestSequence])?.status
    ).toBe('error');
  });

  // @covers BUG-163.8
  it('does not report a failure when navigation is aborted during its request', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    });
    let rejectFirstRequest!: (error: unknown) => void;
    const unavailable = Object.assign(new Error('Unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    });
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectFirstRequest = reject;
        })
      )
      .mockRejectedValue(unavailable);
    const failures = vi.fn();
    const unsubscribe = subscribeToSessionNavigationCheckFailed(failures);
    const abortController = new AbortController();

    try {
      const routeCheck = Route.options.beforeLoad?.({
        context: { queryClient },
        abortController,
      } as never);
      await vi.waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
      abortController.abort();
      rejectFirstRequest(unavailable);
      await expect(routeCheck).resolves.toBeUndefined();
      expect(failures).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});
