import { useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { useOptionalAuthSession } from '@/user/session/AuthSessionProvider';
import { findOpenModal, focusTargetSafely } from './focus';
import { PageFocusContext } from './PageFocusContext';
import type { PageArrival } from './PageFocusContext';

export function usePageFocusTarget(
  pagePathname: string,
  resolve: (arrival: PageArrival) => HTMLElement | null,
  ready = true
): void {
  const context = useContext(PageFocusContext);
  const session = useOptionalAuthSession();
  const registerTarget = context?.registerTarget;
  const claimedArrivalIdRef = useRef<number | null>(null);
  const resolveRef = useRef(resolve);
  const sessionReady =
    session === null || session.phase === 'verified' || session.phase === 'unauthenticated';
  const registeredResolve = useCallback((arrival: PageArrival) => resolveRef.current(arrival), []);

  useLayoutEffect(() => {
    resolveRef.current = resolve;
  }, [resolve]);

  useLayoutEffect(
    () => registerTarget?.(pagePathname, registeredResolve),
    [pagePathname, ready, registerTarget, registeredResolve]
  );

  useLayoutEffect(() => {
    const arrival = context?.pendingArrival;
    if (
      !context ||
      !arrival ||
      !ready ||
      !sessionReady ||
      arrival.to !== pagePathname ||
      claimedArrivalIdRef.current === arrival.id
    ) {
      return;
    }

    claimedArrivalIdRef.current = arrival.id;

    const activeElement = document.activeElement;
    if (activeElement !== document.body && activeElement?.isConnected) {
      context.consumeArrival(arrival.id);
      return;
    }

    const openModal = findOpenModal();
    const target = arrival.resolveOverride ? arrival.resolveOverride() : registeredResolve(arrival);
    if (openModal && target && !openModal.contains(target)) {
      context.consumeArrival(arrival.id);
      return;
    }

    focusTargetSafely(target, openModal);
    context.consumeArrival(arrival.id);
  }, [context, pagePathname, ready, registeredResolve, sessionReady]);
}

export function usePageFocus(): {
  /** Call the returned cleanup if this navigation is blocked or canceled. */
  readonly override: (resolve: () => HTMLElement | null) => () => void;
} {
  const context = useContext(PageFocusContext);
  if (!context) throw new Error('usePageFocus must be used inside PageFocusProvider');
  return { override: context.override };
}
