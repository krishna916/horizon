import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppNavigationDrawer } from './AppNavigationDrawer';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: '/tasks' }),
}));

function DrawerHarness() {
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={triggerRef}>Open navigation</button>
      <AppNavigationDrawer
        open={open}
        band="desktop"
        mode="hidden"
        logoutError={null}
        logoutPending={false}
        triggerRef={triggerRef}
        onClearLogoutError={vi.fn()}
        onLogout={vi.fn()}
        onModeChange={vi.fn()}
        onOpenChange={setOpen}
      />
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
});
