import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskApi } from './api';
import { TaskCompletionProvider } from './TaskCompletionProvider';
import { TaskLifecycleProvider } from './TaskLifecycleProvider';
import type { TaskDetail, TaskSummary } from './types';
import { TaskRow } from './TaskRow';
import { TaskSection } from './TaskSection';

vi.mock('./api', () => ({
  taskApi: {
    list: vi.fn(),
    get: vi.fn(),
    complete: vi.fn(),
    reopen: vi.fn(),
    archive: vi.fn(),
    restoreArchive: vi.fn(),
    softDelete: vi.fn(),
    restoreDeleted: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
}));

const task = (changes: Partial<TaskSummary> = {}): TaskSummary => ({
  id: 7,
  key: 'TASK-7',
  title: 'Review the release notes',
  priority: 'HIGH',
  dueDate: '2026-10-24',
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-10-18T10:00:00Z',
  updatedAt: '2026-10-18T10:00:00Z',
  ...changes,
  tags: changes.tags ?? [],
});

function renderTaskRow(
  changes: Partial<TaskSummary> = {},
  props: {
    onOpen?: (taskId: number) => void;
    selected?: boolean;
    onCompletionIntent?: (taskId: number, completed: boolean) => void;
  } = {}
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskCompletionProvider>
        <TaskLifecycleProvider userId={1}>
          <ul>
            <TaskRow
              task={task(changes)}
              now={new Date(2026, 9, 18, 12)}
              userId={1}
              onCompletionIntent={props.onCompletionIntent}
              onOpen={props.onOpen ?? vi.fn()}
              selected={props.selected ?? false}
            />
          </ul>
        </TaskLifecycleProvider>
      </TaskCompletionProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(taskApi.complete).mockResolvedValue({
    data: { ...task(), completedAt: '2026-10-22T01:00:00Z', description: null, deletedAt: null },
  } as never);
  vi.mocked(taskApi.reopen).mockResolvedValue({
    data: { ...task(), completedAt: null, description: null, deletedAt: null },
  } as never);
  vi.mocked(taskApi.archive).mockResolvedValue({
    data: { ...task(), archivedAt: '2026-10-24T12:00:00Z', description: null, deletedAt: null },
  } as never);
  vi.mocked(taskApi.restoreArchive).mockResolvedValue({
    data: { ...task(), description: null, deletedAt: null },
  } as never);
  vi.mocked(taskApi.softDelete).mockResolvedValue({ data: undefined } as never);
  vi.mocked(taskApi.restoreDeleted).mockResolvedValue({
    data: { ...task(), description: null, deletedAt: null },
  } as never);
});

