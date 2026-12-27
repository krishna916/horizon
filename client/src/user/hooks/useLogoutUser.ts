import { useMutation } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { userApi } from '../api';
import { useAuthSession } from '../session/AuthSessionProvider';
import { publishSessionMarker } from '../session/sessionMarker';

export const LOGOUT_MUTATION_KEY = ['auth', 'logout'] as const;

export const useLogoutUser = () => {
  const { acceptLocalLogout } = useAuthSession();
  return useMutation<void, AxiosError>({
    mutationKey: LOGOUT_MUTATION_KEY,
    mutationFn: async () => {
      await userApi.logout();
    },
    onSuccess: () => {
      acceptLocalLogout();
      publishSessionMarker('logout');
    },
  });
};
