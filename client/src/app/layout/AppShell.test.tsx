import { StrictMode, useEffect, useState } from 'react';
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
  user: { id: 1 as number, email: 'user@example.com' as string },
  navigate: vi.fn(),
  back: vi.fn(),
  logout: vi.fn(),
  showOutlet: false,
  trackOutletMounts: false,
  outletMounts: 0,
  outletUnmounts: 0,
}));

// Mock the hooks
vi.mock('@/user/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    data: mocks.user,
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
  useOptionalAuthSession: () => mocks.auth,
}));

// Mock `@tanstack/react-router` Link, useLocation, useNavigate
vi.mock('@tanstack/react-router', () => ({
  Outlet: () => {
    const [count, setCount] = useState(0);
    useEffect(() => {
      if (!mocks.trackOutletMounts) return;
      mocks.outletMounts += 1;
      return () => {
        mocks.outletUnmounts += 1;
      };
    }, []);
    if (!mocks.showOutlet) return null;
    return (
      <div data-testid="stateful-outlet">
        <span>{count}</span>
        <button type="button" onClick={() => setCount((current) => current + 1)}>
          Increment outlet state
        </button>
      </div>
    );
  },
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
    get state() {
      return { location: { pathname: mockPathname } };
    },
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
  mocks.user.id = 1;
  mocks.user.email = 'user@example.com';
  mocks.navigate.mockReset().mockResolvedValue(undefined);
  mocks.back.mockReset();
  mocks.logout.mockReset();
  mocks.showOutlet = false;
  mocks.trackOutletMounts = false;
  mocks.outletMounts = 0;
  mocks.outletUnmounts = 0;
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

  it('keeps the drawer portal inside the authenticated private-content boundary', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    render(<AppShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    expect(screen.getByTestId('private-content')).toContainElement(drawer);
  });

  it('removes the drawer during verification and never shows a cached previous-owner profile', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    const { rerender } = render(<AppShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(within(drawer).getByText('user@example.com')).toBeInTheDocument();

    mocks.auth.phase = 'verifying';
    rerender(<AppShell />);
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
    expect(screen.queryByText('user@example.com')).not.toBeInTheDocument();
    expect(screen.getByTestId('private-content')).not.toContainElement(
      document.activeElement as HTMLElement
    );

    mocks.auth.phase = 'verified';
    mocks.auth.verifiedUserId = 2;
    mocks.auth.ownerRevision = 1;
    rerender(<AppShell />);
    expect(screen.queryByText('user@example.com')).not.toBeInTheDocument();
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

    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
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

    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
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
    expect(
      screen.queryByRole('complementary', { name: 'Navigation sidebar' })
    ).not.toBeInTheDocument();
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
    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
      width: '256px',
    });
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('limits tablet layout choices to compact and hidden', async () => {
    media.setWidth(1024);
    render(<AppShell />);

    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
      width: '64px',
    });
    const sidebarSelector = screen.getByRole('group', { name: 'Sidebar layout' });
    expect(within(sidebarSelector).getAllByRole('button')).toHaveLength(2);
    expect(
      within(sidebarSelector).queryByRole('button', { name: 'Expanded' })
    ).not.toBeInTheDocument();
    fireEvent.click(within(sidebarSelector).getByRole('button', { name: 'Hide sidebar' }));
    expect(
      screen.queryByRole('complementary', { name: 'Navigation sidebar' })
    ).not.toBeInTheDocument();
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
      screen.queryByRole('complementary', { name: 'Navigation sidebar' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(within(dialog).queryByRole('group', { name: 'Sidebar layout' })).not.toBeInTheDocument();
  });

  // @covers AC-100.6
  it('renders the mobile shell on its first commit with only the title and navigation control', async () => {
    media.setWidth(390);
    const { container } = render(<AppShell />);

    expect(container.querySelector('aside')).not.toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();
    expect(within(header).queryByRole('searchbox')).not.toBeInTheDocument();
    expect(within(header).queryByRole('button', { name: 'Notifications' })).not.toBeInTheDocument();
    expect(within(header).queryByRole('button', { name: 'Help' })).not.toBeInTheDocument();

    fireEvent.click(within(header).getByRole('button', { name: 'Open navigation' }));
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('keeps the tablet header title and navigation visible beside a shrinkable search field', () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'expanded', tablet: 'hidden' })
    );
    media.setWidth(768);
    render(<AppShell />);

    const header = screen.getByRole('banner');
    expect(within(header).getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();
    const search = within(header).getByRole('searchbox');
    expect(search.parentElement).toHaveClass('min-w-0', 'flex-1');
    expect(within(header).getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
    expect(within(header).getByRole('button', { name: 'Help' })).toBeInTheDocument();
  });

  // @covers AC-100.6
  it('keeps the main scroll host and stateful Outlet mounted through mode and viewport changes', () => {
    mocks.showOutlet = true;
    mocks.trackOutletMounts = true;
    const { container } = render(<AppShell />);
    const main = screen.getByRole('main');

    expect(container.querySelectorAll('main')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Increment outlet state' }));
    expect(within(main).getByText('1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
      width: '64px',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();

    act(() => media.setWidth(390));
    expect(container.querySelector('aside')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).toBe(main);
    act(() => media.setWidth(1024));
    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
      width: '64px',
    });
    act(() => media.setWidth(1440));
    expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBe(main);
    expect(within(main).getByText('1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();
    expect(mocks.outletMounts).toBe(1);
    expect(mocks.outletUnmounts).toBe(0);
  });

  // @covers AC-100.6
  it('closes the tablet drawer and removes its backdrop when resizing to expanded desktop', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'expanded', tablet: 'hidden' })
    );
    media.setWidth(1024);
    render(<AppShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();

    act(() => media.setWidth(1440));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByTestId('navigation-drawer-backdrop')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveStyle({
      width: '256px',
    });
  });

  // @covers AC-100.6
  it.each([
    ['hidden desktop', 1440, { desktop: 'hidden', tablet: 'compact' }],
    ['mobile', 390, { desktop: 'expanded', tablet: 'compact' }],
  ] as const)(
    'announces recovered sign-out failure once in the header for %s under StrictMode',
    async (_label, width, preferences) => {
      window.localStorage.setItem('horizon:shell:layout:1', JSON.stringify(preferences));
      media.setWidth(width);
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
      expect(within(header).getAllByRole('alert')).toHaveLength(1);
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  );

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
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.pointerDown(screen.getByTestId('navigation-drawer-backdrop'), {
      button: 0,
      pointerType: 'mouse',
      isPrimary: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close navigation' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.back).not.toHaveBeenCalled();
  });

  it('does not sign out when navigation to Login stays blocked on the current route', async () => {
    window.localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    mockPathname = '/tasks';
    render(<AppShell />);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: '/login' }));
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  // @covers AC-100.6
  it('returns to the route after logout failure, announces recovery, and retries logout', async () => {
    mocks.navigate.mockImplementation(async ({ to }: { to: string }) => {
      mockPathname = to;
    });
    mocks.back.mockImplementation(() => {
      mockPathname = '/tasks';
    });
    mocks.logout.mockRejectedValueOnce(new Error('network'));
    const initialRender = render(<AppShell />);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(mocks.back).toHaveBeenCalledOnce());
    expect(mockPathname).toBe('/tasks');
    expect(mocks.logout).toHaveBeenCalledOnce();
    initialRender.unmount();

    mocks.logout.mockResolvedValueOnce(undefined);
    render(<AppShell />);
    const header = screen.getByRole('banner');
    expect(await within(header).findByRole('alert')).toHaveTextContent(
      'Sign out failed. Please try again.'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(2));
    expect(mocks.back).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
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
