import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { tagApi } from '@/tag/api';
import { taskApi } from './api';
import { TaskCompletionProvider } from './TaskCompletionProvider';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import type { TaskDraftRegistration } from './TaskDraftNavigationGuard';
import type { TaskDetail } from './types';
import { TaskDetailView } from './TaskDetailView';

vi.mock('@/tag/api', () => ({ tagApi: { suggest: vi.fn() } }));
vi.mock('./TaskDraftNavigationGuard', () => ({ useTaskDraftGuard: vi.fn(() => null) }));

// JSDOM omits Range geometry methods that ProseMirror calls after focusing the editor at its end.
if (typeof window.Range.prototype.getClientRects !== 'function') {
  Object.defineProperty(window.Range.prototype, 'getClientRects', { value: () => [] });
}
if (typeof window.Range.prototype.getBoundingClientRect !== 'function') {
  Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', {
    value: () => new DOMRect(0, 0, 0, 0),
  });
}

const task: TaskDetail = {
  id: 7,
  key: 'TASK-7',
  title: 'Review the release notes',
  priority: 'HIGH',
  dueDate: '2026-10-25',
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-10-18T10:00:00Z',
  updatedAt: '2026-10-18T10:00:00Z',
  tags: [],
  description: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Check the release notes.' }] }],
  },
  deletedAt: null,
  checklist: [],
};

const taggedTask: TaskDetail = {
  ...task,
  tags: [
    { id: 1, name: 'Planning' },
    { id: 2, name: 'Writing' },
  ],
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TaskCompletionProvider>{children}</TaskCompletionProvider>
      </QueryClientProvider>
    );
  };
}

