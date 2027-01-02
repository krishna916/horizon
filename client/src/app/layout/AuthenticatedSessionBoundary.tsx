import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { useSessionReturnFocus } from '@/user/session/useSessionReturnFocus';
import { Button } from '@/components/ui/button';
import { SessionPrivatePortalContext } from '@/user/session/SessionPrivatePortalContext';
import { discardActiveTaskDrafts } from '@/task/TaskDraftNavigationGuard';

export function AuthenticatedSessionBoundary({ children }: { readonly children: ReactNode }) {
  const { phase, verifySession } = useAuthSession();
  const { privateContentRef, retryButtonRef } = useSessionReturnFocus();
  const navigate = useNavigate();
  const privateContentHidden = phase !== 'verified';
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const setPrivateContentElement = useCallback(
    (element: HTMLDivElement | null) => {
      privateContentRef.current = element;
      setPortalContainer(element);
    },
    [privateContentRef]
  );
  const portalContext = useMemo(
    () => ({ portalContainer, privateContentHidden }),
    [portalContainer, privateContentHidden]
  );

  useEffect(() => {
    if (phase === 'unauthenticated') {
      discardActiveTaskDrafts();
      void navigate({ to: '/login', replace: true });
    }
  }, [navigate, phase]);

  return (
    <>
      <div
        ref={setPrivateContentElement}
        data-testid="private-content"
        aria-hidden={privateContentHidden}
        inert={privateContentHidden ? true : undefined}
        className={privateContentHidden ? 'invisible pointer-events-none' : undefined}
      >
        <SessionPrivatePortalContext.Provider value={portalContext}>
          {children}
        </SessionPrivatePortalContext.Provider>
      </div>
      {phase === 'verifying' && (
        <output className="pointer-events-auto fixed inset-0 z-(--z-session-screen) flex items-center justify-center bg-background">
          Verifying session…
        </output>
      )}
      {phase === 'retryable-error' && (
        <div className="pointer-events-auto fixed inset-0 z-(--z-session-screen) flex flex-col items-center justify-center gap-3 bg-background px-6 text-center">
          <p role="alert">We couldn't verify your session. Your private content is hidden.</p>
          <Button
            ref={retryButtonRef}
            type="button"
            variant="outline"
            onClick={() => void verifySession()}
          >
            Retry session verification
          </Button>
        </div>
      )}
      {phase === 'unauthenticated' && (
        <output className="pointer-events-auto fixed inset-0 z-(--z-session-screen) flex items-center justify-center bg-background">
          Your session has ended. Redirecting to Login…
        </output>
      )}
    </>
  );
}
