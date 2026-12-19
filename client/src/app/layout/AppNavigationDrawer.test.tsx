import { useRef, useState } from 'react';
import type { MouseEventHandler, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppNavigationDrawer } from './AppNavigationDrawer';

let mockLinkDefaultPrevented: boolean | null = null;

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    onClick,
    ...props
  }: {
    children: ReactNode;
    to: string;
    onClick?: MouseEventHandler<HTMLAnchorElement>;
  }) => (
    <a
      href={to}
      {...props}
      onClick={(event) => {
        onClick?.(event);
        mockLinkDefaultPrevented = event.defaultPrevented;
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: '/tasks' }),
}));

function DrawerHarness() {
  const [open, setOpen] = useState(true);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={triggerRef}>Open navigation</button>
      {portalContainer && (
        <AppNavigationDrawer
          open={open}
          band="desktop"
          mode="hidden"
          logoutError={null}
          logoutPending={false}
          triggerRef={triggerRef}
          portalContainer={portalContainer}
          onClearLogoutError={vi.fn()}
          onLogout={vi.fn()}
          onModeChange={vi.fn()}
          onOpenChange={setOpen}
        />
      )}
      <div ref={setPortalContainer} />
    </>
  );
}

describe('AppNavigationDrawer', () => {
  // @covers AC-100.6
  it('presents a titled drawer with a close control and restores focus to its trigger', async () => {
    render(<DrawerHarness />);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });

    expect(within(dialog).getByRole('button', { name: 'Close navigation' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close navigation' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveFocus();
  });

  // @covers AC-100.6
  it('caps the drawer width at the approved CSS-pixel width', async () => {
    render(<DrawerHarness />);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });

    expect(dialog).toHaveStyle({ width: 'min(280px, 100vw)' });
  });

  it('keeps the drawer open and preserves modified Link navigation', async () => {
    mockLinkDefaultPrevented = null;
    render(<DrawerHarness />);
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    fireEvent.click(within(drawer).getByRole('link', { name: 'Notes' }), { ctrlKey: true });

    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    expect(mockLinkDefaultPrevented).toBe(false);
  });
});
