import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '../api';
import { SESSION_MARKER_KEY } from './sessionMarker';
import { AuthSessionProvider, useAuthSession } from './AuthSessionProvider';

vi.mock('../api', () => ({
  userApi: { getCurrentUser: vi.fn() },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function SessionState() {
  const session = useAuthSession();
  return (
    <div>
      <span data-testid="phase">{session.phase}</span>
      <span data-testid="user">{session.verifiedUserId ?? 'none'}</span>
      <span data-testid="revision">{session.ownerRevision}</span>
      <span data-testid="epoch">{session.epoch}</span>
      <span data-testid="check-pending">{String(session.sessionCheckPending)}</span>
      <button onClick={() => void session.verifySession()}>retry</button>
      <button
        onClick={() => session.acceptLocalAuthentication({ id: 8, email: 'eight@example.com' })}
      >
        accept
      </button>
      <button onClick={() => session.acceptLocalLogout()}>logout</button>
    </div>
  );
}

function renderSession() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <SessionState />
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return { ...view, queryClient };
}

function user(id: number): Awaited<ReturnType<typeof userApi.getCurrentUser>> {
  return { data: { id, email: `${id}@example.com` } } as Awaited<
    ReturnType<typeof userApi.getCurrentUser>
  >;
}

function changeMarker(marker: string) {
  localStorage.setItem(SESSION_MARKER_KEY, marker);
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker }));
}

async function settleInitialVerification() {
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  act(() => changeMarker('settled-session'));
  await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const AUTH_INITIAL_PHASES = [
  'verified',
  'verifying',
  'retryable-error',
  'unauthenticated',
] as const;
const AUTH_VERIFICATION_RESULTS = [
  '200 same user',
  '200 other user',
  '401',
  'network error',
] as const;

type AuthInitialPhase = (typeof AUTH_INITIAL_PHASES)[number];
type AuthVerificationResult = (typeof AUTH_VERIFICATION_RESULTS)[number];

interface AuthTransitionRow {
  readonly initialPhase: AuthInitialPhase;
  readonly result: AuthVerificationResult;
  readonly expectedPhase: 'verified' | 'unauthenticated' | 'retryable-error';
  readonly expectedUserId: number | null;
  readonly expectedRevision: number;
  readonly expectedEpoch: number;
  readonly name: string;
}

function authTransitionOutcome(
  initialPhase: AuthInitialPhase,
  result: AuthVerificationResult
): Pick<
  AuthTransitionRow,
  'expectedPhase' | 'expectedUserId' | 'expectedRevision' | 'expectedEpoch'
> {
  const initialRevision = initialPhase === 'unauthenticated' ? 1 : 0;
  const hadCurrentVerifiedUser = initialPhase === 'verified' || initialPhase === 'retryable-error';

  if (result === '200 same user' || result === '200 other user') {
    const expectedUserId = result === '200 same user' ? 1 : 2;
    return {
      expectedPhase: 'verified',
      expectedUserId,
      expectedRevision: initialRevision + (hadCurrentVerifiedUser && expectedUserId !== 1 ? 1 : 0),
      expectedEpoch:
        initialPhase === 'retryable-error' || initialPhase === 'unauthenticated' ? 3 : 2,
    };
  }

  return {
    expectedPhase: result === '401' ? 'unauthenticated' : 'retryable-error',
    expectedUserId: null,
    expectedRevision: initialRevision + (result === '401' && hadCurrentVerifiedUser ? 1 : 0),
    expectedEpoch: initialPhase === 'retryable-error' || initialPhase === 'unauthenticated' ? 3 : 2,
  };
}

const AUTH_TRANSITION_ROWS: readonly AuthTransitionRow[] = AUTH_INITIAL_PHASES.flatMap(
  (initialPhase) =>
    AUTH_VERIFICATION_RESULTS.flatMap((result) => {
      // With no verified user in this phase, “same” and “other” have no comparison target.
      if (initialPhase === 'verifying' && result.startsWith('200')) return [];

      const outcome = authTransitionOutcome(initialPhase, result);
      return [
        {
          initialPhase,
          result,
          ...outcome,
          name: `From ${initialPhase}, a second-tab marker resolves with ${result} → ${outcome.expectedPhase}, user ${outcome.expectedUserId ?? 'none'}, revision ${outcome.expectedRevision}.`,
        },
      ];
    })
);

function queueAuthVerificationResult(result: AuthVerificationResult) {
  if (result === '200 same user') {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1));
  } else if (result === '200 other user') {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(2));
  } else if (result === '401') {
    vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
  } else {
    vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce(new Error('network'));
  }
}

