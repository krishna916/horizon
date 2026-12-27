import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { TaskDraftNavigationGuard, useTaskDraftGuard } from './TaskDraftNavigationGuard';

const ownerState = vi.hoisted(() => ({ revision: 1 }));
let focusAtQueuedAction: Element | null = null;
let holdNextDraftSave = false;
let resolveDraftSave: ((saved: boolean) => void) | null = null;

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useOptionalAuthSession: () => ({ ownerRevision: ownerState.revision }),
}));

function DraftPage() {
  const guard = useTaskDraftGuard();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<'field' | 'create' | 'checklist'>('field');
  const [scopeMounted, setScopeMounted] = useState(true);
  const [mainDisabled, setMainDisabled] = useState(false);
  const [disabledReorderControl, setDisabledReorderControl] = useState<string | null>(null);
  const [rowOpenerMounted, setRowOpenerMounted] = useState(true);
  useEffect(() => {
    guard?.register({
      id:
        kind === 'create'
          ? 'create:1'
          : kind === 'checklist'
            ? 'checklist:1:41'
            : 'field:1:41:title',
      kind,
      dirty: true,
      pending,
      save:
        kind === 'create'
          ? undefined
          : async () => {
              if (!holdNextDraftSave) return true;
              setPending(true);
              return await new Promise<boolean>((resolve) => {
                resolveDraftSave = resolve;
              }).then((saved) => {
                holdNextDraftSave = false;
                return saved;
              });
            },
      discard: () => undefined,
    });
  }, [guard, kind, pending]);

  return (
    <>
      <input aria-label="Outside editable" />
      <button type="button" onClick={() => setPending(true)}>
        Start pending save
      </button>
      <button
        type="button"
        data-testid="finish-failed-save"
        onClick={() => {
          setPending(false);
        }}
      >
        Finish failed save
      </button>
      <button
        type="button"
        onClick={() => {
          setKind('create');
          setPending(true);
        }}
      >
        Start pending create
      </button>
      <button type="button" onClick={() => setKind('checklist')}>
        Use checklist draft
      </button>
      <button type="button" onClick={() => setScopeMounted(false)}>
        Remove draft scope
      </button>
      <button type="button" onClick={() => setDisabledReorderControl('Move one down')}>
        Disable first reorder control
      </button>
      {rowOpenerMounted && (
        <button
          type="button"
          data-testid="queued-row-opener"
          onClick={() =>
            guard?.requestAction(() => {
              focusAtQueuedAction = document.activeElement;
              return navigate({ to: '/row-destination' as never });
            })
          }
        >
          Open another Task row
        </button>
      )}
      <button type="button" onClick={() => setRowOpenerMounted(false)}>
        Remove queued row opener
      </button>
      <button
        type="button"
        onClick={() => {
          guard?.clear('field:1:41:title');
          guard?.register({
            id: 'field:1:41:title',
            kind: 'field',
            dirty: true,
            pending: false,
            discard: () => undefined,
          });
        }}
      >
        Clear and register draft
      </button>
      <button
        type="button"
        onClick={() =>
          guard?.register({
            id: 'field:2:41:title',
            kind: 'field',
            dirty: true,
            pending: false,
            discard: () => undefined,
          })
        }
      >
        Register new owner draft
      </button>
      {scopeMounted && (
        <div data-task-draft-scope>
          <button
            type="button"
            aria-label="Move one down"
            data-checklist-move="down"
            disabled={disabledReorderControl === 'Move one down'}
          >
            Move one down
          </button>
          <button type="button" aria-label="Move two up" data-checklist-move="up">
            Move two up
          </button>
          <button type="button" aria-label="Move two down" data-checklist-move="down">
            Move two down
          </button>
          <input
            aria-label="First draft field"
            defaultValue="First draft value"
            disabled={pending}
          />
          <input
            aria-label="Task draft field"
            defaultValue="Task draft value"
            disabled={(kind === 'field' && pending) || mainDisabled}
            readOnly={kind === 'create' && pending}
            onKeyDown={(event) => {
              if (event.key === 'F2') setMainDisabled(true);
            }}
          />
          <div
            role="textbox"
            aria-label="Description editor"
            contentEditable
            suppressContentEditableWarning
          />
          <button type="button">Scope button</button>
          <button type="button" data-task-draft-save aria-disabled={pending || undefined}>
            {pending ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
      {kind === 'field' ? (
        <button type="button" data-task-field-read="title">
          Task title
        </button>
      ) : (
        <button type="button" aria-label="Close create task">
          Close
        </button>
      )}
      <Link to={'/away' as never}>Leave Task</Link>
    </>
  );
}

function DestinationPage() {
  const { request } = useFocusHandoff();
  const targetRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    request(() => targetRef.current);
  }, [request]);

  return (
    <button ref={targetRef} type="button" aria-label="Destination target">
      Destination target
    </button>
  );
}

function GuardRoot() {
  const [, setRevision] = useState(0);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          ownerState.revision += 1;
          setRevision((revision) => revision + 1);
        }}
      >
        Change owner
      </button>
      <TaskDraftNavigationGuard>
        <Outlet />
      </TaskDraftNavigationGuard>
    </>
  );
}

