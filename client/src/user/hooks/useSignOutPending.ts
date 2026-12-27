import { useIsMutating } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { hasLogoutFailure } from '../logoutNavigation';
import { LOGOUT_MUTATION_KEY } from './useLogoutUser';

export function useSignOutPending(): boolean {
  const logoutPending = useIsMutating({ mutationKey: LOGOUT_MUTATION_KEY }) > 0;
  const isLoadingNavigation = useRouterState({ select: (state) => state.isLoading });

  return logoutPending || (hasLogoutFailure() && isLoadingNavigation);
}