describe('TaskRow', () => {
  it('shows up to two tag chips and a count for the remaining tags without changing row opening', () => {
    const onOpen = vi.fn();
    renderTaskRow(
      {
        tags: [
          { id: 1, name: 'Backend' },
          { id: 2, name: 'Planning' },
          { id: 3, name: 'Research' },
          { id: 4, name: 'Urgent' },
          { id: 5, name: 'Writing' },
        ],
      },
      { onOpen }
    );

    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });
    expect(within(opener).getByText('Backend')).toBeInTheDocument();
    expect(within(opener).getByText('Planning')).toBeInTheDocument();
    expect(within(opener).getByText('+3')).toBeInTheDocument();
    expect(within(opener).queryByText('Research')).not.toBeInTheDocument();
    expect(within(opener).queryByRole('button')).not.toBeInTheDocument();
    expect(opener).not.toHaveAttribute('aria-describedby');

    fireEvent.click(opener);
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it('renders task metadata in the approved key, due date, priority, tags order', () => {
    renderTaskRow({
      tags: [
        { id: 1, name: 'Architecture' },
        { id: 2, name: 'Backend' },
        { id: 3, name: 'Planning' },
      ],
    });

    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });
    const metadata = within(opener).getByText('TASK-7').parentElement;
    expect(metadata).not.toBeNull();
    expect(Array.from(metadata!.children).map((child) => child.textContent?.trim())).toEqual([
      'TASK-7',
      'Oct 24',
      'High',
      'Architecture',
      'Backend',
      '+1',
      'more tags: Planning',
    ]);
  });

  it('shows one tag without a remaining count', () => {
    renderTaskRow({ tags: [{ id: 1, name: 'Backend' }] });
    expect(screen.getByText('Backend')).toBeInTheDocument();
    expect(screen.queryByText(/^\+\d+$/)).not.toBeInTheDocument();
  });

  it('shows both tags when there are exactly two', () => {
    renderTaskRow({
      tags: [
        { id: 1, name: 'Backend' },
        { id: 2, name: 'Planning' },
      ],
    });
    expect(screen.getByText('Backend')).toBeInTheDocument();
    expect(screen.getByText('Planning')).toBeInTheDocument();
    expect(screen.queryByText(/^\+\d+$/)).not.toBeInTheDocument();
  });

  it('announces hidden tags once after the remaining tag count', () => {
    const tags = [
      { id: 1, name: 'Architecture' },
      { id: 2, name: 'Backend' },
      { id: 3, name: 'Planning' },
      { id: 4, name: 'Research' },
    ];
    renderTaskRow({ tags });

    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });
    expect(opener).toHaveAccessibleName(
      /^(?!.*Architecture.*Architecture)(?!.*Backend.*Backend)(?!.*Planning.*Planning)(?!.*Research.*Research).*Architecture.*Backend.*\+2.*more tags: Planning, Research$/
    );
  });

  it.each([0, 1, 2])('does not announce hidden tag text with %s visible tags', (tagCount) => {
    const tags = [
      { id: 1, name: 'Architecture' },
      { id: 2, name: 'Backend' },
      { id: 3, name: 'Planning' },
      { id: 4, name: 'Research' },
    ];
    renderTaskRow({ tags: tags.slice(0, tagCount) });

    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });
    expect(opener).not.toHaveAccessibleName(/more tags:/);
    expect(opener.textContent).not.toContain('more tags:');
  });

  it('omits tag chips when there are no tags', () => {
    renderTaskRow();
    expect(screen.queryByText('Backend')).not.toBeInTheDocument();
    expect(screen.queryByText(/^\+\d+$/)).not.toBeInTheDocument();
  });

  // @covers AC-19.1, AC-23.5
  it('opens row actions independently from the row opener and completion control', () => {
    const onOpen = vi.fn();
    const onCompletionIntent = vi.fn();
    renderTaskRow({}, { onOpen, onCompletionIntent });

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for TASK-7' }), {
      key: 'Enter',
    });

    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Move to Trash' })).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onCompletionIntent).not.toHaveBeenCalled();
  });

  it('closes the row menu on Escape and restores focus to its trigger', async () => {
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('starts Archive from the row menu without a confirmation dialog', async () => {
    renderTaskRow();
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for TASK-7' }), {
      key: 'Enter',
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));

    await waitFor(() => expect(taskApi.archive).toHaveBeenCalledWith(7));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps More actions focused after a failed archive and focuses it when lifecycle Retry is pressed', async () => {
    vi.mocked(taskApi.archive).mockRejectedValueOnce(new Error('archive failed'));
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't archive this task/i);
    expect(trigger).toHaveFocus();

    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(trigger).toHaveFocus();
  });

  it('returns focus to More actions when the row Trash dialog is cancelled with Escape', async () => {
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));

    const dialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(taskApi.softDelete).not.toHaveBeenCalled();
  });

  it('keeps the Trash confirm button focused and enabled during a held delete, with one request', async () => {
    let resolveDelete!: (value: { data: undefined }) => void;
    vi.mocked(taskApi.softDelete).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelete = resolve;
      }) as never
    );
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move to Trash' });
    confirm.focus();
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveProperty('disabled', false);
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');
    const rowTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="More actions for TASK-7"]'
    );
    if (!rowTrigger) throw new Error('Expected the row More actions trigger');
    expect(rowTrigger).toHaveAttribute('aria-disabled', 'true');
    expect(rowTrigger).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');

    resolveDelete({ data: undefined });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('keeps the Trash confirm button focused after a failed delete', async () => {
    vi.mocked(taskApi.softDelete).mockRejectedValueOnce(new Error('delete failed'));
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move to Trash' });
    confirm.focus();
    fireEvent.click(confirm);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /couldn't move this task to Trash/i
    );
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveProperty('disabled', false);
  });

  it('retries the failed delete operation from the row lifecycle Retry', async () => {
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('delete failed'))
      .mockResolvedValueOnce({ data: undefined } as never);
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));
    await within(dialog).findByRole('alert');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    const retry = await screen.findByRole('button', { name: 'Retry' });
    const row = screen.getByRole('listitem');
    const error = within(row).getByRole('alert');
    expect(row).toHaveClass('flex-wrap');
    expect(error).toHaveClass('basis-full');
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
    expect(taskApi.archive).not.toHaveBeenCalled();
    expect(trigger).toHaveFocus();
  });

  it('returns focus to row Retry after the second delete attempt fails', async () => {
    let rejectRetry!: (reason: Error) => void;
    const retryRequest = new Promise<AxiosResponse<void>>((_, reject) => {
      rejectRetry = reject;
    });
    vi.mocked(taskApi.softDelete).mockRejectedValueOnce(new Error('first delete failed'));
    renderTaskRow();
    const trigger = screen.getByRole('button', { name: 'More actions for TASK-7' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));
    await within(dialog).findByRole('alert');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    const retry = await screen.findByRole('button', { name: 'Retry' });
    vi.mocked(taskApi.softDelete).mockReturnValueOnce(retryRequest);
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
    expect(trigger).toHaveFocus();

    await act(async () => rejectRetry(new Error('retry failed')));
    const currentRetry = screen.getByRole('button', { name: 'Retry' });
    await waitFor(() => expect(currentRetry).toHaveFocus());
  });

  // @covers AC-17.3, AC-17.5
  it('renders title and available metadata in the approved two-line order', () => {
    const { container } = renderTaskRow();
    const row = screen.getByRole('listitem');
    const opener = within(row).getByRole('button', {
      name: /^Open Review the release notes\b/,
    });
    expect(opener).not.toHaveAttribute('aria-label');
    expect(opener).toHaveClass('relative');
    expect(opener).toHaveAccessibleName(/^Open Review the release notes\b/);
    const title = within(opener).getByText('Review the release notes');
    const key = within(opener).getByText('TASK-7');
    const priority = within(opener).getByText('High');
    const dueDate = within(opener).getByText('Oct 24');

    expect(title).toBeInTheDocument();
    expect(key.compareDocumentPosition(dueDate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      dueDate.compareDocumentPosition(priority) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(row.querySelector('svg')).toBeInTheDocument();
    expect(row.querySelectorAll('button')).toHaveLength(3);
    expect(within(row).getByRole('checkbox', { name: 'Complete TASK-7' })).toBeInTheDocument();
    expect(row.textContent).not.toContain('description');
    expect(row.textContent).not.toContain('Engineering');
    expect(row.textContent).not.toContain('file');
  });

  it('separates the Task title and key in the accessible name when no other metadata is present', () => {
    renderTaskRow({ dueDate: null, priority: null });

    const opener = screen.getByRole('button', { name: 'Open Review the release notes TASK-7' });
    expect(opener).toHaveAccessibleName('Open Review the release notes TASK-7');
  });

  it.each([
    ['CRITICAL', 'Critical'],
    ['HIGH', 'High'],
    ['MEDIUM', 'Medium'],
    ['LOW', 'Low'],
  ] as const)('labels %s priority as %s', (priority, label) => {
    renderTaskRow({ priority });
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  // @covers AC-17.3
  it('omits absent due date and priority metadata', () => {
    const { container } = renderTaskRow({ priority: null, dueDate: null });

    expect(screen.getByText('TASK-7')).toBeInTheDocument();
    expect(screen.queryByText(/Today|Oct|Critical|High|Medium|Low/)).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-calendar-days')).toBeNull();
  });

  it.each([
    ['multi-sentence', 'Review the release notes. Confirm API compatibility. Share the summary.'],
    ['unbroken', `task-${'x'.repeat(200)}`],
  ])('wraps the full %s title without truncation', (_case, title) => {
    renderTaskRow({ title });

    const titleElement = screen.getByText(title);
    expect(titleElement).toHaveClass('break-words');
    expect(titleElement).not.toHaveClass(
      'truncate',
      'text-ellipsis',
      'overflow-hidden',
      'whitespace-nowrap'
    );
  });

  // @covers AC-21.2
  it('visually strikes through a persisted completion in the Active section', () => {
    renderTaskRow({ completedAt: '2026-10-22T01:00:00Z' });
    expect(screen.getByText('Review the release notes')).toHaveClass(
      'line-through',
      'text-muted-foreground'
    );
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-7' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  // @covers AC-19.1
  it('keeps completion independent from the row opener and reports the latest intent', async () => {
    vi.mocked(taskApi.get).mockResolvedValueOnce({
      data: { ...task(), description: null, deletedAt: null, checklist: [] },
    } as never);
    const onOpen = vi.fn();
    const onCompletionIntent = vi.fn();
    renderTaskRow({}, { onOpen, onCompletionIntent });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete TASK-7' }));

    expect(onOpen).not.toHaveBeenCalled();
    await waitFor(() => expect(onCompletionIntent).toHaveBeenCalledWith(7, true));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
  });

  // @covers BUG-144.25
  it('focuses Complete Anyway on the row checkbox immediately and respects focus moved during save', async () => {
    vi.mocked(taskApi.get).mockResolvedValue({
      data: {
        ...task(),
        description: null,
        deletedAt: null,
        checklist: [
          { id: 1, title: 'Unfinished item', dueDate: null, completedAt: null, position: 0 },
        ],
      },
    } as never);
    let finishComplete!: (response: AxiosResponse<TaskDetail>) => void;
    const completeSpy = vi.spyOn(taskApi, 'complete').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishComplete = resolve;
        })
    );
    renderTaskRow();

    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();
    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Anyway' }));
    await waitFor(() => expect(completeSpy).toHaveBeenCalledOnce());
    expect(checkbox).toHaveFocus();

    const opener = screen.getByRole('button', { name: /^Open Review the release notes/ });
    opener.focus();
    await act(async () =>
      finishComplete({
        data: {
          ...task(),
          completedAt: '2026-10-22T01:00:00Z',
          description: null,
          deletedAt: null,
          checklist: [
            { id: 1, title: 'Unfinished item', dueDate: null, completedAt: null, position: 0 },
          ],
        },
      } as AxiosResponse<TaskDetail>)
    );
    expect(opener).toHaveFocus();
  });

  it('serializes a row completion followed by an immediate reopen and keeps checkbox focus', async () => {
    vi.mocked(taskApi.get).mockResolvedValue({
      data: { ...task(), description: null, deletedAt: null, checklist: [] },
    } as never);
    let finishComplete!: (response: AxiosResponse<TaskDetail>) => void;
    let finishReopen!: (response: AxiosResponse<TaskDetail>) => void;
    const calls: string[] = [];
    const completeSpy = vi.spyOn(taskApi, 'complete').mockImplementation(
      () =>
        new Promise((resolve) => {
          calls.push('complete');
          finishComplete = resolve;
        })
    );
    const reopenSpy = vi.spyOn(taskApi, 'reopen').mockImplementation(
      () =>
        new Promise((resolve) => {
          calls.push('reopen');
          finishReopen = resolve;
        })
    );
    renderTaskRow();

    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();
    fireEvent.click(checkbox);
    await waitFor(() => expect(completeSpy).toHaveBeenCalledTimes(1));
    expect(checkbox).toHaveFocus();
    expect(checkbox).not.toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(checkbox);
    expect(checkbox).toHaveFocus();
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);

    await act(async () =>
      finishComplete({
        data: {
          ...task(),
          completedAt: '2026-10-22T01:00:00Z',
          description: null,
          deletedAt: null,
          checklist: [],
        },
      } as never)
    );
    await waitFor(() => expect(reopenSpy).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['complete', 'reopen']);
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-7' })).toBe(checkbox);
    expect(checkbox).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    await act(async () =>
      finishReopen({
        data: {
          ...task(),
          completedAt: null,
          description: null,
          deletedAt: null,
          checklist: [],
        },
      } as never)
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(checkbox).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('keeps the native completion button keyboard-focusable without opening the row', () => {
    const onOpen = vi.fn();
    renderTaskRow({}, { onOpen });
    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();

    expect(checkbox.tagName).toBe('BUTTON');
    expect(checkbox.tabIndex).toBe(0);
    expect(checkbox).toHaveFocus();
    fireEvent.keyDown(checkbox, { key: ' ' });
    fireEvent.keyDown(checkbox, { key: 'Enter' });

    expect(onOpen).not.toHaveBeenCalled();
    expect(checkbox).toHaveFocus();
  });

  // @covers AC-21.7
  it('shows persistent inline retry feedback after a failed save', async () => {
    vi.mocked(taskApi.complete).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(taskApi.get)
      .mockResolvedValueOnce({
        data: { ...task(), description: null, deletedAt: null, checklist: [] },
      } as never)
      .mockRejectedValueOnce(new Error('offline'));
    renderTaskRow();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete TASK-7' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/TASK-7/)).toBeInTheDocument();
    expect(
      within(alert).getByRole('button', { name: 'Retry TASK-7 completion save' })
    ).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-7' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.getByText(/Could not save TASK-7/)).toBeInTheDocument();
  });

  it('returns focus to the completion checkbox when a failed save is retried', async () => {
    vi.mocked(taskApi.get)
      .mockResolvedValueOnce({
        data: { ...task(), description: null, deletedAt: null, checklist: [] },
      } as never)
      .mockRejectedValueOnce(new Error('offline'));
    vi.mocked(taskApi.complete)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        data: {
          ...task(),
          completedAt: '2026-10-22T01:00:00Z',
          description: null,
          deletedAt: null,
        },
      } as never);
    renderTaskRow();

    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();
    fireEvent.click(checkbox);
    await screen.findByRole('alert');

    const retry = screen.getByRole('button', { name: 'Retry TASK-7 completion save' });
    retry.focus();
    fireEvent.click(retry);

    const reopened = await screen.findByRole('checkbox', { name: 'Reopen TASK-7' });
    expect(reopened).toHaveFocus();
  });

  // @covers AC-19.1
  it('opens from title and key clicks and keeps native keyboard focusability', () => {
    const onOpen = vi.fn();
    renderTaskRow({}, { onOpen });
    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });

    opener.focus();
    expect(opener).toHaveFocus();
    expect(opener.tabIndex).toBe(0);
    within(opener).getByText('Review the release notes').click();
    within(opener).getByText('TASK-7').click();
    expect(onOpen).toHaveBeenNthCalledWith(1, 7);
    expect(onOpen).toHaveBeenNthCalledWith(2, 7);
  });

  it('marks the selected task and provides a visible focus indicator', () => {
    renderTaskRow({}, { selected: true });
    const opener = screen.getByRole('button', { name: /^Open Review the release notes\b/ });

    expect(opener).toHaveAttribute('aria-pressed', 'true');
    expect(opener).toHaveClass('focus-visible:ring-2');
  });
});

