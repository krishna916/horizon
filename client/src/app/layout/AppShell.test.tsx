import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, vi, describe, it, expect } from 'vitest';
import { AppShell } from './AppShell';
import { AppHeader } from './AppHeader';
import { consumeLogoutFailure, saveLogoutFailure } from '@/user/logoutNavigation';
import { installMatchMediaHarness } from '@/test-utils/matchMediaHarness';

let mockPathname = '/tasks';
const mocks = vi.hoisted(() => ({
  auth: {
    phase: 'verified' as string,
    verifiedUserId: 1 as number | null,
    ownerRevision: 0,
    epoch: 0,
    verifySession: vi.fn(),
  },
  navigate: vi.fn(),
  back: vi.fn(),
  logout: vi.fn(),
}));

// Mock the hooks
vi.mock('@/user/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: { id: 1, email: 'user@example.com' },
    isLoading: false,
  }),
}));

vi.mock('@/user/hooks/useLogoutUser', () => ({
  useLogoutUser: () => ({
    mutateAsync: mocks.logout,
    isPending: false,
  }),
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => mocks.auth,
}));

// Mock `@tanstack/react-router` Link, useLocation, useNavigate
vi.mock('@tanstack/react-router', () => ({
  Outlet: () => null,
  Link: ({
    children,
    to,
    className,
    ...props
  }: {
    children: ReactNode;
    to: string;
    className?: string | ((opts: { isActive: boolean }) => string);
    'aria-current'?: 'page';
    'aria-label'?: string;
    onClick?: () => void;
  }) => {
    const isActive = false;
    const resolvedClassName = typeof className === 'function' ? className({ isActive }) : className;
    return (
      <a href={to} className={resolvedClassName} {...props}>
        {children}
      </a>
    );
  },
  useNavigate: () => mocks.navigate,
  useRouter: () => ({
    state: { location: { pathname: mockPathname } },
    history: { back: mocks.back },
  }),
  useLocation: () => ({
    pathname: mockPathname,
  }),
}));

let media: ReturnType<typeof installMatchMediaHarness>;

