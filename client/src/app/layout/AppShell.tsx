import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useNavigate, useRouter } from '@tanstack/react-router';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { useCurrentUser } from '@/user/hooks/useCurrentUser';
import { useLogoutUser } from '@/user/hooks/useLogoutUser';
import {
  beginLogoutNavigation,
  consumeLogoutFailure,
  isCurrentLogoutNavigation,
  saveLogoutFailure,
} from '@/user/logoutNavigation';
import { useShellLayout } from './useShellLayout';
import { AppSidebar } from './AppSidebar';
import { AppHeader } from './AppHeader';
import { AppContent } from './AppContent';
import { AuthenticatedSessionBoundary } from './AuthenticatedSessionBoundary';
import { ShellNavigationContext } from '@/lib/ShellNavigationContext';

export function AppShell() {
  const { phase, verifiedUserId, ownerRevision } = useAuthSession();
  const { data: user } = useCurrentUser();
  const { mutateAsync: logout, isPending: logoutPending } = useLogoutUser();
  const layout = useShellLayout();
  const { drawerOpen, closeDrawer } = layout;
  const shellNavigation = useMemo(() => ({ drawerOpen, closeDrawer }), [drawerOpen, closeDrawer]);
  const navigate = useNavigate();
  const router = useRouter();
  const navigationTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [navigationPortalContainer, setNavigationPortalContainer] = useState<HTMLDivElement | null>(
    null
  );
  const ownerKey =
    phase === 'verified' && verifiedUserId !== null ? `${ownerRevision}:${verifiedUserId}` : null;
  const currentOwnerKeyRef = useRef(ownerKey);
  const [logoutAnnouncement, setLogoutAnnouncement] = useState<{
    readonly ownerKey: string;
    readonly message: string;
  } | null>(null);
  const failureConsumedRef = useRef(false);

  useLayoutEffect(() => {
    currentOwnerKeyRef.current = ownerKey;
  }, [ownerKey]);

  useEffect(() => {
    if (ownerKey === null || failureConsumedRef.current) return;
    failureConsumedRef.current = true;

    const message = consumeLogoutFailure();
    if (message === null) return;

    queueMicrotask(() => {
      if (currentOwnerKeyRef.current === ownerKey) {
        setLogoutAnnouncement({ ownerKey, message });
      }
    });
  }, [ownerKey]);

  const logoutError = ownerKey === logoutAnnouncement?.ownerKey ? logoutAnnouncement.message : null;

  const clearLogoutError = () => setLogoutAnnouncement(null);

  const handleLogout = async () => {
    const logoutNavigation = beginLogoutNavigation();
    clearLogoutError();
    try {
      await navigate({ to: '/login' });
      if (!isCurrentLogoutNavigation(logoutNavigation)) return;
      if (router.state.location.pathname !== '/login') return;
      try {
        await logout();
      } catch (_error) {
        saveLogoutFailure();
        router.history.back();
      }
    } catch (_error) {
      // Navigation errors leave the current route in place.
    }
  };

  const handleDrawerOpenChange = (open: boolean) => {
    if (open) layout.openDrawer();
    else layout.closeDrawer();
  };

  return (
    <AuthenticatedSessionBoundary>
      <div className="flex h-dvh w-full min-w-0 overflow-hidden bg-background text-foreground antialiased font-sans">
        <AppSidebar
          band={layout.band}
          mode={layout.mode}
          user={ownerKey === null || user?.id !== verifiedUserId ? undefined : user}
          logoutError={logoutError}
          logoutPending={logoutPending}
          onClearLogoutError={clearLogoutError}
          onLogout={handleLogout}
          onModeChange={layout.setMode}
          drawerOpen={layout.drawerOpen}
          navigationTriggerRef={navigationTriggerRef}
          navigationPortalContainer={navigationPortalContainer}
          onDrawerOpenChange={handleDrawerOpenChange}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <AppHeader
            band={layout.band}
            logoutError={logoutError}
            navigationTriggerRef={navigationTriggerRef}
            onOpenNavigation={layout.openDrawer}
            showNavigationTrigger={layout.mode === 'hidden'}
          />
          <ShellNavigationContext.Provider value={shellNavigation}>
            <AppContent>
              <Outlet />
            </AppContent>
          </ShellNavigationContext.Provider>
        </div>
        <div ref={setNavigationPortalContainer} className="contents" />
      </div>
    </AuthenticatedSessionBoundary>
  );
}
