import type { ReactNode } from 'react';
import type { MouseEvent } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppNavigationContent } from './AppNavigationContent';

let mockPathname = '/notes/new';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
    onClick,
    to,
    ...props
  }: {
    children: ReactNode;
    className?: string;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
    to: string;
  }) => (
    <a
      href={to}
      className={className}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: mockPathname }),
}));

const props = {
  band: 'desktop' as const,
  mode: 'expanded' as const,
  logoutError: null,
  logoutPending: false,
  onClearLogoutError: vi.fn(),
  onLogout: vi.fn(),
  onModeChange: vi.fn(),
  onNavigate: vi.fn(),
};

describe('AppNavigationContent', () => {
  // @covers AC-100.5
  it('uses shared route metadata to keep nested Notes active', () => {
    mockPathname = '/notes/new';
    render(<AppNavigationContent {...props} surface="expanded" />);

    expect(screen.getByRole('link', { name: 'Notes' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Tasks' })).not.toHaveAttribute('aria-current');
  });

  // @covers AC-100.6
  it('keeps the same named destinations and Capture placeholder in the drawer surface', () => {
    render(<AppNavigationContent {...props} surface="drawer" />);

    for (const label of ['Home', 'Today', 'Inbox', 'Tasks', 'Notes', 'Settings']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Capture' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('closes the temporary surface before handing off a navigation choice', () => {
    render(<AppNavigationContent {...props} surface="drawer" />);

    fireEvent.click(screen.getByRole('link', { name: 'Tasks' }));

    expect(props.onNavigate).toHaveBeenCalledTimes(1);
  });

  it('keeps the sign out label on the accessible sidebar foreground during hover', () => {
    render(<AppNavigationContent {...props} surface="expanded" />);

    const signOut = screen.getByRole('button', { name: 'Sign out' });
    expect(signOut).toHaveClass('text-sidebar-foreground');
    expect(signOut).toHaveClass('hover:bg-sidebar-accent');
    expect(signOut).not.toHaveClass('hover:text-destructive');
  });
});
