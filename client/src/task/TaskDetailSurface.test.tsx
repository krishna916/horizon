import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';
import { taskApi } from './api';
import { TaskCompletionProvider } from './TaskCompletionProvider';
import { TaskLifecycleProvider } from './TaskLifecycleProvider';
import { TaskDetailSurface } from './TaskDetailSurface';
import type { TaskDetail } from './types';

const { mockUseCurrentUser } = vi.hoisted(() => ({ mockUseCurrentUser: vi.fn() }));

vi.mock('@/user/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

const detail = (id: number, title: string): TaskDetail => ({
  id,
  key: `TASK-${id}`,
  title,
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
    content: [{ type: 'paragraph', content: [{ type: 'text', text: `${title} description` }] }],
  },
  deletedAt: null,
  checklist: [],
});

const response = (data: TaskDetail) => ({ data }) as AxiosResponse<TaskDetail>;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TaskCompletionProvider>
          <TaskLifecycleProvider userId={1}>{children}</TaskLifecycleProvider>
        </TaskCompletionProvider>
      </QueryClientProvider>
    );
  }
  return { Wrapper, queryClient };
}

function authenticateAs(id: number) {
  mockUseCurrentUser.mockReturnValue({
    data: { id, email: `user-${id}@example.com` },
    isPending: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  });
}