function createGuardRouter() {
  const rootRoute = createRootRoute({ component: GuardRoot });
  const taskRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: DraftPage,
  });
  const awayRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/away',
    component: DestinationPage,
  });
  const rowDestinationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/row-destination',
    component: DestinationPage,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([taskRoute, awayRoute, rowDestinationRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
}

async function openDraftPrompt() {
  await screen.findByRole('link', { name: 'Leave Task' });
  fireEvent.click(screen.getByRole('link', { name: 'Leave Task' }));
  return screen.findByRole('alertdialog');
}

describe('Task draft navigation guard focus return', () => {
  afterEach(() => {
    holdNextDraftSave = false;
    resolveDraftSave = null;
  });

  it.each(['title', 'description', 'checklist'] as const)(
    'returns focus to Save and continue after a failed %s save',
    async (draftKind) => {
      ownerState.revision = 1;
      holdNextDraftSave = true;
      resolveDraftSave = null;
      render(<RouterProvider router={createGuardRouter()} />);
      await screen.findByRole('textbox', { name: 'Task draft field' });
      if (draftKind === 'checklist') {
        fireEvent.click(screen.getByRole('button', { name: 'Use checklist draft' }));
      }
      const prompt = await openDraftPrompt();
      const saveAndContinue = await within(prompt).findByRole('button', {
        name: 'Save and continue',
      });
      saveAndContinue.focus();
      fireEvent.click(saveAndContinue);
      await screen.findByRole('button', { name: 'Stay here' });

      await act(async () => {
        resolveDraftSave?.(false);
        await Promise.resolve();
      });
      fireEvent.click(screen.getByTestId('finish-failed-save'));

      await waitFor(() =>
        expect(within(prompt).getByRole('button', { name: 'Save and continue' })).toHaveFocus()
      );
      expect(prompt).toBeInTheDocument();
    }
  );

  it('does not move focus to Save and continue if another connected control received focus', async () => {
    ownerState.revision = 1;
    holdNextDraftSave = true;
    resolveDraftSave = null;
    render(<RouterProvider router={createGuardRouter()} />);
    await screen.findByRole('textbox', { name: 'Task draft field' });
    const prompt = await openDraftPrompt();
    const saveAndContinue = await within(prompt).findByRole('button', {
      name: 'Save and continue',
    });
    saveAndContinue.focus();
    fireEvent.click(saveAndContinue);
    await screen.findByRole('button', { name: 'Stay here' });
    const outside = document.querySelector<HTMLInputElement>('[aria-label="Outside editable"]');
    if (!outside) throw new Error('The outside editable control is missing');
    const activeElementDescriptor = Object.getOwnPropertyDescriptor(document, 'activeElement');
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => outside,
    });

    try {
      await act(async () => {
        resolveDraftSave?.(false);
        await Promise.resolve();
      });
      fireEvent.click(screen.getByTestId('finish-failed-save'));

      expect(outside).toHaveFocus();
    } finally {
      if (activeElementDescriptor) {
        Object.defineProperty(document, 'activeElement', activeElementDescriptor);
      } else {
        Reflect.deleteProperty(document, 'activeElement');
      }
    }
  });

  it('returns to the last editable in the draft after Keep editing, preserving its selection', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    field.setSelectionRange(2, 4);

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(field).toHaveFocus());
    expect(field.selectionStart).toBe(2);
    expect(field.selectionEnd).toBe(4);
  });

  it('returns to the last editable after Escape even when navigation began from outside the draft', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Scope button' }));

    await openDraftPrompt();
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

    await waitFor(() => expect(field).toHaveFocus());
  });

  it('does not remember editable controls outside the draft scope or buttons inside it', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const firstField = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'First draft field',
    });
    const outsideField = screen.getByRole('textbox', { name: 'Outside editable' });
    outsideField.focus();
    fireEvent.click(screen.getByRole('link', { name: 'Leave Task' }));
    let prompt = await screen.findByRole('alertdialog');
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(firstField).toHaveFocus());

    const rememberedField = screen.getByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    rememberedField.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Scope button' }));
    prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(rememberedField).toHaveFocus());
  });

  it('uses the first valid editable in the scope when the remembered control is disabled', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.keyDown(field, { key: 'F2' });
    expect(field).toBeDisabled();

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'First draft field' })).toHaveFocus()
    );
  });

  it('returns to the last-used checklist reorder control when keeping the draft', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const moveTwoUp = await screen.findByRole('button', { name: 'Move two up' });
    moveTwoUp.focus();

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(moveTwoUp).toHaveFocus());
  });

  it('returns to the nearest available reorder control when the last-used one is disabled', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const lastUsed = await screen.findByRole('button', { name: 'Move one down' });
    lastUsed.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Disable first reorder control' }));

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Move two up' })).toHaveFocus());
  });

  it.each(['Save and continue', 'Discard and continue'])(
    '%s lets the blocked page destination claim focus after the prompt closes',
    async (action) => {
      ownerState.revision = 1;
      render(<RouterProvider router={createGuardRouter()} />);
      const prompt = await openDraftPrompt();
      const continueButton = within(prompt).getByRole('button', { name: action });
      await act(async () => {
        fireEvent.click(continueButton);
      });

      const target = await screen.findByRole('button', { name: 'Destination target' });
      await waitFor(() => expect(target).toHaveFocus());
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    }
  );

  it.each(['Save and continue', 'Discard and continue'])(
    '%s lets the queued Task row destination claim focus after the prompt closes',
    async (action) => {
      ownerState.revision = 1;
      focusAtQueuedAction = null;
      render(<RouterProvider router={createGuardRouter()} />);
      await screen.findByRole('textbox', { name: 'Task draft field' });
      const opener = await screen.findByRole('button', { name: 'Open another Task row' });
      opener.focus();
      fireEvent.click(opener);
      const prompt = await screen.findByRole('alertdialog');
      const continueButton = within(prompt).getByRole('button', { name: action });
      await act(async () => {
        fireEvent.click(continueButton);
      });

      const target = await screen.findByRole('button', { name: 'Destination target' });
      await waitFor(() => expect(target).toHaveFocus());
      expect(focusAtQueuedAction).toBe(opener);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    }
  );

  it('continues when the remembered row opener disappeared before the prompt closed', async () => {
    ownerState.revision = 1;
    focusAtQueuedAction = null;
    render(<RouterProvider router={createGuardRouter()} />);
    await screen.findByRole('textbox', { name: 'Task draft field' });
    const opener = await screen.findByRole('button', { name: 'Open another Task row' });
    const removeOpener = screen.getByRole('button', { name: 'Remove queued row opener' });
    opener.focus();
    fireEvent.click(opener);
    const prompt = await screen.findByRole('alertdialog');

    fireEvent.click(removeOpener);
    expect(document.body.contains(opener)).toBe(false);
    await act(async () => {
      fireEvent.click(within(prompt).getByRole('button', { name: 'Discard and continue' }));
    });

    const target = await screen.findByRole('button', { name: 'Destination target' });
    await waitFor(() => expect(target).toHaveFocus());
    expect(focusAtQueuedAction).not.toBe(opener);
  });

  it('remembers contenteditable controls as draft fields', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const editor = await screen.findByRole('textbox', { name: 'Description editor' });
    editor.focus();

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(editor).toHaveFocus());
  });

  it('uses the named Task title fallback when the remembered scope was removed', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Remove draft scope' }));

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Task title' })).toHaveFocus());
  });

  it('uses the editor Save button while the field is pending', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Start pending save' }));

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toHaveFocus());
  });

  it('returns from the Save button to the field when a pending field save fails', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Start pending save' }));
    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));
    const save = await screen.findByRole('button', { name: 'Saving…' });
    await waitFor(() => expect(save).toHaveFocus());

    fireEvent.click(screen.getByTestId('finish-failed-save'));

    await waitFor(() => expect(field).toHaveFocus());
  });

  it('does not return to the field after a pending save fails if focus moved elsewhere', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Start pending save' }));
    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));
    const save = await screen.findByRole('button', { name: 'Saving…' });
    await waitFor(() => expect(save).toHaveFocus());

    const outsideAction = screen.getByRole('button', { name: 'Start pending save' });
    outsideAction.focus();
    fireEvent.click(screen.getByTestId('finish-failed-save'));

    await waitFor(() => expect(outsideAction).toHaveFocus());
    expect(field).not.toHaveFocus();
  });

  it('keeps a readOnly create Title focused while its creation is pending', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Start pending create' }));
    expect(field).toHaveAttribute('readonly');

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));

    await waitFor(() => expect(field).toHaveFocus());
  });

  it('uses the named create close fallback when no editable draft field remains', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start pending create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove draft scope' }));

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Close create task' })).toHaveFocus()
    );
  });

  it('forgets the previous owner field before resolving an editable fallback', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const previouslyFocused = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    previouslyFocused.focus();

    fireEvent.click(screen.getByRole('button', { name: 'Change owner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Register new owner draft' }));
    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'First draft field' })).toHaveFocus()
    );
    expect(previouslyFocused).not.toHaveFocus();
  });

  it('forgets a remembered field when the registration is cleared', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    const previouslyFocused = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Task draft field',
    });
    previouslyFocused.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Clear and register draft' }));

    const prompt = await openDraftPrompt();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }));

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'First draft field' })).toHaveFocus()
    );
  });

  it('keeps the prompt open and its action focused after a backdrop pointer press', async () => {
    ownerState.revision = 1;
    render(<RouterProvider router={createGuardRouter()} />);
    await screen.findByRole('textbox', { name: 'Task draft field' });
    const prompt = await openDraftPrompt();
    const keepEditing = within(prompt).getByRole('button', { name: 'Keep editing' });
    keepEditing.focus();

    const pointerDown = createEvent.pointerDown(
      screen.getByTestId('task-draft-navigation-backdrop'),
      {
        button: 0,
        pointerType: 'mouse',
        isPrimary: true,
      }
    );
    fireEvent(screen.getByTestId('task-draft-navigation-backdrop'), pointerDown);

    expect(pointerDown.defaultPrevented).toBe(true);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(keepEditing).toHaveFocus();
  });

  it('removes its document focusin listener when the guard unmounts', async () => {
    ownerState.revision = 1;
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');
    const view = render(<RouterProvider router={createGuardRouter()} />);
    await screen.findByRole('textbox', { name: 'Task draft field' });
    const registeredFocusListener = addListener.mock.calls.find(
      ([eventName]) => eventName === 'focusin'
    )?.[1];

    expect(registeredFocusListener).toBeDefined();
    view.unmount();

    expect(
      removeListener.mock.calls.some(
        ([eventName, listener]) => eventName === 'focusin' && listener === registeredFocusListener
      )
    ).toBe(true);
    addListener.mockRestore();
    removeListener.mockRestore();
  });
});
