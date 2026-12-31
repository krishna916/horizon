import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';
import { TaskOverlay } from './TaskOverlay';

describe('TaskOverlay', () => {
  // @covers AC-152.3
  it('marks the Task details layer as anchored', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <TaskOverlay open onClose={vi.fn()} workspaceHost={workspace}>
        <p>Details content</p>
      </TaskOverlay>
    );

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(dialog).toHaveAttribute('data-layer-placement', 'anchored');
    workspace.remove();
  });

  it('portals the backdrop and dialog into the provided workspace root', async () => {
    const workspace = document.createElement('div');
    workspace.dataset.testid = 'task-workspace';
    document.body.append(workspace);
    render(
      <TaskOverlay open onClose={vi.fn()} workspaceHost={workspace}>
        <p>Details content</p>
      </TaskOverlay>
    );

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(workspace).toContainElement(dialog);
    expect(workspace).toContainElement(screen.getByTestId('task-overlay-backdrop'));
    workspace.remove();
  });

  it('keeps the task header and Close control in the single visible detail header', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <TaskOverlay open onClose={vi.fn()} workspaceHost={workspace}>
        <header>
          <p>TASK-7</p>
          <button type="button" aria-label="Open full page">
            Open full page
          </button>
          <button type="button" aria-label="Close task details">
            Close
          </button>
        </header>
      </TaskOverlay>
    );

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(screen.getByText('TASK-7')).toBeVisible();
    expect(dialog.querySelectorAll('header')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Close task details' })).toBeVisible();
    expect(dialog.querySelectorAll('button[aria-label="Close task details"]')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Task details' })).toHaveClass('sr-only');
    workspace.remove();
  });

  it('focuses the Task title when a Task detail overlay opens', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <StrictMode>
        <TaskOverlay open focusTaskTitle onClose={vi.fn()} workspaceHost={workspace}>
          <button type="button" aria-label="Open full page">
            Open full page
          </button>
          <button type="button" aria-label="Task title: Chosen Task" data-task-field-read="title">
            Chosen Task
          </button>
        </TaskOverlay>
      </StrictMode>
    );

    const title = await screen.findByRole('button', { name: 'Task title: Chosen Task' });
    expect(title).toHaveFocus();
    workspace.remove();
  });

  it('keeps focus on the dialog container while Task details are loading', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <TaskOverlay open focusTaskTitle onClose={vi.fn()} workspaceHost={workspace}>
        <output>Loading task details…</output>
      </TaskOverlay>
    );

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(dialog).toHaveFocus();
    workspace.remove();
  });

  it('keeps modal focus inside, closes from Escape and restores focus to the opener', async () => {
    const onClose = vi.fn();
    const workspace = document.createElement('div');
    document.body.append(workspace);
    const opener = document.createElement('button');
    opener.textContent = 'Open selected task';
    document.body.append(opener);
    opener.focus();
    const { rerender } = render(
      <>
        <TaskOverlay open onClose={onClose} workspaceHost={workspace}>
          <p>Details content</p>
        </TaskOverlay>
      </>
    );
    expect(await screen.findByRole('dialog', { name: 'Task details' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    rerender(
      <TaskOverlay open={false} onClose={onClose} workspaceHost={workspace}>
        <p>Details content</p>
      </TaskOverlay>
    );
    await waitFor(() => expect(opener).toHaveFocus());
    opener.remove();
    workspace.remove();
  });

  it('leaves close focus to the owning workspace when it accepts the handoff', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    const opener = document.createElement('button');
    opener.textContent = 'Open selected task';
    const taskRow = document.createElement('button');
    taskRow.textContent = 'Task row';
    document.body.append(opener, taskRow);
    opener.focus();
    const onRestoreFocus = vi.fn(() => {
      taskRow.focus();
      return true;
    });
    const { rerender } = render(
      <TaskOverlay open onClose={vi.fn()} onRestoreFocus={onRestoreFocus} workspaceHost={workspace}>
        <p>Details content</p>
      </TaskOverlay>
    );
    await screen.findByRole('dialog', { name: 'Task details' });

    rerender(
      <TaskOverlay
        open={false}
        onClose={vi.fn()}
        onRestoreFocus={onRestoreFocus}
        workspaceHost={workspace}
      >
        <p>Details content</p>
      </TaskOverlay>
    );

    await waitFor(() => expect(taskRow).toHaveFocus());
    expect(onRestoreFocus).toHaveBeenCalledTimes(1);
    expect(opener).not.toHaveFocus();
    opener.remove();
    taskRow.remove();
    workspace.remove();
  });

  it('does not restore focus to the old Task list after a page change', async () => {
    const workspace = document.createElement('div');
    document.body.append(workspace);
    const navigationRevision = { current: 0 };
    const focusContext = {
      pathname: '/tasks',
      pendingArrival: null,
      override: () => () => {},
      consumeArrival: vi.fn(),
      getNavigationRevision: () => navigationRevision.current,
    } as unknown as PageFocusContextValue;
    const restoreTaskFocus = vi.fn(() => true);
    const { rerender } = render(
      <PageFocusContext.Provider value={focusContext}>
        <TaskOverlay
          open
          onClose={vi.fn()}
          onRestoreFocus={restoreTaskFocus}
          workspaceHost={workspace}
        >
          <button type="button">Task action</button>
        </TaskOverlay>
      </PageFocusContext.Provider>
    );

    await screen.findByRole('dialog', { name: 'Task details' });
    navigationRevision.current = 1;
    rerender(
      <PageFocusContext.Provider value={focusContext}>
        <TaskOverlay
          open={false}
          onClose={vi.fn()}
          onRestoreFocus={restoreTaskFocus}
          workspaceHost={workspace}
        >
          <button type="button">Task action</button>
        </TaskOverlay>
      </PageFocusContext.Provider>
    );

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    expect(restoreTaskFocus).not.toHaveBeenCalled();
    workspace.remove();
  });

  it('keeps the overlay open when Escape is handled by a marked inline editor', async () => {
    const onClose = vi.fn();
    const onEscape = vi.fn();
    const workspace = document.createElement('div');
    document.body.append(workspace);
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <TaskOverlay
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          workspaceHost={workspace}
        >
          <input
            aria-label="Checklist item title"
            data-handles-escape
            onKeyDown={(event) => {
              if (event.key === 'Escape') onEscape();
            }}
          />
        </TaskOverlay>
      );
    }
    render(<Harness />);

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    const titleInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    titleInput.focus();
    fireEvent.keyDown(titleInput, { key: 'Escape' });

    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
    expect(titleInput).toHaveFocus();
    workspace.remove();
  });

  it('closes from the explicit button and backdrop and uses the list heading if the opener disappeared', async () => {
    const onClose = vi.fn();
    const workspace = document.createElement('div');
    document.body.append(workspace);
    const { rerender } = render(
      <>
        <h1 data-task-list-heading tabIndex={-1}>
          All Tasks
        </h1>
        <TaskOverlay open onClose={onClose} workspaceHost={workspace}>
          <button type="button" aria-label="Close task details" onClick={onClose}>
            Close
          </button>
        </TaskOverlay>
      </>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Close task details' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(
      <>
        <h1 data-task-list-heading tabIndex={-1}>
          All Tasks
        </h1>
        <TaskOverlay open={false} onClose={onClose} workspaceHost={workspace}>
          <p>Details content</p>
        </TaskOverlay>
      </>
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: 'All Tasks' })).toHaveFocus());
    workspace.remove();
  });

  it('closes from the backdrop once', async () => {
    const onClose = vi.fn();
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <TaskOverlay open onClose={onClose} workspaceHost={workspace}>
        <p>Details content</p>
      </TaskOverlay>
    );
    fireEvent.pointerDown(await screen.findByTestId('task-overlay-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
    workspace.remove();
  });

  it('does not dismiss through a Task draft guard during the modal handoff', async () => {
    const onClose = vi.fn();
    const workspace = document.createElement('div');
    document.body.append(workspace);
    render(
      <>
        <div role="alertdialog" data-state="open">
          <button type="button">Keep editing</button>
        </div>
        <TaskOverlay open modal={false} onClose={onClose} workspaceHost={workspace}>
          <p>Details content</p>
        </TaskOverlay>
      </>
    );

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    const keepEditing = screen.getByRole('button', { name: 'Keep editing' });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    fireEvent.pointerDown(keepEditing, { button: 0, pointerId: 1, pointerType: 'mouse' });

    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toBeInTheDocument();
    workspace.remove();
  });
});
