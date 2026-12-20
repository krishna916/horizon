import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppNavigationDrawer } from './AppNavigationDrawer';
import { NoteEditorNavigationGuard } from '@/note/NoteEditorNavigationGuard';
import { TaskDraftNavigationGuard, useTaskDraftGuard } from '@/task/TaskDraftNavigationGuard';

const ORIGINAL_TASK = 'Original task draft';
const CHANGED_TASK = 'Changed task draft';
const ORIGINAL_NOTE = 'Original note draft';
const CHANGED_NOTE = 'Changed note draft';

function NavigationShell() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mode, setMode] = useState<'hidden' | 'compact' | 'expanded'>('hidden');
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const navigationTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  return (
    <>
      <button
        ref={navigationTriggerRef}
        type="button"
        aria-label="Open navigation"
        data-shell-navigation-trigger
        onClick={() => setDrawerOpen(true)}
      >
        Menu
      </button>
      {portalContainer && (
        <AppNavigationDrawer
          open={drawerOpen}
          band="desktop"
          mode={mode}
          logoutError={null}
          logoutPending={false}
          triggerRef={navigationTriggerRef}
          portalContainer={portalContainer}
          onClearLogoutError={vi.fn()}
          onLogout={vi.fn()}
          onModeChange={(nextMode) => {
            setMode(nextMode);
            if (nextMode !== 'hidden') setDrawerOpen(false);
          }}
          onOpenChange={setDrawerOpen}
        />
      )}
      <div ref={setPortalContainer} className="contents" />
      <output data-testid="route-location">{pathname}</output>
      <Outlet />
    </>
  );
}

function TaskDraftProbe() {
  const guard = useTaskDraftGuard();
  const [draft, setDraft] = useState(ORIGINAL_TASK);

  useEffect(() => {
    guard?.register({
      id: 'field:1:41:title',
      kind: 'field',
      dirty: draft !== ORIGINAL_TASK,
      pending: false,
      discard: () => setDraft(ORIGINAL_TASK),
    });
  }, [draft, guard]);

  return (
    <label>
      Task draft
      <input
        aria-label="Task draft"
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
    </label>
  );
}

function TaskRoute() {
  return (
    <TaskDraftNavigationGuard>
      <TaskDraftProbe />
    </TaskDraftNavigationGuard>
  );
}

function NoteRoute({ pendingWrite = false }: { readonly pendingWrite?: boolean }) {
  const [draft, setDraft] = useState(CHANGED_NOTE);
  const cleanAfterRetryRef = useRef(false);
  const canLeaveNow = () => cleanAfterRetryRef.current;
  const navigationState = () => ({
    writeInFlight: pendingWrite,
    outcomeUncertain: false,
    hasUnsavedChanges: !cleanAfterRetryRef.current,
    persistedNoteId: 42,
  });

  return (
    <NoteEditorNavigationGuard
      canLeaveNow={canLeaveNow}
      holdQueuedWritesForNavigation={vi.fn()}
      releaseQueuedWritesForNavigation={vi.fn()}
      getNavigationSaveStateNow={navigationState}
      persistedNoteIdNow={() => 42}
      phase={pendingWrite ? 'saving' : 'failed'}
      writeInFlight={pendingWrite}
      outcomeUncertain={false}
      flush={async () => undefined}
      retry={async () => {
        cleanAfterRetryRef.current = true;
      }}
      discardDraft={() => setDraft(ORIGINAL_NOTE)}
    >
      <label>
        Note draft
        <input
          aria-label="Note draft"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
      </label>
    </NoteEditorNavigationGuard>
  );
}

