import { useLocation } from '@tanstack/react-router';
import { Bell, HelpCircle, Menu, Search } from 'lucide-react';
import type { RefObject } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { getNavigationItem } from './navigation';
import type { ViewportBand } from './shellLayout';

const HEADER_LEFT_GAP: Record<ViewportBand, string> = {
  desktop: 'gap-8',
  tablet: 'gap-3',
  mobile: 'gap-2',
};

const HEADER_SPACING: Record<ViewportBand, string> = {
  desktop: 'h-16 flex-nowrap px-8',
  tablet: 'h-16 flex-nowrap px-4',
  mobile: 'h-auto min-h-14 flex-wrap px-3 py-2',
};

export interface AppHeaderProps {
  readonly band?: ViewportBand;
  readonly logoutError?: string | null;
  readonly navigationTriggerRef?: RefObject<HTMLButtonElement | null>;
  readonly onOpenNavigation?: () => void;
  readonly showNavigationTrigger?: boolean;
}

export function AppHeader({
  band = 'desktop',
  logoutError = null,
  navigationTriggerRef,
  onOpenNavigation,
  showNavigationTrigger = false,
}: AppHeaderProps) {
  const location = useLocation();
  const title = getNavigationItem(location.pathname)?.label ?? 'Horizon';
  const isMobile = band === 'mobile';
  const leftGap = HEADER_LEFT_GAP[band];
  const headerSpacing = HEADER_SPACING[band];

  return (
    <header
      className={cn(
        'flex min-w-0 shrink-0 items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-background',
        headerSpacing
      )}
    >
      <div className={cn('flex min-w-0 flex-1 items-center', leftGap)}>
        {showNavigationTrigger && (
          <button
            ref={navigationTriggerRef}
            type="button"
            aria-label="Open navigation"
            data-shell-navigation-trigger
            onClick={onOpenNavigation}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Menu aria-hidden="true" className="h-5 w-5" />
          </button>
        )}
        <h2 className="m-0 min-w-0 shrink-0 truncate p-0 text-xl font-semibold tracking-tight text-foreground select-none">
          {title}
        </h2>
        {!isMobile && (
          <div
            className={cn(
              'relative',
              band === 'tablet' ? 'min-w-0 flex-1 max-w-64' : 'w-64 shrink-0'
            )}
          >
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              placeholder={`Search ${title.toLowerCase()}...`}
              className="min-w-0 w-full pl-9 h-9 bg-muted/30 border-border motion-reduce:transition-none"
            />
          </div>
        )}
      </div>
      {!isMobile && (
        <div className={cn('flex shrink-0 items-center', band === 'tablet' ? 'gap-2' : 'gap-4')}>
          {logoutError && (
            <p role="alert" className="m-0 max-w-56 text-xs text-destructive">
              {logoutError}
            </p>
          )}
          <button
            type="button"
            className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors motion-reduce:transition-none cursor-pointer"
            aria-label="Notifications"
          >
            <Bell className="h-5 w-5" />
          </button>
          <button
            type="button"
            className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors motion-reduce:transition-none cursor-pointer"
            aria-label="Help"
          >
            <HelpCircle className="h-5 w-5" />
          </button>
        </div>
      )}
      {isMobile && logoutError && (
        <p role="alert" className="m-0 w-full basis-full text-xs text-destructive">
          {logoutError}
        </p>
      )}
    </header>
  );
}
