import { useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { useOptionalAuthSession } from '@/user/session/AuthSessionProvider';
import { findOpenModal, focusTargetSafely } from './focus';
import { PageFocusContext } from './PageFocusContext';
import type { PageArrival } from './PageFocusContext';

export function usePageFocusTarget(
  pagePathname: string | null,
  resolve: (arrival: PageArrival) => HTMLElement | null,
  ready = true
): void {
  const context = useContext(PageFocusContext);
  const session = useOptionalAuthSession();
  const registerTarget = context?.registerTarget;
  const claimedArrivalIdRef = useRef<number | null>(null);
  const resolveRef = useRef(resolve);
  const readyRef = useRef(ready);
  const sessionReady =
    session === null || session.phase === 'verified' || session.phase === 'unauthenticated';
  const registeredResolve = useCallback(
    (arrival: PageArrival) => (readyRef.current ? resolveRef.current(arrival) : null),
    []
  );

  useLayoutEffect(() => {
    resolveRef.current = resolve;
    readyRef.current = ready;
  }, [ready, resolve]);

  useLayoutEffect(() => {
    if (pagePathname === null) return;
    return registerTarget?.(pagePathname, registeredResolve);
  }, [pagePathname, ready, registerTarget, registeredResolve]);

  useLayoutEffect(() => {
    const arrival = context?.pendingArrival;
    if (
      !context ||
      pagePathname === null ||
      !arrival ||
      !ready ||
      !sessionReady ||
      arrival.to !== pagePathname ||
      claimedArrivalIdRef.current === arrival.id
    ) {
      return;
    }

    claimedArrivalIdRef.current = arrival.id;

    const openModal = findOpenModal();
    const activeElement = document.activeElement;
    if (
      activeElement !== document.body &&
      activeElement?.isConnected &&
      activeElement !== openModal
    ) {
      context.consumeArrival(arrival.id);
      return;
    }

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
