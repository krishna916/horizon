import { Calendar, CheckCircle, FileText, Home, Inbox, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type NavigationGroup = 'primary' | 'workspace' | 'footer';

export interface NavigationItem {
  readonly label: string;
  readonly path: string;
  readonly icon: LucideIcon;
  readonly group: NavigationGroup;
}

export const navigationItems = [
  { label: 'Home', path: '/', icon: Home, group: 'primary' },
  { label: 'Today', path: '/today', icon: Calendar, group: 'primary' },
  { label: 'Inbox', path: '/inbox', icon: Inbox, group: 'primary' },
  { label: 'Tasks', path: '/tasks', icon: CheckCircle, group: 'workspace' },
  { label: 'Notes', path: '/notes', icon: FileText, group: 'workspace' },
  { label: 'Settings', path: '/settings', icon: Settings, group: 'footer' },
] satisfies readonly NavigationItem[];

export function getNavigationItem(pathname: string): NavigationItem | null {
  return (
    navigationItems.find(({ path }) =>
      path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`)
    ) ?? null
  );
}
