/* eslint-disable react-refresh/only-export-components */
import { useQueryClient } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { userApi } from '../api';
import type { CurrentUserResponse } from '../types';
import { isExplicitLogoutMarker, readSessionMarker, SESSION_MARKER_KEY } from './sessionMarker';
import {
  setCurrentOwnerRevision,
  setCurrentSessionEpoch,
  getCurrentSessionDecisionSequence,
  recordSessionCheckDecision,
  subscribeToSessionNavigationCheckFailed,
  subscribeToSessionUnauthorized,
} from './sessionRuntime';

export type AuthSessionPhase = 'verified' | 'verifying' | 'retryable-error' | 'unauthenticated';

interface AuthSessionValue {
  phase: AuthSessionPhase;
  sessionCheckPending: boolean;
  verifiedUserId: number | null;
  ownerRevision: number;
  epoch: number;
  explicitLogoutRevision: number;
  verifySession: () => Promise<void>;
  acceptLocalAuthentication: (user: CurrentUserResponse) => void;
  acceptLocalLogout: () => void;
  isCurrentSessionConfirmed: () => boolean;
  registerBeforeVerification?: (capture: () => void) => () => void;
  registerBeforeAndAfterRefresh?: (callbacks: SessionRefreshCallbacks) => () => void;
}

interface BeforeVerificationCapture {
  readonly id: number;
  readonly capture: () => void;
}

interface SessionRefreshCallbacks {
  readonly beforeRefresh?: () => void;
  readonly afterRefresh: (isCurrentRefresh: () => boolean) => void;
}

interface RegisteredSessionRefreshCallbacks {
  readonly id: number;
  readonly callbacks: SessionRefreshCallbacks;
}

interface AuthSessionState {
  phase: AuthSessionPhase;
  sessionCheckPending: boolean;
  userId: number | null;
  ownerRevision: number;
  epoch: number;
}

function matchesVerifiedUser(current: AuthSessionState, userId: number): boolean {
  return current.phase === 'verified' && current.userId === userId;
}

const AuthSessionContext = createContext<AuthSessionValue | null>(null);

function isUnauthorized(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('response' in error)) return false;
  const response = error.response;
  return (
    !!response && typeof response === 'object' && 'status' in response && response.status === 401
  );
}

function isPrivateQuery(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === 'tasks' || queryKey[0] === 'tags' || queryKey[0] === 'notes';
}

