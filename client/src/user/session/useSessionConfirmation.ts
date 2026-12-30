import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import type { CurrentUserResponse } from '../types';
import { useOptionalAuthSession } from './AuthSessionProvider';
import { SESSION_NAVIGATION_CHECK_QUERY_KEY } from './sessionRuntime';

interface SessionConfirmation {
  readonly confirmed: boolean;
  readonly isConfirmedFor: (userId: number) => boolean;
}

export function useSessionConfirmation(): SessionConfirmation {
  const queryClient = useQueryClient();
  const session = useOptionalAuthSession();
  const currentUserFetching = useIsFetching({ queryKey: ['me'], exact: true });
  const navigationCheckFetching = useIsFetching({ queryKey: SESSION_NAVIGATION_CHECK_QUERY_KEY });
  const subscribeToCurrentUser = useCallback(
    (onStoreChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey.length === 1 && event.query.queryKey[0] === 'me') {
          onStoreChange();
        }
      }),
    [queryClient]
  );
  const getCurrentUserState = useCallback(
    () => queryClient.getQueryState<CurrentUserResponse>(['me']),
    [queryClient]
  );
  const query = useSyncExternalStore(
    subscribeToCurrentUser,
    getCurrentUserState,
    getCurrentUserState
  );
  const phaseConfirmed = session === null || session.phase === 'verified';
  const confirmed =
    currentUserFetching === 0 &&
    navigationCheckFetching === 0 &&
    query?.status === 'success' &&
    phaseConfirmed &&
    !session?.sessionCheckPending;

  const isConfirmedFor = useCallback(
    (userId: number): boolean => {
      const currentQuery = queryClient.getQueryState<CurrentUserResponse>(['me']);
      const currentSession = session;
      return (
        queryClient.isFetching({ queryKey: ['me'], exact: true }) === 0 &&
        queryClient.isFetching({ queryKey: SESSION_NAVIGATION_CHECK_QUERY_KEY }) === 0 &&
        currentQuery?.status === 'success' &&
        currentQuery.data?.id === userId &&
        (currentSession === null || currentSession.isCurrentSessionConfirmed())
      );
    },
    [queryClient, session]
  );

  return { confirmed, isConfirmedFor };
}
