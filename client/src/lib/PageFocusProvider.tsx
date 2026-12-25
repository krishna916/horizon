import { useRouter, useRouterState } from '@tanstack/react-router';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PageFocusContext } from './PageFocusContext';
import type { PendingPageArrival } from './PageFocusContext';

interface PendingFocusOverride {
  readonly id: number;
  readonly resolve: () => HTMLElement | null;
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
  const arrivalIdRef = useRef(0);
  const navigationRevisionRef = useRef(0);
  const overrideIdRef = useRef(0);
  const overrideRef = useRef<PendingFocusOverride | null>(null);

  const getNavigationRevision = useCallback(() => navigationRevisionRef.current, []);

  const override = useCallback((resolve: () => HTMLElement | null) => {
    const overrideId = ++overrideIdRef.current;
    overrideRef.current = { id: overrideId, resolve };

    return () => {
      if (overrideRef.current?.id === overrideId) overrideRef.current = null;
    };
  }, []);

  const consumeArrival = useCallback((arrivalId: number) => {
    setPendingArrival((current) => (current?.id === arrivalId ? null : current));
  }, []);

  useLayoutEffect(() => {
    return router.subscribe('onBeforeLoad', ({ fromLocation, toLocation, pathChanged }) => {
      const resolveOverride = overrideRef.current?.resolve ?? null;
      overrideRef.current = null;
      if (!fromLocation || !pathChanged) return;

      navigationRevisionRef.current += 1;
      setPendingArrival({
        id: ++arrivalIdRef.current,
        from: fromLocation.pathname,
        to: toLocation.pathname,
        resolveOverride,
      });
    });
  }, [router]);

  const contextValue = useMemo(
    () => ({ pathname, pendingArrival, getNavigationRevision, override, consumeArrival }),
    [consumeArrival, getNavigationRevision, override, pathname, pendingArrival]
  );

  return <PageFocusContext.Provider value={contextValue}>{children}</PageFocusContext.Provider>;
}
