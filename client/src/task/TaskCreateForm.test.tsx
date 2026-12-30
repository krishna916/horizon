import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from './types';
import { tagApi } from '@/tag/api';
import { userApi } from '@/user/api';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import {
  getCurrentSessionDecisionSequence,
  notifySessionNavigationCheckFailed,
  SESSION_NAVIGATION_CHECK_QUERY_KEY,
} from '@/user/session/sessionRuntime';
import { TaskCreateForm } from './TaskCreateForm';

const { createTask } = vi.hoisted(() => ({ createTask: vi.fn() }));
vi.mock('./useCreateTask', () => ({ useCreateTask: () => ({ createTask }) }));
vi.mock('@/tag/api', () => ({ tagApi: { suggest: vi.fn() } }));

const createdTask: TaskDetail = {
  id: 10,
  key: 'TASK-10',
  title: 'Write a release note',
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
  checklist: [],
};

function renderForm(props: Partial<React.ComponentProps<typeof TaskCreateForm>> = {}) {
  const onCreated = vi.fn();
  const onDirtyChange = vi.fn();
  const onSubmittingChange = vi.fn();
  const onCancel = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  queryClient.setQueryData(['me'], {
    id: props.userId ?? 1,
    email: `user-${props.userId ?? 1}@example.com`,
  });
  let currentProps = props;
  const renderTree = () => (
    <QueryClientProvider client={queryClient}>
      <div hidden={currentProps.canAutoFocusTitle === false}>
        <TaskCreateForm
          userId={1}
          onCreated={onCreated}
          onDirtyChange={onDirtyChange}
          onSubmittingChange={onSubmittingChange}
          onCancel={onCancel}
          {...currentProps}
        />
      </div>
    </QueryClientProvider>
  );
  const view = render(renderTree());
  return {
    ...view,
    rerenderForm(nextProps: Partial<React.ComponentProps<typeof TaskCreateForm>>) {
      currentProps = { ...currentProps, ...nextProps };
      view.rerender(renderTree());
    },
    onCreated,
    onDirtyChange,
    onSubmittingChange,
    onCancel,
    queryClient,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, fail) => {
    resolve = res;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function SessionVerificationControls() {
  const session = useAuthSession();
  return (
    <>
      <output data-testid="session-phase">{session.phase}</output>
      <button type="button" onClick={() => void session.verifySession()}>
        Retry session verification
      </button>
    </>
  );
}

function renderSessionForm() {
  const onCreated = vi.fn();
  const onDirtyChange = vi.fn();
  const onSubmittingChange = vi.fn();
  const onCancel = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  queryClient.setQueryData(['me'], { id: 1, email: 'user-1@example.com' });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <TaskCreateForm
          userId={1}
          onCreated={onCreated}
          onDirtyChange={onDirtyChange}
          onSubmittingChange={onSubmittingChange}
          onCancel={onCancel}
        />
        <SessionVerificationControls />
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return { queryClient, onCreated, onDirtyChange, onSubmittingChange, onCancel };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  createTask.mockReset();
  createTask.mockResolvedValue(createdTask);
  vi.mocked(tagApi.suggest).mockResolvedValue({ data: { items: [] } } as never);
  vi.spyOn(globalThis.crypto, 'randomUUID')
    .mockReturnValueOnce('11111111-1111-4111-8111-111111111111')
    .mockReturnValue('22222222-2222-4222-8222-222222222222');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TaskCreateForm', () => {
  it('focuses the title after its mounted form becomes visible', async () => {
    const view = renderForm({ canAutoFocusTitle: false });
    const title = document.querySelector<HTMLInputElement>('#task-create-title');
    expect(title).not.toBeNull();
    expect(title?.closest('[data-task-draft-scope]')).not.toBeNull();
    expect(title).not.toHaveFocus();

    view.rerenderForm({ canAutoFocusTitle: true });

    await waitFor(() => expect(title).toHaveFocus());
  });

  it('submits selected existing and new draft tags with the task payload', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValueOnce({
      data: { items: [{ id: 12, name: 'Planning' }] },
    } as never);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Tagged task' },
    });
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(tagInput, { target: { value: 'plan' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Planning' }));
    fireEvent.change(tagInput, { target: { value: 'Build, test 🚀' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Build, test 🚀”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask.mock.calls[0]?.[0]).toEqual({
      title: 'Tagged task',
      tags: [{ id: 12 }, { name: 'Build, test 🚀' }],
    });
  });

  it('keeps selected tags dirty and clears a deselected-only draft on Cancel', async () => {
    vi.mocked(tagApi.suggest).mockResolvedValue({
      data: { items: [{ id: 12, name: 'Planning' }] },
    } as never);
    const { onCancel, onDirtyChange } = renderForm();
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(tagInput, { target: { value: 'plan' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Planning' }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    fireEvent.click(screen.getByRole('button', { name: 'Remove tag Planning' }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledOnce();
    expect(createTask).not.toHaveBeenCalled();
    expect(tagApi.suggest).toHaveBeenCalledTimes(1);
  });

  it('keeps the same tag payload and idempotency key for an ambiguous create retry', async () => {
    createTask.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce(createdTask);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Retry with tag' },
    });
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(tagInput, { target: { value: 'Backlog, later' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Backlog, later”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry creation' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    expect(createTask.mock.calls[0]).toEqual(createTask.mock.calls[1]);
    expect(createTask.mock.calls[0]?.[0].tags).toEqual([{ name: 'Backlog, later' }]);
  });

  it('shows tag validation errors without discarding the editable draft', async () => {
    createTask.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 400, data: { errors: { tags: 'Tag name is invalid.' } } },
    });
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Invalid tag' },
    });
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(tagInput, { target: { value: 'Broken' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Create tag “Broken”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Tag name is invalid.');
    expect(tagInput).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remove tag Broken' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry creation' })).not.toBeInTheDocument();
  });

  it('omits an empty description from task creation', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'A task without notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask.mock.calls[0]?.[0]).toEqual({ title: 'A task without notes' });
  });

  it('keeps Title read-only and Create aria-disabled while one Enter submission is pending', async () => {
    const request = deferred<TaskDetail>();
    createTask.mockReturnValueOnce(request.promise);
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.change(title, { target: { value: 'One task only' } });
    title.focus();

    fireEvent.submit(form);
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(title).toHaveAttribute('readonly');
    expect(title).not.toBeDisabled();
    expect(screen.getByLabelText('Priority (optional)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add checklist draft item' })).toBeDisabled();
    const create = screen.getByRole('button', { name: 'Creating…' });
    expect(create).toHaveAttribute('aria-disabled', 'true');
    expect((create as HTMLButtonElement).disabled).toBe(false);

    fireEvent.submit(form);
    expect(createTask).toHaveBeenCalledTimes(1);

    await act(async () => request.resolve(createdTask));
  });

  it('holds a submitted Create until the same owner is confirmed and sends once', async () => {
    const view = renderForm();
    const createRequest = deferred<TaskDetail>();
    createTask.mockReturnValueOnce(createRequest.promise);
    const check = deferred<{ id: number; email: string }>();
    let checkPromise!: Promise<{ id: number; email: string }>;
    act(() => {
      checkPromise = view.queryClient.fetchQuery({
        queryKey: ['me'],
        queryFn: () => check.promise,
        staleTime: 0,
      });
    });
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Wait for confirmation' } });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');

    fireEvent.submit(form);
    fireEvent.submit(form);
    const creating = await screen.findByRole('button', { name: 'Creating…' });
    expect(creating).toHaveAttribute('aria-disabled', 'true');
    expect(createTask).not.toHaveBeenCalled();

    await act(async () => {
      check.resolve({ id: 1, email: '1@example.com' });
      await checkPromise;
    });
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask.mock.calls[0]?.[0]).toEqual({ title: 'Wait for confirmation' });
    await act(async () => createRequest.resolve(createdTask));
  });

  it('retains a held Create draft after page-check failure and submits only after another Create', async () => {
    const retryCheck = deferred<{ data: { id: number; email: string } }>();
    vi.spyOn(userApi, 'getCurrentUser')
      .mockResolvedValueOnce({
        data: { id: 1, email: 'user-1@example.com' },
      } as never)
      .mockReturnValueOnce(retryCheck.promise as never);
    const view = renderSessionForm();
    await waitFor(() => expect(screen.getByTestId('session-phase')).toHaveTextContent('verified'));

    const requestSequence = getCurrentSessionDecisionSequence();
    const pageCheck = deferred<{ id: number; email: string }>();
    const pageCheckPromise = view.queryClient
      .fetchQuery({
        queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, requestSequence],
        queryFn: () => pageCheck.promise,
        staleTime: 0,
      })
      .catch(() => undefined);
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Held until page retry' } });
    const dueDate = screen.getByLabelText('Due date (optional)');
    fireEvent.change(dueDate, { target: { value: '2027-01-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    const checklistTitle = screen.getByRole('textbox', { name: 'Checklist item 1 title' });
    fireEvent.change(checklistTitle, { target: { value: 'Add acceptance notes' } });
    const tagName = 'Release prep';
    const tagInput = screen.getByRole('combobox', { name: 'Add tags' });
    fireEvent.change(tagInput, { target: { value: tagName } });
    fireEvent.click(await screen.findByRole('option', { name: `Create tag “${tagName}”` }));
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);
    await screen.findByRole('button', { name: 'Creating…' });
    expect(createTask).not.toHaveBeenCalled();

    try {
      const unavailable = Object.assign(new Error('Unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      });
      await act(async () => {
        pageCheck.reject(unavailable);
        await pageCheckPromise;
        notifySessionNavigationCheckFailed(requestSequence);
      });
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('retryable-error')
      );
      await waitFor(() => expect(view.onSubmittingChange).toHaveBeenLastCalledWith(false));
      expect(createTask).not.toHaveBeenCalled();
      expect(title).toHaveValue('Held until page retry');
      expect(title).not.toHaveAttribute('readonly');
      expect(dueDate).toHaveValue('2027-01-15');
      expect(dueDate).toBeEnabled();
      expect(checklistTitle).toHaveValue('Add acceptance notes');
      expect(checklistTitle).not.toHaveAttribute('readonly');
      expect(screen.getByRole('button', { name: `Remove tag ${tagName}` })).toBeVisible();
      expect(tagInput).toBeEnabled();
      expect(view.onDirtyChange).toHaveBeenLastCalledWith(true);

      fireEvent.click(screen.getByRole('button', { name: 'Retry session verification' }));
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('verifying')
      );
      expect(createTask).not.toHaveBeenCalled();

      await act(async () => retryCheck.resolve({ data: { id: 1, email: 'user-1@example.com' } }));
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('verified')
      );
      expect(createTask).not.toHaveBeenCalled();
      expect(title).toHaveValue('Held until page retry');
      expect(dueDate).toHaveValue('2027-01-15');
      expect(checklistTitle).toHaveValue('Add acceptance notes');
      expect(screen.getByRole('button', { name: `Remove tag ${tagName}` })).toBeVisible();
      expect(view.onDirtyChange).toHaveBeenLastCalledWith(true);

      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
      expect(createTask.mock.calls[0]?.[0]).toEqual({
        title: 'Held until page retry',
        dueDate: '2027-01-15',
        checklist: [{ title: 'Add acceptance notes' }],
        tags: [{ name: tagName }],
      });
    } finally {
      pageCheck.resolve({ id: 1, email: 'user-1@example.com' });
      await act(async () => pageCheckPromise);
    }
  });

  it('preserves Retry creation payload and request key across a failed page-change check', async () => {
    const retryCheck = deferred<{ data: { id: number; email: string } }>();
    vi.spyOn(userApi, 'getCurrentUser')
      .mockResolvedValueOnce({
        data: { id: 1, email: 'user-1@example.com' },
      } as never)
      .mockReturnValueOnce(retryCheck.promise as never);
    createTask.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce(createdTask);
    const view = renderSessionForm();
    await waitFor(() => expect(screen.getByTestId('session-phase')).toHaveTextContent('verified'));
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Same recovery payload' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const retryCreate = await screen.findByRole('button', { name: 'Retry creation' });
    expect(createTask).toHaveBeenCalledOnce();

    const requestSequence = getCurrentSessionDecisionSequence();
    const pageCheck = deferred<{ id: number; email: string }>();
    const pageCheckPromise = view.queryClient
      .fetchQuery({
        queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, requestSequence],
        queryFn: () => pageCheck.promise,
        staleTime: 0,
      })
      .catch(() => undefined);
    fireEvent.click(retryCreate);
    await screen.findByRole('button', { name: 'Retrying…' });

    try {
      const unavailable = Object.assign(new Error('Unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      });
      await act(async () => {
        pageCheck.reject(unavailable);
        await pageCheckPromise;
        notifySessionNavigationCheckFailed(requestSequence);
      });
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('retryable-error')
      );
      expect(createTask).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: 'Retry creation' })).toBeEnabled();

      fireEvent.click(screen.getByRole('button', { name: 'Retry session verification' }));
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('verifying')
      );
      expect(createTask).toHaveBeenCalledOnce();
      await act(async () => retryCheck.resolve({ data: { id: 1, email: 'user-1@example.com' } }));
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('verified')
      );
      expect(createTask).toHaveBeenCalledOnce();

      fireEvent.click(screen.getByRole('button', { name: 'Retry creation' }));
      await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
      expect(createTask.mock.calls[0]).toEqual(createTask.mock.calls[1]);
      expect(createTask.mock.calls[0]?.[0]).toEqual({ title: 'Same recovery payload' });
      expect(createTask.mock.calls[0]?.[1]).toEqual(createTask.mock.calls[1]?.[1]);
    } finally {
      pageCheck.resolve({ id: 1, email: '1@example.com' });
      await act(async () => pageCheckPromise);
    }
  });

  it('clears a held Create when session Retry ends unauthenticated', async () => {
    const unauthorized = Object.assign(new Error('Unauthorized'), {
      isAxiosError: true,
      response: { status: 401 },
    });
    vi.spyOn(userApi, 'getCurrentUser')
      .mockResolvedValueOnce({
        data: { id: 1, email: 'user-1@example.com' },
      } as never)
      .mockRejectedValueOnce(unauthorized);
    const view = renderSessionForm();
    await waitFor(() => expect(screen.getByTestId('session-phase')).toHaveTextContent('verified'));
    const pageCheck = deferred<{ id: number; email: string }>();
    const pageCheckPromise = view.queryClient
      .fetchQuery({
        queryKey: [...SESSION_NAVIGATION_CHECK_QUERY_KEY, getCurrentSessionDecisionSequence()],
        queryFn: () => pageCheck.promise,
        staleTime: 0,
      })
      .catch(() => undefined);
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Clear after session ends' } });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);
    await screen.findByRole('button', { name: 'Creating…' });

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Retry session verification' }));
      await waitFor(() =>
        expect(screen.getByTestId('session-phase')).toHaveTextContent('unauthenticated')
      );
      await waitFor(() => expect(title).toHaveValue(''));
      expect(view.onDirtyChange).toHaveBeenLastCalledWith(false);
      expect(createTask).not.toHaveBeenCalled();
    } finally {
      pageCheck.resolve({ id: 1, email: 'user-1@example.com' });
      await act(async () => pageCheckPromise);
    }
  });

  // @covers BUG-144.26
  it('keeps Create and checklist draft dates read-only while Task 1 holds Create', async () => {
    const createRequest = deferred<TaskDetail>();
    createTask.mockReturnValueOnce(createRequest.promise);
    const view = renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Create with held dates' } });
    const dueDate = screen.getByLabelText('Due date (optional)');
    fireEvent.change(dueDate, { target: { value: '2026-12-29' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 1 title' }), {
      target: { value: 'Draft checklist date' },
    });
    const checklistDueDate = screen.getByLabelText('Checklist item 1 due date');
    fireEvent.change(checklistDueDate, { target: { value: '2026-12-30' } });

    const check = deferred<{ id: number; email: string }>();
    let checkPromise!: Promise<{ id: number; email: string }>;
    act(() => {
      checkPromise = view.queryClient.fetchQuery({
        queryKey: ['me'],
        queryFn: () => check.promise,
        staleTime: 0,
      });
    });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);

    const creating = await screen.findByRole('button', { name: 'Creating…' });
    expect(dueDate).toHaveAttribute('readonly');
    expect(dueDate).not.toBeDisabled();
    expect(checklistDueDate).toHaveAttribute('readonly');
    expect(checklistDueDate).not.toBeDisabled();
    expect(createTask).not.toHaveBeenCalled();

    expect(creating).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      check.resolve({ id: 1, email: '1@example.com' });
      await checkPromise;
    });
    await waitFor(() => expect(createTask).toHaveBeenCalledOnce());
    await act(async () => createRequest.resolve(createdTask));
  });

  // @covers BUG-144.26
  it.each([
    { field: 'Create due date', checklist: false },
    { field: 'checklist draft due date', checklist: true },
  ])('keeps the $field focused after a 409', async ({ checklist }) => {
    createTask.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { detail: 'The create request was rejected.' } },
    });
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Create with rejected date' } });
    let date = screen.getByLabelText('Due date (optional)');
    let expectedDate = '2026-12-29';
    if (checklist) {
      fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 1 title' }), {
        target: { value: 'Draft with rejected date' },
      });
      date = screen.getByLabelText('Checklist item 1 due date');
      expectedDate = '2026-12-30';
    }
    fireEvent.change(date, { target: { value: expectedDate } });
    date.focus();
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');

    fireEvent.submit(form);

    await screen.findByRole('alert');
    await waitFor(() => expect(date).toHaveFocus());
    expect(date).toHaveValue(expectedDate);
    expect(date).not.toBeDisabled();
    expect(date).not.toHaveAttribute('readonly');
  });

  // @covers BUG-144.26
  it('disables date fields during ambiguous creation recovery', async () => {
    createTask.mockRejectedValueOnce(new Error('response lost'));
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Recover a create with dates' } });
    const dueDate = screen.getByLabelText('Due date (optional)');
    fireEvent.change(dueDate, { target: { value: '2026-12-29' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    const checklistDueDate = screen.getByLabelText('Checklist item 1 due date');
    fireEvent.change(checklistDueDate, { target: { value: '2026-12-30' } });

    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);

    await screen.findByRole('button', { name: 'Retry creation' });
    expect(dueDate).toBeDisabled();
    expect(dueDate).not.toHaveAttribute('readonly');
    expect(checklistDueDate).toBeDisabled();
    expect(checklistDueDate).not.toHaveAttribute('readonly');
  });

  it('holds Retry creation until the owner is confirmed', async () => {
    const retryRequest = deferred<TaskDetail>();
    createTask
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    const view = renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Wait before retry' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const retry = await screen.findByRole('button', { name: 'Retry creation' });
    const check = deferred<{ id: number; email: string }>();
    let checkPromise!: Promise<{ id: number; email: string }>;
    act(() => {
      checkPromise = view.queryClient.fetchQuery({
        queryKey: ['me'],
        queryFn: () => check.promise,
        staleTime: 0,
      });
    });

    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Retrying…' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(createTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      check.resolve({ id: 1, email: '1@example.com' });
      await checkPromise;
    });
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    await act(async () => retryRequest.resolve(createdTask));
  });

  it('clears a held Create when the verified cache owner changes', async () => {
    const view = renderForm();
    const check = deferred<{ id: number; email: string }>();
    let checkPromise!: Promise<{ id: number; email: string }>;
    act(() => {
      checkPromise = view.queryClient.fetchQuery({
        queryKey: ['me'],
        queryFn: () => check.promise,
        staleTime: 0,
      });
    });
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Private draft' } });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);
    await screen.findByRole('button', { name: 'Creating…' });

    view.rerenderForm({ userId: 2 });
    await act(async () => {
      check.resolve({ id: 2, email: '2@example.com' });
      await checkPromise;
    });

    await waitFor(() => {
      expect(createTask).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('');
      expect(view.onDirtyChange).toHaveBeenLastCalledWith(false);
      expect(view.onSubmittingChange).toHaveBeenLastCalledWith(false);
    });
  });

  it('keeps the Create button focused while a button submission is pending', async () => {
    const request = deferred<TaskDetail>();
    createTask.mockReturnValueOnce(request.promise);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Create from the button' },
    });
    const create = screen.getByRole('button', { name: 'Create' });
    create.focus();
    fireEvent.click(create);

    const pendingCreate = await screen.findByRole('button', { name: 'Creating…' });
    expect(pendingCreate).toBe(create);
    expect(pendingCreate).toHaveFocus();
    expect(pendingCreate).toHaveAttribute('aria-disabled', 'true');
    expect((pendingCreate as HTMLButtonElement).disabled).toBe(false);

    await act(async () => request.resolve(createdTask));
  });

  it('keeps a checklist title read-only and focusable while it submits the Task', async () => {
    const request = deferred<TaskDetail>();
    createTask.mockReturnValueOnce(request.promise);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Task with an initial checklist' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    const itemTitle = screen.getByRole('textbox', { name: 'Checklist item 1 title' });
    itemTitle.focus();
    const form = itemTitle.closest('form');
    if (!form) throw new Error('Expected the create form');

    fireEvent.submit(form);
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));

    expect(itemTitle).toHaveAttribute('readonly');
    expect(itemTitle).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove checklist draft item 1' })).toBeDisabled();

    await act(async () => request.resolve(createdTask));
  });

  it('focuses the first field error after a rejected create', async () => {
    createTask.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: { errors: { priority: 'Choose a valid priority.', title: 'Use another title.' } },
      },
    });
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Rejected title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(title).toHaveFocus());
  });

  it('keeps the submitting control focused after a non-field create failure', async () => {
    createTask.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { detail: 'The create request was rejected.' } },
    });
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Rejected request' },
    });
    const create = screen.getByRole('button', { name: 'Create' });
    create.focus();
    fireEvent.click(create);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('rejected'));
    expect(create).toHaveFocus();
  });

  it('keeps the create form open on Escape outside a modal overlay', () => {
    const { onCancel } = renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    title.focus();
    fireEvent.keyDown(title, { key: 'Escape' });

    expect(onCancel).not.toHaveBeenCalled();
    expect(title).toHaveFocus();
  });

  it('keeps Retry creation focused and focusable while retrying an unconfirmed create', async () => {
    const retryRequest = deferred<TaskDetail>();
    createTask
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Retry this create' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const retry = await screen.findByRole('button', { name: 'Retry creation' });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    const retrying = await screen.findByRole('button', { name: 'Retrying…' });
    expect(retrying).toBe(retry);
    expect(retrying).toHaveFocus();
    expect(retrying).toHaveAttribute('aria-disabled', 'true');
    expect((retrying as HTMLButtonElement).disabled).toBe(false);
    expect(createTask).toHaveBeenCalledTimes(2);

    await act(async () => retryRequest.resolve(createdTask));
  });

  it('preserves an intentionally inserted empty table in the create payload', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'A task with a blank table' },
    });
    await screen.findByLabelText('Description (optional) editor');
    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask.mock.calls[0]?.[0].description).toMatchObject({
      type: 'doc',
      content: expect.arrayContaining([expect.objectContaining({ type: 'table' })]),
    });
  });

  it('submits ordered checklist drafts atomically with the task and omits local IDs', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Plan the reception' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 1 title' }), {
      target: { value: '  Book a table  ' },
    });
    fireEvent.change(screen.getByLabelText('Checklist item 1 due date'), {
      target: { value: '2026-10-28' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 2 title' }), {
      target: { value: 'Call florist' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith(
      {
        title: 'Plan the reception',
        checklist: [{ title: 'Book a table', dueDate: '2026-10-28' }, { title: 'Call florist' }],
      },
      '11111111-1111-4111-8111-111111111111'
    );
    expect(JSON.stringify(createTask.mock.calls[0]?.[0])).not.toContain('localId');
  });

  it('never submits a blank checklist draft row', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Plan the reception' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask.mock.calls[0]?.[0]).toEqual({ title: 'Plan the reception' });
  });

  it('shows a form error for a nonblank checklist title longer than 255 characters', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Plan the reception' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 1 title' }), {
      target: { value: 'x'.repeat(256) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Checklist item titles must be 255 characters or fewer.'
    );
    expect(createTask).not.toHaveBeenCalled();
  });

  it('marks a checklist-only creation draft dirty for navigation protection', async () => {
    const { onDirtyChange } = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));

    await waitFor(() => expect(onDirtyChange).toHaveBeenCalledWith(true));
  });

  // @covers AC-18.4
  it('requires a trimmed title and never submits on blur', async () => {
    renderForm();
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
    const title = screen.getByRole('textbox', { name: 'Title' });

    fireEvent.change(title, { target: { value: '   ' } });
    fireEvent.blur(title);
    expect(createTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Enter a task title.')).toBeInTheDocument();
    expect(createTask).not.toHaveBeenCalled();
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: '  Write a release note  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledWith(
      { title: 'Write a release note' },
      '11111111-1111-4111-8111-111111111111'
    );
  });

  it('submits structured Markdown description with optional priority and local date', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Plan the launch' },
    });
    const editor = await screen.findByLabelText('Description (optional) editor');
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) =>
          type === 'text/plain'
            ? '# First paragraph\n\n- First item\n- Second item\n\n```js\nconst ready = true;\n```\n\n| Name | State |\n| --- | --- |\n| Build | Ready |\n\n[Docs](https://example.com)\n\n---'
            : '',
      },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Priority (optional)' }), {
      target: { value: 'HIGH' },
    });
    fireEvent.change(screen.getByLabelText('Due date (optional)'), {
      target: { value: '2026-10-21' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith(
      {
        title: 'Plan the launch',
        description: expect.objectContaining({
          type: 'doc',
          content: expect.arrayContaining([
            expect.objectContaining({ type: 'heading', attrs: { level: 1 } }),
            expect.objectContaining({ type: 'bulletList' }),
            expect.objectContaining({ type: 'codeBlock' }),
            expect.objectContaining({ type: 'table' }),
            expect.objectContaining({ type: 'horizontalRule' }),
          ]),
        }),
        priority: 'HIGH',
        dueDate: '2026-10-21',
      },
      '11111111-1111-4111-8111-111111111111'
    );
    expect(JSON.stringify(createTask.mock.calls[0]?.[0].description)).toContain(
      'https://example.com'
    );
  });

  // @covers AC-18.5
  it('reports description edits as dirty and Cancel discards without creating', async () => {
    const { onCancel, onDirtyChange } = renderForm();
    const editor = await screen.findByLabelText('Description (optional) editor');
    fireEvent.paste(editor, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'A draft description' : ''),
      },
    });

    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(createTask).not.toHaveBeenCalled();
  });

  it('shows a server description validation error beside the rich-text editor', async () => {
    const validationError = Object.assign(new Error('invalid description'), {
      isAxiosError: true,
      response: {
        status: 400,
        data: { errors: { description: 'Description contains an unsupported mark.' } },
      },
    });
    createTask.mockRejectedValueOnce(validationError);
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'A task with invalid notes' },
    });
    await screen.findByLabelText('Description (optional) editor');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText('Description contains an unsupported mark.')
    ).toBeInTheDocument();
    expect(createTask).toHaveBeenCalledTimes(1);
  });

  it.each(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const)(
    'submits the %s priority using its API value',
    async (priority) => {
      renderForm();
      fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
        target: { value: 'Plan the launch' },
      });
      fireEvent.change(screen.getByRole('combobox', { name: 'Priority (optional)' }), {
        target: { value: priority },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
      expect(createTask.mock.calls[0]?.[0]).toEqual({ title: 'Plan the launch', priority });
    }
  );

  it('rejects titles longer than 255 characters without a request', async () => {
    renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'x'.repeat(256) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Title must be 255 characters or fewer.')).toBeInTheDocument();
    expect(createTask).not.toHaveBeenCalled();
  });

  // @covers AC-18.4
  it('freezes the submitted payload and key after an ambiguous failure and retries explicitly', async () => {
    createTask.mockRejectedValueOnce(new Error('socket closed')).mockResolvedValueOnce(createdTask);
    const { onCreated } = renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    const description = await screen.findByLabelText('Description (optional) editor');
    fireEvent.change(title, { target: { value: 'Write a release note' } });
    fireEvent.paste(description, {
      clipboardData: {
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? 'Do not lose this draft.' : ''),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist item 1 title' }), {
      target: { value: 'Keep this row unchanged.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const retry = await screen.findByRole('button', { name: 'Retry creation' });
    expect(title).toBeDisabled();
    await waitFor(() => expect(description).toHaveAttribute('contenteditable', 'false'));
    fireEvent.click(retry);
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));

    expect(createTask.mock.calls[1]).toEqual(createTask.mock.calls[0]);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('allows correcting a known field error and submits the corrected attempt with a new key', async () => {
    const validationError = Object.assign(new Error('invalid field'), {
      isAxiosError: true,
      response: { status: 400, data: { errors: { title: 'A task with this title is invalid.' } } },
    });
    createTask.mockRejectedValueOnce(validationError).mockResolvedValueOnce(createdTask);
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Bad title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('A task with this title is invalid.')).toBeInTheDocument();
    expect(title).toHaveValue('Bad title');
    fireEvent.change(title, { target: { value: 'Corrected title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    expect(createTask.mock.calls[0]?.[1]).toBe('11111111-1111-4111-8111-111111111111');
    expect(createTask.mock.calls[1]?.[1]).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('keeps the session error visible without automatic retry after a 401 response', async () => {
    createTask.mockRejectedValueOnce(
      Object.assign(new Error('unauthorized'), {
        isAxiosError: true,
        response: { status: 401, data: { title: 'Unauthorized' } },
      })
    );
    renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'A protected task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unauthorized');
    expect(title).toHaveValue('A protected task');
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Retry creation' })).not.toBeInTheDocument();
  });

  // @covers AC-18.4
  it('prevents concurrent submissions while a request is pending', async () => {
    let resolveCreate!: (task: TaskDetail) => void;
    createTask.mockImplementationOnce(() => new Promise((resolve) => (resolveCreate = resolve)));
    const { onDirtyChange, onCreated } = renderForm();
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Write a release note' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenCalledWith(true));

    const create = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(create).toHaveAttribute('aria-disabled', 'true');
    expect((create as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      resolveCreate(createdTask);
      await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    });
  });

  it('disables Cancel for the pending POST and reports the pending interval', async () => {
    let resolveCreate!: (task: TaskDetail) => void;
    createTask.mockImplementationOnce(() => new Promise((resolve) => (resolveCreate = resolve)));
    const onSubmittingChange = vi.fn();
    const { onCancel } = renderForm({ onSubmittingChange });
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'A submitted task' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(onSubmittingChange).toHaveBeenLastCalledWith(true);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      resolveCreate(createdTask);
      await waitFor(() => expect(onSubmittingChange).toHaveBeenLastCalledWith(false));
    });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does not release the current owner navigation lock when an old owner request settles', async () => {
    let resolveFirst!: (task: TaskDetail) => void;
    let resolveSecond!: (task: TaskDetail) => void;
    createTask
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)));
    const onSubmittingChange = vi.fn();
    const renderForUser = (userId: number) => (
      <TaskCreateForm
        key={userId}
        userId={userId}
        onCreated={vi.fn()}
        onDirtyChange={vi.fn()}
        onSubmittingChange={onSubmittingChange}
        onCancel={vi.fn()}
      />
    );
    const queryClient = new QueryClient();
    queryClient.setQueryData(['me'], { id: 1, email: 'user-1@example.com' });
    const view = render(
      <QueryClientProvider client={queryClient}>{renderForUser(1)}</QueryClientProvider>
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'User one task' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));

    act(() => queryClient.setQueryData(['me'], { id: 2, email: 'user-2@example.com' }));
    view.rerender(
      <QueryClientProvider client={queryClient}>{renderForUser(2)}</QueryClientProvider>
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'User two task' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    expect(onSubmittingChange.mock.calls).toEqual([[true], [true]]);

    await act(async () => resolveFirst(createdTask));

    expect(onSubmittingChange.mock.calls).toEqual([[true], [true]]);

    await act(async () => resolveSecond(createdTask));
    expect(onSubmittingChange.mock.calls).toEqual([[true], [true], [false]]);
  });

  it('calls Cancel immediately for a dirty form', async () => {
    const { onCancel, onDirtyChange } = renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'A draft task' },
    });
    await waitFor(() => expect(onDirtyChange).toHaveBeenCalledWith(true));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(createTask).not.toHaveBeenCalled();
  });

  it('cancels a local checklist draft without calling a child API', () => {
    const { onCancel } = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add checklist draft item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(createTask).not.toHaveBeenCalled();
  });

  it('does not complete a create after the form unmounts during submission', async () => {
    let resolveCreate!: (task: TaskDetail) => void;
    createTask.mockImplementationOnce(() => new Promise((resolve) => (resolveCreate = resolve)));
    const { onCreated, unmount } = renderForm();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Write a release note' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));

    unmount();
    await act(async () => {
      resolveCreate(createdTask);
    });

    expect(onCreated).not.toHaveBeenCalled();
  });
});
