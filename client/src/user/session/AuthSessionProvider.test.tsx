import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '../api';
import { SESSION_MARKER_KEY } from './sessionMarker';
import {
  getCurrentSessionDecisionSequence,
  notifySessionNavigationCheckFailed,
} from './sessionRuntime';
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
      <span data-testid="confirmed">{String(session.isCurrentSessionConfirmed())}</span>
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

function renderSession(strictMode = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <SessionState />
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  const view = render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);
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

function setDocumentVisibility(visibilityState: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: visibilityState,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function loseAndReturn() {
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
}

interface NavigationFailureSetup {
  readonly requestSequence: number;
  readonly expectedPhase: AuthSessionPhaseForTest;
  readonly settleAfterSignal?: () => Promise<void>;
  readonly phaseAfterSettlement?: AuthSessionPhaseForTest;
  readonly assertAfterSettlement?: () => void;
}

type AuthSessionPhaseForTest = 'verified' | 'verifying' | 'retryable-error' | 'unauthenticated';

function getNavigationFailureSnapshot() {
  return {
    requestSequence: getCurrentSessionDecisionSequence(),
  };
}

async function prepareVerifiedSession() {
  vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
  renderSession();
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
}

async function prepareDuringRetry(): Promise<NavigationFailureSetup> {
  const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
  vi.mocked(userApi.getCurrentUser)
    .mockResolvedValueOnce(user(1))
    .mockReturnValueOnce(pending.promise);
  renderSession();
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  const snapshot = getNavigationFailureSnapshot();
  fireEvent.click(screen.getByText('retry'));
  await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
  expect(getCurrentSessionDecisionSequence()).toBe(snapshot.requestSequence);
  return {
    ...snapshot,
    expectedPhase: 'verifying',
    phaseAfterSettlement: 'verified',
    settleAfterSignal: async () => {
      await act(async () => pending.resolve(user(1)));
    },
  };
}

async function prepareAfterQuietSuccess(): Promise<NavigationFailureSetup> {
  const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
  vi.mocked(userApi.getCurrentUser)
    .mockResolvedValueOnce(user(1))
    .mockReturnValueOnce(pending.promise);
  renderSession();
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  const snapshot = getNavigationFailureSnapshot();
  await act(async () => {
    loseAndReturn();
    await Promise.resolve();
  });
  await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve(user(1)));
  await waitFor(() => expect(screen.getByTestId('check-pending')).toHaveTextContent('false'));
  expect(getCurrentSessionDecisionSequence()).toBe(snapshot.requestSequence + 1);
  return { ...snapshot, expectedPhase: 'verified' };
}

async function prepareDuringQuietCheck(): Promise<NavigationFailureSetup> {
  const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
  vi.mocked(userApi.getCurrentUser)
    .mockResolvedValueOnce(user(1))
    .mockReturnValueOnce(pending.promise);
  renderSession();
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  const snapshot = getNavigationFailureSnapshot();
  await act(async () => {
    loseAndReturn();
    await Promise.resolve();
  });
  await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
  expect(getCurrentSessionDecisionSequence()).toBe(snapshot.requestSequence);
  return {
    ...snapshot,
    expectedPhase: 'retryable-error',
    phaseAfterSettlement: 'retryable-error',
    settleAfterSignal: async () => {
      await act(async () => pending.resolve(user(2)));
    },
    assertAfterSettlement: () => {
      expect(screen.getByTestId('user')).toHaveTextContent('none');
    },
  };
}

async function prepareUnauthenticated(): Promise<NavigationFailureSetup> {
  await prepareVerifiedSession();
  const snapshot = getNavigationFailureSnapshot();
  fireEvent.click(screen.getByText('logout'));
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated'));
  expect(getCurrentSessionDecisionSequence()).toBe(snapshot.requestSequence + 1);
  return { ...snapshot, expectedPhase: 'unauthenticated' };
}

async function prepareFirstLoad(): Promise<NavigationFailureSetup> {
  const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
  vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(pending.promise);
  const requestSequence = getCurrentSessionDecisionSequence();
  renderSession();
  await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
  expect(getCurrentSessionDecisionSequence()).toBe(requestSequence);
  const snapshot = { requestSequence };
  return {
    ...snapshot,
    expectedPhase: 'verifying',
    phaseAfterSettlement: 'verified',
    settleAfterSignal: async () => {
      await act(async () => pending.resolve(user(1)));
    },
  };
}

async function prepareStrictMode(): Promise<NavigationFailureSetup> {
  vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
  renderSession(true);
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified'));
  return { ...getNavigationFailureSnapshot(), expectedPhase: 'retryable-error' };
}