describe('TaskDetailSurface', () => {
  let getSpy: MockInstance<typeof taskApi.get>;

  beforeEach(() => {
    authenticateAs(1);
    getSpy = vi.spyOn(taskApi, 'get');
  });

  afterEach(() => vi.restoreAllMocks());

  function renderDeleteConfirmation() {
    getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
    const deleteSpy = vi
      .spyOn(taskApi, 'softDelete')
      .mockResolvedValue({ data: undefined } as never);
    const onDeleted = vi.fn();
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="panel" onDeleted={onDeleted} />, {
      wrapper: Wrapper,
    });
    return { deleteSpy, onDeleted };
  }

  // @covers AC-19.4
  it.each(['panel', 'page'] as const)(
    'shows Archive and Delete actions in the %s detail header',
    async (surface) => {
      getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
      const { Wrapper } = createWrapper();
      render(<TaskDetailSurface taskId={7} surface={surface} />, { wrapper: Wrapper });

      expect(await screen.findByRole('button', { name: 'Archive task' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Move to Trash' })).toBeVisible();
    }
  );

  // @covers AC-19.4
  it.each(['panel', 'page'] as const)(
    'renders the same task content in the %s surface',
    async (surface) => {
      getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
      const { Wrapper } = createWrapper();
      render(<TaskDetailSurface taskId={7} surface={surface} />, { wrapper: Wrapper });

      expect(await screen.findByRole('heading', { name: 'Lifecycle task' })).toBeInTheDocument();
      expect(screen.getByText('TASK-7')).toBeInTheDocument();
      expect(screen.getByText('Lifecycle task description')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Priority: High' })).toBeInTheDocument();
      expect(screen.getByText(/Oct 25/)).toBeInTheDocument();
    }
  );

  it('keeps detail open and changes the header to Restore after Archive', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
    vi.spyOn(taskApi, 'archive').mockResolvedValue(
      response({ ...detail(7, 'Lifecycle task'), archivedAt: '2026-10-24T12:00:00Z' }) as never
    );
    const onDeleted = vi.fn();
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="panel" onDeleted={onDeleted} />, {
      wrapper: Wrapper,
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Archive task' }));

    expect(await screen.findByRole('button', { name: 'Restore task' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Lifecycle task' })).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('does not delete or navigate when the Trash confirmation is canceled', async () => {
    const { deleteSpy, onDeleted } = renderDeleteConfirmation();

    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Lifecycle task' })).toBeInTheDocument();
  });

  it('moves a task to Trash and calls onDeleted once after confirmation', async () => {
    const { deleteSpy, onDeleted } = renderDeleteConfirmation();

    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: /move .* to Trash/i })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(7));
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('keeps the header lifecycle button focused after a failed archive and focuses it on Retry', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
    let rejectArchive!: (reason: Error) => void;
    vi.spyOn(taskApi, 'archive')
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectArchive = reject;
        }) as never
      )
      .mockResolvedValueOnce(
        response({ ...detail(7, 'Lifecycle task'), archivedAt: '2026-10-24T12:00:00Z' }) as never
      );
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });

    const archive = await screen.findByRole('button', { name: 'Archive task' });
    archive.focus();
    fireEvent.click(archive);
    fireEvent.click(archive);
    await waitFor(() => expect(taskApi.archive).toHaveBeenCalledWith(7));
    expect(taskApi.archive).toHaveBeenCalledTimes(1);
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    expect(archive).toHaveProperty('disabled', false);
    expect(archive).toHaveFocus();
    expect(archive).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');

    rejectArchive(new Error('archive failed'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't archive this task/i);
    expect(archive).toHaveFocus();

    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(archive).toHaveFocus();
    await waitFor(() => expect(taskApi.archive).toHaveBeenCalledTimes(2));
  });

  it('keeps the full-page lifecycle header focused after Archive succeeds', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
    vi.spyOn(taskApi, 'archive').mockResolvedValue(
      response({ ...detail(7, 'Lifecycle task'), archivedAt: '2026-10-24T12:00:00Z' }) as never
    );
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="page" />, { wrapper: Wrapper });

    const archive = await screen.findByRole('button', { name: 'Archive task' });
    archive.focus();
    fireEvent.click(archive);

    const restore = await screen.findByRole('button', { name: 'Restore task' });
    expect(restore).toBe(archive);
    expect(restore).toHaveFocus();
  });

  it('returns focus to the panel Move to Trash button when its dialog closes with Escape', async () => {
    const { deleteSpy } = renderDeleteConfirmation();
    const opener = await screen.findByRole('button', { name: 'Move to Trash' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('keeps the panel Trash confirm focused during a held delete and submits once', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Lifecycle task')) as never);
    let resolveDelete!: (value: { data: undefined }) => void;
    const deleteSpy = vi.spyOn(taskApi, 'softDelete').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelete = resolve;
      }) as never
    );
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });

    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move to Trash' });
    confirm.focus();
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveProperty('disabled', false);
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');

    resolveDelete({ data: undefined });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('shows loading then server data and working panel navigation controls', async () => {
    let resolveDetail!: (value: AxiosResponse<TaskDetail>) => void;
    getSpy.mockImplementation(
      () =>
        new Promise((resolve) => (resolveDetail = resolve)) as Promise<AxiosResponse<TaskDetail>>
    );
    const onClose = vi.fn();
    const onOpenFullPage = vi.fn();
    const { Wrapper } = createWrapper();

    render(
      <TaskDetailSurface
        taskId={7}
        surface="panel"
        onClose={onClose}
        onOpenFullPage={onOpenFullPage}
      />,
      { wrapper: Wrapper }
    );

    expect(screen.getByText('Loading task details…')).toBeInTheDocument();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(7));
    resolveDetail(response(detail(7, 'Review the release notes')));

    expect(await screen.findByText('TASK-7')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review the release notes' })).toBeInTheDocument();
    expect(screen.getByText('Review the release notes description')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open full page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close task details' }));
    expect(onOpenFullPage).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Task title: Review the release notes' })
    ).toBeVisible();
  });

  it('waits for a slow full-page Task and then focuses its title read control', async () => {
    let resolveDetail!: (value: AxiosResponse<TaskDetail>) => void;
    getSpy.mockImplementation(
      () =>
        new Promise((resolve) => (resolveDetail = resolve)) as Promise<AxiosResponse<TaskDetail>>
    );
    const consumeArrival = vi.fn();
    const focusContext = {
      pathname: '/tasks/7',
      pendingArrival: {
        id: 144,
        from: '/tasks',
        to: '/tasks/7',
        resolveOverride: null,
      },
      getNavigationRevision: () => 0,
      override: () => () => {},
      consumeArrival,
    } satisfies PageFocusContextValue;
    const { Wrapper } = createWrapper();

    render(
      <PageFocusContext.Provider value={focusContext}>
        <button type="button" data-task-back>
          Back to Tasks
        </button>
        <TaskDetailSurface taskId={7} surface="page" />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );

    expect(screen.getByText('Loading task details…')).toBeInTheDocument();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(7));
    expect(consumeArrival).not.toHaveBeenCalled();

    await act(async () => {
      resolveDetail(response(detail(7, 'Slow page task')));
    });

    const title = await screen.findByRole('button', { name: 'Task title: Slow page task' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(consumeArrival).toHaveBeenCalledWith(144);
  });

  it.each([
    { status: 404, label: 'unavailable Task' },
    { status: 503, label: 'failed Task load' },
  ])('focuses Back to Tasks after an $label', async ({ status }) => {
    getSpy.mockRejectedValue(
      Object.assign(new Error('Task request failed'), {
        isAxiosError: true,
        response: { status },
      })
    );
    const consumeArrival = vi.fn();
    const focusContext = {
      pathname: '/tasks/7',
      pendingArrival: {
        id: 145,
        from: '/tasks',
        to: '/tasks/7',
        resolveOverride: null,
      },
      getNavigationRevision: () => 0,
      override: () => () => {},
      consumeArrival,
    } satisfies PageFocusContextValue;
    const { Wrapper } = createWrapper();

    render(
      <PageFocusContext.Provider value={focusContext}>
        <button type="button" data-task-back>
          Back to Tasks
        </button>
        <TaskDetailSurface taskId={7} surface="page" />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );

    const back = screen.getByRole('button', { name: 'Back to Tasks' });
    if (status === 404) {
      expect(await screen.findByRole('alert')).toHaveTextContent(/task is unavailable/i);
    } else {
      expect(await screen.findByRole('button', { name: 'Retry task details' })).toBeVisible();
    }
    await waitFor(() => expect(back).toHaveFocus());
    expect(consumeArrival).toHaveBeenCalledWith(145);
  });

  it.each(['panel', 'page'] as const)(
    'renders the same checklist in the %s detail surface',
    async (surface) => {
      getSpy.mockResolvedValue({
        data: {
          ...detail(7, 'Review the release notes'),
          checklist: [
            {
              id: 31,
              title: 'Call florist',
              dueDate: '2026-10-28',
              completedAt: null,
              position: 0,
            },
          ],
        },
      } as never);
      const { Wrapper } = createWrapper();
      render(<TaskDetailSurface taskId={7} surface={surface} />, { wrapper: Wrapper });

      expect(await screen.findByText('Call florist')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Set due date for Call florist' })
      ).toBeInTheDocument();
    }
  );

  // @covers AC-19.5
  it('shows the same generic unavailable state for 404 and never leaves the prior task visible', async () => {
    getSpy
      .mockResolvedValueOnce(response(detail(7, 'Private previous task')) as never)
      .mockRejectedValueOnce(
        Object.assign(new Error('not found'), {
          isAxiosError: true,
          response: { status: 404 },
        })
      );
    const { Wrapper } = createWrapper();
    const view = render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });

    expect(await screen.findByText('Private previous task')).toBeInTheDocument();
    view.rerender(<TaskDetailSurface taskId={8} surface="panel" />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/task is unavailable/i);
    expect(screen.queryByText('Private previous task')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-7')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Task title:/ })).not.toBeInTheDocument();
  });

  it('offers retry for transient errors and refetches the selected detail', async () => {
    getSpy
      .mockRejectedValueOnce(
        Object.assign(new Error('service unavailable'), {
          isAxiosError: true,
          response: { status: 503 },
        })
      )
      .mockResolvedValueOnce(response(detail(7, 'Recovered task')) as never);
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });

    fireEvent.click(await screen.findByRole('button', { name: 'Retry task details' }));
    expect(await screen.findByText('Recovered task')).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it.each([
    { field: 'title', failure: '503' },
    { field: 'title', failure: 'network error' },
    { field: 'description', failure: '503' },
    { field: 'description', failure: 'network error' },
    { field: 'checklist', failure: '503' },
    { field: 'checklist', failure: 'network error' },
  ] as const)(
    'keeps the cached Task $field draft after a failed $failure detail refetch',
    async ({ field, failure }) => {
      const cachedTask: TaskDetail = {
        ...detail(7, 'Cached Task detail'),
        checklist: [
          { id: 31, title: 'Call florist', dueDate: null, completedAt: null, position: 0 },
        ],
      };
      const error =
        failure === '503'
          ? Object.assign(new Error('service unavailable'), {
              isAxiosError: true,
              response: { status: 503 },
            })
          : new Error('network unavailable');
      getSpy.mockResolvedValueOnce(response(cachedTask) as never).mockRejectedValueOnce(error);
      const { Wrapper, queryClient } = createWrapper();
      const rendered = render(<TaskDetailSurface taskId={7} surface="page" />, {
        wrapper: Wrapper,
      });

      let draft: HTMLElement;
      if (field === 'title') {
        fireEvent.doubleClick(
          await screen.findByRole('button', { name: 'Task title: Cached Task detail' })
        );
        draft = screen.getByLabelText('Title');
        fireEvent.change(draft, { target: { value: 'Typed Task title' } });
      } else if (field === 'description') {
        fireEvent.click(await screen.findByRole('button', { name: 'Edit task description' }));
        draft = await screen.findByLabelText('Task description editor');
        fireEvent.paste(draft, {
          clipboardData: {
            types: ['text/plain'],
            getData: (type: string) => (type === 'text/plain' ? 'Typed Task description' : ''),
          },
        });
      } else {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Edit checklist item Call florist' })
        );
        draft = screen.getByLabelText('Checklist item title');
        fireEvent.change(draft, { target: { value: 'Call the florist' } });
      }

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['tasks', 1, 'detail', 7], exact: true });
      });
      rendered.rerender(<TaskDetailSurface taskId={7} surface="page" />);

      expect(getSpy).toHaveBeenCalledTimes(2);
      expect(queryClient.getQueryState(['tasks', 1, 'detail', 7])).toMatchObject({
        status: 'error',
      });
      expect(draft).toBeInTheDocument();
      expect(draft).toBeVisible();
      if (field === 'title' || field === 'checklist') {
        expect(draft).toHaveValue(field === 'title' ? 'Typed Task title' : 'Call the florist');
      } else {
        expect(draft).toHaveTextContent('Typed Task description');
      }
      expect(screen.queryByRole('button', { name: 'Retry task details' })).not.toBeInTheDocument();
    }
  );

  it('applies the next successful background detail refresh after a failed request', async () => {
    getSpy
      .mockResolvedValueOnce(response(detail(7, 'Cached task title')) as never)
      .mockRejectedValueOnce(new Error('temporary network failure'))
      .mockResolvedValueOnce(response(detail(7, 'Refreshed task title')) as never);
    const { Wrapper, queryClient } = createWrapper();
    const rendered = render(<TaskDetailSurface taskId={7} surface="page" />, {
      wrapper: Wrapper,
    });

    expect(
      await screen.findByRole('button', { name: 'Task title: Cached task title' })
    ).toBeVisible();
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['tasks', 1, 'detail', 7], exact: true });
    });
    rendered.rerender(<TaskDetailSurface taskId={7} surface="page" />);
    expect(screen.getByRole('button', { name: 'Task title: Cached task title' })).toBeVisible();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['tasks', 1, 'detail', 7], exact: true });
    });
    rendered.rerender(<TaskDetailSurface taskId={7} surface="page" />);

    expect(
      await screen.findByRole('button', { name: 'Task title: Refreshed task title' })
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry task details' })).not.toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledTimes(3);
  });

  it('does not fetch for invalid IDs and gives a working close action', () => {
    const onClose = vi.fn();
    const { Wrapper } = createWrapper();
    render(<TaskDetailSurface taskId={0} surface="panel" onClose={onClose} />, {
      wrapper: Wrapper,
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/task is unavailable/i);
    fireEvent.click(screen.getByRole('button', { name: 'Close task details' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('shows loading while no user has been verified yet', () => {
    mockUseCurrentUser.mockReturnValue({
      data: undefined,
      isPending: true,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    const { Wrapper } = createWrapper();

    render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });

    expect(screen.getByText('Loading task details…')).toBeInTheDocument();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('shows the session error and hides cached detail after verification fails', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Cached private task')) as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });
    expect(await screen.findByText('Cached private task')).toBeInTheDocument();

    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: false,
      isError: true,
      refetch: vi.fn(),
    });
    view.rerender(<TaskDetailSurface taskId={7} surface="panel" />);

    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't verify your session/i);
    expect(screen.queryByText('Cached private task')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Task title:/ })).not.toBeInTheDocument();
  });

  it('does not expose one user cache when the same task is selected under another account', async () => {
    getSpy
      .mockResolvedValueOnce(response(detail(7, 'Account one private task')) as never)
      .mockResolvedValueOnce(response(detail(7, 'Account two task')) as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });
    expect(await screen.findByText('Account one private task')).toBeInTheDocument();

    authenticateAs(2);
    view.rerender(<TaskDetailSurface taskId={7} surface="panel" />);

    expect(await screen.findByText('Account two task')).toBeInTheDocument();
    expect(screen.queryByText('Account one private task')).not.toBeInTheDocument();
  });

  it.each(['panel', 'page'] as const)(
    'supports title, priority, and due-date editing in the %s surface',
    async (surface) => {
      getSpy.mockResolvedValue(response(detail(7, 'Review the release notes')) as never);
      const updateSpy = vi.spyOn(taskApi, 'update').mockImplementation(
        async (id, patch) =>
          ({
            data: { ...detail(id, 'Review the release notes'), ...patch },
          }) as never
      );
      const { Wrapper } = createWrapper();
      render(<TaskDetailSurface taskId={7} surface={surface} />, { wrapper: Wrapper });

      fireEvent.doubleClick(
        await screen.findByRole('button', { name: 'Task title: Review the release notes' })
      );
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Updated release notes' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByRole('button', { name: 'Task title: Updated release notes' });

      fireEvent.doubleClick(screen.getByRole('button', { name: 'Priority: High' }));
      fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'LOW' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByRole('button', { name: 'Priority: Low' });

      fireEvent.doubleClick(screen.getByRole('button', { name: /Due date:/ }));
      fireEvent.change(screen.getByLabelText('Due date'), { target: { value: '2026-10-27' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(3));
      expect(updateSpy).toHaveBeenNthCalledWith(1, 7, { title: 'Updated release notes' });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 7, { priority: 'LOW' });
      expect(updateSpy).toHaveBeenNthCalledWith(3, 7, { dueDate: '2026-10-27' });
    }
  );

  it('edits completed and archived tasks and discards a draft when switching task identity', async () => {
    getSpy.mockImplementation(
      async (id) =>
        ({
          data: {
            ...detail(id, `Task ${id}`),
            completedAt: id === 7 ? '2026-10-19T10:00:00Z' : null,
            archivedAt: id === 7 ? '2026-10-19T11:00:00Z' : null,
          },
        }) as never
    );
    const updateSpy = vi
      .spyOn(taskApi, 'update')
      .mockResolvedValue({ data: detail(7, 'Task 7') } as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskDetailSurface taskId={7} surface="page" />, { wrapper: Wrapper });

    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Task title: Task 7' }));
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Updated completed task' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(7, { title: 'Updated completed task' })
    );

    fireEvent.doubleClick(screen.getByRole('button', { name: 'Task title: Task 7' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Old draft' } });
    view.rerender(<TaskDetailSurface taskId={8} surface="page" />);

    expect(await screen.findByRole('button', { name: 'Task title: Task 8' })).toBeVisible();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
  });

  // @covers AC-43.6
  it('preserves a dirty field draft while the current owner is being reverified', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Draft survives revalidation')) as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskDetailSurface taskId={7} surface="panel" />, { wrapper: Wrapper });
    fireEvent.doubleClick(
      await screen.findByRole('button', { name: 'Task title: Draft survives revalidation' })
    );
    const titleInput = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(titleInput, {
      target: { value: 'Unsaved same-owner draft' },
    });
    titleInput.focus();

    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    view.rerender(<TaskDetailSurface taskId={7} surface="panel" />);

    expect(screen.getByRole('textbox', { name: 'Title' })).toBe(titleInput);
    expect(titleInput).toBeVisible();
    expect(titleInput).toHaveValue('Unsaved same-owner draft');
    expect(titleInput).toHaveFocus();
  });

  it('forwards completion intent from the panel and leaves the dedicated page unretained', async () => {
    getSpy.mockResolvedValue(response(detail(7, 'Panel completion')) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: { ...detail(7, 'Panel completion'), completedAt: '2026-10-22T10:00:00Z' },
    } as never);
    const onCompletionIntent = vi.fn();
    const { Wrapper } = createWrapper();
    const view = render(
      <TaskDetailSurface taskId={7} surface="panel" onCompletionIntent={onCompletionIntent} />,
      { wrapper: Wrapper }
    );

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-7' }));
    await waitFor(() => expect(onCompletionIntent).toHaveBeenCalledWith(7, true));
    view.rerender(
      <TaskDetailSurface taskId={7} surface="page" onCompletionIntent={onCompletionIntent} />
    );
    expect(await screen.findByRole('checkbox', { name: 'Reopen TASK-7' })).toBeInTheDocument();
  });
});