beforeEach(() => {
  mockPathname = '/tasks';
  mocks.auth.phase = 'verified';
  mocks.auth.verifiedUserId = 1;
  mocks.auth.ownerRevision = 0;
  mocks.auth.epoch = 0;
  mocks.navigate.mockReset().mockResolvedValue(undefined);
  mocks.back.mockReset();
  mocks.logout.mockReset();
  window.localStorage.clear();
  consumeLogoutFailure();
  media = installMatchMediaHarness(1440);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Layout Components', () => {
  it('renders Sidebar with logo and navigation links', () => {
    render(<AppShell />);

    // Check brand logo
    expect(screen.getByText('Horizon')).toBeInTheDocument();
    expect(screen.getByText(/productivity/i)).toBeInTheDocument();

    // Check navigation links
    expect(screen.getByText('Home')).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(screen.getByText('Inbox')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tasks' })).toBeInTheDocument();
    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();

    // Check user profile info
    expect(screen.getByText('user@example.com')).toBeInTheDocument();
  });

  it('renders Header with title, search input and actions', () => {
    mockPathname = '/tasks';
    render(<AppHeader />);

    // Check dynamic title from location.pathname ('/tasks' maps to 'Tasks')
    expect(screen.getByText('Tasks')).toBeInTheDocument();

    // Check search input
    expect(screen.getByPlaceholderText('Search tasks...')).toBeInTheDocument();

    // Check action buttons
    expect(screen.getByRole('button', { name: /Notifications/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Help/i })).toBeInTheDocument();
  });

  it.each(['/tasks/7', '/tasks/7/'])('recognizes task detail route %s as Tasks', (pathname) => {
    mockPathname = pathname;
    render(<AppHeader />);
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
  });

  it('does not classify /tasks-extra as Tasks', () => {
    mockPathname = '/tasks-extra';
    render(<AppHeader />);
    expect(screen.getByRole('heading', { name: 'Horizon' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('renders a fixed 256px expanded sidebar with all three desktop choices', () => {
    render(<AppShell />);

    expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toHaveStyle({
      width: '256px',
    });
    const selector = screen.getByRole('group', { name: 'Sidebar layout' });
    expect(within(selector).getAllByRole('button')).toHaveLength(3);
    expect(within(selector).getByRole('button', { name: 'Expanded' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  // @covers AC-100.6
  it('shows an accessible 64px rail and tooltip on keyboard focus in compact mode', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'compact', tablet: 'compact' })
    );
    render(<AppShell />);

    expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toHaveStyle({
      width: '64px',
    });
    const homeLink = screen.getByRole('link', { name: 'Home' });
    expect(screen.getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page');
    act(() => homeLink.focus());
    expect(homeLink).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Home');
  });

  // @covers AC-100.6
  it('keeps closed drawer navigation out of the tab order and restores expanded mode without navigating', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    render(<AppShell />);

    const trigger = screen.getByRole('button', { name: 'Open navigation' });
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(within(dialog).getByRole('link', { name: 'Notes' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Capture' })).toBeInTheDocument();
    expect(within(dialog).getByText('user@example.com')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Sidebar layout' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Notes' })).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Expanded' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toHaveStyle({
      width: '256px',
    });
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('limits tablet layout choices to compact and hidden', async () => {
    media.setWidth(1024);
    render(<AppShell />);

    expect(screen.getByRole('complementary', { name: 'Primary navigation' })).toHaveStyle({
      width: '64px',
    });
    const sidebarSelector = screen.getByRole('group', { name: 'Sidebar layout' });
    expect(within(sidebarSelector).getAllByRole('button')).toHaveLength(2);
    expect(
      within(sidebarSelector).queryByRole('button', { name: 'Expanded' })
    ).not.toBeInTheDocument();
    fireEvent.click(within(sidebarSelector).getByRole('button', { name: 'Hide sidebar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    const selector = within(dialog).getByRole('group', { name: 'Sidebar layout' });
    expect(within(selector).getAllByRole('button')).toHaveLength(2);
    expect(within(selector).queryByRole('button', { name: 'Expanded' })).not.toBeInTheDocument();
    expect(within(selector).getByRole('button', { name: 'Compact' })).toBeInTheDocument();
    expect(within(selector).getByRole('button', { name: 'Hidden' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('does not render a layout selector in the mobile drawer', async () => {
    media.setWidth(390);
    render(<AppShell />);

    expect(
      screen.queryByRole('complementary', { name: 'Primary navigation' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(within(dialog).queryByRole('group', { name: 'Sidebar layout' })).not.toBeInTheDocument();
  });

  // @covers AC-100.6
  it('closes with Escape, outside click, and Close while returning focus to the trigger', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    render(<AppShell />);
    const trigger = screen.getByRole('button', { name: 'Open navigation' });

    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.pointerDown(screen.getByTestId('navigation-drawer-backdrop'), {
      button: 0,
      pointerType: 'mouse',
      isPrimary: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close navigation' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  // @covers AC-100.6
  it('consumes a stored sign-out failure after commit and announces it once under StrictMode', async () => {
    saveLogoutFailure();
    render(
      <StrictMode>
        <AppShell />
      </StrictMode>
    );

    const header = screen.getByRole('banner');
    expect(await within(header).findByRole('alert')).toHaveTextContent(
      'Sign out failed. Please try again.'
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(consumeLogoutFailure()).toBeNull();
  });

  // @covers AC-100.6
  it('preserves the single header announcement while the drawer and mode change', async () => {
    saveLogoutFailure();
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    render(
      <StrictMode>
        <AppShell />
      </StrictMode>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign out failed. Please try again.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(within(dialog).getByText('Sign out failed. Please try again.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Compact' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('Sign out failed. Please try again.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});
