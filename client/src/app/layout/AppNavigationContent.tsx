import { Link, useLocation } from '@tanstack/react-router';
import { LogOut, Plus } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import type { MouseEvent, RefObject } from 'react';
import { cn } from '@/lib/utils';
import { useSessionPrivatePortal } from '@/user/session/SessionPrivatePortalContext';
import { getNavigationItem, navigationItems } from './navigation';
import { SidebarLayoutSelector } from './SidebarLayoutSelector';
import type { SidebarMode, ViewportBand } from './shellLayout';

export type NavigationSurface = 'expanded' | 'rail' | 'drawer';

export interface AppNavigationContentProps {
  readonly surface: NavigationSurface;
  readonly band: ViewportBand;
  readonly mode: SidebarMode;
  readonly user?: { readonly email?: string | null };
  readonly logoutError: string | null;
  readonly logoutPending: boolean;
  readonly onClearLogoutError: () => void;
  readonly onLogout: () => void;
  readonly onModeChange: (mode: SidebarMode) => void;
  readonly onNavigate?: () => void;
  readonly modeSelectionFocusRef?: RefObject<HTMLButtonElement | null>;
}

export function AppNavigationContent({
  surface,
  band,
  mode,
  user,
  logoutError,
  logoutPending,
  onClearLogoutError,
  onLogout,
  onModeChange,
  onNavigate,
  modeSelectionFocusRef,
}: AppNavigationContentProps): React.JSX.Element {
  const { portalContainer, portalContainerReady } = useSessionPrivatePortal();
  const { pathname } = useLocation();
  const activePath = getNavigationItem(pathname)?.path;
  const isRail = surface === 'rail';
  const userInitial = user?.email ? user.email.charAt(0).toUpperCase() : 'U';
  const primaryItems = navigationItems.filter((item) => item.group !== 'footer');
  const footerItems = navigationItems.filter((item) => item.group === 'footer');

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const target = event.currentTarget.target;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (target !== '' && target !== '_self') ||
      event.currentTarget.hasAttribute('download')
    ) {
      return;
    }
    onNavigate?.();
  };

  const renderLink = (item: (typeof navigationItems)[number]) => {
    const Icon = item.icon;
    const isActive = activePath === item.path;
    const link = (
      <Link
        key={item.path}
        to={item.path}
        aria-label={isRail ? item.label : undefined}
        aria-current={isActive ? 'page' : undefined}
        onClick={handleLinkClick}
        className={cn(
          'flex min-h-10 items-center rounded-md text-sm text-sidebar-foreground transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          isRail ? 'mx-auto w-10 justify-center' : 'gap-3 px-3 py-2.5',
          isActive
            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {isRail ? <span className="sr-only">{item.label}</span> : <span>{item.label}</span>}
      </Link>
    );

    if (!isRail) return link;
    return (
      <Tooltip.Root key={item.path}>
        <Tooltip.Trigger asChild>{link}</Tooltip.Trigger>
        {portalContainerReady && (
          <Tooltip.Portal container={portalContainer ?? undefined}>
            <Tooltip.Content
              side="right"
              sideOffset={6}
              className="z-(--z-tooltip) rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            >
              {item.label}
            </Tooltip.Content>
          </Tooltip.Portal>
        )}
      </Tooltip.Root>
    );
  };

  const captureButton = (
    <button
      type="button"
      aria-label={isRail ? 'Capture' : undefined}
      onClick={() => alert('Capture triggered (placeholder)')}
      className={cn(
        'flex min-h-10 items-center justify-center rounded-md bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isRail ? 'mx-auto w-10' : 'w-full gap-2 px-4 py-2.5'
      )}
    >
      <Plus aria-hidden="true" className="h-4 w-4 shrink-0" />
      {!isRail && <span>Capture</span>}
    </button>
  );

  const signOutButton = (
    <button
      type="button"
      onClick={() => {
        onNavigate?.();
        onClearLogoutError();
        onLogout();
      }}
      disabled={logoutPending}
      aria-label="Sign out"
      title={isRail ? undefined : 'Sign out'}
      className={cn(
        'flex min-h-10 items-center justify-center rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        isRail ? 'mx-auto w-10' : 'gap-2 px-2'
      )}
    >
      <LogOut aria-hidden="true" className="h-4 w-4 shrink-0" />
      {!isRail && <span>Sign out</span>}
    </button>
  );

  return (
    <Tooltip.Provider delayDuration={0}>
      <div className="flex min-h-full shrink-0 flex-col">
        {surface === 'expanded' || surface === 'drawer' ? (
          <div className="flex shrink-0 flex-col gap-0.5 px-6 pb-4 pt-8 select-none">
            <span className="font-serif text-2xl font-semibold tracking-tight text-foreground">
              Horizon
            </span>
            <span className="text-[9px] font-mono tracking-[0.25em] text-muted-foreground uppercase">
              Productivity
            </span>
          </div>
        ) : (
          <div
            aria-label="Horizon"
            className="flex h-16 shrink-0 items-center justify-center font-serif text-xl font-semibold text-foreground"
          >
            H
          </div>
        )}

        <div className={cn('shrink-0', isRail ? 'px-2 py-2' : 'px-4 py-2')}>
          {isRail ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>{captureButton}</Tooltip.Trigger>
              {portalContainerReady && (
                <Tooltip.Portal container={portalContainer ?? undefined}>
                  <Tooltip.Content
                    side="right"
                    sideOffset={6}
                    className="z-(--z-tooltip) rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                  >
                    Capture
                  </Tooltip.Content>
                </Tooltip.Portal>
              )}
            </Tooltip.Root>
          ) : (
            captureButton
          )}
        </div>

        <nav
          aria-label="Primary navigation"
          className={cn('shrink-0 py-3', isRail ? 'px-2' : 'px-3')}
        >
          <div className="flex shrink-0 flex-col gap-1">{primaryItems.map(renderLink)}</div>
        </nav>

        <div className={cn('shrink-0', isRail ? 'px-2 pb-3' : 'px-3 pb-3')}>
          <SidebarLayoutSelector
            band={band}
            mode={mode}
            surface={surface}
            onModeChange={onModeChange}
            focusRef={surface === 'drawer' ? undefined : modeSelectionFocusRef}
          />
        </div>

        <div
          className={cn(
            'mt-auto shrink-0 border-t border-sidebar-border py-3',
            isRail ? 'px-2' : 'px-3'
          )}
        >
          {logoutError && (
            <p
              role={surface === 'drawer' ? 'alert' : undefined}
              aria-hidden={surface === 'drawer' ? undefined : true}
              className={cn('mb-2 text-xs text-destructive', isRail ? 'sr-only' : 'px-2')}
            >
              {logoutError}
            </p>
          )}
          <nav aria-label="Footer navigation" className="mb-2">
            <div className="flex shrink-0 flex-col gap-1">{footerItems.map(renderLink)}</div>
          </nav>

          <div
            className={cn(
              'flex min-w-0 items-center',
              isRail
                ? 'flex-col gap-2'
                : 'justify-between gap-2 rounded-md border border-sidebar-border/50 bg-sidebar-accent/50 p-2'
            )}
          >
            {isRail ? (
              <div
                role="img"
                aria-label={user?.email ? `Profile: ${user.email}` : 'Profile'}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
              >
                {userInitial}
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                  {userInitial}
                </div>
                <div className="flex min-w-0 flex-col">
                  <span className="text-[10px] text-muted-foreground">Profile</span>
                  <span
                    className="max-w-[120px] truncate text-xs font-medium text-sidebar-foreground"
                    title={user?.email ?? undefined}
                  >
                    {user?.email || 'Loading…'}
                  </span>
                </div>
              </div>
            )}

            {isRail ? (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>{signOutButton}</Tooltip.Trigger>
                {portalContainerReady && (
                  <Tooltip.Portal container={portalContainer ?? undefined}>
                    <Tooltip.Content
                      side="right"
                      sideOffset={6}
                      className="z-(--z-tooltip) rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                    >
                      Sign out
                    </Tooltip.Content>
                  </Tooltip.Portal>
                )}
              </Tooltip.Root>
            ) : (
              signOutButton
            )}
          </div>
        </div>
      </div>
    </Tooltip.Provider>
  );
}
