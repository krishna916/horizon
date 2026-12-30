import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { taskChecklistApi } from './api';
import { ChecklistReorder } from './ChecklistReorder';
import type { ChecklistItem, TaskDetail } from './types';
import { useTaskChecklist } from './useTaskChecklist';

const items: ChecklistItem[] = [
  { id: 4, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
  { id: 5, title: 'Book a table', dueDate: null, completedAt: null, position: 1 },
];
const thirdItem: ChecklistItem = {
  id: 6,
  title: 'Buy flowers',
  dueDate: null,
  completedAt: null,
  position: 2,
};
const fourthItem: ChecklistItem = {
  id: 7,
  title: 'Pick up flowers',
  dueDate: null,
  completedAt: null,
  position: 3,
};

interface RestoredDraftHarnessProps {
  readonly ownerId: number;
  readonly taskId: number;
  readonly restoredItemId: number;
  readonly onSave: (orderedIds: number[]) => Promise<boolean>;
}

function RestoredDraftHarness({
  ownerId,
  taskId,
  restoredItemId,
  onSave,
}: RestoredDraftHarnessProps) {
  const queryKey = ['tasks', ownerId, 'detail', taskId] as const;
  const { data } = useQuery<TaskDetail>({
    queryKey,
    queryFn: async () => {
      throw new Error('The seeded checklist query must remain disabled');
    },
    enabled: false,
  });
  const checklist = useTaskChecklist(ownerId, taskId);
  return (
    <>
      <button type="button" onClick={() => void checklist.restoreItem(restoredItemId)}>
        Restore removed item
      </button>
      <ChecklistReorder
        items={data?.checklist ?? []}
        onSave={onSave}
        onCancel={() => undefined}
        onRequestReturnFocus={() => undefined}
        onSessionChange={() => undefined}
        onDraftStateChange={() => undefined}
      />
    </>
  );
}

function renderReorder(
  onSave = vi.fn().mockResolvedValue(true),
  initialItems = items,
  includeOutside = false,
  includePrompt = false
) {
  const onCancel = vi.fn();
  const onSessionChange = vi.fn();
  const onRequestReturnFocus = vi.fn();
  const onDraftStateChange = vi.fn();
  const renderTree = (nextItems: ChecklistItem[]) => {
    const reorder = (
      <ChecklistReorder
        items={nextItems}
        onSave={onSave}
        onCancel={onCancel}
        onRequestReturnFocus={onRequestReturnFocus}
        onSessionChange={onSessionChange}
        onDraftStateChange={onDraftStateChange}
      />
    );
    return (
      <>
        {includeOutside && (
          <button type="button" aria-label="Outside reorder">
            Outside reorder
          </button>
        )}
        {includePrompt && (
          <div role="alertdialog" aria-label="Discard draft?" aria-modal="true">
            <button type="button">Save and continue</button>
          </div>
        )}
        {reorder}
      </>
    );
  };
  const view = render(renderTree(initialItems));
  return {
    ...view,
    onSave,
    onCancel,
    onSessionChange,
    onDraftStateChange,
    rerenderItems: (nextItems: ChecklistItem[]) => view.rerender(renderTree(nextItems)),
  };
}

const refreshedDraftCases: {
  name: string;
  initialItems: ChecklistItem[];
  movedButton: string;
  refreshedItems: ChecklistItem[];
  expectedIds: number[];
  expectedTitles: string[];
}[] = [
  {
    name: 'drops removed items and keeps the remaining user order',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    refreshedItems: items,
    expectedIds: [5, 4],
    expectedTitles: ['Book a table', 'Call florist'],
  },
  {
    name: 'inserts a new item at its current server index and uses current item data',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    refreshedItems: [
      { ...items[0]!, title: 'Call florist updated' },
      { id: 8, title: 'Added elsewhere', dueDate: null, completedAt: null, position: 1 },
      { ...items[1]!, title: 'Book a table updated', completedAt: '2026-12-30T00:00:00Z' },
      { ...thirdItem, completedAt: '2026-12-30T00:00:00Z' },
    ],
    expectedIds: [5, 8, 4, 6],
    expectedTitles: [
      'Book a table updated',
      'Added elsewhere',
      'Call florist updated',
      'Buy flowers',
    ],
  },
];

const cleanDraftCases: { name: string; refreshedItems: ChecklistItem[] }[] = [
  { name: 'one item remains', refreshedItems: [items[0]!] },
  { name: 'no items remain', refreshedItems: [] },
];

const focusCases: {
  name: string;
  initialItems: ChecklistItem[];
  movedButton?: string;
  focusedButton: string;
  refreshedItems: ChecklistItem[];
  expectedFocus: string;
  beforeFocusButton?: string;
  saveAfterRefresh?: boolean;
  failBeforeRefresh?: boolean;
  includeOutside?: boolean;
  includePrompt?: boolean;
  expectedIds?: number[];
}[] = [
  {
    name: 'moves to the same control on the next item when the focused item disappears',
    initialItems: [...items, thirdItem, fourthItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Move Call florist down',
    refreshedItems: [items[1]!, thirdItem, fourthItem],
    expectedFocus: 'Move Buy flowers down',
  },
  {
    name: 'uses the other control on the next item when the same direction is unavailable',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Move Call florist down',
    refreshedItems: [items[1]!, thirdItem],
    expectedFocus: 'Move Buy flowers up',
  },
  {
    name: 'falls back to the previous item when there is no next item',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Move Buy flowers up',
    refreshedItems: items,
    expectedFocus: 'Move Call florist up',
  },
  {
    name: 'moves to the other control when a surviving item reaches the first position',
    initialItems: [...items, thirdItem],
    focusedButton: 'Move Book a table up',
    refreshedItems: [items[1]!, thirdItem],
    expectedFocus: 'Move Book a table down',
  },
  {
    name: 'moves a disappearing drag grip to the next item grip',
    initialItems: [...items, thirdItem, fourthItem],
    focusedButton: 'Reorder checklist item Book a table',
    refreshedItems: [items[0]!, thirdItem, fourthItem],
    expectedFocus: 'Reorder checklist item Buy flowers',
  },
  {
    name: 'moves a disappearing drag grip to the previous item grip when there is no next item',
    initialItems: [...items, thirdItem],
    focusedButton: 'Reorder checklist item Buy flowers',
    refreshedItems: items,
    expectedFocus: 'Reorder checklist item Book a table',
  },
  {
    name: 'moves a disappearing drag grip to Save when no neighbour remains',
    initialItems: items,
    movedButton: 'Move Book a table up',
    focusedButton: 'Reorder checklist item Call florist',
    refreshedItems: [],
    expectedFocus: 'Save checklist order',
  },
  {
    name: 'moves to Move up when a surviving focused item becomes last',
    initialItems: [...items, thirdItem, fourthItem],
    movedButton: 'Move Buy flowers up',
    focusedButton: 'Move Book a table down',
    refreshedItems: items,
    expectedFocus: 'Move Book a table up',
  },
  {
    name: 'moves a disappearing Move button to Save when no neighbour remains',
    initialItems: items,
    movedButton: 'Move Book a table up',
    focusedButton: 'Move Call florist up',
    refreshedItems: [],
    expectedFocus: 'Save checklist order',
  },
  {
    name: 'moves to Save when the only surviving item has no usable move controls',
    initialItems: items,
    focusedButton: 'Move Call florist down',
    refreshedItems: [items[0]!],
    expectedFocus: 'Save checklist order',
  },
  // Regression guard: refreshing a list must not pull focus from the open navigation prompt.
  {
    name: 'does not move focus while the unsaved-changes prompt is open',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Save and continue',
    beforeFocusButton: 'Move Buy flowers up',
    refreshedItems: items,
    expectedFocus: 'Save and continue',
    includePrompt: true,
  },
  {
    name: 'keeps Retry focused and retries the merged ids after refreshed items arrive',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Retry checklist order',
    refreshedItems: items,
    expectedFocus: 'Retry checklist order',
    failBeforeRefresh: true,
    saveAfterRefresh: true,
    expectedIds: [5, 4],
  },
  {
    name: 'moves focus from Retry to Save when refreshed items make the draft clean',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Retry checklist order',
    refreshedItems: [items[1]!, items[0]!],
    expectedFocus: 'Save checklist order',
    failBeforeRefresh: true,
  },
  {
    name: 'does not steal focus from Cancel while still saving the merged ids',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Cancel checklist order',
    refreshedItems: items,
    expectedFocus: 'Cancel checklist order',
    saveAfterRefresh: true,
    expectedIds: [5, 4],
  },
  {
    name: 'does not steal focus from outside the list while still saving the merged ids',
    initialItems: [...items, thirdItem],
    movedButton: 'Move Book a table up',
    focusedButton: 'Outside reorder',
    refreshedItems: items,
    expectedFocus: 'Outside reorder',
    saveAfterRefresh: true,
    includeOutside: true,
    expectedIds: [5, 4],
  },
];

describe('ChecklistReorder', () => {
  // @covers BUG-159.9
  it('adopts a reordered refresh when the draft is clean and keeps Save unavailable', () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const view = renderReorder(onSave, [...items, thirdItem]);
    const focusedButton = screen.getByRole('button', { name: 'Move Book a table down' });
    focusedButton.focus();
    view.rerenderItems([
      { ...items[1]!, position: 0 },
      { ...thirdItem, position: 1 },
      { ...items[0]!, position: 2 },
    ]);

    expect(screen.getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
      'Book a table',
      'Buy flowers',
      'Call florist',
    ]);
    const save = screen.getByRole('button', { name: 'Save checklist order' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).not.toBeDisabled();
    expect(focusedButton).toHaveFocus();
    expect(view.onDraftStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ dirty: false, pending: false })
    );
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
  });

  // @covers BUG-159.9
  it('adopts server order for a clean draft when items are added and removed', () => {
    const view = renderReorder(vi.fn().mockResolvedValue(true), [...items, thirdItem]);
    const addedItem: ChecklistItem = {
      id: 8,
      title: 'Added elsewhere',
      dueDate: null,
      completedAt: null,
      position: 1,
    };
    view.rerenderItems([{ ...thirdItem, position: 0 }, addedItem, { ...items[0]!, position: 2 }]);

    expect(screen.getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
      'Buy flowers',
      'Added elsewhere',
      'Call florist',
    ]);
    expect(screen.getByRole('button', { name: 'Save checklist order' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(view.onDraftStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ dirty: false, pending: false })
    );
  });

  it('focuses the first Move down control on entry', () => {
    renderReorder();

    expect(screen.getByRole('button', { name: 'Move Call florist down' })).toHaveFocus();
  });

  // @covers BUG-159.7
  it('restores an item at its old slot in an open reorder draft', async () => {
    const first: ChecklistItem = { ...items[0]!, id: 40, title: 'First', position: 0 };
    const restored: ChecklistItem = { ...items[0]!, id: 41, title: 'Restored', position: 1 };
    const third: ChecklistItem = { ...items[0]!, id: 42, title: 'Third', position: 1 };
    const fourth: ChecklistItem = { ...items[0]!, id: 43, title: 'Fourth', position: 2 };
    const taskId = 12;
    const ownerId = 1;
    const queryKey = ['tasks', ownerId, 'detail', taskId] as const;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData<TaskDetail>(queryKey, {
      id: taskId,
      key: `TASK-${taskId}`,
      title: `Task ${taskId}`,
      priority: null,
      dueDate: null,
      inbox: false,
      completedAt: null,
      archivedAt: null,
      createdAt: '2026-10-20T10:00:00Z',
      updatedAt: '2026-10-20T10:00:00Z',
      tags: [],
      description: null,
      deletedAt: null,
      checklist: [first, third, fourth],
    });
    vi.spyOn(taskChecklistApi, 'restore').mockResolvedValue({ data: restored } as never);
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <QueryClientProvider client={queryClient}>
        <RestoredDraftHarness
          ownerId={ownerId}
          taskId={taskId}
          restoredItemId={restored.id}
          onSave={onSave}
        />
      </QueryClientProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Move Third up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore removed item' }));

    await waitFor(() => {
      expect(screen.getAllByRole('listitem').map((row) => row.getAttribute('aria-label'))).toEqual([
        'Third',
        'Restored',
        'First',
        'Fourth',
      ]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save checklist order' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([42, 41, 40, 43]));
    queryClient.clear();
  });

  // @covers BUG-159.6
  it('keeps focus on the body when the user blurs the list before items change', () => {
    const view = renderReorder(vi.fn().mockResolvedValue(true), [...items, thirdItem]);
    const focused = screen.getByRole('button', { name: 'Move Book a table up' });
    focused.focus();
    expect(focused).toHaveFocus();
    focused.blur();
    expect(document.body).toHaveFocus();

    view.rerenderItems([items[0]!, thirdItem]);

    expect(document.body).toHaveFocus();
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

  // @covers BUG-159.6
  it.each(refreshedDraftCases)('reconciles refreshed checklist data: $name', async (scenario) => {
    const onSave = vi.fn().mockResolvedValue(true);
    const view = renderReorder(onSave, scenario.initialItems);
    fireEvent.click(screen.getByRole('button', { name: scenario.movedButton }));
    view.rerenderItems(scenario.refreshedItems);

    fireEvent.click(screen.getByRole('button', { name: 'Save checklist order' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenLastCalledWith(scenario.expectedIds);

    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(scenario.expectedTitles);
    expect(
      screen.getByRole('button', { name: `Move ${scenario.expectedTitles[0]} up` })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', {
        name: `Move ${scenario.expectedTitles[scenario.expectedTitles.length - 1]} down`,
      })
    ).toBeDisabled();
  });

  // @covers BUG-159.6
  it.each(cleanDraftCases)(
    'clears failed-save UI when the refreshed draft is clean: $name',
    async (scenario) => {
      const onSave = vi.fn().mockResolvedValueOnce(false);
      const view = renderReorder(onSave);
      fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
      const save = screen.getByRole('button', { name: 'Save checklist order' });
      save.focus();
      fireEvent.click(save);
      await screen.findByRole('alert');
      expect(screen.getByRole('button', { name: 'Retry checklist order' })).toBeInTheDocument();

      view.rerenderItems(scenario.refreshedItems);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Retry checklist order' })
      ).not.toBeInTheDocument();
      expect(save).toHaveAttribute('aria-disabled', 'true');
      expect((save as HTMLButtonElement).disabled).toBe(false);
      expect(save).toHaveFocus();
      expect(onSave).toHaveBeenCalledTimes(1);
    }
  );

  // @covers BUG-159.6
  it.each(focusCases)('keeps the settled reorder focus: $name', async (scenario) => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const view = renderReorder(
      onSave,
      scenario.initialItems,
      scenario.includeOutside,
      scenario.includePrompt
    );
    if (scenario.movedButton) {
      fireEvent.click(screen.getByRole('button', { name: scenario.movedButton }));
    }

    if (scenario.failBeforeRefresh) {
      fireEvent.click(screen.getByRole('button', { name: 'Save checklist order' }));
      await screen.findByRole('alert');
    }
    if (scenario.beforeFocusButton) {
      const beforeFocus = screen.getByRole('button', { name: scenario.beforeFocusButton });
      beforeFocus.focus();
      expect(beforeFocus).toHaveFocus();
    }
    const focused = screen.getByRole('button', { name: scenario.focusedButton });
    focused.focus();
    expect(focused).toHaveFocus();
    view.rerenderItems(scenario.refreshedItems);

    const expectedFocus = screen.getByRole('button', { name: scenario.expectedFocus });
    if (scenario.includePrompt) {
      expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBeInTheDocument();
    }
    expect(expectedFocus).toHaveFocus();

    if (scenario.saveAfterRefresh) {
      const saveTarget =
        scenario.focusedButton === 'Retry checklist order'
          ? expectedFocus
          : screen.getByRole('button', { name: 'Save checklist order' });
      fireEvent.click(saveTarget);
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(scenario.failBeforeRefresh ? 2 : 1));
      expect(onSave).toHaveBeenLastCalledWith(scenario.expectedIds);
    }
  });
});
