import { Link, useNavigate, useLocation, useRouter } from '@tanstack/react-router';
import { Home, Calendar, Inbox, CheckCircle, FileText, Settings, Plus, LogOut } from 'lucide-react';
import { useState } from 'react';
import { useCurrentUser } from '@/user/hooks/useCurrentUser';
import { useLogoutUser } from '@/user/hooks/useLogoutUser';
import {
  beginLogoutNavigation,
  consumeLogoutFailure,
  isCurrentLogoutNavigation,
  saveLogoutFailure,
} from '@/user/logoutNavigation';
import { cn } from '@/lib/utils';

export function AppSidebar() {
  const { data: user } = useCurrentUser();
  const logoutMutation = useLogoutUser();
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const [logoutError, setLogoutError] = useState(consumeLogoutFailure);

  const handleLogout = async () => {
    const logoutNavigation = beginLogoutNavigation();
    setLogoutError(null);
    try {
      await navigate({ to: '/login' });
      if (!isCurrentLogoutNavigation(logoutNavigation)) return;
      if (router.state.location.pathname !== '/login') return;
      try {
        await logoutMutation.mutateAsync();
      } catch (_error) {
        saveLogoutFailure();
        router.history.back();
      }
    } catch (_error) {
      // Navigation errors leave the current route in place.
    }
  };

  const navItems = [
    { label: 'Home', path: '/', icon: Home },
    { label: 'Today', path: '/today', icon: Calendar },
    { label: 'Inbox', path: '/inbox', icon: Inbox },
    { label: 'Tasks', path: '/tasks', icon: CheckCircle },
    { label: 'Notes', path: '/notes', icon: FileText },
  ];

  const userInitial = user?.email ? user.email.charAt(0).toUpperCase() : 'U';

  return (
    <aside className="w-14 shrink-0 h-full bg-sidebar border-r border-sidebar-border text-sidebar-foreground flex flex-col md:w-64">
      {/* Branding Logo */}
      <div className="px-1 pt-4 pb-2 flex flex-col items-center gap-0.5 select-none md:items-start md:px-6 md:pt-8 md:pb-4">
        <span className="font-serif text-xl font-semibold tracking-tight text-foreground md:text-2xl">
          <span className="hidden md:inline">Horizon</span>
          <span className="md:hidden" aria-hidden="true">
            H
          </span>
        </span>
        <span className="hidden text-[9px] font-mono tracking-[0.25em] text-muted-foreground uppercase md:inline">
          Productivity
        </span>
      </div>

      {/* Prominent Action Button */}
      <div className="px-1 py-2 md:px-4">
        <button
          type="button"
          onClick={() => alert('Capture triggered (placeholder)')}
          aria-label="Capture"
          className="w-full bg-primary text-primary-foreground font-medium rounded-md p-2.5 flex items-center justify-center gap-2 hover:bg-primary/95 transition-all text-sm cursor-pointer select-none md:px-4"
        >
          <Plus className="h-4 w-4" />
          <span className="hidden md:inline">Capture</span>
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 px-1 py-4 space-y-1 overflow-y-auto md:px-3">
        {navItems.map((item) => {
          const isActive = location.pathname === item.path;
          return (
            <Link
              key={item.path}
              to={item.path}
              aria-label={item.label}
              className={cn(
                'flex items-center justify-center gap-0 rounded-md px-2 py-2.5 text-sm text-sidebar-foreground transition-all duration-200 cursor-pointer select-none md:justify-start md:gap-3 md:px-3',
                isActive
                  ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                  : 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
              )}
            >
              <item.icon className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Footer Section */}
      <div className="px-1 py-3 border-t border-sidebar-border mt-auto md:px-3 md:py-4">
        {logoutError && (
          <p role="alert" className="mb-2 px-2 text-xs text-destructive">
            {logoutError}
          </p>
        )}
        <Link
          to="/settings"
          aria-label="Settings"
          className={cn(
            'flex items-center justify-center gap-0 rounded-md px-2 py-2.5 text-sm text-sidebar-foreground transition-all duration-200 cursor-pointer select-none mb-2 md:justify-start md:gap-3 md:px-3',
            location.pathname === '/settings'
              ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
              : 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
          )}
        >
          <Settings className="h-4 w-4 shrink-0" />
          <span className="hidden md:inline">Settings</span>
        </Link>

        {/* Profile Card */}
        <div className="flex items-center justify-center p-1 rounded-md bg-sidebar-accent/50 border border-sidebar-border/50 md:justify-between md:p-2">
          <div className="flex items-center gap-2 overflow-hidden">
            <div className="w-7 h-7 bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 text-xs font-semibold flex items-center justify-center rounded-full shrink-0 select-none">
              {userInitial}
            </div>
            <div className="hidden flex-col overflow-hidden md:flex">
              <span className="text-[10px] text-muted-foreground select-none">Profile</span>
              <span
                className="text-xs font-medium text-sidebar-foreground truncate max-w-[120px]"
                title={user?.email}
              >
                {user?.email || 'Loading…'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={logoutMutation.isPending}
            className="text-muted-foreground hover:text-destructive p-1 rounded hover:bg-zinc-200/50 dark:hover:bg-zinc-800/50 transition-colors cursor-pointer shrink-0"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
