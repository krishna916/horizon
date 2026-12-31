import { useRef, useState } from 'react';
import type { MouseEventHandler, ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppSidebar } from './AppSidebar';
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

function ModeChangeDrawerHarness() {
  const [mode, setMode] = useState<'hidden' | 'compact'>('hidden');
  const [open, setOpen] = useState(true);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      {mode === 'hidden' && <button ref={triggerRef}>Open navigation</button>}
      <AppSidebar
        band="desktop"
        mode={mode}
        drawerOpen={open}
        navigationTriggerRef={triggerRef}
        navigationPortalContainer={portalContainer}
        logoutError={null}
        logoutPending={false}
        onClearLogoutError={vi.fn()}
        onLogout={vi.fn()}
        onModeChange={(nextMode) => {
          setMode(nextMode as 'hidden' | 'compact');
          setOpen(false);
        }}
        onDrawerOpenChange={setOpen}
      />
      <div ref={setPortalContainer} />
    </>
  );
}

function TaskOverlayDrawerHarness({ withDraft }: { readonly withDraft: boolean }) {
  const [open, setOpen] = useState(true);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <Dialog.Root open>
        <Dialog.Content aria-label="Task details" aria-describedby={undefined}>
          <Dialog.Title>Task details</Dialog.Title>
          <button type="button">Archive task</button>
          {withDraft ? (
            <div data-task-draft-scope>
              <input aria-label="Task title draft" defaultValue="Draft title" />
            </div>
          ) : (
            <button
              type="button"
              aria-label="Task title: Review budget"
              data-task-field-read="title"
            >
              Review budget
            </button>
          )}
        </Dialog.Content>
      </Dialog.Root>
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
  // @covers AC-152.3
  it('marks the Navigation dialog as anchored', async () => {
    render(<DrawerHarness />);
    const dialog = await screen.findByRole('dialog', { name: 'Navigation' });

    expect(dialog).toHaveAttribute('data-layer-placement', 'anchored');
  });

  it('keeps the in-flow sidebar as a flex column so navigation can shrink above its footer', () => {
    render(
      <AppSidebar
        band="desktop"
        mode="expanded"
        drawerOpen={false}
        navigationTriggerRef={{ current: null }}
        navigationPortalContainer={null}
        logoutError={null}
        logoutPending={false}
        onClearLogoutError={vi.fn()}
        onLogout={vi.fn()}
        onModeChange={vi.fn()}
        onDrawerOpenChange={vi.fn()}
      />
    );

    expect(screen.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveClass(
      'flex',
      'flex-col'
    );
  });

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

  // @covers AC-100.6
  it('restores focus to the selected in-flow mode control when drawer mode selection removes its trigger', async () => {
    render(<ModeChangeDrawerHarness />);
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Compact' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
    const compactMode = screen.getByRole('button', { name: 'Compact sidebar' });
    expect(compactMode).toHaveAttribute('aria-pressed', 'true');
    expect(compactMode).toHaveFocus();
  });

  it('returns to the Task title after closing the drawer over a Task overlay', async () => {
    render(<TaskOverlayDrawerHarness withDraft={false} />);
    const closeButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-navigation-drawer] button[aria-label="Close navigation"]'
      );
      if (!button) throw new Error('Close navigation button did not mount');
      return button;
    });
    fireEvent.click(closeButton);

    await waitFor(() => expect(document.querySelector('[data-navigation-drawer]')).toBeNull());
    expect(document.querySelector('[data-task-field-read="title"]')).toHaveFocus();
  });

  it('returns to the Task draft field after closing the drawer over an edited Task', async () => {
    render(<TaskOverlayDrawerHarness withDraft />);
    const closeButton = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-navigation-drawer] button[aria-label="Close navigation"]'
      );
      if (!button) throw new Error('Close navigation button did not mount');
      return button;
    });
    fireEvent.click(closeButton);

    await waitFor(() => expect(document.querySelector('[data-navigation-drawer]')).toBeNull());
    expect(document.querySelector('[data-task-draft-scope] input')).toHaveFocus();
  });
});