export function AuthSessionProvider({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthSessionState>({
    phase: 'verifying',
    sessionCheckPending: false,
    userId: null,
    ownerRevision: 0,
    epoch: 0,
  });
  const [explicitLogoutRevision, setExplicitLogoutRevision] = useState(0);
  const explicitLogoutRevisionRef = useRef(0);
  const stateRef = useRef(state);
  const generationRef = useRef(0);
  const lastMarkerRef = useRef(readSessionMarker());
  const leftDuringSilentCheckRef = useRef(false);
  const silentCheckRef = useRef<number | null>(null);
  const lastVerifiedUserIdRef = useRef<number | null>(null);
  const inFlightRef = useRef<{ generation: number; promise: Promise<void> } | null>(null);
  const beforeVerificationCaptureIdRef = useRef(0);
  const beforeVerificationCaptureRef = useRef<BeforeVerificationCapture | null>(null);
  const sessionRefreshCallbackIdRef = useRef(0);
  const sessionRefreshCallbacksRef = useRef(new Map<number, RegisteredSessionRefreshCallbacks>());

  const updateState = useCallback((next: AuthSessionState) => {
    stateRef.current = next;
    setCurrentSessionEpoch(next.epoch);
    setCurrentOwnerRevision(next.ownerRevision);
    setState(next);
  }, []);

  const isCurrentSessionConfirmed = useCallback(
    () => stateRef.current.phase === 'verified' && !stateRef.current.sessionCheckPending,
    []
  );

  const signalExplicitLogout = useCallback(() => {
    explicitLogoutRevisionRef.current += 1;
    setExplicitLogoutRevision(explicitLogoutRevisionRef.current);
  }, []);

  const registerBeforeVerification = useCallback((capture: () => void) => {
    const id = ++beforeVerificationCaptureIdRef.current;
    beforeVerificationCaptureRef.current = { id, capture };
    return () => {
      if (beforeVerificationCaptureRef.current?.id === id) {
        beforeVerificationCaptureRef.current = null;
      }
    };
  }, []);

  const registerBeforeAndAfterRefresh = useCallback((callbacks: SessionRefreshCallbacks) => {
    const id = ++sessionRefreshCallbackIdRef.current;
    const registration = { id, callbacks };
    sessionRefreshCallbacksRef.current.set(id, registration);
    return () => {
      sessionRefreshCallbacksRef.current.delete(id);
    };
  }, []);

  const startStalePrivateRefresh = useCallback(
    (generation: number, user: CurrentUserResponse) => {
      updateState({ ...stateRef.current, sessionCheckPending: false });
      const refreshRegistrations = [...sessionRefreshCallbacksRef.current.values()];
      for (const registration of refreshRegistrations) {
        try {
          registration.callbacks.beforeRefresh?.();
        } catch {
          // Focus capture must not turn a confirmed session into a failed check.
        }
      }

      const isCurrentRefresh = (registration: RegisteredSessionRefreshCallbacks) =>
        generation === generationRef.current &&
        stateRef.current.phase === 'verified' &&
        stateRef.current.userId === user.id &&
        lastVerifiedUserIdRef.current === user.id &&
        sessionRefreshCallbacksRef.current.get(registration.id) === registration;
      const finishRefresh = () => {
        for (const registration of refreshRegistrations) {
          const isCurrentRegistration = () => isCurrentRefresh(registration);
          if (!isCurrentRegistration()) continue;
          try {
            registration.callbacks.afterRefresh(isCurrentRegistration);
          } catch {
            // Refresh callbacks must not affect session state.
          }
        }
      };
      void Promise.resolve()
        .then(() =>
          queryClient.refetchQueries({
            type: 'active',
            stale: true,
            predicate: (query) => isPrivateQuery(query.queryKey),
          })
        )
        .then(finishRefresh, finishRefresh);
    },
    [queryClient, updateState]
  );

  const acceptVerifiedUser = useCallback(
    (user: CurrentUserResponse, epoch: number) => {
      recordSessionCheckDecision();
      const priorOwnerId = lastVerifiedUserIdRef.current;
      const ownerRevision =
        priorOwnerId !== null && priorOwnerId !== user.id
          ? stateRef.current.ownerRevision + 1
          : stateRef.current.ownerRevision;

      queryClient.setQueryData(['me'], user);
      if (priorOwnerId !== null && priorOwnerId !== user.id) {
        queryClient.removeQueries({ predicate: (query) => isPrivateQuery(query.queryKey) });
      }

      lastVerifiedUserIdRef.current = user.id;
      updateState({
        phase: 'verified',
        sessionCheckPending: false,
        userId: user.id,
        ownerRevision,
        epoch,
      });
    },
    [queryClient, updateState]
  );

  const handleVerificationFailure = useCallback(
    (error: unknown, epoch: number) => {
      recordSessionCheckDecision();
      if (isUnauthorized(error)) {
        const hadVerifiedOwner = lastVerifiedUserIdRef.current !== null;
        lastVerifiedUserIdRef.current = null;
        queryClient.removeQueries({ queryKey: ['me'], exact: true });
        queryClient.removeQueries({ predicate: (query) => isPrivateQuery(query.queryKey) });
        updateState({
          phase: 'unauthenticated',
          sessionCheckPending: false,
          userId: null,
          ownerRevision: stateRef.current.ownerRevision + (hadVerifiedOwner ? 1 : 0),
          epoch,
        });
      } else {
        updateState({
          phase: 'retryable-error',
          sessionCheckPending: false,
          userId: null,
          ownerRevision: stateRef.current.ownerRevision,
          epoch,
        });
      }
    },
    [queryClient, updateState]
  );

  const finishSilentCheck = useCallback(
    (generation: number) => {
      if (silentCheckRef.current === generation) {
        silentCheckRef.current = null;
        leftDuringSilentCheckRef.current = false;
        if (generationRef.current === generation && stateRef.current.sessionCheckPending) {
          updateState({ ...stateRef.current, sessionCheckPending: false });
        }
      }
    },
    [updateState]
  );

  const verifySession = useCallback(
    async (cancelCurrentUserQuery = true): Promise<void> => {
      const generation = ++generationRef.current;
      silentCheckRef.current = null;
      leftDuringSilentCheckRef.current = false;
      const previous = stateRef.current;
      if (previous.phase === 'verified') beforeVerificationCaptureRef.current?.capture();
      const epoch = previous.epoch + 1;
      updateState({
        ...previous,
        phase: 'verifying',
        sessionCheckPending: true,
        userId: null,
        epoch,
      });

      const cancelQueries = Promise.all([
        ...(cancelCurrentUserQuery
          ? [queryClient.cancelQueries({ queryKey: ['me'], exact: true })]
          : []),
        queryClient.cancelQueries({ predicate: (query) => isPrivateQuery(query.queryKey) }),
      ]);

      const promise = (async () => {
        try {
          await cancelQueries;
          if (generation !== generationRef.current) return;
          const response = await userApi.getCurrentUser();
          if (generation !== generationRef.current) return;
          acceptVerifiedUser(response.data, epoch);
          void queryClient.refetchQueries({
            type: 'active',
            predicate: (query) =>
              isPrivateQuery(query.queryKey) &&
              query.state.status === 'pending' &&
              query.state.fetchStatus === 'idle',
          });
        } catch (error) {
          if (generation !== generationRef.current) return;
          handleVerificationFailure(error, epoch);
        } finally {
          if (inFlightRef.current?.generation === generation) inFlightRef.current = null;
        }
      })();
      inFlightRef.current = { generation, promise };
      return promise;
    },
    [acceptVerifiedUser, handleVerificationFailure, queryClient, updateState]
  );

  const revalidateSessionSilently = useCallback(
    async (restart = false): Promise<void> => {
      if (inFlightRef.current || (silentCheckRef.current !== null && !restart)) return;

      const generation = ++generationRef.current;
      silentCheckRef.current = generation;
      leftDuringSilentCheckRef.current = false;
      if (!stateRef.current.sessionCheckPending) {
        updateState({ ...stateRef.current, sessionCheckPending: true });
      }
      try {
        await queryClient.cancelQueries({ queryKey: ['me'], exact: true });
        if (generation !== generationRef.current) return;

        const response = await userApi.getCurrentUser();
        if (generation !== generationRef.current) return;

        const current = stateRef.current;
        if (
          matchesVerifiedUser(current, response.data.id) &&
          lastVerifiedUserIdRef.current === response.data.id
        ) {
          recordSessionCheckDecision();
          queryClient.setQueryData(['me'], response.data);
          startStalePrivateRefresh(generation, response.data);
          return;
        }

        acceptVerifiedUser(response.data, current.epoch + 1);
      } catch (error) {
        if (generation !== generationRef.current) return;
        if (!isUnauthorized(error)) beforeVerificationCaptureRef.current?.capture();
        handleVerificationFailure(error, stateRef.current.epoch + 1);
      } finally {
        finishSilentCheck(generation);
      }
    },
    [
      acceptVerifiedUser,
      handleVerificationFailure,
      queryClient,
      startStalePrivateRefresh,
      finishSilentCheck,
      updateState,
    ]
  );

  const acceptLocalAuthentication = useCallback(
    (user: CurrentUserResponse) => {
      recordSessionCheckDecision();
      const previous = stateRef.current;
      const priorOwnerId = lastVerifiedUserIdRef.current;
      const changedOwner = priorOwnerId !== null && priorOwnerId !== user.id;
      generationRef.current += 1;
      silentCheckRef.current = null;
      leftDuringSilentCheckRef.current = false;
      inFlightRef.current = null;
      void queryClient.cancelQueries({ queryKey: ['me'], exact: true });
      if (changedOwner) {
        queryClient.removeQueries({ predicate: (query) => isPrivateQuery(query.queryKey) });
      }
      lastVerifiedUserIdRef.current = user.id;
      inFlightRef.current = null;
      queryClient.setQueryData(['me'], user);
      lastMarkerRef.current = readSessionMarker();
      updateState({
        phase: 'verified',
        sessionCheckPending: false,
        userId: user.id,
        ownerRevision: previous.ownerRevision + (changedOwner ? 1 : 0),
        epoch: previous.epoch + 1,
      });
    },
    [queryClient, updateState]
  );

  const acceptLocalLogout = useCallback(() => {
    recordSessionCheckDecision();
    const previous = stateRef.current;
    generationRef.current += 1;
    silentCheckRef.current = null;
    leftDuringSilentCheckRef.current = false;
    lastVerifiedUserIdRef.current = null;
    signalExplicitLogout();
    inFlightRef.current = null;
    queryClient.removeQueries({ queryKey: ['me'], exact: true });
    queryClient.removeQueries({ predicate: (query) => isPrivateQuery(query.queryKey) });
    lastMarkerRef.current = readSessionMarker();
    updateState({
      phase: 'unauthenticated',
      sessionCheckPending: false,
      userId: null,
      ownerRevision: previous.ownerRevision + (previous.userId === null ? 0 : 1),
      epoch: previous.epoch + 1,
    });
  }, [queryClient, signalExplicitLogout, updateState]);

  const handleProtectedUnauthorized = useCallback(
    (requestEpoch: number) => {
      const previous = stateRef.current;
      if (requestEpoch !== previous.epoch || previous.phase !== 'verified') return;

      recordSessionCheckDecision();
      generationRef.current += 1;
      silentCheckRef.current = null;
      leftDuringSilentCheckRef.current = false;
      lastVerifiedUserIdRef.current = null;
      inFlightRef.current = null;
      queryClient.removeQueries({ queryKey: ['me'], exact: true });
      queryClient.removeQueries({ predicate: (query) => isPrivateQuery(query.queryKey) });
      updateState({
        phase: 'unauthenticated',
        sessionCheckPending: false,
        userId: null,
        ownerRevision: previous.ownerRevision + (previous.userId === null ? 0 : 1),
        epoch: previous.epoch + 1,
      });
    },
    [queryClient, updateState]
  );

  const handleNavigationCheckFailed = useCallback(
    (requestSequence: number) => {
      const previous = stateRef.current;
      if (
        previous.phase !== 'verified' ||
        getCurrentSessionDecisionSequence() !== requestSequence
      ) {
        return;
      }

      flushSync(() => {
        try {
          beforeVerificationCaptureRef.current?.capture();
        } catch {
          // Focus capture must not leave an unconfirmed page visible.
        }
        generationRef.current += 1;
        silentCheckRef.current = null;
        leftDuringSilentCheckRef.current = false;
        inFlightRef.current = null;
        recordSessionCheckDecision();
        updateState({
          phase: 'retryable-error',
          sessionCheckPending: false,
          userId: null,
          ownerRevision: previous.ownerRevision,
          epoch: previous.epoch + 1,
        });
      });
    },
    [updateState]
  );

  useEffect(() => {
    const observeMarker = (marker: string | null) => {
      if (marker === lastMarkerRef.current) return false;
      lastMarkerRef.current = marker;
      if (isExplicitLogoutMarker(marker)) signalExplicitLogout();
      void verifySession();
      return true;
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_MARKER_KEY || event.newValue === null) return;
      observeMarker(event.newValue);
    };
    const markWindowLeave = () => {
      if (silentCheckRef.current !== null) leftDuringSilentCheckRef.current = true;
    };
    const handleResume = () => {
      const marker = readSessionMarker();
      const markerChanged = observeMarker(marker);
      if (markerChanged) return;
      if (inFlightRef.current) return;

      if (stateRef.current.phase === 'verified') {
        const restart = silentCheckRef.current !== null && leftDuringSilentCheckRef.current;
        if (silentCheckRef.current !== null && !restart) return;
        void revalidateSessionSilently(restart);
        return;
      }
      void verifySession();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        markWindowLeave();
        return;
      }
      if (document.visibilityState === 'visible') handleResume();
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('blur', markWindowLeave);
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleVisibility);
    const unsubscribeUnauthorized = subscribeToSessionUnauthorized(handleProtectedUnauthorized);
    const unsubscribeNavigationCheckFailure = subscribeToSessionNavigationCheckFailed(
      handleNavigationCheckFailed
    );
    void verifySession(false);

    return () => {
      unsubscribeUnauthorized();
      unsubscribeNavigationCheckFailure();
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('blur', markWindowLeave);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    handleNavigationCheckFailed,
    handleProtectedUnauthorized,
    revalidateSessionSilently,
    signalExplicitLogout,
    verifySession,
  ]);

  const value = useMemo<AuthSessionValue>(
    () => ({
      phase: state.phase,
      sessionCheckPending: state.sessionCheckPending,
      verifiedUserId: state.phase === 'verified' ? state.userId : null,
      ownerRevision: state.ownerRevision,
      epoch: state.epoch,
      explicitLogoutRevision,
      verifySession,
      acceptLocalAuthentication,
      acceptLocalLogout,
      isCurrentSessionConfirmed,
      registerBeforeVerification,
      registerBeforeAndAfterRefresh,
    }),
    [
      state,
      explicitLogoutRevision,
      verifySession,
      acceptLocalAuthentication,
      acceptLocalLogout,
      isCurrentSessionConfirmed,
      registerBeforeVerification,
      registerBeforeAndAfterRefresh,
    ]
  );

  return <AuthSessionContext.Provider value={value}>{children}</AuthSessionContext.Provider>;
}

export function useAuthSession(): AuthSessionValue {
  const value = useContext(AuthSessionContext);
  if (!value) throw new Error('useAuthSession must be used within AuthSessionProvider.');
  return value;
}

export function useOptionalAuthSession(): AuthSessionValue | null {
  return useContext(AuthSessionContext);
}
