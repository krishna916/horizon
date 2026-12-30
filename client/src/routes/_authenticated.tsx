import type { QueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { isAxiosError } from 'axios';
import { AppShell } from '@/app/layout/AppShell';
import { userApi } from '@/user/api';
import {
  getCurrentSessionDecisionSequence,
  notifySessionNavigationCheckFailed,
  SESSION_NAVIGATION_CHECK_QUERY_KEY,
} from '@/user/session/sessionRuntime';

type NavigationUser = Awaited<ReturnType<typeof userApi.getCurrentUser>>['data'];

type NavigationCheckResult =
  | { readonly type: 'success'; readonly user: NavigationUser; readonly decisionSequence: number }
  | { readonly type: 'failure'; readonly error: unknown; readonly decisionSequence: number }
  | { readonly type: 'aborted' };

function isAuthorizationFailure(error: unknown): boolean {
  return isAxiosError(error) && (error.response?.status === 401 || error.response?.status === 403);
}

function fetchNavigationUser(
  queryClient: QueryClient,
  decisionSequence: number
): Promise<NavigationUser> {
  return queryClient.fetchQuery({
    queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, decisionSequence],
    queryFn: async () => {
      const response = await userApi.getCurrentUser();
      return response.data;
    },
    retry: (failureCount, error) => failureCount < 1 && !isAuthorizationFailure(error),
    staleTime: 0,
    gcTime: 1_000,
  });
}

async function runNavigationCheck(
  queryClient: QueryClient,
  signal: AbortSignal,
  requestSequence: number
): Promise<NavigationCheckResult> {
  try {
    const user = await fetchNavigationUser(queryClient, requestSequence);
    if (signal.aborted) return { type: 'aborted' };
    return {
      type: 'success',
      user,
      decisionSequence: getCurrentSessionDecisionSequence(),
    };
  } catch (error) {
    if (signal.aborted) return { type: 'aborted' };
    return {
      type: 'failure',
      error,
      decisionSequence: getCurrentSessionDecisionSequence(),
    };
  }
}

function getRetrySequence(
  attempt: number,
  requestSequence: number,
  resultSequence: number
): number | null {
  if (attempt !== 0 || requestSequence === resultSequence) return null;
  return resultSequence;
}

function handleSuccessfulNavigationCheck(
  queryClient: QueryClient,
  result: Extract<NavigationCheckResult, { readonly type: 'success' }>,
  attempt: number,
  requestSequence: number
): number | null {
  if (result.decisionSequence !== requestSequence) {
    return getRetrySequence(attempt, requestSequence, result.decisionSequence);
  }
  queryClient.setQueryData(['me'], result.user);
  return null;
}

function handleFailedNavigationCheck(
  result: Extract<NavigationCheckResult, { readonly type: 'failure' }>,
  attempt: number,
  requestSequence: number
): number | null {
  const retrySequence = getRetrySequence(attempt, requestSequence, result.decisionSequence);
  if (isAuthorizationFailure(result.error)) {
    if (retrySequence !== null) return retrySequence;
    throw redirect({ to: '/login' });
  }
  if (result.decisionSequence !== requestSequence) return null;
  notifySessionNavigationCheckFailed(requestSequence);
  return null;
}

async function verifyNavigationSession(
  queryClient: QueryClient,
  signal: AbortSignal
): Promise<void> {
  let requestSequence = getCurrentSessionDecisionSequence();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal.aborted) return;
    const result = await runNavigationCheck(queryClient, signal, requestSequence);
    if (result.type === 'aborted') return;

    const nextSequence =
      result.type === 'success'
        ? handleSuccessfulNavigationCheck(queryClient, result, attempt, requestSequence)
        : handleFailedNavigationCheck(result, attempt, requestSequence);
    if (nextSequence === null) return;
    requestSequence = nextSequence;
  }
}

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ context, abortController }) => {
    await verifyNavigationSession(context.queryClient, abortController.signal);
  },
  component: AppShell,
});
