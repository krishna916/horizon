import { useRouter, useRouterState } from '@tanstack/react-router';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PageFocusContext } from './PageFocusContext';
import type { PageArrival, PendingPageArrival } from './PageFocusContext';
import { isNewNotePromotion, readHistoryLocationKey } from './pageFocusNavigation';

interface PendingFocusOverride {
  readonly id: number;
  readonly resolve: () => HTMLElement | null;
}

interface SeenLocation {
  readonly pathname: string;
  readonly historyKey: string | null;
}

interface RegisteredPageTarget {
  readonly id: number;
  readonly resolve: (arrival: PageArrival) => HTMLElement | null;
}

export function PageFocusProvider({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const pathname = useRouterState({
    select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname,
  });
  const [pendingArrival, setPendingArrival] = useState<PendingPageArrival | null>(() => {
    const resolvedPathname = router.state.resolvedLocation?.pathname;
    return resolvedPathname
      ? {
          id: 0,
          from: resolvedPathname,
          to: resolvedPathname,
          resolveOverride: null,
        }
      : null;
  });
  const pendingArrivalRef = useRef(pendingArrival);
  const arrivalIdRef = useRef(0);
  const navigationRevisionRef = useRef(0);
  const overrideIdRef = useRef(0);
  const overrideRef = useRef<PendingFocusOverride | null>(null);
  const lastSeenLocationRef = useRef<SeenLocation | null>(null);
  const targetRegistrationIdRef = useRef(0);
  const targetResolversRef = useRef(new Map<string, RegisteredPageTarget>());
  const [targetRevision, setTargetRevision] = useState(0);

  const getNavigationRevision = useCallback(() => navigationRevisionRef.current, []);

  const override = useCallback((resolve: () => HTMLElement | null) => {
    const overrideId = ++overrideIdRef.current;
    overrideRef.current = { id: overrideId, resolve };

    return () => {
      if (overrideRef.current?.id === overrideId) overrideRef.current = null;
    };
  }, []);

  const consumeArrival = useCallback((arrivalId: number) => {
    if (pendingArrivalRef.current?.id !== arrivalId) return;
    pendingArrivalRef.current = null;
    setPendingArrival(null);
  }, []);

  const registerTarget = useCallback(
    (targetPathname: string, resolve: (arrival: PageArrival) => HTMLElement | null) => {
      const registrationId = ++targetRegistrationIdRef.current;
      targetResolversRef.current.set(targetPathname, { id: registrationId, resolve });
      setTargetRevision((current) => current + 1);

      return () => {
        if (targetResolversRef.current.get(targetPathname)?.id !== registrationId) return;
        targetResolversRef.current.delete(targetPathname);
        setTargetRevision((current) => current + 1);
      };
    },
    []
  );

  const resolveCurrentTarget = useCallback(
    (from: string, preferredNoteId?: string | null) => {
      const registration = targetResolversRef.current.get(pathname);
      return registration?.resolve({ from, to: pathname, preferredNoteId }) ?? null;
    },
    [pathname]
  );

  useLayoutEffect(() => {
    const currentLocation = router.state.resolvedLocation ?? router.state.location;
    lastSeenLocationRef.current = {
      pathname: currentLocation.pathname,
      historyKey: readHistoryLocationKey(currentLocation.state),
    };

    return router.subscribe('onBeforeLoad', ({ toLocation }) => {
      const previousLocation = lastSeenLocationRef.current;
      const nextLocation = {
        pathname: toLocation.pathname,
        historyKey: readHistoryLocationKey(toLocation.state),
      };
      lastSeenLocationRef.current = nextLocation;

      const resolveOverride = overrideRef.current?.resolve ?? null;
      overrideRef.current = null;
      if (!previousLocation) {
        pendingArrivalRef.current = null;
        setPendingArrival(null);
        return;
      }
      if (previousLocation.pathname === nextLocation.pathname) {
        if (pendingArrivalRef.current?.to !== nextLocation.pathname) {
          pendingArrivalRef.current = null;
          setPendingArrival(null);
        }
        return;
      }
      if (
        isNewNotePromotion(
          previousLocation.pathname,
          nextLocation.pathname,
          toLocation.state,
          previousLocation.historyKey
        )
      ) {
        pendingArrivalRef.current = null;
        setPendingArrival(null);
        return;
      }

      navigationRevisionRef.current += 1;
      const arrival = {
        id: ++arrivalIdRef.current,
        from: previousLocation.pathname,
        to: nextLocation.pathname,
        resolveOverride,
      };
      pendingArrivalRef.current = arrival;
      setPendingArrival(arrival);
    });
  }, [router]);

  const contextValue = useMemo(
    () => ({
      pathname,
      pendingArrival,
      targetRevision,
      getNavigationRevision,
      registerTarget,
      resolveCurrentTarget,
      override,
      consumeArrival,
    }),
    [
      consumeArrival,
      getNavigationRevision,
      override,
      pathname,
      pendingArrival,
      registerTarget,
      resolveCurrentTarget,
      targetRevision,
    ]
  );

  return <PageFocusContext.Provider value={contextValue}>{children}</PageFocusContext.Provider>;
}