const NAVIGATION_FAILURE_CASES = [
  { name: 'during Retry', prepare: prepareDuringRetry },
  { name: 'after a quiet success', prepare: prepareAfterQuietSuccess },
  { name: 'during a quiet check', prepare: prepareDuringQuietCheck },
  { name: 'while unauthenticated', prepare: prepareUnauthenticated },
  { name: 'during first load', prepare: prepareFirstLoad },
  { name: 'under StrictMode', prepare: prepareStrictMode },
] as const;

function PrivateQueryProbe({
  queryKey,
  queryFn,
}: {
  readonly queryKey: readonly unknown[];
  readonly queryFn: () => Promise<string>;
}) {
  useQuery({ queryKey, queryFn, staleTime: 5 * 60 * 1000, refetchOnMount: false });
  return null;
}

function SessionRefreshProbe({
  beforeRefresh,
  afterRefresh,
}: {
  beforeRefresh: () => void;
  afterRefresh: () => void;
}) {
  const session = useAuthSession();
  const registerBeforeAndAfterRefresh = session.registerBeforeAndAfterRefresh;
  useEffect(
    () =>
      registerBeforeAndAfterRefresh?.({
        beforeRefresh,
        afterRefresh: () => afterRefresh(),
      }),
    [afterRefresh, beforeRefresh, registerBeforeAndAfterRefresh]
  );
  return null;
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

describe('AuthSessionProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(userApi.getCurrentUser).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // @covers BUG-163.8
  it.each(NAVIGATION_FAILURE_CASES)(
    '$name navigation failure follows the current session decision',
    async ({ prepare }) => {
      const setup = await prepare();

      act(() => notifySessionNavigationCheckFailed(setup.requestSequence));

      expect(screen.getByTestId('phase')).toHaveTextContent(setup.expectedPhase);
      if (!setup.settleAfterSignal) return;

      await setup.settleAfterSignal();
      expect(screen.getByTestId('phase')).toHaveTextContent(
        setup.phaseAfterSettlement ?? setup.expectedPhase
      );
      setup.assertAfterSettlement?.();
    }
  );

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

  it('keeps a quiet return check pending until its request settles', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    const epoch = screen.getByTestId('epoch').textContent;

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => pending.resolve(user(1)));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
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

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');

    act(() => changeMarker('replace-silent-check'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => full.resolve(user(1)));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
    await act(async () => silent.resolve(user(2)));
    expect(screen.getByTestId('user')).toHaveTextContent('1');
  });

  it('shares one quiet check between focus and visibility events from the same return', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await act(async () => {
      setDocumentVisibility('hidden');
      window.dispatchEvent(new Event('focus'));
      setDocumentVisibility('visible');
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => pending.resolve(user(1)));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
  });

  it('restarts a quiet check after the window leaves and returns again', async () => {
    const first = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const second = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');

    await act(async () => first.resolve(user(2)));
    expect(screen.getByTestId('user')).toHaveTextContent('1');
    expect(screen.getByTestId('check-pending')).toHaveTextContent('true');
    await act(async () => second.resolve(user(1)));
    expect(screen.getByTestId('user')).toHaveTextContent('1');
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
  });

  it('refreshes only stale active private queries after the same user is confirmed', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const staleActive = vi.fn(async () => 'refreshed');
    const freshActive = vi.fn(async () => 'fresh');
    const staleInactive = vi.fn(async () => 'inactive');
    const old = Date.now() - 5 * 60 * 1000 - 1;
    await queryClient.fetchQuery({
      queryKey: ['notes', 1, 'list'],
      queryFn: staleInactive,
      staleTime: 5 * 60 * 1000,
    });
    queryClient.setQueryData(['tasks', 1, 'list'], 'old-task', { updatedAt: old });
    queryClient.setQueryData(['tags', 1], 'fresh-tag');
    queryClient.setQueryData(['notes', 1, 'list'], 'old-note', { updatedAt: old });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          <PrivateQueryProbe queryKey={['tasks', 1, 'list']} queryFn={staleActive} />
          <PrivateQueryProbe queryKey={['tags', 1]} queryFn={freshActive} />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    act(() => loseAndReturn());
    await waitFor(() => expect(screen.getByTestId('check-pending')).toHaveTextContent('true'));
    expect(staleActive).not.toHaveBeenCalled();
    expect(freshActive).not.toHaveBeenCalled();

    await act(async () => pending.resolve(user(1)));

    await waitFor(() => expect(staleActive).toHaveBeenCalledTimes(1));
    expect(freshActive).not.toHaveBeenCalled();
    expect(staleInactive).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['tasks', 1, 'list'])).toBe('refreshed');
    expect(queryClient.getQueryData(['notes', 1, 'list'])).toBe('old-note');
  });

  it('restarts an active pending private query after verification without refetching loaded data', async () => {
    const pendingCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const cancelledRequest = deferred<string>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pendingCheck.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pendingKey = ['notes', 1, 'detail', 22] as const;
    const loadedKey = ['notes', 1, 'list'] as const;
    const pendingQuery = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(cancelledRequest.promise)
      .mockResolvedValueOnce('Note detail after verification');
    const loadedQuery = vi.fn(async () => 'unneeded replacement');
    queryClient.setQueryData(loadedKey, 'already loaded note data');

    const tree = (showPrivateQueries: boolean) => (
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          {showPrivateQueries && (
            <>
              <PrivateQueryProbe queryKey={pendingKey} queryFn={pendingQuery} />
              <PrivateQueryProbe queryKey={loadedKey} queryFn={loadedQuery} />
            </>
          )}
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    const view = render(tree(false));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    view.rerender(tree(true));
    await waitFor(() => expect(pendingQuery).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(pendingKey)).toMatchObject({
        status: 'pending',
        fetchStatus: 'idle',
      })
    );
    expect(queryClient.getQueryData(loadedKey)).toBe('already loaded note data');

    await act(async () => pendingCheck.resolve(user(1)));

    await waitFor(() =>
      expect(queryClient.getQueryData(pendingKey)).toBe('Note detail after verification')
    );
    expect(pendingQuery).toHaveBeenCalledTimes(2);
    expect(loadedQuery).not.toHaveBeenCalled();
    await act(async () => cancelledRequest.resolve('late cancelled response'));
    expect(queryClient.getQueryData(pendingKey)).toBe('Note detail after verification');
  });

  it('does not restart an old owner private query after verification changes owners', async () => {
    const pendingCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const cancelledRequest = deferred<string>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pendingCheck.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const oldOwnerKey = ['tasks', 1, 'detail', 23] as const;
    const oldOwnerQuery = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(cancelledRequest.promise)
      .mockResolvedValueOnce('private data for the new owner');
    const tree = (showPrivateQuery: boolean) => (
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          {showPrivateQuery && <PrivateQueryProbe queryKey={oldOwnerKey} queryFn={oldOwnerQuery} />}
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    const view = render(tree(false));
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    view.rerender(tree(true));
    await waitFor(() => expect(oldOwnerQuery).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(queryClient.getQueryState(oldOwnerKey)).toMatchObject({ fetchStatus: 'idle' })
    );
    await act(async () => pendingCheck.resolve(user(2)));

    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('2'));
    expect(oldOwnerQuery).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(oldOwnerKey)).toBeUndefined();
    await act(async () => cancelledRequest.resolve('late old owner response'));
    expect(queryClient.getQueryData(oldOwnerKey)).toBeUndefined();
  });

  it('runs all registered refresh callbacks for the same confirmed return', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const beforeFocusRestore = vi.fn();
    const afterFocusRestore = vi.fn();
    const beforeNoteVersionCheck = vi.fn();
    const afterNoteVersionCheck = vi.fn();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          <SessionRefreshProbe
            beforeRefresh={beforeFocusRestore}
            afterRefresh={afterFocusRestore}
          />
          <SessionRefreshProbe
            beforeRefresh={beforeNoteVersionCheck}
            afterRefresh={afterNoteVersionCheck}
          />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));

    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => pending.resolve(user(1)));
    await waitFor(() => {
      expect(afterFocusRestore).toHaveBeenCalledOnce();
      expect(afterNoteVersionCheck).toHaveBeenCalledOnce();
    });
    expect(beforeFocusRestore).toHaveBeenCalledOnce();
    expect(beforeNoteVersionCheck).toHaveBeenCalledOnce();
  });

  it('confirms the session before an active private refetch settles', async () => {
    const pendingCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const pendingRefetch = deferred<string>();
    const refresh = vi.fn(() => pendingRefetch.promise);
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pendingCheck.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['tasks', 1, 'list'], 'stale-task', {
      updatedAt: Date.now() - 5 * 60 * 1000 - 1,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          <PrivateQueryProbe queryKey={['tasks', 1, 'list']} queryFn={refresh} />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => pendingCheck.resolve(user(1)));

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
  });

  it('starts another return check while the prior stale refetch remains pending', async () => {
    const firstCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const secondCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const pendingRefetch = deferred<string>();
    const refresh = vi.fn(() => pendingRefetch.promise);
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(firstCheck.promise)
      .mockReturnValueOnce(secondCheck.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['tasks', 1, 'list'], 'stale-task', {
      updatedAt: Date.now() - 5 * 60 * 1000 - 1,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <SessionState />
          <PrivateQueryProbe queryKey={['tasks', 1, 'list']} queryFn={refresh} />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => firstCheck.resolve(user(1)));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));

    act(() => loseAndReturn());
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    await act(async () => secondCheck.resolve(user(1)));

    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
    expect(screen.getByTestId('check-pending')).toHaveTextContent('false');
  });

  it('deduplicates the same marker and verifies again on resume', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    act(() => changeMarker('opaque-next'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    const epoch = screen.getByTestId('epoch').textContent;
    act(() => changeMarker('opaque-next'));
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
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
  it('quietly revalidates on focus when storage cannot be read', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch')).toHaveTextContent('1');
  });

  it.each(['empty', 'unreadable'] as const)(
    'quietly revalidates on an ordinary return when the session marker is %s',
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

      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });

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

  it('silently revalidates without an overlay after an ordinary return', async () => {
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

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
    expect(cancelQueries).toHaveBeenCalledWith({ queryKey: ['me'], exact: true });
    expect(cancelQueries).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(user(1)));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
  });

  it('cancels an in-flight current-user query before a quiet return check', async () => {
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

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(queryWasAbortedWhenSilentCheckStarted).toBe(true);
    await act(async () => silentCheck.resolve(user(1)));
    expect(queryWasAborted).toBe(true);
    await act(async () => staleMeQuery.resolve({ id: 9, email: 'stale@example.com' }));
    expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 1, email: '1@example.com' });
  });

  it('removes private data fetched during a quiet check when a different user is confirmed', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });
    const epoch = Number(screen.getByTestId('epoch').textContent);

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('user')).toHaveTextContent('1');
    harness.queryClient.setQueryData(['notes', 2, 'list'], { owner: 2 });
    await act(async () => pending.resolve(user(2)));

    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('user')).toHaveTextContent('2');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
    expect(harness.queryClient.getQueryData(['notes', 1])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['notes', 2, 'list'])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['me'])).toEqual({ id: 2, email: '2@example.com' });
    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
  });

  it('invalidates the verified owner when a quiet return check returns 401', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });
    const epoch = Number(screen.getByTestId('epoch').textContent);

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');

    await act(async () => pending.reject({ response: { status: 401 } }));

    expect(screen.getByTestId('phase')).toHaveTextContent('unauthenticated');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('1');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
    expect(harness.queryClient.getQueryData(['notes', 1])).toBeUndefined();
    expect(harness.queryClient.getQueryData(['me'])).toBeUndefined();
  });

  it('makes a quiet return failure retryable without entering verifying', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(pending.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    const epoch = Number(screen.getByTestId('epoch').textContent);

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');

    await act(async () => pending.reject(new Error('network')));

    expect(screen.getByTestId('phase')).toHaveTextContent('retryable-error');
    expect(screen.getByTestId('user')).toHaveTextContent('none');
    expect(screen.getByTestId('revision')).toHaveTextContent('0');
    expect(screen.getByTestId('epoch')).toHaveTextContent(String(epoch + 1));
  });

  it('ignores a stale quiet result after a newer full verification', async () => {
    const silent = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(silent.promise)
      .mockResolvedValueOnce(user(3));
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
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

  it('ignores a stale quiet result after logout', async () => {
    const silent = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(silent.promise);
    const harness = renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));
    harness.queryClient.setQueryData(['notes', 1], { owner: 1 });

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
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

  it('does not start a quiet check while a full verification is already in flight', async () => {
    const fullVerification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce(user(1))
      .mockReturnValueOnce(fullVerification.promise);
    renderSession();
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('1'));

    act(() => changeMarker('full-verification-started'));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('phase')).toHaveTextContent('verifying');

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2);
    await act(async () => fullVerification.resolve(user(1)));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
  });

  it('starts a full check when the marker changes during a window blur', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    act(() => window.dispatchEvent(new Event('blur')));
    localStorage.setItem(SESSION_MARKER_KEY, 'frame-marker-change');
    act(() => window.dispatchEvent(new Event('focus')));

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('starts a quiet check on focus after an ordinary window blur', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();
    const epoch = screen.getByTestId('epoch').textContent;

    const button = screen.getByText('retry');
    button.focus();
    expect(document.activeElement).toBe(button);
    act(() => window.dispatchEvent(new Event('blur')));
    act(() => window.dispatchEvent(new Event('focus')));

    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
    expect(screen.getByTestId('epoch').textContent).toBe(epoch);
  });

  it('starts a quiet check for each return event when no quiet check is running', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));

    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));

    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('confirmed')).toHaveTextContent('true'));
  });

  it('starts a quiet check on visibility resume after the document was hidden', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    act(() => window.dispatchEvent(new Event('blur')));
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    visibility = 'visible';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('phase')).toHaveTextContent('verified');
  });

  it('verifies changed markers received through storage while the window is unfocused', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue(user(1));
    renderSession();
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(1));
    await settleInitialVerification();

    act(() => window.dispatchEvent(new Event('blur')));
    act(() => changeMarker('storage-marker-change'));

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
