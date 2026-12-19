import { useLocation } from '@tanstack/react-router';
import { Bell, HelpCircle, Menu, Search } from 'lucide-react';
import type { RefObject } from 'react';
import { Input } from '@/components/ui/input';
import { getNavigationItem } from './navigation';

export interface AppHeaderProps {
  readonly logoutError?: string | null;
  readonly navigationTriggerRef?: RefObject<HTMLButtonElement | null>;
  readonly onOpenNavigation?: () => void;
  readonly showNavigationTrigger?: boolean;
}

export function AppHeader({
  logoutError = null,
  navigationTriggerRef,
  onOpenNavigation,
  showNavigationTrigger = false,
}: AppHeaderProps) {
  const location = useLocation();
  const title = getNavigationItem(location.pathname)?.label ?? 'Horizon';

  return (
    <header className="flex h-16 items-center justify-between border-b border-border bg-background px-8">
      <div className="flex items-center gap-8">
        {showNavigationTrigger && (
          <button
            ref={navigationTriggerRef}
            type="button"
            aria-label="Open navigation"
            onClick={onOpenNavigation}
            className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Menu aria-hidden="true" className="h-5 w-5" />
          </button>
        )}
        <h2 className="text-xl font-semibold tracking-tight text-foreground m-0 p-0 select-none">
          {title}
        </h2>
        <div className="relative w-64">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            placeholder={`Search ${title.toLowerCase()}...`}
            className="pl-9 h-9 w-full bg-muted/30 border-border"
          />
        </div>
      </div>
      <div className="flex items-center gap-4">
        {logoutError && (
          <p role="alert" className="m-0 text-xs text-destructive">
            {logoutError}
          </p>
        )}
        <button
          type="button"
          className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          aria-label="Notifications"
        >
          <Bell className="h-5 w-5" />
        </button>
        <button
          type="button"
          className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          aria-label="Help"
        >
          <HelpCircle className="h-5 w-5" />
        </button>
      </div>
    </header>
  );
}