describe('TaskSection', () => {
  it('renders a text heading, count, and independent completion/open controls', () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <TaskCompletionProvider>
          <TaskLifecycleProvider userId={1}>
            <TaskSection
              title="Completed"
              tasks={[task({ completedAt: '2026-10-22T01:00:00Z' })]}
              expanded
              onExpandedChange={vi.fn()}
              now={new Date(2026, 9, 18, 12)}
              userId={1}
              onOpen={vi.fn()}
              selectedTaskId={null}
            />
          </TaskLifecycleProvider>
        </TaskCompletionProvider>
      </QueryClientProvider>
    );

    const heading = screen.getByRole('heading', { name: 'Completed' });
    expect(heading.parentElement).toHaveTextContent('1');
    expect(screen.getByRole('listitem')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Open Review the release notes\b/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-7' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  // @covers AC-17.5
  it('shows the exact empty message for Active without fake rows or controls', () => {
    const onExpandedChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TaskCompletionProvider>
          <TaskLifecycleProvider userId={1}>
            <TaskSection
              title="Active"
              tasks={[]}
              expanded
              onExpandedChange={onExpandedChange}
              now={new Date(2026, 9, 18)}
              userId={1}
              onOpen={vi.fn()}
              selectedTaskId={null}
            />
          </TaskLifecycleProvider>
        </TaskCompletionProvider>
      </QueryClientProvider>
    );

    expect(screen.getByText('No active tasks.')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    const collapseButton = screen.getByRole('button', { name: 'Collapse Active section' });
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapseButton);
    expect(onExpandedChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('heading', { name: 'Active' })).toBeInTheDocument();
    expect(screen.getByText('No active tasks.')).toBeInTheDocument();
  });
});