describe('TaskDetailView', () => {
  const taskFieldCases = [
    { field: 'title', label: 'Title', readName: /^Task title:/, draft: 'Updated release title' },
    { field: 'priority', label: 'Priority', readName: /^Priority:/, draft: 'LOW' },
    { field: 'dueDate', label: 'Due date', readName: /^Due date:/, draft: '2026-10-26' },
  ] as const;

  it('focuses the title when detail mounts in the open Task dialog that still owns focus', async () => {
    const view = render(
      <StrictMode>
        <div role="dialog" aria-label="Task details" data-state="open" tabIndex={-1} />
      </StrictMode>,
      { wrapper: createWrapper() }
    );
    const dialog = screen.getByRole('dialog', { name: 'Task details' });
    dialog.focus();

    view.rerender(
      <StrictMode>
        <div role="dialog" aria-label="Task details" data-state="open" tabIndex={-1}>
          <TaskDetailView task={task} userId={1} />
        </div>
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByRole('button', { name: /^Task title:/ })).toHaveFocus());
  });

  it('does not focus a late Task title after focus has left the dialog container', async () => {
    const view = render(
      <StrictMode>
        <div role="dialog" aria-label="Task details" data-state="open" tabIndex={-1}>
          <button type="button">Keep focus here</button>
        </div>
      </StrictMode>,
      { wrapper: createWrapper() }
    );
    const keepFocus = screen.getByRole('button', { name: 'Keep focus here' });
    keepFocus.focus();

    view.rerender(
      <StrictMode>
        <div role="dialog" aria-label="Task details" data-state="open" tabIndex={-1}>
          <button type="button">Keep focus here</button>
          <TaskDetailView task={task} userId={1} />
        </div>
      </StrictMode>
    );

    expect(await screen.findByRole('button', { name: /^Task title:/ })).toBeInTheDocument();
    expect(keepFocus).toHaveFocus();
  });

  it.each(taskFieldCases)(
    'returns focus to the $field read control after Save',
    async (scenario) => {
      vi.spyOn(taskApi, 'update').mockResolvedValue({ data: task } as never);
      render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

      fireEvent.doubleClick(screen.getByRole('button', { name: scenario.readName }));
      fireEvent.change(screen.getByLabelText(scenario.label), {
        target: { value: scenario.draft },
      });
      const save = screen.getByRole('button', { name: 'Save' });
      save.focus();
      fireEvent.click(save);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: scenario.readName })).toHaveFocus()
      );
    }
  );

  it.each(taskFieldCases)(
    'returns focus to the $field read control after Cancel',
    async (scenario) => {
      render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

      fireEvent.doubleClick(screen.getByRole('button', { name: scenario.readName }));
      fireEvent.change(screen.getByLabelText(scenario.label), {
        target: { value: scenario.draft },
      });
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      fireEvent.click(cancel);

      await waitFor(() =>
        expect(screen.getByRole('button', { name: scenario.readName })).toHaveFocus()
      );
    }
  );

  it.each([
    {
      content: 'filled description',
      description: task.description,
      trigger: 'Edit task description',
    },
    { content: 'empty description', description: null, trigger: 'Add description…' },
  ])('returns focus to the $content target after Save', async ({ description, trigger }) => {
    render(<TaskDetailView task={{ ...task, description }} userId={1} />, {
      wrapper: createWrapper(),
    });

    fireEvent.click(screen.getByRole('button', { name: trigger }));
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);

    await waitFor(() => expect(screen.getByRole('button', { name: trigger })).toHaveFocus());
  });

  it.each([
    {
      content: 'filled description',
      description: task.description,
      trigger: 'Edit task description',
    },
    { content: 'empty description', description: null, trigger: 'Add description…' },
  ])('returns focus to the $content target after Cancel', async ({ description, trigger }) => {
    render(<TaskDetailView task={{ ...task, description }} userId={1} />, {
      wrapper: createWrapper(),
    });

    fireEvent.click(screen.getByRole('button', { name: trigger }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);

    await waitFor(() => expect(screen.getByRole('button', { name: trigger })).toHaveFocus());
  });

  it('does not move focus when the draft guard saves a field', async () => {
    const registrationRef = { current: null as TaskDraftRegistration | null };
    const guard = {
      register: vi.fn((registration: TaskDraftRegistration | null) => {
        registrationRef.current = registration;
      }),
      clear: vi.fn(),
      requestAction: vi.fn(),
      bypass: vi.fn(),
      handleEscape: vi.fn(),
      reset: vi.fn(),
      isBlocked: false,
      dialogToken: null,
      isPending: false,
      blockedCreateTraversal: false,
    };
    vi.mocked(useTaskDraftGuard).mockReturnValue(guard as never);
    vi.spyOn(taskApi, 'update').mockResolvedValue({ data: task } as never);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    function GuardSaveWrapper({ children }: { children: ReactNode }) {
      return (
        <>
          <button type="button">Outside task editor</button>
          <QueryClientProvider client={queryClient}>
            <TaskCompletionProvider>{children}</TaskCompletionProvider>
          </QueryClientProvider>
        </>
      );
    }

    try {
      render(<TaskDetailView task={task} userId={1} />, { wrapper: GuardSaveWrapper });
      fireEvent.doubleClick(
        screen.getByRole('button', { name: 'Task title: Review the release notes' })
      );
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Saved by the draft guard' },
      });
      await waitFor(() => expect(registrationRef.current?.dirty).toBe(true));
      const guardSave = registrationRef.current?.save;
      expect(guardSave).toBeDefined();
      const outside = screen.getByRole('button', { name: 'Outside task editor' });
      outside.focus();

      await act(async () => {
        expect(await guardSave?.()).toBe(true);
      });

      expect(outside).toHaveFocus();
    } finally {
      vi.mocked(useTaskDraftGuard).mockReturnValue(null);
    }
  });

  it('guards a second Save while the first field save is pending', async () => {
    let finishUpdate: (() => void) | null = null;
    const updateSpy = vi.spyOn(taskApi, 'update').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishUpdate = () => resolve({ data: task } as never);
        }) as never
    );
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    );
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Saved once only' },
    });
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(save).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      finishUpdate?.();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Task title:/ })).toHaveFocus());
  });

  it('shows all assigned tags in server order and a clear empty state', () => {
    const { unmount } = render(<TaskDetailView task={taggedTask} userId={1} />, {
      wrapper: createWrapper(),
    });
    expect(screen.getByText('Writing')).toBeInTheDocument();
    expect(screen.getByText('Planning')).toBeInTheDocument();
    unmount();

    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });
    expect(screen.getByText('No tags yet')).toBeInTheDocument();
  });

  it('saves one complete tag selection only after explicit Save', async () => {
    const update = vi.spyOn(taskApi, 'update').mockResolvedValue({
      data: { ...taggedTask, tags: [{ id: 4, name: 'Work' }] },
    } as never);
    vi.mocked(tagApi.suggest).mockResolvedValue({
      data: { items: [{ id: 4, name: 'Work' }] },
    } as never);
    render(<TaskDetailView task={taggedTask} userId={1} />, { wrapper: createWrapper() });

    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    expect(tagInput).toHaveFocus();
    fireEvent.change(tagInput, { target: { value: 'work' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Work' }));
    const save = screen.getByRole('button', { name: 'Save tags' });
    act(() => save.focus());
    fireEvent.click(save);

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(7, { tags: [{ id: 2 }, { id: 4 }] });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit tags' })).toHaveFocus());
  });

  it('focuses the Add tags combobox when the Task tag editor opens', async () => {
    render(<TaskDetailView task={taggedTask} userId={1} />, { wrapper: createWrapper() });

    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));

    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    await waitFor(() => expect(tagInput).toHaveFocus());
    expect(tagInput.closest('[data-task-draft-scope]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save tags' })).toHaveAttribute(
      'data-task-draft-save'
    );
  });

  it('discards tag edits without a request and keeps the original tags visible', () => {
    const update = vi.spyOn(taskApi, 'update');
    render(<TaskDetailView task={taggedTask} userId={1} />, { wrapper: createWrapper() });
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));
    const cancel = screen.getByRole('button', { name: 'Cancel tags' });
    act(() => cancel.focus());
    fireEvent.click(cancel);

    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText('Planning')).toBeInTheDocument();
    expect(screen.getByText('Writing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit tags' })).toHaveFocus();
  });

  it('drops an unfinished tag draft when the task or owner changes', async () => {
    const view = render(<TaskDetailView task={taggedTask} userId={1} />, {
      wrapper: createWrapper(),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));

    view.rerender(<TaskDetailView task={{ ...taggedTask, id: 8 }} userId={1} />);
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: 'Add tags' })).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));

    view.rerender(<TaskDetailView task={{ ...taggedTask, id: 8 }} userId={2} />);
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: 'Add tags' })).not.toBeInTheDocument()
    );
    expect(screen.getByText('Planning')).toBeInTheDocument();
  });

  it('retains an invalid tag draft after Save fails and blocks overlapping field editing', async () => {
    const update = vi.spyOn(taskApi, 'update').mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { errors: { tags: 'That tag is unavailable.' } } },
    });
    render(<TaskDetailView task={taggedTask} userId={1} />, { wrapper: createWrapper() });
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));
    const save = screen.getByRole('button', { name: 'Save tags' });
    act(() => save.focus());
    fireEvent.click(save);

    expect(await screen.findByRole('alert')).toHaveTextContent('That tag is unavailable.');
    expect(screen.getByRole('button', { name: 'Save tags' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save tags' })).toHaveFocus();
    expect(update).toHaveBeenCalledWith(7, { tags: [{ id: 2 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel tags' }));

    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    );
    expect(screen.getByRole('button', { name: 'Edit tags' })).toBeDisabled();
    fireEvent.doubleClick(screen.getByText('Writing'));
    expect(screen.queryByRole('combobox', { name: 'Add tags' })).not.toBeInTheDocument();
  });

  it('does not take focus when a tag save finishes after the user has moved on', async () => {
    let finishUpdate: (() => void) | undefined;
    vi.spyOn(taskApi, 'update').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishUpdate = () =>
            resolve({ data: { ...taggedTask, tags: [{ id: 2, name: 'Writing' }] } } as never);
        }) as never
    );
    const outside = document.createElement('button');
    outside.textContent = 'Next control';
    document.body.append(outside);

    try {
      render(<TaskDetailView task={taggedTask} userId={1} />, { wrapper: createWrapper() });
      fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));
      const save = screen.getByRole('button', { name: 'Save tags' });
      act(() => save.focus());
      fireEvent.click(save);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Saving…' })).toBeInTheDocument()
      );

      outside.focus();
      await act(async () => finishUpdate?.());

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Edit tags' })).toBeInTheDocument()
      );
      expect(outside).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it('keeps unsupported stored descriptions visible and prevents accidental editing', () => {
    const updateSpy = vi.spyOn(taskApi, 'update').mockResolvedValue({ data: task } as never);
    const view = render(
      <TaskDetailView
        task={{
          ...task,
          description: {
            type: 'doc',
            content: [{ type: 'futureWidget', attrs: { label: 'Legacy content' } }],
          },
        }}
        userId={1}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.queryByRole('button', { name: 'Add description…' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/can’t be displayed/i);
    expect(screen.getByText(/preserved/i)).toBeInTheDocument();
    fireEvent.doubleClick(screen.getByRole('status'));
    fireEvent.keyDown(screen.getByRole('status'), { key: 'Enter' });
    expect(screen.queryByLabelText('Task description editor')).not.toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();

    view.unmount();
    updateSpy.mockRestore();
  });

  it('treats a valid whitespace-only description as absent', () => {
    render(
      <TaskDetailView
        task={{
          ...task,
          description: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '  ' }] }],
          },
        }}
        userId={1}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.getByRole('button', { name: 'Add description…' })).toBeInTheDocument();
  });

  it('does not mark an undone rich-text edit dirty when JSON key order changes', async () => {
    const linkedTask = {
      ...task,
      description: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Docs',
                marks: [
                  {
                    type: 'link',
                    attrs: {
                      title: null,
                      class: null,
                      rel: null,
                      target: null,
                      href: 'https://example.com',
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const updateSpy = vi.spyOn(taskApi, 'update').mockResolvedValue({ data: linkedTask } as never);
    render(<TaskDetailView task={linkedTask} userId={1} />, { wrapper: createWrapper() });

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const editor = await screen.findByLabelText('Task description editor');
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Changed' : ''),
      },
    });
    fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });

    expect(editor).toHaveTextContent('Docs');
    expect(screen.getByText('No changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const formattingEditor = await screen.findByLabelText('Task description editor');
    fireEvent.keyDown(formattingEditor, { key: 'a', ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('No changes')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledOnce());
    expect(updateSpy).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        description: expect.objectContaining({
          content: [
            expect.objectContaining({
              content: [
                expect.objectContaining({
                  marks: expect.arrayContaining([expect.objectContaining({ type: 'bold' })]),
                }),
              ],
            }),
          ],
        }),
      })
    );
  });

  it('renders task content, checklist, and optional metadata', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
    try {
      render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

      expect(screen.getByRole('heading', { name: 'Review the release notes' })).toBeInTheDocument();
      expect(screen.getByText('Check the release notes.')).toBeInTheDocument();
      expect(screen.getByText('High')).toBeInTheDocument();
      expect(screen.getByText(/Oct 25/)).toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(screen.getAllByRole('button')).toHaveLength(5);
      expect(screen.getAllByRole('checkbox')).toHaveLength(1);
      expect(screen.getByRole('heading', { name: 'Checklist' })).toBeInTheDocument();
      expect(screen.queryByText(/attachments|activity/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // @covers AC-20.1, AC-24.3
  it('saves descriptions explicitly, blocks concurrent scalar edits, and cancels without PATCH', async () => {
    const updatedDescription = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Updated release notes.' }] }],
    };
    const updateSpy = vi
      .spyOn(taskApi, 'update')
      .mockResolvedValue({ data: { ...task, description: updatedDescription } } as never);
    const wrapper = createWrapper();
    const view = render(<TaskDetailView task={task} userId={1} />, { wrapper });

    const readView = screen.getByRole('button', { name: 'Edit task description' });
    fireEvent.click(readView);
    const editor = await screen.findByLabelText('Task description editor');
    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toBeDisabled();
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Updated release notes.' : ''),
      },
    });
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Priority: High' }));
    expect(screen.queryByLabelText('Priority')).not.toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenCalledWith(7, { description: updatedDescription });
    await waitFor(() => expect(screen.queryByLabelText('Task description editor')).toBeNull());
    view.rerender(
      <TaskDetailView task={{ ...task, description: updatedDescription }} userId={1} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const cancelEditor = await screen.findByLabelText('Task description editor');
    fireEvent.paste(cancelEditor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Discard this draft.' : ''),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Updated release notes.')).toBeInTheDocument();
    expect(screen.queryByText('Discard this draft.')).not.toBeInTheDocument();
    expect(updateSpy).toHaveBeenCalledTimes(1);

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Priority: High' }));
    expect(screen.getByLabelText('Priority')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit task description' })).toBeDisabled();
  });

  // @covers AC-24.3
  it('does not save a description draft on blur and keeps the stored content unchanged', async () => {
    let storedDescription = task.description;
    const updateSpy = vi.spyOn(taskApi, 'update').mockImplementation(async (_taskId, patch) => {
      if ('description' in patch) storedDescription = patch.description;
      return { data: { ...task, description: storedDescription } } as never;
    });
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const editor = await screen.findByLabelText('Task description editor');
    await waitFor(() => expect(editor).toHaveFocus());
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Uncommitted release notes.' : ''),
      },
    });
    const cancelButton = screen.getByRole('button', { name: 'Cancel' });
    fireEvent.focus(editor);
    fireEvent.blur(editor, { relatedTarget: cancelButton });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(storedDescription).toEqual(task.description);
    expect(editor).toHaveTextContent('Uncommitted release notes.');

    fireEvent.click(cancelButton);
    expect(await screen.findByText('Check the release notes.')).toBeInTheDocument();
    expect(screen.queryByText('Uncommitted release notes.')).not.toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(storedDescription).toEqual(task.description);
  });

  // @covers AC-20.5, AC-20.6, AC-24.5
  it('retains the description draft and offers Save retry after a failed PATCH', async () => {
    const updateSpy = vi
      .spyOn(taskApi, 'update')
      .mockRejectedValueOnce(new Error('network failure'))
      .mockResolvedValueOnce({ data: task } as never);
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const editor = await screen.findByLabelText('Task description editor');
    await waitFor(() => expect(editor).toHaveFocus());
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Keep this draft after failure.' : ''),
      },
    });
    const firstSave = screen.getByRole('button', { name: 'Save' });
    firstSave.focus();
    fireEvent.click(firstSave);

    expect(await screen.findByRole('alert')).toHaveTextContent('Your draft is still here');
    expect(screen.getByLabelText('Task description editor')).toBeInTheDocument();
    const retrySave = screen.getByRole('button', { name: 'Save' });
    expect(retrySave).toHaveFocus();
    fireEvent.click(retrySave);
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(updateSpy.mock.calls[0]?.[1]).toEqual({
      description: expect.objectContaining({
        content: [
          expect.objectContaining({
            content: [expect.objectContaining({ text: 'Keep this draft after failure.' })],
          }),
        ],
      }),
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Edit task description' })).toHaveFocus()
    );
  });

  it('keeps descriptions editable for completed and archived tasks', async () => {
    render(
      <TaskDetailView
        task={{
          ...task,
          completedAt: '2026-10-22T10:00:00Z',
          archivedAt: '2026-10-23T10:00:00Z',
        }}
        userId={1}
      />,
      { wrapper: createWrapper() }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));

    expect(await screen.findByLabelText('Task description editor')).toBeInTheDocument();
  });

  it('discards an old description draft when task or user identity changes', async () => {
    const wrapper = createWrapper();
    const view = render(<TaskDetailView task={task} userId={1} />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Edit task description' }));
    const editor = await screen.findByLabelText('Task description editor');
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'User one private draft.' : ''),
      },
    });

    view.rerender(
      <TaskDetailView task={{ ...task, id: 8, key: 'TASK-8', description: null }} userId={2} />
    );

    expect(await screen.findByRole('button', { name: 'Add description…' })).toBeInTheDocument();
    expect(screen.queryByText('User one private draft.')).not.toBeInTheDocument();
  });

  it('renders checklist item controls inside task detail', () => {
    render(
      <TaskDetailView
        task={{
          ...task,
          checklist: [
            { id: 3, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
          ],
        }}
        userId={1}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.getByText('Call florist')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Complete checklist item Call florist' })
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toBeInTheDocument();
  });

  it('blocks parent field editors during a reorder draft but keeps completion available', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: {
        ...task,
        checklist: [
          { id: 3, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
          { id: 4, title: 'Book a table', dueDate: null, completedAt: null, position: 1 },
        ],
      },
    } as never);
    const completeSpy = vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: { ...task, completedAt: '2026-10-23T00:00:00Z' },
    } as never);
    render(
      <TaskDetailView
        task={{
          ...task,
          checklist: [
            { id: 3, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
            { id: 4, title: 'Book a table', dueDate: null, completedAt: null, position: 1 },
          ],
        }}
        userId={1}
      />,
      { wrapper: createWrapper() }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reorder checklist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Book a table up' }));
    expect(screen.getByRole('button', { name: 'Edit tags' })).toBeDisabled();
    fireEvent.doubleClick(screen.getByText('No tags yet'));
    expect(screen.queryByRole('combobox', { name: 'Add tags' })).not.toBeInTheDocument();
    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    );
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete TASK-7' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Anyway' }));
    await waitFor(() => expect(completeSpy).toHaveBeenCalledWith(7));
  });

  it('uses subdued strike-through styling for a completed title', () => {
    render(<TaskDetailView task={{ ...task, completedAt: '2026-10-22T10:00:00Z' }} userId={1} />, {
      wrapper: createWrapper(),
    });

    expect(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    ).toHaveClass('text-muted-foreground', 'line-through');
  });

  it('omits empty description and absent optional metadata', () => {
    render(
      <TaskDetailView
        userId={1}
        task={{ ...task, description: { type: 'doc', content: [] }, priority: null, dueDate: null }}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Priority: No priority' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Due date: Not set' })).toBeInTheDocument();
    expect(screen.queryByText('Check the release notes.')).not.toBeInTheDocument();
  });

  it('renders markup-like description as text, never as HTML', () => {
    render(
      <TaskDetailView
        userId={1}
        task={{
          ...task,
          description: {
            type: 'doc',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }] },
            ],
          },
        }}
      />,
      { wrapper: createWrapper() }
    );

    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });

  // @covers AC-20.6
  it('restores the original title when Cancel is selected', () => {
    vi.spyOn(taskApi, 'update');
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    );
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Unsaved title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toBeInTheDocument();
    expect(taskApi.update).not.toHaveBeenCalled();
  });

  it('keeps title edit typography and heading semantics while editing', () => {
    const { container } = render(<TaskDetailView task={task} userId={1} />, {
      wrapper: createWrapper(),
    });
    const readTitle = screen.getByRole('button', {
      name: 'Task title: Review the release notes',
    });
    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toContainElement(
      readTitle
    );

    fireEvent.doubleClick(readTitle);

    const titleEditor = screen.getByLabelText('Title');
    expect(titleEditor.tagName).toBe('TEXTAREA');
    expect(titleEditor).toHaveClass(
      'w-full',
      'break-words',
      'text-left',
      'text-2xl',
      'font-semibold',
      'leading-tight',
      'text-foreground'
    );
    expect(titleEditor).toHaveClass('border-0', 'bg-transparent', 'p-0', 'resize-none');
    expect(titleEditor).not.toHaveClass('rounded-md', 'px-3', 'py-2', 'bg-background');
    expect(container.querySelector('h1 div')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toBeInTheDocument();
    expect(titleEditor).toHaveFocus();
  });

  it('shows completion beside the title and keeps its dirty draft independent', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: task } as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: { ...task, completedAt: '2026-10-22T10:00:00Z' },
    } as never);
    const onCompletionIntent = vi.fn();
    render(<TaskDetailView task={task} userId={1} onCompletionIntent={onCompletionIntent} />, {
      wrapper: createWrapper(),
    });

    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    );
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Unsaved title draft' } });
    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toContainElement(
      checkbox
    );
    await act(async () => fireEvent.click(checkbox));
    await waitFor(() => expect(onCompletionIntent).toHaveBeenCalledWith(7, true));

    expect(screen.getByLabelText('Title')).toHaveValue('Unsaved title draft');
    expect(onCompletionIntent).toHaveBeenCalledWith(7, true);
  });

  it('serializes a panel completion followed by an immediate reopen and keeps checkbox focus', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: task } as never);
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
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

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
        data: { ...task, completedAt: '2026-10-22T10:00:00Z' },
      } as AxiosResponse<TaskDetail>)
    );
    await waitFor(() => expect(reopenSpy).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['complete', 'reopen']);
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-7' })).toBe(checkbox);
    expect(checkbox).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    await act(async () =>
      finishReopen({ data: { ...task, completedAt: null } } as AxiosResponse<TaskDetail>)
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(checkbox).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  // @covers BUG-144.25
  it('focuses Complete Anyway on the panel checkbox immediately and does not steal later focus', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: {
        ...task,
        checklist: [
          { id: 11, title: 'Unfinished item', dueDate: null, completedAt: null, position: 0 },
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
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();
    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Anyway' }));
    await waitFor(() => expect(completeSpy).toHaveBeenCalledOnce());
    expect(checkbox).toHaveFocus();

    const title = screen.getByRole('button', { name: /^Task title:/ });
    title.focus();
    await act(async () =>
      finishComplete({
        data: { ...task, completedAt: '2026-10-22T10:00:00Z' },
      } as AxiosResponse<TaskDetail>)
    );
    expect(title).toHaveFocus();
  });

  it('closes the panel completion dialog on Escape and keeps focus on its checkbox', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: {
        ...task,
        checklist: [
          { id: 11, title: 'Unfinished item', dueDate: null, completedAt: null, position: 0 },
        ],
      },
    } as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: { ...task, completedAt: '2026-10-22T10:00:00Z' },
    } as never);
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    const checkbox = screen.getByRole('checkbox', { name: 'Complete TASK-7' });
    checkbox.focus();
    fireEvent.click(checkbox);
    const dialog = await screen.findByRole('alertdialog');
    expect(checkbox).not.toHaveFocus();

    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-7' })).toBe(checkbox);
    await waitFor(() => expect(checkbox).toHaveFocus());

    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Anyway' }));
    const reopened = await screen.findByRole('checkbox', { name: 'Reopen TASK-7' });
    expect(reopened).toHaveFocus();
  });

  it('keeps another field draft through completion failure and exposes persistent retry', async () => {
    const getSpy = vi.spyOn(taskApi, 'get').mockResolvedValue({ data: task } as never);
    const completeSpy = vi
      .spyOn(taskApi, 'complete')
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({
        data: { ...task, completedAt: '2026-10-22T10:00:00Z' },
      } as never);
    render(<TaskDetailView task={task} userId={1} />, { wrapper: createWrapper() });

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Priority: High' }));
    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'LOW' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete TASK-7' }));

    await waitFor(() => expect(completeSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(7));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save TASK-7.');
    expect(screen.getByLabelText('Priority')).toHaveValue('LOW');
    fireEvent.click(screen.getByRole('button', { name: 'Retry TASK-7 completion save' }));
    await waitFor(() => expect(completeSpy).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Priority')).toHaveValue('LOW');
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