function createNavigationRouter(initialPath: '/notes' | '/tasks', pendingNoteWrite = false) {
  const rootRoute = createRootRoute({ component: NavigationShell });
  const notesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes',
    component: () => <NoteRoute pendingWrite={pendingNoteWrite} />,
  });
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: TaskRoute,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([notesRoute, tasksRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

async function openDrawerAndChoose(destination: 'Notes' | 'Tasks') {
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
  const link = within(drawer).getByRole('link', { name: destination });
  await act(async () => {
    link.focus();
    fireEvent.click(link);
    await Promise.resolve();
  });
  return drawer;
}

function renderNavigation(router: ReturnType<typeof createNavigationRouter>) {
  return render(<RouterProvider router={router} />);
}

describe('App shell navigation with the real route guards', () => {
  it.each([
    ['task', '/tasks', 'Notes', 'alertdialog', 'Keep editing', CHANGED_TASK],
    ['note', '/notes', 'Tasks', 'dialog', 'Stay', CHANGED_NOTE],
  ] as const)(
    'closes the drawer before the real %s guard opens and keeps a cancelled draft focused safely',
    async (_kind, initialPath, destination, guardRole, cancelLabel, changedDraft) => {
      const router = createNavigationRouter(initialPath);
      renderNavigation(router);
      const draftInput = await screen.findByRole('textbox', {
        name: initialPath === '/tasks' ? 'Task draft' : 'Note draft',
      });
      fireEvent.change(draftInput, { target: { value: changedDraft } });

      await openDrawerAndChoose(destination);

      const guard = await screen.findByRole(guardRole);
      expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
      expect(router.history.location.pathname).toBe(initialPath);
      expect(guard.contains(document.activeElement)).toBe(true);

      fireEvent.click(within(guard).getByRole('button', { name: cancelLabel }));

      await waitFor(() => expect(screen.queryByRole(guardRole)).not.toBeInTheDocument());
      expect(router.history.location.pathname).toBe(initialPath);
      expect(draftInput).toHaveValue(changedDraft);
      expect([screen.getByRole('button', { name: 'Open navigation' }), draftInput]).toContain(
        document.activeElement
      );
      expect(document.activeElement).toBeVisible();
    }
  );

  it.each([
    ['task', '/tasks', 'Notes', 'alertdialog', 'Discard and continue'],
    ['note', '/notes', 'Tasks', 'dialog', 'Retry and leave'],
  ] as const)(
    'follows the original %s drawer destination after confirming in its real guard',
    async (_kind, initialPath, destination, guardRole, confirmLabel) => {
      const router = createNavigationRouter(initialPath);
      renderNavigation(router);
      const draftInput = await screen.findByRole('textbox', {
        name: initialPath === '/tasks' ? 'Task draft' : 'Note draft',
      });
      if (initialPath === '/tasks') {
        fireEvent.change(draftInput, { target: { value: CHANGED_TASK } });
      }

      await openDrawerAndChoose(destination);
      const guard = await screen.findByRole(guardRole);
      expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
      expect(router.history.location.pathname).toBe(initialPath);

      fireEvent.click(within(guard).getByRole('button', { name: confirmLabel }));

      const destinationPath = destination === 'Notes' ? '/notes' : '/tasks';
      await waitFor(() => expect(router.history.location.pathname).toBe(destinationPath));
      expect(screen.getByTestId('route-location')).toHaveTextContent(destinationPath);
    }
  );

  it('keeps a pending Note write guarded after drawer navigation', async () => {
    const router = createNavigationRouter('/notes', true);
    renderNavigation(router);
    const draftInput = await screen.findByRole('textbox', { name: 'Note draft' });

    await openDrawerAndChoose('Tasks');

    const guard = await screen.findByRole('dialog');
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
    expect(guard).toHaveTextContent('Your note has unsaved changes');
    expect(within(guard).getByRole('button', { name: 'Wait for save' })).toBeInTheDocument();
    expect(router.history.location.pathname).toBe('/notes');
    expect(draftInput).toHaveValue(CHANGED_NOTE);
  });

  it('does not change memory history when dismissing the drawer or selecting a layout mode', async () => {
    const router = createNavigationRouter('/notes');
    renderNavigation(router);
    await screen.findByRole('textbox', { name: 'Note draft' });
    const originalLength = router.history.length;
    const originalLocation = router.history.location;

    const assertUnchanged = () => {
      expect(router.history).toHaveLength(originalLength);
      expect(router.history.location).toBe(originalLocation);
    };

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
    assertUnchanged();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.pointerDown(screen.getByTestId('navigation-drawer-backdrop'), {
      button: 0,
      pointerType: 'mouse',
      isPrimary: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
    assertUnchanged();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const closeDrawer = await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.click(within(closeDrawer).getByRole('button', { name: 'Close navigation' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
    assertUnchanged();

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const modeDrawer = await screen.findByRole('dialog', { name: 'Navigation' });
    fireEvent.click(within(modeDrawer).getByRole('button', { name: 'Compact' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
    assertUnchanged();
  });
});
