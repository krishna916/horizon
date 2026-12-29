import { useQuery } from '@tanstack/react-query';
import { useOptionalAuthSession } from '@/user/session/AuthSessionProvider';
import { taskApi } from './api';

export function useTaskList(userId: number | undefined) {
  const authSession = useOptionalAuthSession();
  return useQuery({
    queryKey: ['tasks', userId],
    queryFn: async () => {
      const response = await taskApi.list();
      return response.data;
    },
    enabled: userId !== undefined && (authSession === null || authSession.phase === 'verified'),
    refetchOnWindowFocus: false,
  });
}
