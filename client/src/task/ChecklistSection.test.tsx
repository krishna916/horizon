import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistItem } from './types';
import type { TaskDraftRegistration } from './TaskDraftNavigationGuard';
import { ChecklistSection } from './ChecklistSection';

const actions = vi.hoisted(() => ({
  addItem: vi.fn(),
  patchItem: vi.fn(),
  completeItem: vi.fn(),
  reopenItem: vi.fn(),
  removeItem: vi.fn(),
  restoreItem: vi.fn(),
  reorderItems: vi.fn(),
}));
const draftGuard = vi.hoisted(() => ({
  register: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('./useTaskChecklist', () => ({
  useTaskChecklist: () => ({
    ...actions,
    isPending: false,
    isError: false,
  }),
}));
vi.mock('./TaskDraftNavigationGuard', () => ({
  useTaskDraftGuard: () => draftGuard,
}));

const item: ChecklistItem = {
  id: 4,
  title: 'Call florist',
  dueDate: null,
  completedAt: null,
  position: 0,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderChecklist(items: ChecklistItem[] = [item], editBlocked = false) {
  const onEditSessionChange = vi.fn();
  const props = {
    taskId: 12,
    userId: 1,
    items,
    editBlocked,
    onEditSessionChange,
  };
  const view = render(<ChecklistSection {...props} />);
  return {
    ...view,
    onEditSessionChange,
    setItems: (nextItems: ChecklistItem[]) =>
      view.rerender(<ChecklistSection {...props} items={nextItems} />),
    setEditBlocked: (nextEditBlocked: boolean) =>
      view.rerender(<ChecklistSection {...props} editBlocked={nextEditBlocked} />),
  };
}

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  actions.addItem.mockResolvedValue({ ...item, id: 5 });
  actions.patchItem.mockImplementation(async (_id: number, patch: Partial<ChecklistItem>) => ({
    ...item,
    ...patch,
  }));
  actions.completeItem.mockResolvedValue({ ...item, completedAt: '2026-10-23T00:00:00Z' });
  actions.reopenItem.mockResolvedValue(item);
  actions.removeItem.mockResolvedValue(undefined);
  actions.restoreItem.mockResolvedValue(item);
  actions.reorderItems.mockResolvedValue([item]);
});

afterEach(() => vi.useRealTimers());

describe('ChecklistSection', () => {
  it('adds a trimmed title on Enter without a separate Save action', async () => {
    renderChecklist([]);
    const input = screen.getByRole('textbox', { name: 'Add checklist item' });
    input.focus();
    fireEvent.change(input, { target: { value: '  Book a table  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(actions.addItem).toHaveBeenCalledWith('Book a table'));
    expect(input).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Save checklist item' })).not.toBeInTheDocument();
  });

  it('keeps the Add field focused and ignores a second Enter while adding', async () => {
    const pendingAdd = deferred<ChecklistItem>();
    actions.addItem.mockReturnValueOnce(pendingAdd.promise);
    renderChecklist([]);
    const input = screen.getByRole('textbox', { name: 'Add checklist item' });
    input.focus();
    fireEvent.change(input, { target: { value: 'Book a table' } });

    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    expect(actions.addItem).toHaveBeenCalledTimes(1);
    expect(input).toHaveAttribute('readonly');
    expect(input).not.toBeDisabled();
    expect(input).toHaveFocus();

    await act(async () => {
      pendingAdd.resolve({ ...item, id: 5 });
      await pendingAdd.promise;
      await Promise.resolve();
    });
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
  });

  it('does not submit a blank quick-add title', () => {
    renderChecklist([]);
    const input = screen.getByRole('textbox', { name: 'Add checklist item' });
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(actions.addItem).not.toHaveBeenCalled();
  });

  it('requires explicit Save for a title rename and Cancel discards the draft', async () => {
    const { onEditSessionChange, setItems } = renderChecklist();
    const editButton = screen.getByRole('button', { name: 'Edit checklist item Call florist' });
    fireEvent.click(editButton);
    const input = screen.getByRole('textbox', { name: 'Checklist item title' });
    expect(input).toHaveFocus();
    expect(input.closest('[data-task-draft-scope]')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'Call the florist' } });
    expect(actions.patchItem).not.toHaveBeenCalled();
    expect(onEditSessionChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel checklist item title' }));
    expect(screen.getByText('Call florist')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toHaveFocus();
    expect(actions.patchItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Call florist' }));
    const secondInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    fireEvent.change(secondInput, {
      target: { value: 'Call the florist' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist item title' }));
    await waitFor(() =>
      expect(actions.patchItem).toHaveBeenCalledWith(4, { title: 'Call the florist' })
    );
    await waitFor(() => expect(onEditSessionChange).toHaveBeenLastCalledWith(false));
    const editButtonAfterSave = screen.getByRole('button', {
      name: 'Edit checklist item Call florist',
    });
    expect(editButtonAfterSave).toHaveFocus();
    setItems([{ ...item, title: 'Call the florist' }]);
    expect(
      screen.getByRole('button', { name: 'Edit checklist item Call the florist' })
    ).toHaveFocus();
  });

  it('cancels a checklist title edit with Escape and returns focus to Edit', () => {
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Call florist' }));
    const input = screen.getByRole('textbox', { name: 'Checklist item title' });
    input.focus();

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toHaveFocus();
    expect(actions.patchItem).not.toHaveBeenCalled();
  });

  it('keeps the title input and Save button focusable during a pending title save', async () => {
    const pendingPatch = deferred<ChecklistItem>();
    actions.patchItem.mockReturnValueOnce(pendingPatch.promise);
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Call florist' }));
    const input = screen.getByRole('textbox', { name: 'Checklist item title' });
    fireEvent.change(input, { target: { value: 'Call the florist' } });
    const saveButton = screen.getByRole('button', { name: 'Save checklist item title' });
    saveButton.focus();
    fireEvent.click(saveButton);

    expect(input).toHaveAttribute('readonly');
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');
    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);
    expect(actions.patchItem).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingPatch.resolve({ ...item, title: 'Call the florist' });
      await pendingPatch.promise;
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toHaveFocus();
  });

  it('persists a selected date and Clear immediately', async () => {
    const view = renderChecklist();
    const trigger = screen.getByRole('button', { name: 'Set due date for Call florist' });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.change(screen.getByLabelText('Due date for Call florist'), {
      target: { value: '2026-10-28' },
    });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() =>
      expect(actions.patchItem).toHaveBeenCalledWith(4, { dueDate: '2026-10-28' })
    );

    view.setItems([{ ...item, dueDate: '2026-10-28' }]);
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: 'Clear due date for Call florist' }));
    expect(trigger).toHaveFocus();
    await waitFor(() => expect(actions.patchItem).toHaveBeenLastCalledWith(4, { dueDate: null }));
  });

  it('completes and reopens an item without losing checkbox focus', async () => {
    const pendingComplete = deferred<ChecklistItem>();
    actions.completeItem.mockReturnValueOnce(pendingComplete.promise);
    const { setItems } = renderChecklist();
    const checkbox = screen.getByRole('checkbox', { name: 'Complete checklist item Call florist' });
    checkbox.focus();
    fireEvent.click(checkbox);
    expect(actions.completeItem).toHaveBeenCalledWith(4);
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    expect(checkbox).not.toBeDisabled();
    fireEvent.click(checkbox);
    expect(actions.completeItem).toHaveBeenCalledTimes(1);
    expect(checkbox).toHaveFocus();

    await act(async () => {
      pendingComplete.resolve({ ...item, completedAt: '2026-10-23T00:00:00Z' });
      await pendingComplete.promise;
      await Promise.resolve();
    });

    const completedItem = { ...item, completedAt: '2026-10-23T00:00:00Z' };
    setItems([completedItem]);
    const reopenCheckbox = screen.getByRole('checkbox', {
      name: 'Reopen checklist item Call florist',
    });
    reopenCheckbox.focus();
    fireEvent.click(reopenCheckbox);
    await waitFor(() => expect(actions.reopenItem).toHaveBeenCalledWith(4));
    expect(reopenCheckbox).toHaveFocus();
    setItems([item]);
  });

  it('keeps a failed mutation recoverable with Retry', async () => {
    actions.addItem.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(item);
    renderChecklist([]);
    const input = screen.getByRole('textbox', { name: 'Add checklist item' });
    input.focus();
    fireEvent.change(input, { target: { value: 'Book a table' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not save checklist changes.');
    expect(input).toHaveValue('Book a table');
    expect(input).toHaveFocus();
    const retry = screen.getByRole('button', { name: 'Retry checklist change' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(actions.addItem).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(input).toHaveFocus();
  });

  it('focuses Add as soon as Retry starts while the retry is pending', async () => {
    const pendingRetry = deferred<ChecklistItem>();
    actions.addItem
      .mockRejectedValueOnce(new Error('write failed'))
      .mockReturnValueOnce(pendingRetry.promise);
    renderChecklist([]);
    const input = screen.getByRole('textbox', { name: 'Add checklist item' });
    input.focus();
    fireEvent.change(input, { target: { value: 'Book a table' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const retry = await screen.findByRole('button', { name: 'Retry checklist change' });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAttribute('readonly');
    expect((input as HTMLInputElement).readOnly).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Retry checklist change' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Saving checklist…');
    expect(actions.addItem).toHaveBeenCalledTimes(2);

    pendingRetry.resolve(item);
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(input).toHaveFocus();
  });

  it('keeps a failed title retry in the editor while pending and returns to Edit on success', async () => {
    const pendingRetry = deferred<ChecklistItem>();
    actions.patchItem
      .mockRejectedValueOnce(new Error('write failed'))
      .mockReturnValueOnce(pendingRetry.promise);
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Call florist' }));
    const titleInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    fireEvent.change(titleInput, { target: { value: 'Call the florist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist item title' }));

    const retry = await screen.findByRole('button', { name: 'Retry checklist change' });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(titleInput).toHaveFocus());
    expect(titleInput).toHaveAttribute('readonly');
    pendingRetry.resolve({ ...item, title: 'Call the florist' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toHaveFocus()
    );
  });

  it('keeps a failed title retry focused in the title input after it fails again', async () => {
    actions.patchItem
      .mockRejectedValueOnce(new Error('first write failed'))
      .mockRejectedValueOnce(new Error('second write failed'));
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Call florist' }));
    const titleInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    fireEvent.change(titleInput, { target: { value: 'Call the florist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist item title' }));

    const retry = await screen.findByRole('button', { name: 'Retry checklist change' });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(actions.patchItem).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(titleInput).toHaveFocus();
  });

  it('exposes keyboard-operable item controls with accessible names', () => {
    renderChecklist();
    expect(
      screen.getByRole('checkbox', { name: 'Complete checklist item Call florist' })
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Set due date for Call florist' })).toBeEnabled();
  });

  it('hides the last removed item and shows Undo after the save succeeds', async () => {
    renderChecklist();
    const removeButton = screen.getByRole('button', { name: 'Remove checklist item Call florist' });
    removeButton.focus();
    fireEvent.click(removeButton);

    expect(screen.queryByText('Call florist')).not.toBeInTheDocument();
    const addInput = screen.getByRole('textbox', { name: 'Add checklist item' });
    await waitFor(() => expect(addInput).toHaveFocus());
    expect(
      await screen.findByRole('button', { name: 'Undo removing Call florist' })
    ).toBeInTheDocument();
    await waitFor(() => expect(actions.removeItem).toHaveBeenCalledWith(4));
    expect(addInput).toHaveFocus();
  });

  it('hides the row and focuses its neighbour while remove is pending', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const third: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    const pendingRemove = deferred<void>();
    actions.removeItem.mockResolvedValueOnce(undefined).mockReturnValueOnce(pendingRemove.promise);
    renderChecklist([item, second, third]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    await screen.findByRole('button', { name: 'Undo removing Call florist' });

    const removeSecond = screen.getByRole('button', { name: 'Remove checklist item Book a table' });
    const nextEdit = screen.getByRole('button', { name: 'Edit checklist item Buy flowers' });
    removeSecond.focus();
    fireEvent.click(removeSecond);

    await waitFor(() => {
      expect(screen.queryByText('Book a table')).not.toBeInTheDocument();
      expect(nextEdit).toHaveFocus();
    });
    expect(
      screen.queryByRole('button', { name: 'Undo removing Call florist' })
    ).not.toBeInTheDocument();
    expect(nextEdit).toHaveAttribute('aria-disabled', 'true');
    expect((nextEdit as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent('Saving checklist…');
    expect(actions.removeItem).toHaveBeenCalledTimes(2);

    pendingRemove.resolve(undefined);
    await screen.findByRole('button', { name: 'Undo removing Book a table' });
    expect(nextEdit).toHaveFocus();
  });

  it('restores the row after remove fails and returns focus from the neighbour', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const pendingRemove = deferred<void>();
    actions.removeItem.mockReturnValueOnce(pendingRemove.promise);
    renderChecklist([item, second]);

    const removeButton = screen.getByRole('button', { name: 'Remove checklist item Book a table' });
    const previousEdit = screen.getByRole('button', { name: 'Edit checklist item Call florist' });
    removeButton.focus();
    fireEvent.click(removeButton);

    await waitFor(() => {
      expect(screen.queryByText('Book a table')).not.toBeInTheDocument();
      expect(previousEdit).toHaveFocus();
    });
    pendingRemove.reject(new Error('remove failed'));

    await waitFor(() => expect(screen.getByText('Book a table')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save checklist changes.');
    expect(screen.getByRole('button', { name: 'Edit checklist item Book a table' })).toHaveFocus();
  });

  it('does not return focus to a restored row after the user has moved away', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const pendingRemove = deferred<void>();
    actions.removeItem.mockReturnValueOnce(pendingRemove.promise);
    renderChecklist([item, second]);
    const outside = document.createElement('button');
    outside.textContent = 'Outside checklist';
    document.body.append(outside);

    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Book a table' }));
    await waitFor(() => expect(screen.queryByText('Book a table')).not.toBeInTheDocument());
    outside.focus();
    pendingRemove.reject(new Error('remove failed'));

    await waitFor(() => expect(screen.getByText('Book a table')).toBeInTheDocument());
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('removes an item to the next Edit control', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const third: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    renderChecklist([item, second, third]);
    const removeButton = screen.getByRole('button', { name: 'Remove checklist item Book a table' });
    removeButton.focus();
    fireEvent.click(removeButton);

    const nextEdit = await screen.findByRole('button', { name: 'Edit checklist item Buy flowers' });
    await waitFor(() => expect(screen.queryByText('Book a table')).not.toBeInTheDocument());
    expect(nextEdit).toHaveFocus();
  });

  it('removes the last item to the previous Edit control', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    const removeButton = screen.getByRole('button', { name: 'Remove checklist item Book a table' });
    removeButton.focus();
    fireEvent.click(removeButton);

    const previousEdit = screen.getByRole('button', { name: 'Edit checklist item Call florist' });
    await waitFor(() => expect(screen.queryByText('Book a table')).not.toBeInTheDocument());
    expect(previousEdit).toHaveFocus();
  });

  it('restores the same item identity and position when Undo is selected before eight seconds', async () => {
    const pendingRestore = deferred<ChecklistItem>();
    actions.restoreItem.mockReturnValueOnce(pendingRestore.promise);
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    await waitFor(() => expect(actions.removeItem).toHaveBeenCalledWith(4));
    const undoButton = await screen.findByRole('button', { name: 'Undo removing Call florist' });
    undoButton.focus();
    fireEvent.click(undoButton);
    expect(actions.restoreItem).toHaveBeenCalledTimes(1);
    expect(undoButton).toHaveAttribute('aria-disabled', 'true');
    expect(undoButton).not.toBeDisabled();
    expect(undoButton).toHaveFocus();
    fireEvent.click(undoButton);
    expect(actions.restoreItem).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingRestore.resolve(item);
      await pendingRestore.promise;
      await Promise.resolve();
    });
    expect(actions.restoreItem).toHaveBeenCalledWith(4);
    expect(screen.getByText('Call florist')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit checklist item Call florist' })).toHaveFocus();
    expect(actions.addItem).not.toHaveBeenCalled();
  });

  it('does not steal focus after the user moves away during a slow Undo', async () => {
    const pendingRestore = deferred<ChecklistItem>();
    actions.restoreItem.mockReturnValueOnce(pendingRestore.promise);
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Call florist' });
    const outside = document.createElement('button');
    outside.textContent = 'Outside checklist';
    document.body.append(outside);
    undo.focus();
    fireEvent.click(undo);
    outside.focus();

    await act(async () => {
      pendingRestore.resolve(item);
      await pendingRestore.promise;
      await Promise.resolve();
    });

    expect(screen.getByText('Call florist')).toBeInTheDocument();
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('restores an item while a Task field editor blocks checklist controls', async () => {
    const view = renderChecklist([item]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Call florist' });
    view.setEditBlocked(true);
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(4));
    expect(screen.getByText('Call florist')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Undo removing Call florist' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Checklist' })).toHaveFocus();
  });

  // @covers BUG-159.7
  it('restores an item while a reorder draft is dirty', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const third: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    renderChecklist([item, second, third]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Buy flowers' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Buy flowers' });
    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    expect(
      screen.getByRole('heading', { name: 'Checklist' }).closest('[data-task-draft-scope]')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(6));
    expect(
      screen.queryByRole('button', { name: 'Undo removing Buy flowers' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move Buy flowers up' })).toHaveFocus();
  });

  // @covers BUG-159.7
  it('returns focus to Checklist when Undo restores the only item in the reorder list', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const restored: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    const view = renderChecklist([item, second, restored]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Buy flowers' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Buy flowers' });
    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    view.setItems([]);
    actions.restoreItem.mockImplementationOnce(async () => {
      view.setItems([restored]);
      return restored;
    });
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(restored.id));
    expect(screen.getByRole('listitem', { name: 'Buy flowers' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Checklist' })).toHaveFocus();
  });

  it('uses the open title input when Undo restores an item during title editing', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Call florist' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Book a table' }));
    const titleInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(4));
    expect(titleInput).toHaveFocus();
  });

  it('returns focus to the open title input when Undo expires during title editing', async () => {
    vi.useFakeTimers();
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
    });
    const undo = screen.getByRole('button', { name: 'Undo removing Call florist' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit checklist item Book a table' }));
    const titleInput = screen.getByRole('textbox', { name: 'Checklist item title' });
    undo.focus();

    await act(async () => vi.advanceTimersByTimeAsync(8_000));

    expect(titleInput).toHaveFocus();
  });

  it('keeps focus on Undo while a retry is pending and when the retry fails again', async () => {
    const pendingRetry = deferred<ChecklistItem>();
    actions.restoreItem
      .mockRejectedValueOnce(new Error('restore failed'))
      .mockReturnValueOnce(pendingRetry.promise);
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    const undo = await screen.findByRole('button', { name: 'Undo removing Call florist' });
    undo.focus();
    fireEvent.click(undo);

    const retry = await screen.findByRole('button', { name: 'Retry undo checklist removal' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(undo).toHaveFocus());
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    expect((undo as HTMLButtonElement).disabled).toBe(false);

    pendingRetry.reject(new Error('restore failed again'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Could not undo checklist removal.')
    );
    expect(undo).toHaveFocus();
  });

  it('expires Undo after exactly eight seconds', async () => {
    vi.useFakeTimers();
    renderChecklist();
    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    await act(async () => Promise.resolve());
    expect(screen.getByRole('button', { name: 'Undo removing Call florist' })).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(7_999));
    expect(screen.getByRole('button', { name: 'Undo removing Call florist' })).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(
      screen.queryByRole('button', { name: 'Undo removing Call florist' })
    ).not.toBeInTheDocument();
  });

  it('returns focus to Add when an Undo offer expires while Undo has focus', async () => {
    vi.useFakeTimers();
    renderChecklist();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
    });
    const undoButton = screen.getByRole('button', { name: 'Undo removing Call florist' });
    undoButton.focus();

    await act(async () => vi.advanceTimersByTimeAsync(8_000));

    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toHaveFocus();
  });

  it('does not steal focus when an Undo offer expires while focus is elsewhere', async () => {
    vi.useFakeTimers();
    renderChecklist();
    const outside = document.createElement('button');
    outside.textContent = 'Outside checklist';
    document.body.append(outside);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
    });
    outside.focus();

    await act(async () => vi.advanceTimersByTimeAsync(8_000));

    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('cleans the Undo timer and recovery state when the detail unmounts', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const view = renderChecklist();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    const undoTimerIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 8_000);
    expect(undoTimerIndex).toBeGreaterThanOrEqual(0);
    const undoTimerId = setTimeoutSpy.mock.results[undoTimerIndex]?.value;
    await act(async () => vi.advanceTimersByTimeAsync(0));
    view.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(undoTimerId);
    expect(actions.restoreItem).not.toHaveBeenCalled();
    clearTimeoutSpy.mockRestore();
    setTimeoutSpy.mockRestore();
  });

  it('keeps removal retryable and keeps failed Undo recoverable', async () => {
    actions.removeItem
      .mockRejectedValueOnce(new Error('delete failed'))
      .mockResolvedValueOnce(undefined);
    actions.restoreItem
      .mockRejectedValueOnce(new Error('restore failed'))
      .mockResolvedValueOnce(item);
    renderChecklist();

    fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save checklist changes.');
    expect(screen.getByText('Call florist')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry checklist change' }));
    await waitFor(() => expect(actions.removeItem).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByRole('button', { name: 'Undo removing Call florist' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not undo checklist removal.');
    expect(screen.getByRole('button', { name: 'Undo removing Call florist' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry undo checklist removal' }));
    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Undo removing Call florist' })
      ).not.toBeInTheDocument()
    );
    expect(screen.getByText('Call florist')).toBeInTheDocument();
  });

  it('binds Undo to the most recent item when a second item is deleted', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(actions.removeItem).toHaveBeenCalledWith(4);
    expect(screen.queryByText('Call florist')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Book a table' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(actions.removeItem).toHaveBeenCalledWith(5);

    expect(
      await screen.findByRole('button', { name: 'Undo removing Book a table' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo removing Book a table' }));
    await waitFor(() => expect(actions.restoreItem).toHaveBeenCalledWith(5));
    await waitFor(() => expect(screen.getByText('Book a table')).toBeInTheDocument());
    expect(actions.restoreItem).not.toHaveBeenCalledWith(4);
  });

  it('keeps failed Undo retry available after the original eight-second window', async () => {
    vi.useFakeTimers();
    const pendingRestore = deferred<ChecklistItem>();
    const retryRestore = deferred<ChecklistItem>();
    actions.restoreItem
      .mockReturnValueOnce(pendingRestore.promise)
      .mockReturnValueOnce(retryRestore.promise);
    const { unmount } = renderChecklist();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Undo removing Call florist' })).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTimeAsync(7_900));
    fireEvent.click(screen.getByRole('button', { name: 'Undo removing Call florist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo removing Call florist' }));
    expect(actions.restoreItem).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    await act(async () => pendingRestore.reject(new Error('restore failed')));

    const retryButton = screen.getByRole('button', { name: 'Retry undo checklist removal' });
    await act(async () => {
      fireEvent.click(retryButton);
      fireEvent.click(retryButton);
    });
    expect(actions.restoreItem).toHaveBeenCalledTimes(2);
    expect(actions.restoreItem).toHaveBeenNthCalledWith(1, item.id);
    expect(actions.restoreItem).toHaveBeenNthCalledWith(2, item.id);

    await act(async () => retryRestore.resolve(item));
    expect(screen.queryByText('Removed Call florist')).not.toBeInTheDocument();
    unmount();
  });

  it('expires an unattempted Undo after eight seconds and clears its timer on unmount', async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const { unmount } = renderChecklist();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 8_000)).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(screen.queryByText('Removed Call florist')).not.toBeInTheDocument();
    unmount();

    const secondRender = renderChecklist();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove checklist item Call florist' }));
      await Promise.resolve();
    });
    const undoTimerIds = setTimeoutSpy.mock.calls.flatMap(([, delay], index) =>
      delay === 8_000 ? [setTimeoutSpy.mock.results[index]?.value] : []
    );
    expect(undoTimerIds).toHaveLength(2);
    secondRender.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(undoTimerIds[1]);
    clearTimeoutSpy.mockRestore();
    setTimeoutSpy.mockRestore();
  });

  it('returns focus to Reorder checklist after canceling and saving an order', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    const reorder = screen.getByRole('button', { name: 'Reorder checklist' });
    reorder.focus();
    fireEvent.click(reorder);

    expect(screen.getByRole('button', { name: 'Move Call florist down' })).toHaveFocus();
    const cancel = screen.getByRole('button', { name: 'Cancel checklist order' });
    cancel.focus();
    fireEvent.click(cancel);
    expect(screen.getByRole('button', { name: 'Reorder checklist' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    const moveUp = screen.getByRole('button', { name: 'Move Book a table up' });
    moveUp.focus();
    fireEvent.click(moveUp);
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reorder checklist' })).toHaveFocus()
    );
  });

  it('retries an order through Save and returns to Reorder checklist on success', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const pendingRetry = deferred<ChecklistItem[]>();
    actions.reorderItems
      .mockRejectedValueOnce(new Error('save failed'))
      .mockReturnValueOnce(pendingRetry.promise);
    renderChecklist([item, second]);
    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);

    const retry = await screen.findByRole('button', { name: 'Retry checklist order' });
    expect(save).toHaveFocus();
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(save).toHaveFocus());
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(save).toHaveTextContent('Saving…');
    expect(save).toHaveAccessibleName('Saving…');
    fireEvent.click(save);
    expect(actions.reorderItems).toHaveBeenCalledTimes(2);

    pendingRetry.resolve([second, item]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reorder checklist' })).toHaveFocus()
    );
  });

  it('locks all checklist item mutations while a reorder draft is dirty', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    renderChecklist([item, second]);
    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));

    expect(screen.getByRole('button', { name: 'Save checklist order' })).not.toHaveAttribute(
      'aria-disabled'
    );
    expect(
      screen.queryByRole('button', { name: 'Remove checklist item Call florist' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Complete checklist item Call florist' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Add checklist item' })).not.toBeInTheDocument();
    expect(actions.patchItem).not.toHaveBeenCalled();
    expect(actions.completeItem).not.toHaveBeenCalled();
    expect(actions.removeItem).not.toHaveBeenCalled();
    expect(actions.addItem).not.toHaveBeenCalled();
  });

  // @covers BUG-159.6
  it.each([
    { name: 'one item remains', savedItems: [{ ...item, id: 5, title: 'Book a table' }] },
    { name: 'no items remain', savedItems: [] as ChecklistItem[] },
  ])('focuses Checklist after a successful save when $name', async ({ savedItems }) => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const third: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    const pendingSave = deferred<ChecklistItem[]>();
    actions.reorderItems.mockReturnValue(pendingSave.promise);
    const view = renderChecklist([item, second, third]);

    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(actions.reorderItems).toHaveBeenCalledWith([5, 4, 6]));

    view.setItems(savedItems);
    pendingSave.resolve(savedItems);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Checklist' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Reorder checklist' })).not.toBeInTheDocument();
  });

  // @covers BUG-159.6
  it('retries a failed guard save with ids merged from refreshed checklist items', async () => {
    const second: ChecklistItem = { ...item, id: 5, title: 'Book a table', position: 1 };
    const third: ChecklistItem = { ...item, id: 6, title: 'Buy flowers', position: 2 };
    const added: ChecklistItem = { ...item, id: 7, title: 'Added elsewhere', position: 1 };
    actions.reorderItems
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValueOnce([second, added, item, third]);
    const view = renderChecklist([item, second, third]);

    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    await waitFor(() =>
      expect(draftGuard.register).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'checklist', dirty: true })
      )
    );
    const registration = draftGuard.register.mock.calls.at(-1)?.[0] as
      TaskDraftRegistration | undefined;
    const saveDraft = registration?.save;
    if (!saveDraft) throw new Error('The dirty checklist save was not registered with the guard');

    await act(async () => {
      expect(await saveDraft()).toBe(false);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save checklist order.');
    const retry = screen.getByRole('button', { name: 'Retry checklist order' });
    retry.focus();
    view.setItems([item, added, second, third]);
    expect(retry).toHaveFocus();
    fireEvent.click(retry);

    await waitFor(() => expect(actions.reorderItems).toHaveBeenCalledTimes(2));
    expect(actions.reorderItems).toHaveBeenNthCalledWith(1, [5, 4, 6]);
    expect(actions.reorderItems).toHaveBeenNthCalledWith(2, [5, 7, 4, 6]);
  });
});