function focusIntoFrame(tagName: 'iframe' | 'embed' | 'object') {
  const frame = document.createElement(tagName);
  document.body.append(frame);
  // jsdom does not focus embed/object elements; expose the browser active-element state directly.
  const originalActiveElement = Object.getOwnPropertyDescriptor(document, 'activeElement');
  Object.defineProperty(document, 'activeElement', {
    configurable: true,
    get: () => frame,
  });
  expect(document.activeElement).toBe(frame);
  return {
    frame,
    restore: () => {
      frame.remove();
      if (originalActiveElement) {
        Object.defineProperty(document, 'activeElement', originalActiveElement);
      } else {
        Reflect.deleteProperty(document, 'activeElement');
      }
    },
  };
}

describe('AuthSessionProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(userApi.getCurrentUser).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hides the verified user before a storage-change verification resolves', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1));
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => changeMarker('opaque-next'));

    expect(screen.getByTestId('phase')).toHaveTextContent('verifying');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    await act(async () => pending.resolve(user(2)));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('2'));
  });

  it('keeps a silent frame-return check pending until its request settles', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();

    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => pending.resolve(user(1)));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
  });

  it('keeps the pending state when a full verification replaces a silent check', async () => {
    const silent = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const full = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(silent.promise)
      .mockReturnValueOnce(full.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');

    act(() => changeMarker('replace-silent-check'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => full.resolve(user(1)));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
    await act(async () => silent.resolve(user(2)));
    expect(screen.getByTestId('user')).toHaveTextContent('1');
  });

  it('deduplicates the same marker and verifies again on resume', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));

    act(() => changeMarker('opaque-next'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    act(() => changeMarker('opaque-next'));
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('does not increment owner revision when the same owner is verified again', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    act(() => changeMarker('same-owner'));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
    expect(screen.getByTestId('revision')).toHaveTextContent('0');
  });

  it('increments owner revision when a different owner is verified', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1)).mockResolvedValueOnce(user(2));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    act(() => changeMarker('different-owner'));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('2'));
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
  });

  it('does not let an older verification overwrite a newer one', async () => {
    const initial = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const older = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const newer = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    renderSession();
    await act(async () => initial.resolve(user(1)));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => changeMarker('epoch-2'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    act(() => changeMarker('epoch-3'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    await act(async () => newer.resolve(user(3)));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('3'));
    await act(async () => older.resolve(user(2)));
    expect(screen.getByTestId('user')).toHaveTextContent('3');
  });

  // @covers AC-43.4
  it('keeps network failures retryable and restores only a verified account', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(user(1));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    act(() => changeMarker('retryable'));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('retryable-error'));
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    act(() => screen.getByText('retry').click());
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
  });

  it('marks a 401 session check unauthenticated', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockRejectedValueOnce({ response: { status: 401 } });
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    act(() => changeMarker('unauthenticated'));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
  });

  it('does not advance owner revision for a cold-start 401', async () => {
    vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
    renderSession();

    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated'));
    expect(screen.getByTestId('revision')).toHaveTextContent('0');
  });

  it('preserves the owner revision when a retryable check later verifies the same owner', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(user(1));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => changeMarker('retry-same-owner'));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('retryable-error'));
    expect(screen.getByTestId('revision')).toHaveTextContent('0');

    act(() => screen.getByText('retry').click());
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    expect(screen.getByTestId('revision')).toHaveTextContent('0');
  });

  it('prevents a pending current-user query from replacing a locally accepted account', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1));
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const stale = deferred<{ id: number; email: string }>();
    const staleRequest = harness.queryClient.fetchQuery({
      queryKey: ['me'],
      queryFn: () => stale.promise,
      staleTime: 0,
    });
    await waitFor(() => expect(harness.queryClient.isFetching({ queryKey: ['me'] })).toBe(1));

    fireEvent.click(screen.getByText('accept'));
    expect(harness.queryClient.getQueryData(['me'])).toEqual({
      id: 8,
      email: 'eight@example.com',
    });
    await act(async () => {
      stale.resolve({ id: 1, email: '1@example.com' });
      await staleRequest;
    });

    expect(screen.getByTestId('user')).toHaveTextContent('8');
    expect(harness.queryClient.getQueryData(['me'])).toEqual({
      id: 8,
      email: 'eight@example.com',
    });
  });

  // @covers AC-43.5
  it('ignores a stale current-user 401 after local login and allows a fresh B verification', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1)).mockResolvedValueOnce(user(8));
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const stale = deferred<{ id: number; email: string }>();
    const staleRequest = harness.queryClient
      .fetchQuery({ queryKey: ['me'], queryFn: () => stale.promise, staleTime: 0 })
      .catch(() => undefined);
    await waitFor(() => expect(harness.queryClient.isFetching({ queryKey: ['me'] })).toBe(1));

    fireEvent.click(screen.getByText('accept'));
    stale.reject({ response: { status: 401 } });
    await staleRequest;
    expect(screen.getByTestId('user')).toHaveTextContent('8');
    expect(harness.queryClient.getQueryData(['me'])).toEqual({
      id: 8,
      email: 'eight@example.com',
    });

    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('8'));
  });

  // @covers AC-43.3
  it('still verifies on focus when storage cannot be read', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
  });

  it.each(['empty', 'unreadable'] as const)(
    'silently revalidates on frame return when the session marker is %s',
    async (markerState) => {
      if (markerState === 'unreadable') {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
          throw new DOMException('Blocked', 'SecurityError');
        });
      } else {
        vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
      }

      const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      vi.mocked(userApi.getCurrentUser)
        .mockResolvedValueOnce(user(1))
        .mockReturnValueOnce(pending.promise);
      const harness = renderSession();
      await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
      const epoch = screen.getByTestId('epoch').textContent;
      const revision = screen.getByTestId('revision').textContent;

      const focused = focusIntoFrame('iframe');
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });
      focused.restore();

      expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('phase')).toHaveTextContent('verified');
      expect(screen.getByTestId('user')).toHaveTextContent('1');
      expect(screen.getByTestId('epoch').textContent).toBe(epoch);
      expect(screen.getByTestId('revision').textContent).toBe(revision);

      await act(async () => pending.resolve(user(1)));
      expect(screen.getByTestId('phase')).toHaveTextContent('verified');
      expect(screen.getByTestId('user')).toHaveTextContent('1');
      expect(screen.getByTestId('epoch').textContent).toBe(epoch);
      expect(screen.getByTestId('revision').textContent).toBe(revision);
      expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 1, email: '1@example.com' });
    }
  );

  it.each(['iframe', 'embed', 'object'] as const)(
    'silently revalidates without an overlay when focus returns from an in-page %s',
    async (tagName) => {
      const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      vi.mocked(userApi.getCurrentUser)
        .mockResolvedValueOnce(user(1))
        .mockResolvedValueOnce(user(1))
        .mockReturnValueOnce(pending.promise);
      const harness = renderSession();
      await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
      await settleInitialVerification();
      const epoch = screen.getByTestId('epoch').textContent;
      const cancelQueries = vi.spyOn(harness.queryClient, 'cancelQueries');

      const focused = focusIntoFrame(tagName);
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });

      focused.restore();
      expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('phase')).toHaveTextContent('verified');
      expect(screen.getByTestId('epoch').textContent).toBe(epoch);
      expect(cancelQueries).toHaveBeenCalledWith({ queryKey: ['me'], exact: true });
      expect(cancelQueries).toHaveBeenCalledTimes(1);
      await act(async () => pending.resolve(user(1)));
      expect(screen.getByTestId('phase')).toHaveTextContent('verified');
      expect(screen.getByTestId('epoch').textContent).toBe(epoch);
    }
  );

  it('cancels an in-flight current-user query before a silent frame-return check', async () => {
    const silentCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    let queryWasAborted = false;
    let queryWasAbortedWhenSilentCheckStarted = false;
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockImplementationOnce(() => {
        queryWasAbortedWhenSilentCheckStarted = queryWasAborted;
        return silentCheck.promise;
      });
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const staleMeQuery = deferred<{ id: number; email: string }>();
    const staleMeRequest = harness.queryClient.fetchQuery({
      queryKey: ['me'],
      queryFn: ({ signal }) => {
        signal.addEventListener('abort', () => {
          queryWasAborted = true;
        });
        return staleMeQuery.promise;
      },
    });
    void staleMeRequest.catch(() => undefined);
    await waitFor(() =>
      expect(harness.queryClient.getQueryState(['me'])?.fetchStatus).toBe('fetching')
    );

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(queryWasAbortedWhenSilentCheckStarted).toBe(true);
    await act(async () => silentCheck.resolve(user(1)));
    expect(queryWasAborted).toBe(true);
    await act(async () => staleMeQuery.resolve({ id: 9, email: 'stale@example.com' }));
    expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 1, email: '1@example.com' });
  });

  it('invalidates the old owner when a silent frame-return check verifies a different user', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });
    const epoch = Number(screen.getByTestId('epoch').textContent);

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('user')).toHaveTextContent('1');
    await act(async () => pending.resolve(user(2)));

    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('user')).toHaveTextContent('2');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
    expect(harness.queryClient.getQueryData(['notes', 1])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 2, email: '2@example.com' });
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
  });

  it('invalidates the verified owner when a silent frame-return check returns 401', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });
    const epoch = Number(screen.getByTestId('epoch').textContent);

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');

    await act(async () => pending.reject({ response: { status: 401 } }));

    expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
    expect(harness.queryClient.getQueryData(['notes', 1])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['me'])).toBeUndefined();
  });

  it('makes a silent frame-return failure retryable without entering verifying', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    const epoch = Number(screen.getByTestId('epoch').textContent);

    const focused = focusIntoFrame('embed');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');

    await act(async () => pending.reject(new Error('network')));

    expect(screen.getByTestId('phase')).toHaveTextContent('retryable-error');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('0');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
  });

  it('ignores a stale silent frame-return result after a newer full verification', async () => {
    const silent = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(silent.promise)
      .mockResolvedValueOnce(user(3));
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');

    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('3'));
    await act(async () => silent.resolve(user(2)));

    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('user')).toHaveTextContent('3');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 3, email: '3@example.com' });
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3);
  });

  it('ignores a stale silent frame-return result after logout', async () => {
    const silent = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(silent.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText('logout'));
    await act(async () => silent.resolve(user(2)));

    expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(harness.queryClient.getQueryData(['notes', 1])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['me'])).toBeUndefined();
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
  });

  it('does not start a silent check while a full verification is already in flight', async () => {
    const fullVerification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(fullVerification.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => changeMarker('full-verification-started'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('phase')).toHaveTextContent('verifying');

    const focused = focusIntoFrame('iframe');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    focused.restore();

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    await act(async () => fullVerification.resolve(user(1)));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
  });

  it('still verifies on focus when the session marker changes during a frame blur', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    const focused = focusIntoFrame('iframe');
    act(() => window.dispatchEvent(new Event('blur')));
    localStorage.setItem(SESSION_MARKER_KEY, 'frame-marker-change');
    act(() => window.dispatchEvent(new Event('focus')));
    focused.restore();

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('continues verifying on focus after an ordinary window blur', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    const button = screen.getByText('retry');
    button.focus();
    expect(document.activeElement).toBe(button);
    act(() => window.dispatchEvent(new Event('blur')));
    act(() => window.dispatchEvent(new Event('focus')));

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('verifies on visibility resume after focus returned from a frame', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    const focused = focusIntoFrame('iframe');
    act(() => window.dispatchEvent(new Event('blur')));
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    visibility = 'visible';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    focused.restore();

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('verifies changed markers received through storage while focus is in a frame', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    const focused = focusIntoFrame('iframe');
    act(() => window.dispatchEvent(new Event('blur')));
    act(() => changeMarker('storage-marker-change'));
    focused.restore();

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  describe('AuthSessionProvider transition table', () => {
    it.each(AUTH_TRANSITION_ROWS)('$name', async (row) => {
      const initialVerification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      if (row.initialPhase === 'verifying') {
        vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(initialVerification.promise);
      } else {
        vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce(user(1));
        if (row.initialPhase === 'retryable-error') {
          vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce(new Error('setup network error'));
        } else if (row.initialPhase === 'unauthenticated') {
          vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
        }
      }

      renderSession();

      if (row.initialPhase === 'verifying') {
        await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
        expect(screen.getByTestId('phase')).toHaveTextContent('verifying');

        queueAuthVerificationResult(row.result);
        act(() => changeMarker(`transition-${row.initialPhase}-${row.result}`));
        await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
        await waitFor(() => {
          expect(screen.getByTestId('phase')).toHaveTextContent(row.expectedPhase);
          expect(screen.getByTestId('user')).toHaveTextContent(
            String(row.expectedUserId ?? 'none')
          );
        });

        await act(async () => initialVerification.resolve(user(1)));
      } else {
        await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

        if (row.initialPhase !== 'verified') {
          act(() => changeMarker(`setup-${row.initialPhase}`));
          await waitFor(() =>
            expect(screen.getByTestId('phase')).toHaveTextContent(row.initialPhase)
          );
        }

        queueAuthVerificationResult(row.result);
        act(() => changeMarker(`transition-${row.initialPhase}-${row.result}`));
        await waitFor(() =>
          expect(userApi.getCurrentUser).toHaveBeenCalledTimes(
            row.initialPhase === 'verified' ? 2 : 3
          )
        );
        await waitFor(() => {
          expect(screen.getByTestId('phase')).toHaveTextContent(row.expectedPhase);
          expect(screen.getByTestId('user')).toHaveTextContent(
            String(row.expectedUserId ?? 'none')
          );
        });
      }

      expect(screen.getByTestId('revision')).toHaveTextContent(String(row.expectedRevision));
      expect(screen.getByTestId('epoch')).toHaveTextContent(String(row.expectedEpoch));
    });
  });
});
