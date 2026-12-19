import { describe, expect, it } from 'vitest';
import { Calendar, CheckCircle, FileText, Home, Inbox, Settings } from 'lucide-react';
import { getNavigationItem, navigationItems } from './navigation';

describe('authenticated navigation metadata', () => {
  // @covers AC-100.5
  it('defines the current destinations, labels, icons, and product groups', () => {
    expect(navigationItems.map(({ label, path, group }) => ({ label, path, group }))).toEqual([
      { label: 'Home', path: '/', group: 'primary' },
      { label: 'Today', path: '/today', group: 'primary' },
      { label: 'Inbox', path: '/inbox', group: 'primary' },
      { label: 'Tasks', path: '/tasks', group: 'workspace' },
      { label: 'Notes', path: '/notes', group: 'workspace' },
      { label: 'Settings', path: '/settings', group: 'footer' },
    ]);
    expect(navigationItems.map(({ icon }) => icon)).toEqual([
      Home,
      Calendar,
      Inbox,
      CheckCircle,
      FileText,
      Settings,
    ]);
  });

  // @covers AC-100.5
  it.each([
    { pathname: '/', expected: 'Home' },
    { pathname: '/today', expected: 'Today' },
    { pathname: '/inbox', expected: 'Inbox' },
    { pathname: '/tasks', expected: 'Tasks' },
    { pathname: '/tasks/42', expected: 'Tasks' },
    { pathname: '/notes', expected: 'Notes' },
    { pathname: '/notes/new', expected: 'Notes' },
    { pathname: '/notes/42', expected: 'Notes' },
    { pathname: '/settings', expected: 'Settings' },
  ])('resolves $pathname to $expected at a route segment boundary', ({ pathname, expected }) => {
    expect(getNavigationItem(pathname)?.label).toBe(expected);
  });

  // @covers AC-100.5
  it.each(['/tasks-extra', '/notes-extra', '/today-extra', '/unknown', '/elsewhere/notes'])(
    'does not match the unrelated pathname %s',
    (pathname) => {
      expect(getNavigationItem(pathname)).toBeNull();
    }
  );
});
