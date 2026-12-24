import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChecklistItem } from './types';
import { ChecklistReorder } from './ChecklistReorder';

const items: ChecklistItem[] = [
  { id: 4, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
  { id: 5, title: 'Book a table', dueDate: null, completedAt: null, position: 1 },
];

function renderReorder(onSave = vi.fn().mockResolvedValue(true), initialItems = items) {
  const onCancel = vi.fn();
  const onSessionChange = vi.fn();
  const view = render(
    <ChecklistReorder
      items={initialItems}
      onSave={onSave}
      onCancel={onCancel}
      onRequestReturnFocus={vi.fn()}
      onSessionChange={onSessionChange}
      onDraftStateChange={vi.fn()}
    />
  );
  return { ...view, onSave, onCancel, onSessionChange };
}

describe('ChecklistReorder', () => {
  it('focuses the first Move down control on entry', () => {
    renderReorder();

    expect(screen.getByRole('button', { name: 'Move Call florist down' })).toHaveFocus();
  });

  it('focuses the first Move down control when mounted in StrictMode', () => {
    render(
      <StrictMode>
        <ChecklistReorder
          items={items}
          onSave={vi.fn().mockResolvedValue(true)}
          onCancel={vi.fn()}
          onRequestReturnFocus={vi.fn()}
          onSessionChange={vi.fn()}
          onDraftStateChange={vi.fn()}
        />
      </StrictMode>
    );

    expect(screen.getByRole('button', { name: 'Move Call florist down' })).toHaveFocus();
  });

  it('does not repeat entry focus when item data changes while Save is focused', async () => {
    const onSave = vi.fn().mockResolvedValue(false);
    const view = renderReorder(onSave);
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);
    await screen.findByRole('alert');
    expect(save).toHaveFocus();

    view.rerender(
      <ChecklistReorder
        items={[
          items[1]!,
          {
            id: 6,
            title: 'Buy flowers',
            dueDate: null,
            completedAt: null,
            position: 1,
          },
          { ...items[0]!, title: 'Call florist soon' },
        ]}
        onSave={onSave}
        onCancel={vi.fn()}
        onRequestReturnFocus={vi.fn()}
        onSessionChange={vi.fn()}
        onDraftStateChange={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Save checklist order' })).toHaveFocus();
  });

  it('changes only the local draft during desktop drag and saves one exact order', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    renderReorder(onSave);
    const dataTransfer = { setData: vi.fn(), getData: vi.fn(() => '4'), effectAllowed: '' };
    fireEvent.dragStart(
      screen.getByRole('button', { name: 'Reorder checklist item Call florist' }),
      {
        dataTransfer,
      }
    );
    fireEvent.dragOver(screen.getByRole('listitem', { name: /Book a table/ }));
    fireEvent.drop(screen.getByRole('listitem', { name: /Book a table/ }), { dataTransfer });

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('list').textContent).toContain('Book a table');
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist order' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([5, 4]));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('keeps focus on the moved item when its Move up control remains enabled', () => {
    const third: ChecklistItem = {
      id: 6,
      title: 'Buy flowers',
      dueDate: null,
      completedAt: null,
      position: 2,
    };
    renderReorder(undefined, [...items, third]);
    const moveUp = screen.getByRole('button', { name: 'Move Buy flowers up' });
    moveUp.focus();
    fireEvent.click(moveUp);

    expect(screen.getByRole('status')).toHaveTextContent('Moved Buy flowers to position 2 of 3');
    expect(screen.getByRole('button', { name: 'Move Buy flowers up' })).toHaveFocus();
    expect(screen.getByRole('list').textContent?.indexOf('Buy flowers')).toBeLessThan(
      screen.getByRole('list').textContent?.indexOf('Book a table') ?? 0
    );
  });

  it('moves focus to Move down when the item reaches the top', () => {
    renderReorder();
    const moveUp = screen.getByRole('button', { name: 'Move Book a table up' });
    moveUp.focus();
    fireEvent.click(moveUp);

    expect(screen.getByRole('button', { name: 'Move Book a table down' })).toHaveFocus();
  });

  it('moves focus to Move up when the item reaches the bottom', () => {
    renderReorder();
    const moveDown = screen.getByRole('button', { name: 'Move Call florist down' });
    moveDown.focus();
    fireEvent.click(moveDown);

    expect(screen.getByRole('button', { name: 'Move Call florist up' })).toHaveFocus();
  });

  it('cancels the temporary order without saving it', () => {
    const { onSave, onCancel } = renderReorder();
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel checklist order' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps a failed draft order visible for Retry', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderReorder(onSave);
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist order' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save checklist order.');
    expect(screen.getByRole('button', { name: 'Move Book a table up' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry checklist order' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  });

  it('keeps Save focused when retrying a failed order fails again', async () => {
    let resolveRetry!: (saved: boolean) => void;
    const retryPromise = new Promise<boolean>((resolve) => {
      resolveRetry = resolve;
    });
    const onSave = vi.fn().mockResolvedValueOnce(false).mockReturnValueOnce(retryPromise);
    renderReorder(onSave);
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
    expect(save).toHaveAccessibleName('Saving…');

    resolveRetry(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save checklist order.');
    expect(save).toHaveFocus();
  });

  it('keeps Save focused and focusable while saving, then after a failed save', async () => {
    let resolveSave!: (saved: boolean) => void;
    const savePromise = new Promise<boolean>((resolve) => {
      resolveSave = resolve;
    });
    const onSave = vi.fn().mockReturnValue(savePromise);
    renderReorder(onSave);
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);

    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(save).toHaveAccessibleName('Saving…');
    expect(save).toHaveFocus();
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);

    resolveSave(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save checklist order.');
    expect(save).toHaveFocus();
  });

  it('keeps reorder controls focusable and ignores them while a save is pending', async () => {
    let resolveSave!: (saved: boolean) => void;
    const savePromise = new Promise<boolean>((resolve) => {
      resolveSave = resolve;
    });
    const { onCancel, onSave } = renderReorder(vi.fn().mockReturnValue(savePromise));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    save.focus();
    fireEvent.click(save);

    const pendingControls = [
      screen.getByRole('button', { name: 'Reorder checklist item Call florist' }),
      screen.getByRole('button', { name: 'Move Book a table down' }),
      screen.getByRole('button', { name: 'Cancel checklist order' }),
    ];
    for (const control of pendingControls) {
      expect(control).toHaveAttribute('aria-disabled', 'true');
      expect((control as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(control);
    }

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('list').textContent?.indexOf('Book a table')).toBeLessThan(
      screen.getByRole('list').textContent?.indexOf('Call florist') ?? 0
    );

    resolveSave(false);
    await screen.findByRole('alert');
  });
});
