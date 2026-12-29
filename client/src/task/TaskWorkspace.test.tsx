import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { taskApi } from './api';
import { TaskCompletionProvider, useTaskCompletion } from './TaskCompletionProvider';
import { TaskLifecycleProvider, useTaskLifecycle } from './TaskLifecycleProvider';
import { TaskLifecycleNoticeList } from './TaskLifecycleNoticeList';
import { TaskNoticeFocusProvider } from './TaskNoticeFocusContext';
import type { TaskDetail, TaskListResponse, TaskSummary } from './types';
import type { TaskSelection } from './taskNavigation';
import { TaskWorkspace } from './TaskWorkspace';
import { TaskDetailSurface } from './TaskDetailSurface';
import { TaskDraftNavigationGuard, useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';
import type { PageArrival } from '@/lib/PageFocusContext';

const { mockUseCurrentUser } = vi.hoisted(() => ({ mockUseCurrentUser: vi.fn() }));

vi.mock('@/user/hooks/useCurrentUser', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

const todayString = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const task = (id: number, title: string, changes: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  key: `TASK-${id}`,
  title,
  priority: null,
  dueDate: null,
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  tags: [],
  ...changes,
});

const response = (items: TaskSummary[]) => ({ data: { items } }) as AxiosResponse<TaskListResponse>;

const detail = (id: number, title: string, completedAt: string | null = null): TaskDetail => ({
  ...task(id, title, { completedAt }),
  description: null,
  deletedAt: null,
  checklist: [],
});

function makeTaskRowsFullyVisible() {
  const listPane = document.querySelector<HTMLElement>('[data-testid="task-list-pane"]');
  if (!listPane) throw new Error('Task list pane is not mounted.');
  Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 600 });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this === listPane) return new DOMRect(0, 0, 640, 600);
    if (this.matches('[data-task-row]')) {
      return new DOMRect(0, 24 - listPane.scrollTop, 600, 48);
    }
    return new DOMRect();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class TestResizeObserver {
  static instances: TestResizeObserver[] = [];
  callback: ResizeObserverCallback;
  target: Element | null = null;
  targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
    this.target ??= target;
  }
  disconnect() {}
  resize(width: number) {
    this.callback(
      [{ target: this.target!, contentRect: { width } as DOMRectReadOnly } as ResizeObserverEntry],
      this as unknown as ResizeObserver
    );
  }
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const currentUser = mockUseCurrentUser().data as { id: number; email: string } | undefined;
  if (currentUser) queryClient.setQueryData(['me'], currentUser);
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TaskCompletionProvider>
          <TaskLifecycleProvider userId={mockUseCurrentUser().data?.id}>
            {children}
          </TaskLifecycleProvider>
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
    isError: false,
  });
}

function createPageFocusRegistry(pendingArrival: PageFocusContextValue['pendingArrival'] = null) {
  const targets = new Map<string, (arrival: PageArrival) => HTMLElement | null>();
  let registrationId = 0;
  const value: PageFocusContextValue = {
    pathname: '/tasks',
    pendingArrival,
    getNavigationRevision: () => 0,
    registerTarget: (pathname, resolve) => {
      const id = ++registrationId;
      targets.set(pathname, resolve);
      return () => {
        if (id === registrationId) targets.delete(pathname);
      };
    },
    resolveCurrentTarget: (from) => targets.get('/tasks')?.({ from, to: '/tasks' }) ?? null,
    override: () => () => {},
    consumeArrival: () => {},
  };
  return { value, resolveCurrentTarget: value.resolveCurrentTarget };
}

describe('TaskWorkspace', () => {
  let listSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    listSpy = vi.spyOn(taskApi, 'list');
    vi.spyOn(taskApi, 'get').mockImplementation(
      async (id) =>
        ({
          data: detail(id, `Task ${id}`),
        }) as never
    );
    authenticateAs(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // @covers AC-17.6
  it('shows the workspace heading and a calm pending state without rows or empty copy', () => {
    listSpy.mockReturnValue(new Promise(() => {}) as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(screen.getByRole('heading', { name: 'All Tasks' })).toHaveClass(
      '!text-5xl',
      '!m-0',
      'font-medium',
      '!leading-[1.15]',
      '!tracking-[-0.03em]',
      'max-[1250px]:!text-[40px]'
    );
    expect(screen.getByText('Stay organized and clear the path ahead.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
    const sort = screen.getByRole('combobox', { name: 'Sort' });
    expect(sort).toHaveValue('newest');
    expect(
      within(sort)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual([
      'Newest first',
      'Oldest first',
      'Due date: earliest first',
      'Due date: latest first',
      'Priority: highest first',
      'Priority: lowest first',
    ]);
    expect(screen.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Archived tasks' })).not.toBeChecked();
    expect(screen.queryByText('No active tasks.')).not.toBeInTheDocument();
    expect(screen.queryByText(/TASK-/)).not.toBeInTheDocument();
  });

  it('shows a loading state while the initial session is being checked', () => {
    mockUseCurrentUser.mockReturnValue({
      data: undefined,
      isPending: true,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(screen.getByRole('heading', { name: 'All Tasks' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading your Tasks workspace…');
    expect(screen.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Archived tasks' })).not.toBeChecked();
    expect(listSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/TASK-/)).not.toBeInTheDocument();
  });

  it('keeps the same Task row and its focus during same-owner revalidation', async () => {
    listSpy.mockResolvedValue(response([task(1, 'Cached private task')]) as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });

    const row = await screen.findByRole('button', { name: /^Open Cached private task\b/ });
    row.focus();
    expect(row).toHaveFocus();
    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    view.rerender(<TaskWorkspace />);

    expect(screen.getByRole('button', { name: /^Open Cached private task\b/ })).toBe(row);
    expect(row).toBeVisible();
    expect(row).toHaveFocus();
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the create draft, editor nodes, and focus during same-owner revalidation', async () => {
    listSpy.mockResolvedValue(response([]));
    const { Wrapper } = createWrapper();
    const onDirtyChange = vi.fn();
    const view = render(
      <TaskWorkspace selection={{ kind: 'create' }} onCreationDirtyChange={onDirtyChange} />,
      { wrapper: Wrapper }
    );

    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Private same-user draft' } });
    const description = screen.getByLabelText('Description (optional) editor');
    await act(async () => {
      fireEvent.paste(description, {
        clipboardData: {
          getData: (type: string) =>
            type === 'text/plain' ? 'Keep this through session verification.' : '',
        },
      });
    });
    title.focus();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: true,
      isError: false,
    });
    view.rerender(
      <TaskWorkspace selection={{ kind: 'create' }} onCreationDirtyChange={onDirtyChange} />
    );

    expect(screen.getByRole('textbox', { name: 'Title' })).toBe(title);
    expect(title).toBeVisible();
    expect(title).toHaveValue('Private same-user draft');
    expect(title).toHaveFocus();
    expect(screen.getByLabelText('Description (optional) editor')).toBe(description);
    expect(description).toHaveTextContent('Keep this through session verification.');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('returns focus to the create opener when the create panel closes', async () => {
    listSpy.mockResolvedValue(response([]));
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'create' });
      const close = () => setSelection({ kind: 'none' });
      return <TaskWorkspace selection={selection} onCancelCreate={close} onClosePanel={close} />;
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('textbox', { name: 'Title' });
    const close = screen.getByRole('button', { name: 'Close create task' });
    close.focus();
    fireEvent.click(close);

    const opener = screen.getByRole('button', { name: 'Add a task to Active…' });
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('focuses the new Task title after its detail finishes loading', async () => {
    listSpy.mockResolvedValue(response([]));
    const created = detail(42, 'Created for focus');
    vi.spyOn(taskApi, 'create').mockResolvedValue({ data: created } as never);
    const detailRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.get).mockImplementation((async (taskId: number) =>
      taskId === 42
        ? detailRequest.promise
        : ({ data: detail(taskId, `Task ${taskId}`) } as never)) as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'create' });
      return (
        <TaskWorkspace
          selection={selection}
          onCreated={(newTask) => setSelection({ kind: 'valid', id: newTask.id })}
          onCancelCreate={() => setSelection({ kind: 'none' })}
          onClosePanel={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: created.title } });
    fireEvent.submit(title.closest('form')!);
    await waitFor(() => expect(taskApi.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(taskApi.get).toHaveBeenCalledWith(42));

    await act(async () => detailRequest.resolve({ data: created } as AxiosResponse<TaskDetail>));

    const titleRead = await screen.findByRole('button', {
      name: `Task title: ${created.title}`,
    });
    expect(titleRead).toHaveFocus();
  });

  it('focuses the created Task title after Keep editing resumes a held create', async () => {
    listSpy.mockResolvedValue(response([]));
    const created = detail(44, 'Created after keeping the draft');
    const createRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.spyOn(taskApi, 'create').mockReturnValue(createRequest.promise as never);
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: created } as never);
    const { Wrapper } = createWrapper();

    function CreateRoute() {
      const navigate = useNavigate();
      const draftGuard = useTaskDraftGuard();
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'create' });
      const [dirty, setDirty] = useState(false);
      const [pending, setPending] = useState(false);
      useEffect(() => {
        draftGuard?.register({
          id: 'create:44',
          kind: 'create',
          dirty,
          pending,
          discard: () => setDirty(false),
        });
      }, [dirty, draftGuard, pending]);
      return (
        <>
          <button type="button" onClick={() => void navigate({ to: '/away' as never })}>
            Leave create route
          </button>
          <TaskWorkspace
            selection={selection}
            onCreated={(newTask) => {
              draftGuard?.clear('create:44');
              setSelection({ kind: 'valid', id: newTask.id });
            }}
            onCreationDirtyChange={setDirty}
            onCreationSubmittingChange={setPending}
            onCancelCreate={() => setSelection({ kind: 'none' })}
            onClosePanel={() => setSelection({ kind: 'none' })}
          />
        </>
      );
    }

    function GuardedRoot() {
      return (
        <TaskDraftNavigationGuard>
          <Outlet />
        </TaskDraftNavigationGuard>
      );
    }

    const rootRoute = createRootRoute({ component: GuardedRoot });
    const taskCreateRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/tasks',
      component: CreateRoute,
    });
    const awayRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/away',
      component: () => <p>Away from creation</p>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([taskCreateRoute, awayRoute]),
      history: createMemoryHistory({ initialEntries: ['/tasks'] }),
    });

    render(<RouterProvider router={router} />, { wrapper: Wrapper });
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: created.title } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(taskApi.create).toHaveBeenCalledOnce());
    await screen.findByRole('button', { name: 'Creating…' });
    fireEvent.click(screen.getByRole('button', { name: 'Leave create route' }));
    const prompt = await screen.findByRole('alertdialog');
    fireEvent.click(within(prompt).getByRole('button', { name: 'Stay here' }));
    await waitFor(() => expect(title).toHaveFocus());

    await act(async () => {
      createRequest.resolve({ data: created } as AxiosResponse<TaskDetail>);
    });

    const createdTitle = await screen.findByRole('button', {
      name: `Task title: ${created.title}`,
    });
    await waitFor(() => expect(createdTitle).toHaveFocus());
  });

  it('does not focus the new Task title if the user moved during creation', async () => {
    listSpy.mockResolvedValue(response([]));
    const created = detail(43, 'Created after moving focus');
    vi.spyOn(taskApi, 'create').mockResolvedValue({ data: created } as never);
    const detailRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.get).mockImplementation((async (taskId: number) =>
      taskId === 43
        ? detailRequest.promise
        : ({ data: detail(taskId, `Task ${taskId}`) } as never)) as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'create' });
      return (
        <TaskWorkspace
          selection={selection}
          onCreated={(newTask) => setSelection({ kind: 'valid', id: newTask.id })}
          onCancelCreate={() => setSelection({ kind: 'none' })}
          onClosePanel={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: created.title } });
    fireEvent.submit(title.closest('form')!);
    await waitFor(() => expect(taskApi.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(taskApi.get).toHaveBeenCalledWith(43));

    const opener = screen.getByRole('button', { name: 'Add a task to Active…' });
    opener.focus();
    await act(async () => detailRequest.resolve({ data: created } as AxiosResponse<TaskDetail>));

    expect(opener).toHaveFocus();
  });

  it('autofocuses a newly opened create form during same-owner revalidation', async () => {
    listSpy.mockResolvedValue(response([]));
    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'create' }} />, { wrapper: Wrapper });

    const title = await screen.findByRole('textbox', { name: 'Title' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toBeVisible();
  });

  it('removes the previous account rows when a different user is verified', async () => {
    listSpy
      .mockResolvedValueOnce(response([task(1, 'Account one private task')]) as never)
      .mockResolvedValueOnce(response([task(2, 'Account two task')]) as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(await screen.findByText('Account one private task')).toBeInTheDocument();
    authenticateAs(2);
    view.rerender(<TaskWorkspace />);

    expect(await screen.findByText('Account two task')).toBeInTheDocument();
    expect(screen.queryByText('Account one private task')).not.toBeInTheDocument();
  });

  it('shows a loading state in the create panel until a user is available', () => {
    mockUseCurrentUser.mockReturnValue({
      data: undefined,
      isPending: true,
      isFetching: true,
      isError: false,
      refetch: vi.fn(),
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'create' }} />, { wrapper: Wrapper });

    const panel = screen.getByRole('region', { name: 'Create task' });
    expect(within(panel).getByRole('status')).toHaveTextContent(/loading/i);
    expect(within(panel).queryByRole('textbox', { name: 'Title' })).not.toBeInTheDocument();
  });

  it('shows a session error and Retry in the create panel after verification fails', () => {
    mockUseCurrentUser.mockReturnValue({
      data: undefined,
      isPending: false,
      isFetching: false,
      isError: true,
      refetch: vi.fn(),
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'create' }} />, { wrapper: Wrapper });

    const panel = screen.getByRole('region', { name: 'Create task' });
    expect(within(panel).getByRole('alert')).toHaveTextContent(/couldn't verify your session/i);
    expect(within(panel).getByRole('button', { name: 'Retry session' })).toBeInTheDocument();
  });

  it('clears the held Create registration when session verification fails', async () => {
    listSpy.mockResolvedValue(response([]));
    const { Wrapper, queryClient } = createWrapper();
    const createRequest = deferred<AxiosResponse<TaskDetail>>();
    const createSpy = vi.spyOn(taskApi, 'create').mockReturnValue(createRequest.promise);
    queryClient.setQueryData(['me'], { id: 1, email: 'user-1@example.com' });
    let rejectCheck!: (error: Error) => void;
    const checkPromise = queryClient
      .fetchQuery({
        queryKey: ['me'],
        queryFn: () =>
          new Promise<{ id: number; email: string }>((_resolve, reject) => {
            rejectCheck = reject;
          }),
        staleTime: 0,
      })
      .catch(() => undefined);
    const onDirtyChange = vi.fn();
    const onSubmittingChange = vi.fn();
    const view = render(
      <TaskWorkspace
        selection={{ kind: 'create' }}
        onCreationDirtyChange={onDirtyChange}
        onCreationSubmittingChange={onSubmittingChange}
      />,
      { wrapper: Wrapper }
    );
    const title = await screen.findByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: 'Held private draft' } });
    const form = title.closest('form');
    if (!form) throw new Error('Expected the create form');
    fireEvent.submit(form);
    await screen.findByRole('button', { name: 'Creating…' });

    mockUseCurrentUser.mockReturnValue({
      data: undefined,
      isPending: false,
      isFetching: false,
      isError: true,
      refetch: vi.fn(),
    });
    view.rerender(
      <TaskWorkspace
        selection={{ kind: 'create' }}
        onCreationDirtyChange={onDirtyChange}
        onCreationSubmittingChange={onSubmittingChange}
      />
    );
    const panel = screen.getByRole('region', { name: 'Create task' });
    expect(within(panel).getByRole('button', { name: 'Retry session' })).toBeInTheDocument();
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(onSubmittingChange).toHaveBeenLastCalledWith(false);

    await act(async () => rejectCheck(new Error('session check failed')));
    await checkPromise;
    expect(createSpy).not.toHaveBeenCalled();
    await act(async () =>
      createRequest.resolve({ data: detail(51, 'Unexpected create') } as never)
    );
  });

  it('resets drafts on account change and ignores an old account create response', async () => {
    listSpy.mockResolvedValue(response([]));
    const createSpy = vi.spyOn(taskApi, 'create');
    let resolveAccountOneCreate!: (result: AxiosResponse<TaskDetail>) => void;
    createSpy
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAccountOneCreate = resolve;
          }) as Promise<AxiosResponse<TaskDetail>>
      )
      .mockResolvedValueOnce({ data: detail(12, 'Account two task') } as AxiosResponse<TaskDetail>);
    const { Wrapper, queryClient } = createWrapper();
    const onCreated = vi.fn();
    const onDirtyChange = vi.fn();
    const view = render(
      <TaskWorkspace
        selection={{ kind: 'create' }}
        onCreated={onCreated}
        onCreationDirtyChange={onDirtyChange}
      />,
      { wrapper: Wrapper }
    );

    fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), {
      target: { value: 'Account one private draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    const accountOneRequestKey = createSpy.mock.calls[0]?.[1];

    authenticateAs(2);
    act(() => queryClient.setQueryData(['me'], { id: 2, email: 'user-2@example.com' }));
    view.rerender(
      <TaskWorkspace
        selection={{ kind: 'create' }}
        onCreated={onCreated}
        onCreationDirtyChange={onDirtyChange}
      />
    );

    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('');
    expect(screen.queryByText('Account one private draft')).not.toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Account two task' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(2));
    const accountTwoRequestKey = createSpy.mock.calls[1]?.[1];
    expect(accountTwoRequestKey).not.toBe(accountOneRequestKey);
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveAccountOneCreate({
        data: detail(11, 'Account one private draft'),
      } as AxiosResponse<TaskDetail>);
    });

    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(['tasks', 1, 'detail', 11])).toBeUndefined();
    expect(queryClient.getQueryData(['tasks', 2, 'detail', 12])).toMatchObject({
      id: 12,
      title: 'Account two task',
    });
  });

  it('does not expose cached tasks when session verification fails', () => {
    const refetch = vi.fn();
    mockUseCurrentUser.mockReturnValue({
      data: { id: 1, email: 'user-1@example.com' },
      isPending: false,
      isFetching: false,
      isError: true,
      refetch,
    });
    const { Wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(['tasks', 1], { items: [task(1, 'Stale private task')] });

    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't verify your session/i);
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument();
    expect(screen.queryByText('Stale private task')).not.toBeInTheDocument();
    expect(listSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  // @covers AC-17.5
  it('renders persisted active and today-completed tasks while hiding archived and historical tasks', async () => {
    const now = new Date();
    const active = task(1, 'Renew passport', {
      priority: 'CRITICAL',
      dueDate: todayString(now),
      inbox: true,
    });
    const completed = task(2, 'Send signed agreement', { completedAt: now.toISOString() });
    const yesterday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1,
      12
    ).toISOString();
    const historical = task(3, 'Old completed task', { completedAt: yesterday });
    const archived = task(4, 'Archived task', { archivedAt: now.toISOString() });
    const archivedCompleted = task(5, 'Archived completed task', {
      completedAt: now.toISOString(),
      archivedAt: now.toISOString(),
    });
    listSpy.mockResolvedValue(
      response([active, completed, historical, archived, archivedCompleted]) as never
    );
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(await screen.findByText('Renew passport')).toBeInTheDocument();
    expect(screen.getByText('TASK-1')).toBeInTheDocument();
    expect(screen.getByText('Critical')).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByText('Send signed agreement')).toBeInTheDocument();
    expect(screen.queryByText('Old completed task')).not.toBeInTheDocument();
    expect(screen.queryByText('Archived task')).not.toBeInTheDocument();
    expect(screen.queryByText('Archived completed task')).not.toBeInTheDocument();
    expect(screen.queryByText(/description/i)).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Archived tasks' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Collapse Active section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Collapse Completed section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Open Renew passport\b/ })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Open Send signed agreement\b/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions for TASK-1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions for TASK-2' })).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('sortSelectionReordersActiveCompletedAndArchivedWithoutCrossingSections', async () => {
    const now = new Date();
    const tasks = [
      task(1, 'Active early', {
        dueDate: '2026-10-01',
        priority: 'HIGH',
        createdAt: '2026-10-22T10:00:00Z',
      }),
      task(2, 'Active late', {
        dueDate: '2026-11-01',
        priority: 'LOW',
        createdAt: '2026-10-24T10:00:00Z',
      }),
      task(3, 'Completed late', {
        dueDate: '2026-11-01',
        priority: 'CRITICAL',
        completedAt: now.toISOString(),
      }),
      task(4, 'Completed early', {
        dueDate: '2026-10-01',
        priority: 'LOW',
        completedAt: now.toISOString(),
      }),
      task(5, 'Archived early', {
        dueDate: '2026-10-01',
        priority: 'MEDIUM',
        archivedAt: now.toISOString(),
      }),
      task(6, 'Archived late', {
        dueDate: '2026-11-01',
        priority: 'HIGH',
        archivedAt: now.toISOString(),
      }),
    ];
    listSpy.mockResolvedValue(response(tasks) as never);
    const { Wrapper, queryClient } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: /^Open Active early\b/ });
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));

    const getSectionTaskIds = (title: string) => {
      const section = screen.getByRole('heading', { name: title }).closest('section');
      return within(section!)
        .queryAllByRole('button', { name: /^Open / })
        .map((button) => Number(button.textContent?.match(/TASK-(\d+)/)?.[1]));
    };
    const headings = () =>
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), {
      target: { value: 'due-latest' },
    });
    expect(getSectionTaskIds('Active')).toEqual([2, 1]);
    expect(getSectionTaskIds('Completed')).toEqual([3, 4]);
    expect(getSectionTaskIds('Archived')).toEqual([6, 5]);
    expect(headings()).toEqual(['Active', 'Completed', 'Archived']);

    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), {
      target: { value: 'priority-lowest' },
    });
    expect(getSectionTaskIds('Active')).toEqual([2, 1]);
    expect(getSectionTaskIds('Completed')).toEqual([4, 3]);
    expect(getSectionTaskIds('Archived')).toEqual([5, 6]);
    expect(headings()).toEqual(['Active', 'Completed', 'Archived']);
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('2');
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('2');
    expect(screen.getByRole('heading', { name: 'Archived' }).parentElement).toHaveTextContent('2');

    await act(async () => {
      queryClient.setQueryData(['tasks', 1], {
        items: [
          task(7, 'Updated high priority', { priority: 'HIGH' }),
          task(8, 'Updated low priority', { priority: 'LOW' }),
        ],
      });
    });
    expect(queryClient.getQueryData(['tasks', 1])).toMatchObject({
      items: [{ id: 7 }, { id: 8 }],
    });
    await waitFor(() => expect(getSectionTaskIds('Active')).toEqual([8, 7]));
  });

  // @covers AC-25.4, AC-26.4
  it('sortDoesNotEndActiveCompletionRetentionOrTriggerRequests', async () => {
    const active = task(1, 'Retained sort task', { createdAt: '2026-10-20T10:00:00Z' });
    listSpy.mockResolvedValue(response([active]) as never);
    const completeSpy = vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, todayString() + 'T10:00:00Z'),
    } as never);
    const reopenSpy = vi.spyOn(taskApi, 'reopen');
    const updateSpy = vi.spyOn(taskApi, 'update');
    const archiveSpy = vi.spyOn(taskApi, 'archive');
    const restoreSpy = vi.spyOn(taskApi, 'restoreArchive');
    const deleteSpy = vi.spyOn(taskApi, 'softDelete');
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
    const listCallsAfterCompletion = listSpy.mock.calls.length;

    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), {
      target: { value: 'oldest' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Active section' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand Active section' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));

    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledTimes(listCallsAfterCompletion);
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(restoreSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  // @covers AC-25.4, AC-25.5
  it('independently reveals history and archived tasks with stable counts when sections collapse', async () => {
    const today = new Date();
    const tasks = [
      task(1, 'Active commitment'),
      task(2, 'Completed today', { completedAt: today.toISOString() }),
      task(3, 'Completed yesterday', {
        completedAt: new Date(
          today.getFullYear(),
          today.getMonth(),
          today.getDate() - 1,
          12
        ).toISOString(),
      }),
      task(4, 'Archived active', { archivedAt: today.toISOString() }),
      task(5, 'Archived completed', {
        completedAt: new Date(today.getTime() - 48 * 60 * 60 * 1000).toISOString(),
        archivedAt: today.toISOString(),
      }),
    ];
    listSpy.mockResolvedValue(response(tasks) as never);
    const completeSpy = vi.spyOn(taskApi, 'complete');
    const reopenSpy = vi.spyOn(taskApi, 'reopen');
    const updateSpy = vi.spyOn(taskApi, 'update');
    const archiveSpy = vi.spyOn(taskApi, 'archive');
    const restoreSpy = vi.spyOn(taskApi, 'restoreArchive');
    const deleteSpy = vi.spyOn(taskApi, 'softDelete');
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    expect(await screen.findByText('Active commitment')).toBeInTheDocument();
    expect(screen.getByText('Completed today')).toBeInTheDocument();
    expect(screen.queryByText('Completed yesterday')).not.toBeInTheDocument();
    expect(screen.queryByText('Archived active')).not.toBeInTheDocument();
    expect(screen.queryByText('Archived completed')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    expect(screen.getByText('Completed yesterday')).toBeInTheDocument();
    expect(screen.queryByText('Archived active')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));
    expect(screen.getByText('Archived active')).toBeInTheDocument();
    expect(screen.getByText('Archived completed')).toBeInTheDocument();
    expect(screen.getAllByText('Archived completed')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Archived' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Completed section' }));
    expect(screen.getByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand Completed section' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.getByRole('button', { name: 'Expand Completed section' })).toHaveAttribute(
      'aria-controls',
      'task-section-completed-content'
    );
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('2');
    expect(
      screen.queryByRole('button', { name: /^Open Completed yesterday\b/ })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse Active section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Collapse Archived section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand Completed section' }));
    expect(screen.getByRole('button', { name: 'Collapse Completed section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Open Completed yesterday\b/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: 'Collapse Archived section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    expect(screen.getByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('1');
    expect(
      screen.queryByRole('button', { name: /^Open Completed yesterday\b/ })
    ).not.toBeInTheDocument();
    expect(screen.getByText('Archived completed')).toBeInTheDocument();
    expect(completeSpy).not.toHaveBeenCalled();
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(restoreSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  // @covers AC-25.4
  it('collapses and expands Archived independently with stable counts and no task mutations', async () => {
    const today = new Date();
    const tasks = [
      task(1, 'Active commitment'),
      task(2, 'Completed today', { completedAt: today.toISOString() }),
      task(3, 'Archived task', { archivedAt: today.toISOString() }),
    ];
    listSpy.mockResolvedValue(response(tasks) as never);
    const completeSpy = vi.spyOn(taskApi, 'complete');
    const reopenSpy = vi.spyOn(taskApi, 'reopen');
    const updateSpy = vi.spyOn(taskApi, 'update');
    const archiveSpy = vi.spyOn(taskApi, 'archive');
    const restoreSpy = vi.spyOn(taskApi, 'restoreArchive');
    const deleteSpy = vi.spyOn(taskApi, 'softDelete');
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    expect(
      await screen.findByRole('button', { name: /^Open Active commitment\b/ })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));

    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Archived' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: /^Open Archived task\b/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Archived section' }));

    expect(screen.getByRole('button', { name: 'Expand Archived section' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByRole('button', { name: /^Open Archived task\b/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Archived' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'Collapse Active section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Collapse Completed section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Open Active commitment\b/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Open Completed today\b/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand Archived section' }));

    expect(screen.getByRole('button', { name: 'Collapse Archived section' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: /^Open Archived task\b/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Archived' }).parentElement).toHaveTextContent('1');
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(completeSpy).not.toHaveBeenCalled();
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(archiveSpy).not.toHaveBeenCalled();
    expect(restoreSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  // @covers AC-26.1, AC-26.5
  it.each([
    ['newest', [3, 2, 4, 1], [13, 12, 11, 14], [23, 22, 21, 24]],
    ['oldest', [1, 4, 2, 3], [14, 11, 12, 13], [24, 21, 22, 23]],
    ['due-earliest', [2, 1, 4, 3], [13, 12, 11, 14], [24, 22, 21, 23]],
    ['due-latest', [4, 2, 1, 3], [12, 11, 13, 14], [22, 21, 24, 23]],
    ['priority-highest', [2, 1, 4, 3], [13, 12, 11, 14], [23, 22, 21, 24]],
    ['priority-lowest', [4, 2, 1, 3], [12, 11, 13, 14], [22, 21, 23, 24]],
  ] as const)(
    'sorts every section by %s with deterministic ties and missing values',
    async (mode, activeIds, completedIds, archivedIds) => {
      const today = new Date();
      const completedAt = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
        12
      ).toISOString();
      const tasks = [
        task(1, 'Active old high', {
          createdAt: '2026-10-20T10:00:00Z',
          dueDate: '2026-10-20',
          priority: 'HIGH',
        }),
        task(2, 'Active new high', {
          createdAt: '2026-10-22T10:00:00Z',
          dueDate: '2026-10-20',
          priority: 'HIGH',
        }),
        task(3, 'Active new missing', {
          createdAt: '2026-10-22T10:00:00Z',
          dueDate: null,
          priority: null,
        }),
        task(4, 'Active middle low', {
          createdAt: '2026-10-21T10:00:00Z',
          dueDate: '2026-10-25',
          priority: 'LOW',
        }),
        task(11, 'Completed old low', {
          createdAt: '2026-10-18T10:00:00Z',
          dueDate: '2026-10-25',
          priority: 'LOW',
          completedAt,
        }),
        task(12, 'Completed old low tie', {
          createdAt: '2026-10-18T10:00:00Z',
          dueDate: '2026-10-25',
          priority: 'LOW',
          completedAt,
        }),
        task(13, 'Completed new critical', {
          createdAt: '2026-10-19T10:00:00Z',
          dueDate: '2026-10-22',
          priority: 'CRITICAL',
          completedAt,
        }),
        task(14, 'Completed oldest missing', {
          createdAt: '2026-10-17T10:00:00Z',
          dueDate: null,
          priority: null,
          completedAt,
        }),
        task(21, 'Archived old low', {
          createdAt: '2026-10-21T10:00:00Z',
          dueDate: '2026-10-23',
          priority: 'LOW',
          archivedAt: completedAt,
        }),
        task(22, 'Archived old low tie', {
          createdAt: '2026-10-21T10:00:00Z',
          dueDate: '2026-10-23',
          priority: 'LOW',
          archivedAt: completedAt,
        }),
        task(23, 'Archived new high', {
          createdAt: '2026-10-23T10:00:00Z',
          dueDate: null,
          priority: 'HIGH',
          archivedAt: completedAt,
        }),
        task(24, 'Archived oldest missing', {
          createdAt: '2026-10-20T10:00:00Z',
          dueDate: '2026-10-22',
          priority: null,
          archivedAt: completedAt,
        }),
      ];
      listSpy.mockResolvedValue(response(tasks) as never);
      const { Wrapper } = createWrapper();

      render(<TaskWorkspace />, { wrapper: Wrapper });
      await screen.findByRole('button', { name: /^Open Active old high\b/ });
      fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
      fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));
      const sort = screen.getByRole('combobox', { name: 'Sort' });
      if (mode !== 'newest') {
        fireEvent.change(sort, { target: { value: mode } });
      }
      expect(sort).toHaveValue(mode);

      const taskIdsIn = (sectionName: string) => {
        const section = screen.getByRole('heading', { name: sectionName }).closest('section');
        return within(section!)
          .queryAllByRole('button', { name: /^Open / })
          .map((button) => Number(button.textContent?.match(/TASK-(\d+)/)?.[1]));
      };
      expect(taskIdsIn('Active')).toEqual(activeIds);
      expect(taskIdsIn('Completed')).toEqual(completedIds);
      expect(taskIdsIn('Archived')).toEqual(archivedIds);
    }
  );

  it.each([
    ['empty', []],
    ['archived-only', [task(1, 'Archived', { archivedAt: new Date().toISOString() })]],
    [
      'historical-only',
      [
        task(1, 'Historical', {
          completedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
        }),
      ],
    ],
  ] as Array<[string, TaskSummary[]]>)(
    'keeps empty optional sections hidden for %s',
    async (_case, items) => {
      listSpy.mockResolvedValue(response(items) as never);
      const { Wrapper } = createWrapper();

      render(<TaskWorkspace />, { wrapper: Wrapper });

      expect(await screen.findByText('No active tasks.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Active' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Completed history' })).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: 'Archived tasks' })).toBeInTheDocument();
    }
  );

  it('keeps empty Completed and Archived sections hidden when both switches are on', async () => {
    listSpy.mockResolvedValue(response([]) as never);
    const { Wrapper } = createWrapper();
    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(await screen.findByText('No active tasks.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Archived' })).not.toBeInTheDocument();
  });

  // @covers AC-17.5, AC-17.6
  it('keeps cached rows on request failure and applies the next successful refresh', async () => {
    listSpy
      .mockResolvedValueOnce(response([task(1, 'Previously loaded task')]) as never)
      .mockRejectedValueOnce(new Error('network unavailable'));
    const { Wrapper, queryClient } = createWrapper();

    const rendered = render(<TaskWorkspace />, { wrapper: Wrapper });
    expect(await screen.findByText('Previously loaded task')).toBeInTheDocument();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['tasks', 1] });
    });
    rendered.rerender(<TaskWorkspace />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Completed history' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Archived tasks' })).toBeInTheDocument();
    expect(screen.getByText('Previously loaded task')).toBeInTheDocument();
    listSpy.mockResolvedValueOnce(response([task(2, 'Recovered task')]) as never);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['tasks', 1] });
    });
    rendered.rerender(<TaskWorkspace />);

    expect(await screen.findByText('Recovered task')).toBeInTheDocument();
    expect(screen.queryByText('Previously loaded task')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @covers AC-17.5
  it('does not show the previous account task while a new account query is pending', async () => {
    let resolveUserTwo!: (result: AxiosResponse<TaskListResponse>) => void;
    listSpy
      .mockResolvedValueOnce(response([task(1, 'Account one private task')]) as never)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUserTwo = resolve;
          }) as never
      );
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(await screen.findByText('Account one private task')).toBeInTheDocument();
    authenticateAs(2);
    view.rerender(<TaskWorkspace />);

    expect(screen.queryByText('Account one private task')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);

    await act(async () => {
      resolveUserTwo(response([task(2, 'Account two private task')]));
    });

    expect(await screen.findByText('Account two private task')).toBeInTheDocument();
    expect(screen.queryByText('Account one private task')).not.toBeInTheDocument();
  });

  it.each([
    ['pending', { data: undefined, isPending: true, isFetching: true, isError: false }],
    ['error', { data: undefined, isPending: false, isFetching: false, isError: true }],
    ['missing user', { data: undefined, isPending: false, isFetching: false, isError: false }],
  ])('does not request or render task rows while current user is %s', (_state, authState) => {
    mockUseCurrentUser.mockReturnValue(authState);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(listSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/TASK-/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'All Tasks' })).toBeInTheDocument();
  });

  it('regroups cached tasks at midnight and after tab resume without another API request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 18, 23, 59, 50));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const active = task(1, 'Still active');
    const completed = task(2, 'Completed before midnight', {
      completedAt: new Date(2026, 9, 18, 23, 30).toISOString(),
    });
    const historical = task(3, 'Already historical', {
      completedAt: new Date(2026, 9, 17, 22).toISOString(),
    });
    listSpy.mockResolvedValue(response([active, completed, historical]) as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText('Completed before midnight')).toBeInTheDocument();
    expect(screen.queryByText('Already historical')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    expect(screen.getByText('Already historical')).toBeInTheDocument();
    expect(listSpy).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    expect(screen.getByText('Still active')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    expect(listSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(2026, 9, 20, 9));
    act(() => window.dispatchEvent(new Event('focus')));
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('2');
    expect(screen.getByText('Completed before midnight')).toBeInTheDocument();
    expect(screen.getByText('Already historical')).toBeInTheDocument();
    vi.setSystemTime(new Date(2026, 9, 21, 9));
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['today', () => new Date().toISOString(), true],
    ['historical', () => new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(), false],
  ])(
    'restoring an archived %s completion preserves its Completed history classification',
    async (_age, makeCompletedAt, visibleWithoutHistory) => {
      const now = new Date();
      const archived = task(1, `Archived ${_age} task`, {
        completedAt: makeCompletedAt(),
        archivedAt: now.toISOString(),
      });
      const restored = {
        ...detail(1, archived.title, archived.completedAt),
        archivedAt: null,
        updatedAt: now.toISOString(),
      };
      listSpy
        .mockResolvedValueOnce(response([archived]) as never)
        .mockResolvedValue(
          response([task(1, archived.title, { completedAt: archived.completedAt })]) as never
        );
      const restoreSpy = vi
        .spyOn(taskApi, 'restoreArchive')
        .mockResolvedValue({ data: restored } as never);
      const { Wrapper } = createWrapper();

      render(<TaskWorkspace />, { wrapper: Wrapper });
      await screen.findByRole('switch', { name: 'Archived tasks' });
      fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));
      fireEvent.keyDown(await screen.findByRole('button', { name: 'More actions for TASK-1' }), {
        key: 'Enter',
      });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Restore' }));

      await waitFor(() => expect(restoreSpy).toHaveBeenCalledWith(1));
      await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('heading', { name: 'Archived' })).not.toBeInTheDocument();
      if (visibleWithoutHistory) {
        expect(screen.getByText(archived.title)).toBeInTheDocument();
      } else {
        expect(screen.queryByText(archived.title)).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
        expect(screen.getByText(archived.title)).toBeInTheDocument();
      }
      expect(screen.getAllByText(archived.title)).toHaveLength(1);
    }
  );

  it('keeps a newly completed row in Active through visibility, collapse, and panel changes', async () => {
    listSpy.mockResolvedValue(response([task(1, 'Retained across controls')]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, 'Retained across controls', todayString() + 'T10:00:00Z'),
    } as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('switch', { name: 'Completed history' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Archived tasks' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Active section' }));
    expect(screen.getByRole('button', { name: 'Expand Active section' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expand Active section' }));
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();

    const onClosePanel = vi.fn();
    view.rerender(
      <TaskWorkspace selection={{ kind: 'valid', id: 1 }} onClosePanel={onClosePanel} />
    );
    expect(await screen.findByRole('button', { name: 'Close task details' })).toBeInTheDocument();
    view.rerender(<TaskWorkspace onClosePanel={onClosePanel} />);
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
    expect(screen.getAllByText('Retained across controls')).toHaveLength(1);
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the same focused row mounted when a split Task opens and closes', async () => {
    listSpy.mockResolvedValue(response([task(7, 'Task opened from its row')]) as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
      return (
        <TaskWorkspace
          selection={
            selectedTaskId === null ? { kind: 'none' } : { kind: 'valid', id: selectedTaskId }
          }
          onSelectTask={setSelectedTaskId}
          onClosePanel={() => setSelectedTaskId(null)}
        />
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    const opener = await screen.findByRole('button', { name: /^Open Task opened from its row\b/ });
    const listPane = screen.getByTestId('task-list-pane');
    expect(listPane).toHaveClass('flex-1', 'overflow-y-auto');
    expect(listPane.firstElementChild).toHaveClass(
      'mx-auto',
      'w-full',
      'max-w-5xl',
      'px-6',
      'py-9'
    );
    opener.focus();
    fireEvent.click(opener);

    expect(await screen.findByRole('button', { name: 'Close task details' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Open Task opened from its row\b/ })).toBe(opener);
    expect(opener).toHaveFocus();

    screen.getByRole('button', { name: 'Close task details' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Close task details' }));

    expect(screen.getByRole('button', { name: /^Open Task opened from its row\b/ })).toBe(opener);
    expect(opener).toHaveFocus();
  });

  it('leaves the /tasks target unresolved while an opened Task panel is unmeasured', async () => {
    listSpy.mockResolvedValue(response([task(17, 'Task panel focus registration')]) as never);
    const { Wrapper } = createWrapper();
    const registry = createPageFocusRegistry();

    function Harness() {
      const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
      return (
        <PageFocusContext.Provider value={registry.value}>
          <TaskWorkspace
            selection={
              selectedTaskId === null ? { kind: 'none' } : { kind: 'valid', id: selectedTaskId }
            }
            onSelectTask={setSelectedTaskId}
            onClosePanel={() => setSelectedTaskId(null)}
          />
        </PageFocusContext.Provider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    const heading = await screen.findByRole('heading', { name: 'All Tasks' });
    const opener = await screen.findByRole('button', {
      name: /^Open Task panel focus registration\b/,
    });
    expect(registry.value.resolveCurrentTarget?.('/today')).toBe(heading);

    fireEvent.click(opener);
    const close = await screen.findByRole('button', { name: 'Close task details' });
    expect(registry.value.resolveCurrentTarget?.('/today')).toBeNull();
    fireEvent.click(close);

    await waitFor(() => expect(registry.value.resolveCurrentTarget?.('/today')).toBe(heading));
  });

  it('keeps the page-owned /tasks resolver after a side panel unmounts', async () => {
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: detail(17, 'Panel registration') } as never);
    const { Wrapper } = createWrapper();
    const registry = createPageFocusRegistry();
    const heading = document.createElement('h1');
    heading.textContent = 'All Tasks';
    const unregisterWorkspace = registry.value.registerTarget?.('/tasks', () => heading);

    const view = render(
      <PageFocusContext.Provider value={registry.value}>
        <TaskDetailSurface taskId={17} surface="panel" />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );
    expect(registry.value.resolveCurrentTarget?.('/today')).toBe(heading);

    view.unmount();
    expect(registry.value.resolveCurrentTarget?.('/today')).toBe(heading);
    unregisterWorkspace?.();
  });

  it.each([390, 1280])(
    'settles an unavailable selected Task and focuses the close control at %i pixels',
    async (width) => {
      listSpy.mockResolvedValue(response([]) as never);
      vi.spyOn(taskApi, 'get').mockRejectedValue({
        isAxiosError: true,
        response: { status: 404 },
      } as never);
      TestResizeObserver.instances = [];
      vi.stubGlobal('ResizeObserver', TestResizeObserver);
      const { Wrapper } = createWrapper();
      const registry = createPageFocusRegistry({
        id: 1,
        from: '/today',
        to: '/tasks',
        resolveOverride: null,
      });

      render(
        <PageFocusContext.Provider value={registry.value}>
          <TaskWorkspace selection={{ kind: 'valid', id: 404 }} onClosePanel={() => {}} />
        </PageFocusContext.Provider>,
        { wrapper: Wrapper }
      );
      const resizeObserver = TestResizeObserver.instances[0];
      if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
      act(() => resizeObserver.resize(width));

      await screen.findByText('This task is unavailable.');
      const close = await screen.findByRole('button', { name: 'Close task details' });
      await waitFor(() => expect(close).toHaveFocus());
    }
  );

  it('waits for the list before focusing the row after a selected Task detail fails', async () => {
    const listResponse = deferred<AxiosResponse<TaskListResponse>>();
    listSpy.mockReturnValue(listResponse.promise as never);
    vi.spyOn(taskApi, 'get').mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 500 },
    } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();
    const registry = createPageFocusRegistry({
      id: 1,
      from: '/today',
      to: '/tasks',
      resolveOverride: null,
    });

    render(
      <PageFocusContext.Provider value={registry.value}>
        <TaskWorkspace selection={{ kind: 'valid', id: 404 }} onClosePanel={() => {}} />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    await screen.findByRole('alert');
    const close = screen.getByRole('button', { name: 'Close task details' });
    expect(close).not.toHaveFocus();

    await act(async () => {
      listResponse.resolve(response([task(404, 'Failed detail row')]));
    });

    await waitFor(() => {
      const rowOpener = document.querySelector<HTMLElement>(
        '[data-task-row="404"] [data-task-open]'
      );
      expect(rowOpener).not.toBeNull();
      expect(rowOpener).toHaveFocus();
    });
  });

  // @covers BUG-163.4
  it('waits for the selected row instead of resolving the All Tasks heading while the list loads', async () => {
    const listResponse = deferred<AxiosResponse<TaskListResponse>>();
    const detailResponse = deferred<AxiosResponse<TaskDetail>>();
    listSpy.mockReturnValue(listResponse.promise as never);
    vi.spyOn(taskApi, 'get').mockReturnValue(detailResponse.promise as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();
    const registry = createPageFocusRegistry();

    render(
      <PageFocusContext.Provider value={registry.value}>
        <TaskWorkspace selection={{ kind: 'valid', id: 510 }} onClosePanel={() => {}} />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const heading = await screen.findByRole('heading', { name: 'All Tasks' });
    await waitFor(() => expect(taskApi.get).toHaveBeenCalledWith(510));
    expect(registry.resolveCurrentTarget?.('/today')).not.toBe(heading);
    expect(registry.resolveCurrentTarget?.('/today')).toBeNull();

    await act(async () => {
      listResponse.resolve(response([task(510, 'Late selected Task row')]));
    });
    const rowOpener = await screen.findByRole('button', {
      name: /^Open Late selected Task row\b/,
    });
    await waitFor(() => expect(registry.resolveCurrentTarget?.('/today')).toBe(rowOpener));

    await act(async () => {
      detailResponse.resolve({ data: detail(510, 'Late selected Task row') } as never);
    });
  });

  it('keeps body focus when a background detail refetch finds the selected Task unavailable', async () => {
    listSpy.mockResolvedValue(response([task(404, 'Background unavailable Task')]) as never);
    vi.spyOn(taskApi, 'get')
      .mockReset()
      .mockResolvedValueOnce({ data: detail(404, 'Background unavailable Task') } as never)
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 404 },
      } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper, queryClient } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 404 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    await screen.findByRole('button', { name: /^Open Background unavailable Task\b/ });
    await screen.findByRole('button', { name: /^Task title: Background unavailable Task$/ });
    document.body.focus();
    expect(document.body).toHaveFocus();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['tasks', 1, 'detail', 404],
        exact: true,
      });
    });

    await screen.findByText('This task is unavailable.');
    expect(document.body).toHaveFocus();
  });

  it('does not recover focus after panel data changes when the last panel control is still connected', async () => {
    const selectedTask = task(408, 'Connected panel control Task');
    listSpy.mockResolvedValue(response([selectedTask]) as never);
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: detail(408, selectedTask.title) } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper, queryClient } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 408 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const title = await screen.findByRole('button', {
      name: `Task title: ${selectedTask.title}`,
    });
    title.focus();
    const activeElementDescriptor = Object.getOwnPropertyDescriptor(document, 'activeElement');
    try {
      Object.defineProperty(document, 'activeElement', {
        configurable: true,
        get: () => document.body,
      });
      fireEvent.blur(title, { relatedTarget: null });
      expect(document.activeElement).toBe(document.body);

      act(() => {
        queryClient.setQueryData(['tasks', 1, 'detail', 408], {
          ...detail(408, selectedTask.title),
          updatedAt: '2026-12-26T10:00:00Z',
        });
      });

      expect(screen.getByRole('button', { name: `Task title: ${selectedTask.title}` })).toBe(title);
      expect(title.isConnected).toBe(true);
      expect(document.body).toHaveFocus();
    } finally {
      if (activeElementDescriptor) {
        Object.defineProperty(document, 'activeElement', activeElementDescriptor);
      } else {
        Reflect.deleteProperty(document, 'activeElement');
      }
    }
  });

  it('moves focus from a removed panel title to the visible row after a background detail refetch fails', async () => {
    listSpy.mockResolvedValue(response([task(406, 'Focused panel Task')]) as never);
    vi.spyOn(taskApi, 'get')
      .mockReset()
      .mockResolvedValueOnce({ data: detail(406, 'Focused panel Task') } as never)
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 404 },
      } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper, queryClient } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 406 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const title = await screen.findByRole('button', { name: 'Task title: Focused panel Task' });
    title.focus();
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['tasks', 1, 'detail', 406],
        exact: true,
      });
    });

    await screen.findByText('This task is unavailable.');
    const row = screen.getByRole('button', { name: /^Open Focused panel Task\b/ });
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('focuses the Task title after a focused detail Retry succeeds even when its row is visible', async () => {
    listSpy.mockResolvedValue(response([task(405, 'Retry focus Task')]) as never);
    vi.spyOn(taskApi, 'get')
      .mockReset()
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } } as never)
      .mockResolvedValueOnce({ data: detail(405, 'Retry focus Task') } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 405 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const retry = await screen.findByRole('button', { name: 'Retry task details' });
    retry.focus();
    fireEvent.click(retry);

    const title = await screen.findByRole('button', { name: 'Task title: Retry focus Task' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(taskApi.get).toHaveBeenCalledTimes(2);
  });

  it('does not recover panel focus after Retry disappears if focus moved outside before the Task loads', async () => {
    listSpy.mockResolvedValue(response([task(409, 'Retry moved-on Task')]) as never);
    const retryResponse = deferred<{ data: TaskDetail }>();
    vi.spyOn(taskApi, 'get')
      .mockReset()
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } } as never)
      .mockReturnValueOnce(retryResponse.promise as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 409 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const retry = await screen.findByRole('button', { name: 'Retry task details' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => {
      expect(taskApi.get).toHaveBeenCalledTimes(2);
      expect(retry).not.toBeInTheDocument();
    });

    const sort = screen.getByRole('combobox', { name: 'Sort' });
    sort.focus();
    document.body.tabIndex = -1;
    try {
      document.body.focus();
      expect(document.body).toHaveFocus();

      await act(async () => {
        retryResponse.resolve({ data: detail(409, 'Retry moved-on Task') });
        await retryResponse.promise;
      });

      const title = await screen.findByRole('button', { name: 'Task title: Retry moved-on Task' });
      expect(title).toBeInTheDocument();
      expect(document.body).toHaveFocus();
    } finally {
      document.body.removeAttribute('tabindex');
    }
  });

  it('moves focus from a focused detail Retry to the Task title when no row is visible', async () => {
    listSpy.mockResolvedValue(response([]) as never);
    vi.spyOn(taskApi, 'get')
      .mockReset()
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } } as never)
      .mockResolvedValueOnce({ data: detail(407, 'Retry fallback Task') } as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 407 }} onClosePanel={() => {}} />, {
      wrapper: Wrapper,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(1280));

    const retry = await screen.findByRole('button', { name: 'Retry task details' });
    retry.focus();
    fireEvent.click(retry);

    const title = await screen.findByRole('button', { name: 'Task title: Retry fallback Task' });
    await waitFor(() => expect(title).toHaveFocus());
    expect(taskApi.get).toHaveBeenCalledTimes(2);
  });

  it('focuses the list heading when closing a Task with its section collapsed', async () => {
    listSpy.mockResolvedValue(response([task(8, 'Task in a collapsed section')]) as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
      return (
        <TaskWorkspace
          selection={
            selectedTaskId === null ? { kind: 'none' } : { kind: 'valid', id: selectedTaskId }
          }
          onSelectTask={setSelectedTaskId}
          onClosePanel={() => setSelectedTaskId(null)}
        />
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    const opener = await screen.findByRole('button', {
      name: /^Open Task in a collapsed section\b/,
    });
    fireEvent.click(opener);
    const collapse = await screen.findByRole('button', { name: 'Collapse Active section' });
    collapse.focus();
    fireEvent.click(collapse);
    expect(opener).not.toBeVisible();

    const close = screen.getByRole('button', { name: 'Close task details' });
    close.focus();
    fireEvent.click(close);

    expect(screen.getByRole('heading', { name: 'All Tasks' })).toHaveFocus();
  });

  it('focuses the loaded Task title in an overlay and restores the row on close', async () => {
    listSpy.mockResolvedValue(response([task(9, 'Task with late overlay details')]) as never);
    const detailRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.spyOn(taskApi, 'get').mockReturnValue(detailRequest.promise as never);
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();
    const registry = createPageFocusRegistry();

    function Harness() {
      const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
      return (
        <TaskWorkspace
          selection={
            selectedTaskId === null ? { kind: 'none' } : { kind: 'valid', id: selectedTaskId }
          }
          onSelectTask={setSelectedTaskId}
          onClosePanel={() => setSelectedTaskId(null)}
        />
      );
    }

    render(
      <PageFocusContext.Provider value={registry.value}>
        <Harness />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );
    const opener = await screen.findByRole('button', {
      name: /^Open Task with late overlay details\b/,
    });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(390));
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(dialog).toHaveFocus();
    expect(registry.resolveCurrentTarget?.('/today')).toBeNull();
    await waitFor(() => expect(taskApi.get).toHaveBeenCalledWith(9));
    expect(screen.queryByText(/Verifying session/i)).not.toBeInTheDocument();
    await act(async () => {
      detailRequest.resolve({ data: detail(9, 'Task with late overlay details') } as never);
      await detailRequest.promise;
    });

    const title = await screen.findByRole('button', {
      name: 'Task title: Task with late overlay details',
    });
    expect(registry.resolveCurrentTarget?.('/today')).toBe(title);
    await waitFor(() => expect(title).toHaveFocus());
    const close = screen.getByRole('button', { name: 'Close task details' });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each([
    { width: 390, target: 'title' },
    { width: 1280, target: 'row' },
  ] as const)(
    'returns from a full Task page to the $target in the selected panel at $width px',
    async ({ width, target }) => {
      listSpy.mockResolvedValue(response([task(7, 'Returned from full page')]) as never);
      vi.spyOn(taskApi, 'get').mockResolvedValue({
        data: detail(7, 'Returned from full page'),
      } as never);
      TestResizeObserver.instances = [];
      vi.stubGlobal('ResizeObserver', TestResizeObserver);
      const consumeArrival = vi.fn();
      const focusContext = {
        pathname: '/tasks',
        pendingArrival: {
          id: 146,
          from: '/tasks/7',
          to: '/tasks',
          resolveOverride: null,
        },
        getNavigationRevision: () => 0,
        override: () => () => {},
        consumeArrival,
      } satisfies PageFocusContextValue;
      const { Wrapper } = createWrapper();

      render(
        <PageFocusContext.Provider value={focusContext}>
          <TaskWorkspace selection={{ kind: 'valid', id: 7 }} onClosePanel={vi.fn()} />
        </PageFocusContext.Provider>,
        { wrapper: Wrapper }
      );

      const resizeObserver = TestResizeObserver.instances.find(
        (observer) => observer.target?.getAttribute('data-testid') === 'task-split-view'
      );
      if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
      act(() => resizeObserver.resize(width));

      const focusTarget =
        target === 'title'
          ? await screen.findByRole('button', { name: 'Task title: Returned from full page' })
          : await screen.findByRole('button', { name: 'Open Returned from full page TASK-7' });
      await waitFor(() => expect(focusTarget).toHaveFocus());
      expect(consumeArrival).toHaveBeenCalledWith(146);
    }
  );

  it('returns to All Tasks when the Task row is in a collapsed section', async () => {
    listSpy.mockResolvedValue(response([task(7, 'Collapsed return task')]) as never);
    const consumeArrival = vi.fn();
    const focusContext = {
      pathname: '/tasks',
      pendingArrival: {
        id: 147,
        from: '/tasks/7',
        to: '/tasks',
        resolveOverride: null,
      },
      getNavigationRevision: () => 0,
      override: () => () => {},
      consumeArrival,
    } satisfies PageFocusContextValue;
    const { Wrapper } = createWrapper();

    render(
      <PageFocusContext.Provider value={focusContext}>
        <TaskWorkspace
          viewState={{
            showCompletedHistory: false,
            showArchivedTasks: false,
            expanded: { Active: false, Completed: true, Archived: true },
            sortMode: 'newest',
          }}
        />
      </PageFocusContext.Provider>,
      { wrapper: Wrapper }
    );

    const heading = await screen.findByRole('heading', { name: 'All Tasks' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(consumeArrival).toHaveBeenCalledWith(147);
  });

  it('keeps the task list visible beside the selected private detail and wires panel actions', async () => {
    listSpy.mockResolvedValue(response([task(7, 'Selected task')]) as never);
    const detailSpy = vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: {
        ...task(7, 'Selected task'),
        description: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Private details' }] }],
        },
        deletedAt: null,
        checklist: [],
      } satisfies TaskDetail,
    } as never);
    const onClose = vi.fn();
    const onOpenFullPage = vi.fn();
    const { Wrapper } = createWrapper();

    render(
      <TaskWorkspace
        selection={{ kind: 'valid', id: 7 }}
        onClosePanel={onClose}
        onOpenFullPage={onOpenFullPage}
      />,
      { wrapper: Wrapper }
    );

    expect(
      await screen.findByRole('button', { name: 'Task title: Selected task' })
    ).toBeInTheDocument();
    expect(await screen.findByText('Private details')).toBeInTheDocument();
    expect(detailSpy).toHaveBeenCalledWith(7);
    fireEvent.click(screen.getByRole('button', { name: 'Open full page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close task details' }));
    expect(onOpenFullPage).toHaveBeenCalledWith(7);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('completedRowStaysCheckedInActiveAndReopens', async () => {
    listSpy.mockResolvedValue(response([task(1, 'Reversible task')]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, 'Reversible task', todayString() + 'T10:00:00Z'),
    } as never);
    vi.spyOn(taskApi, 'reopen').mockResolvedValue({ data: detail(1, 'Reversible task') } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));

    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Reopen TASK-1' }));
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-1' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
  });

  it('allows reopening an active completion while its save is pending and keeps focus', async () => {
    const active = task(1, 'Pending completion');
    const pending = deferred<Awaited<ReturnType<typeof taskApi.complete>>>();
    listSpy.mockResolvedValue(response([active]) as never);
    const completeSpy = vi.spyOn(taskApi, 'complete').mockReturnValue(pending.promise);
    const reopenSpy = vi.spyOn(taskApi, 'reopen').mockResolvedValue({
      data: detail(1, active.title),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete TASK-1' });
    checkbox.focus();
    fireEvent.click(checkbox);

    await waitFor(() => expect(completeSpy).toHaveBeenCalledTimes(1));
    expect(checkbox).not.toHaveAttribute('aria-disabled', 'true');
    expect(checkbox).toHaveProperty('disabled', false);
    expect(checkbox).toHaveFocus();
    fireEvent.click(checkbox);
    expect(checkbox).toHaveFocus();
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    expect(reopenSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-1' })).toBe(checkbox);

    await act(async () =>
      pending.resolve({
        data: detail(1, active.title, todayString() + 'T10:00:00Z'),
      } as never)
    );
    await waitFor(() => expect(reopenSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    const reopened = screen.getByRole('checkbox', { name: 'Complete TASK-1' });
    expect(reopened).toBe(checkbox);
    expect(reopened).toHaveAttribute('aria-checked', 'false');
    expect(reopened).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('accepts a second activation in the tick the completion save starts', async () => {
    const active = task(1, 'Same-tick completion');
    const pending = deferred<Awaited<ReturnType<typeof taskApi.complete>>>();
    const reopening = deferred<Awaited<ReturnType<typeof taskApi.reopen>>>();
    listSpy.mockResolvedValue(response([active]) as never);
    const getSpy = vi
      .spyOn(taskApi, 'get')
      .mockResolvedValue({ data: detail(1, active.title) } as never);
    const completeSpy = vi.spyOn(taskApi, 'complete').mockReturnValue(pending.promise);
    const reopenSpy = vi.spyOn(taskApi, 'reopen').mockReturnValue(reopening.promise as never);
    const { Wrapper } = createWrapper();

    function ActivateAgainWhenSaveRenders() {
      const attempted = useRef(false);
      const completion = useTaskCompletion(1, active);
      useLayoutEffect(() => {
        if (!completion.saving || attempted.current) return;
        attempted.current = true;
        queueMicrotask(() =>
          fireEvent.click(screen.getByRole('checkbox', { name: 'Reopen TASK-1' }))
        );
      }, [completion.saving]);
      return null;
    }

    render(
      <>
        <TaskWorkspace />
        <ActivateAgainWhenSaveRenders />
      </>,
      { wrapper: Wrapper }
    );
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete TASK-1' });
    checkbox.focus();
    fireEvent.click(checkbox);

    await waitFor(() => expect(completeSpy).toHaveBeenCalledTimes(1));
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(reopenSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(checkbox).toHaveAttribute('aria-checked', 'false'));
    expect(checkbox).toHaveFocus();

    await act(async () =>
      pending.resolve({ data: detail(1, active.title, todayString() + 'T10:00:00Z') } as never)
    );
    await waitFor(() => expect(reopenSpy).toHaveBeenCalledTimes(1));
    expect(checkbox).toHaveFocus();
    await act(async () => reopening.resolve({ data: detail(1, active.title) } as never));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(checkbox).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('returns focus to the active row checkbox after confirming completion with unfinished items', async () => {
    const active = task(1, 'Needs confirmation');
    listSpy.mockResolvedValue(response([active]) as never);
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: {
        ...detail(1, active.title),
        checklist: [
          { id: 11, title: 'Unfinished item', dueDate: null, completedAt: null, position: 0 },
        ],
      },
    } as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, todayString() + 'T10:00:00Z'),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const checkbox = await screen.findByRole('checkbox', { name: 'Complete TASK-1' });
    checkbox.focus();
    fireEvent.click(checkbox);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete Anyway' }));

    const reopened = await screen.findByRole('checkbox', { name: 'Reopen TASK-1' });
    expect(reopened).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('moves focus to the next available completed-row neighbour when a task leaves Completed', async () => {
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy.mockResolvedValue(
      response([
        task(1, 'Completed one', { completedAt }),
        task(2, 'Completed two', { completedAt }),
        task(3, 'Completed three', { completedAt }),
      ]) as never
    );
    vi.spyOn(taskApi, 'reopen').mockResolvedValue({ data: detail(2, 'Completed two') } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const checkbox = await screen.findByRole('checkbox', { name: 'Reopen TASK-2' });
    const row = checkbox.closest('[data-task-row]');
    const completedRows = Array.from(
      document.querySelectorAll<HTMLElement>('[data-task-section="Completed"] [data-task-row]')
    );
    const rowIndex = completedRows.indexOf(row as HTMLElement);
    const neighbour = completedRows[rowIndex + 1] ?? completedRows[rowIndex - 1];
    const neighbourOpener = neighbour?.querySelector<HTMLElement>('[data-task-open]');
    expect(neighbourOpener).not.toBeNull();
    checkbox.focus();
    fireEvent.click(checkbox);

    await waitFor(() => expect(taskApi.reopen).toHaveBeenCalledWith(2));
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-2' })).toBeInTheDocument();
    expect(neighbourOpener).toHaveFocus();
  });

  it('keeps focus on a visible completed-row neighbour when a failed reopen moves the task back', async () => {
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy.mockResolvedValue(
      response([
        task(1, 'Completed one', { completedAt }),
        task(2, 'Completed two', { completedAt }),
      ]) as never
    );
    vi.spyOn(taskApi, 'reopen').mockRejectedValue(new Error('offline'));
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: detail(1, 'Completed one', completedAt),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const checkbox = await screen.findByRole('checkbox', { name: 'Reopen TASK-1' });
    const row = checkbox.closest('[data-task-row]');
    const completedRows = Array.from(
      document.querySelectorAll<HTMLElement>('[data-task-section="Completed"] [data-task-row]')
    );
    const rowIndex = completedRows.indexOf(row as HTMLElement);
    const neighbour = completedRows[rowIndex + 1] ?? completedRows[rowIndex - 1];
    const neighbourOpener = neighbour?.querySelector<HTMLElement>('[data-task-open]');
    expect(neighbourOpener).not.toBeNull();
    checkbox.focus();
    fireEvent.click(checkbox);

    await screen.findByRole('alert');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
    expect(neighbourOpener).toBeVisible();
    expect(neighbourOpener).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('focuses the first visible row when reopening removes the last Completed row', async () => {
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy.mockResolvedValue(response([task(1, 'Only completed row', { completedAt })]) as never);
    vi.spyOn(taskApi, 'reopen').mockResolvedValue({
      data: detail(1, 'Only completed row'),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const checkbox = await screen.findByRole('checkbox', { name: 'Reopen TASK-1' });
    makeTaskRowsFullyVisible();
    checkbox.focus();
    fireEvent.click(checkbox);

    await waitFor(() => expect(taskApi.reopen).toHaveBeenCalledWith(1));
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector('[data-task-row="1"] [data-task-open]')).toHaveFocus();
    });
  });

  it('does not restore the row when browser navigation closes the panel after focus moved to Sort', async () => {
    listSpy.mockResolvedValue(response([task(1, 'Panel close focus target')]) as never);
    const { Wrapper } = createWrapper();
    let changeSelection: ((next: TaskSelection) => void) | null = null;

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
      changeSelection = setSelection;
      return (
        <TaskWorkspace
          selection={selection}
          onSelectTask={() => {}}
          onClosePanel={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Checklist' });
    const sort = screen.getByRole('combobox', { name: 'Sort' });
    sort.focus();

    act(() => changeSelection?.({ kind: 'none' }));

    expect(sort).toHaveFocus();
  });

  it('does not restore the Create opener when browser navigation follows focus moving to Sort', async () => {
    listSpy.mockResolvedValue(response([task(1, 'Create close focus target')]) as never);
    const { Wrapper } = createWrapper();
    let changeSelection: ((next: TaskSelection) => void) | null = null;

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'create' });
      changeSelection = setSelection;
      const close = () => setSelection({ kind: 'none' });
      return <TaskWorkspace selection={selection} onClosePanel={close} onCancelCreate={close} />;
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('textbox', { name: 'Title' });
    const sort = screen.getByRole('combobox', { name: 'Sort' });
    sort.focus();

    act(() => changeSelection?.({ kind: 'none' }));

    expect(sort).toHaveFocus();
  });

  it.each([
    { width: 390, scrolls: true },
    { width: 1280, scrolls: false },
  ])(
    'scrolls the restored Task row only in the overlay layout at $width pixels',
    async ({ width, scrolls }) => {
      listSpy.mockResolvedValue(response([task(10, 'Restored row scroll target')]) as never);
      vi.spyOn(taskApi, 'get').mockResolvedValue({
        data: detail(10, 'Restored row scroll target'),
      } as never);
      TestResizeObserver.instances = [];
      vi.stubGlobal('ResizeObserver', TestResizeObserver);
      const { Wrapper } = createWrapper();
      const scrollIntoView = vi.fn();

      function Harness() {
        const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
        return (
          <TaskWorkspace
            selection={
              selectedTaskId === null ? { kind: 'none' } : { kind: 'valid', id: selectedTaskId }
            }
            onSelectTask={setSelectedTaskId}
            onClosePanel={() => setSelectedTaskId(null)}
          />
        );
      }

      render(<Harness />, { wrapper: Wrapper });
      const opener = await screen.findByRole('button', {
        name: /^Open Restored row scroll target\b/,
      });
      Object.defineProperty(opener, 'scrollIntoView', {
        configurable: true,
        value: scrollIntoView,
      });
      const resizeObserver = TestResizeObserver.instances.find(
        (observer) => observer.target?.getAttribute('data-testid') === 'task-split-view'
      );
      if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
      act(() => resizeObserver.resize(width));
      expect(screen.getByTestId('task-split-view')).toHaveAttribute(
        'data-layout',
        scrolls ? 'overlay' : 'split'
      );

      fireEvent.click(opener);
      await screen.findByRole('button', { name: 'Task title: Restored row scroll target' });
      scrollIntoView.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Close task details' }));

      await waitFor(() => expect(opener).toHaveFocus());
      if (scrolls) {
        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
      } else {
        expect(scrollIntoView).not.toHaveBeenCalled();
      }
    }
  );

  it('serializes a rapid reopen and complete while keeping focus on the Active checkbox', async () => {
    const active = task(1, 'Rapidly toggled task');
    const completedAt = todayString() + 'T10:00:00Z';
    const reopenPending = deferred<Awaited<ReturnType<typeof taskApi.reopen>>>();
    const completePending = deferred<Awaited<ReturnType<typeof taskApi.complete>>>();
    listSpy.mockResolvedValue(response([active]) as never);
    vi.spyOn(taskApi, 'complete')
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never)
      .mockReturnValueOnce(completePending.promise);
    vi.spyOn(taskApi, 'reopen').mockReturnValue(reopenPending.promise);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    const reopenCheckbox = screen.getByRole('checkbox', { name: 'Reopen TASK-1' });
    reopenCheckbox.focus();
    fireEvent.click(reopenCheckbox);
    const completeCheckbox = screen.getByRole('checkbox', { name: 'Complete TASK-1' });
    expect(completeCheckbox).toBe(reopenCheckbox);
    expect(completeCheckbox).not.toHaveAttribute('aria-disabled', 'true');
    expect(completeCheckbox).toHaveFocus();
    fireEvent.click(completeCheckbox);
    expect(completeCheckbox).toHaveFocus();
    expect(taskApi.complete).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(document.body);

    await act(async () => reopenPending.resolve({ data: detail(1, active.title) } as never));

    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(2));
    expect(completeCheckbox).toHaveFocus();
    await act(async () =>
      completePending.resolve({ data: detail(1, active.title, completedAt) } as never)
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(taskApi.complete).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('failedReopenKeepsPreviouslyRetainedCompletedTaskInActive', async () => {
    const active = task(1, 'Retained after failed reopen');
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy.mockResolvedValue(response([active]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, completedAt),
    } as never);
    vi.spyOn(taskApi, 'reopen').mockRejectedValue(new Error('service unavailable'));
    vi.spyOn(taskApi, 'get')
      .mockResolvedValueOnce({ data: detail(1, active.title) } as never)
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reopen TASK-1' }));

    expect(screen.getByRole('checkbox', { name: 'Complete TASK-1' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save TASK-1.');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
    expect(screen.getAllByText(active.title)).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Retry TASK-1 completion save' })
    ).toBeInTheDocument();
  });

  it('retryFailedReopenEventuallyClearsRetentionOnConfirmedSuccess', async () => {
    const active = task(1, 'Reopened then completed again');
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy.mockResolvedValue(response([active]) as never);
    vi.spyOn(taskApi, 'complete')
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never)
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never);
    vi.spyOn(taskApi, 'reopen')
      .mockRejectedValueOnce(new Error('service unavailable'))
      .mockResolvedValueOnce({ data: detail(1, active.title) } as never);
    vi.spyOn(taskApi, 'get')
      .mockResolvedValueOnce({ data: detail(1, active.title) } as never)
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never)
      .mockResolvedValue({ data: detail(1, active.title) } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reopen TASK-1' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Retry TASK-1 completion save' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Complete TASK-1' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.queryByRole('heading', { name: 'Completed' })).not.toBeInTheDocument();
  });

  it('failedReopenOfPreexistingCompletedTaskReturnsToCompleted', async () => {
    const completedAt = todayString() + 'T10:00:00Z';
    const completed = task(1, 'Preexisting completed task', { completedAt });
    listSpy.mockResolvedValue(response([completed]) as never);
    vi.spyOn(taskApi, 'reopen').mockRejectedValue(new Error('service unavailable'));
    vi.spyOn(taskApi, 'get').mockResolvedValue({
      data: detail(1, completed.title, completedAt),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Reopen TASK-1' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save TASK-1.');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('0');
  });

  it('listUnmountAfterFailedReopenReclassifiesFromPersistedTimestamp', async () => {
    const active = task(1, 'Reclassify after leaving list');
    const completedAt = todayString() + 'T10:00:00Z';
    listSpy
      .mockResolvedValueOnce(response([active]) as never)
      .mockResolvedValueOnce(response([task(1, active.title, { completedAt })]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, completedAt),
    } as never);
    vi.spyOn(taskApi, 'reopen').mockRejectedValue(new Error('service unavailable'));
    vi.spyOn(taskApi, 'get')
      .mockResolvedValueOnce({ data: detail(1, active.title) } as never)
      .mockResolvedValueOnce({ data: detail(1, active.title, completedAt) } as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reopen TASK-1' }));
    await screen.findByRole('alert');

    view.unmount();
    render(<TaskWorkspace />, { wrapper: Wrapper });

    expect(await screen.findByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('0');
  });

  it('panelSwitchAndReturnPreserveRetention', async () => {
    const active = task(1, 'Panel retained task');
    listSpy.mockResolvedValue(response([active]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, todayString() + 'T10:00:00Z'),
    } as never);
    vi.spyOn(taskApi, 'get').mockResolvedValue({ data: detail(1, active.title) } as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace onClosePanel={vi.fn()} />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(taskApi.complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());

    view.rerender(<TaskWorkspace selection={{ kind: 'valid', id: 1 }} onClosePanel={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Close task details' })).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox', { name: 'Reopen TASK-1' })).toHaveLength(2);
    view.rerender(<TaskWorkspace onClosePanel={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
  });

  it('unmountRemountClearsRetentionAndUsesPersistedTimestamp', async () => {
    const active = task(1, 'Fresh entry task');
    const completed = task(1, 'Fresh entry task', { completedAt: todayString() + 'T10:00:00Z' });
    listSpy
      .mockResolvedValueOnce(response([active]) as never)
      .mockResolvedValueOnce(response([completed]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, todayString() + 'T10:00:00Z'),
    } as never);
    const firstWrapper = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: firstWrapper.Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');

    view.unmount();
    const secondWrapper = createWrapper();
    render(<TaskWorkspace />, { wrapper: secondWrapper.Wrapper });

    expect(await screen.findByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Reopen TASK-1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('0');
    expect(screen.queryByRole('checkbox', { name: /TASK-1/ })).toBeInTheDocument();
  });

  it('ownerSwitchClearsRetention', async () => {
    const active = task(1, 'Owner scoped task');
    const otherOwnersCompletedTask = task(1, 'Owner scoped task', {
      completedAt: todayString() + 'T10:00:00Z',
    });
    listSpy
      .mockResolvedValueOnce(response([active]) as never)
      .mockResolvedValueOnce(response([otherOwnersCompletedTask]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, active.title, todayString() + 'T10:00:00Z'),
    } as never);
    const { Wrapper } = createWrapper();
    const view = render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());

    authenticateAs(2);
    view.rerender(<TaskWorkspace />);

    expect(await screen.findByRole('heading', { name: 'Completed' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('0');
  });

  it('noDuplicateRowsOrCounts', async () => {
    const retained = task(1, 'Retained row');
    const completed = task(2, 'Persisted completed row', {
      completedAt: todayString() + 'T10:00:00Z',
    });
    listSpy.mockResolvedValue(response([retained, completed]) as never);
    vi.spyOn(taskApi, 'complete').mockResolvedValue({
      data: detail(1, retained.title, todayString() + 'T10:00:00Z'),
    } as never);
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete TASK-1' }));
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument());

    expect(screen.getAllByText('Retained row')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Active' }).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading', { name: 'Completed' }).parentElement).toHaveTextContent('1');
  });

  it('focuses a restored Task row after Undo when its section is visible', async () => {
    listSpy.mockResolvedValue(
      response([task(1, 'Notice restore target'), task(2, 'Notice restore neighbour')]) as never
    );
    const archived = detail(1, 'Notice restore target');
    archived.archivedAt = new Date().toISOString();
    vi.spyOn(taskApi, 'archive').mockResolvedValue({ data: archived } as never);
    vi.spyOn(taskApi, 'restoreArchive').mockResolvedValue({
      data: detail(1, 'Notice restore target'),
    } as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      return (
        <TaskNoticeFocusProvider>
          <>
            <button
              type="button"
              onClick={() => void lifecycle.run(1, task(1, 'Notice restore target'), 'archive')}
            >
              Archive notice Task
            </button>
            <TaskWorkspace />
            <TaskLifecycleNoticeList />
          </>
        </TaskNoticeFocusProvider>
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Archive notice Task' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    undo.focus();
    fireEvent.click(undo);

    const restored = await screen.findByRole('button', { name: /^Open Notice restore target\b/ });
    await waitFor(() => expect(restored).toHaveFocus());
  });

  it('focuses the All Tasks heading after Undo when the restored section is collapsed', async () => {
    listSpy.mockResolvedValue(
      response([
        task(1, 'Collapsed notice restore target'),
        task(2, 'Remaining Active Task'),
      ]) as never
    );
    const archived = detail(1, 'Collapsed notice restore target');
    archived.archivedAt = new Date().toISOString();
    vi.spyOn(taskApi, 'archive').mockResolvedValue({ data: archived } as never);
    vi.spyOn(taskApi, 'restoreArchive').mockResolvedValue({
      data: detail(1, 'Collapsed notice restore target'),
    } as never);
    const { Wrapper } = createWrapper();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      return (
        <TaskNoticeFocusProvider>
          <>
            <button
              type="button"
              onClick={() =>
                void lifecycle.run(1, task(1, 'Collapsed notice restore target'), 'archive')
              }
            >
              Archive notice Task
            </button>
            <TaskWorkspace />
            <TaskLifecycleNoticeList />
          </>
        </TaskNoticeFocusProvider>
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Archive notice Task' }));
    await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Active section' }));
    const undo = screen.getByRole('button', { name: 'Undo TASK-1 archive' });
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'All Tasks' })).toHaveFocus());
  });

  it('focuses the first visible row when the restored Task is hidden by a visibility filter', async () => {
    listSpy.mockResolvedValue(
      response([task(1, 'Hidden restored Task'), task(2, 'Visible Task')]) as never
    );
    const archivedRestore = detail(1, 'Hidden restored Task');
    archivedRestore.archivedAt = new Date().toISOString();
    vi.spyOn(taskApi, 'softDelete').mockResolvedValue({ data: undefined } as never);
    vi.spyOn(taskApi, 'restoreDeleted').mockImplementation(async () => {
      listSpy.mockResolvedValue(response([archivedRestore, task(2, 'Visible Task')]) as never);
      return { data: archivedRestore } as never;
    });
    const { Wrapper } = createWrapper();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      return (
        <TaskNoticeFocusProvider>
          <>
            <button
              type="button"
              onClick={() => void lifecycle.run(1, task(1, 'Hidden restored Task'), 'delete')}
            >
              Trash notice Task
            </button>
            <TaskWorkspace />
            <TaskLifecycleNoticeList />
          </>
        </TaskNoticeFocusProvider>
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    makeTaskRowsFullyVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Trash notice Task' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 delete' });
    undo.focus();
    fireEvent.click(undo);

    await waitFor(() => {
      expect(document.querySelector('[data-task-row="2"] [data-task-open]')).toHaveFocus();
    });
    expect(
      screen.queryByRole('button', { name: /^Open Hidden restored Task\b/ })
    ).not.toBeInTheDocument();
  });

  it('moves focus to the next row after archiving from the row menu', async () => {
    let serverTasks = [task(1, 'Archive target'), task(2, 'Archive neighbour')];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'archive').mockImplementation(async () => {
      const archived = detail(1, 'Archive target');
      archived.archivedAt = new Date().toISOString();
      serverTasks = [archived, task(2, 'Archive neighbour')];
      return { data: archived } as never;
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const more = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));

    const neighbour = screen.getByRole('button', { name: /^Open Archive neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  it('keeps focus on More actions when row Archive fails instead of using the completion departure target', async () => {
    listSpy.mockResolvedValue(
      response([task(1, 'Archive target'), task(2, 'Archive neighbour')]) as never
    );
    vi.spyOn(taskApi, 'archive').mockRejectedValueOnce(new Error('archive failed'));
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    const more = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't archive this task/i);
    expect(more).toHaveFocus();
  });

  it('hands focus to the neighbour without an animation-frame race under StrictMode', async () => {
    const serverTasks = [
      task(1, 'StrictMode delete target'),
      task(2, 'StrictMode delete neighbour'),
    ];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    const deleteRequest = deferred<{ data: undefined }>();
    vi.spyOn(taskApi, 'softDelete').mockReturnValueOnce(deleteRequest.promise as never);
    const frameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    const { Wrapper, queryClient } = createWrapper();

    render(
      <StrictMode>
        <TaskWorkspace />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    const more = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move to Trash' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledOnce());
    expect(dialog).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(['tasks', 1], { items: [task(2, 'StrictMode delete neighbour')] });
    });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await act(async () => deleteRequest.resolve({ data: undefined }));

    expect(frameSpy).not.toHaveBeenCalled();
    const neighbour = screen.getByRole('button', { name: /^Open StrictMode delete neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  it('hands focus to the neighbour under StrictMode when the Trash dialog closes before the row removes', async () => {
    let serverTasks = [
      task(1, 'StrictMode delayed delete target'),
      task(2, 'StrictMode delayed neighbour'),
    ];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    const deleteRequest = deferred<{ data: undefined }>();
    vi.spyOn(taskApi, 'softDelete').mockReturnValueOnce(deleteRequest.promise as never);
    const { Wrapper } = createWrapper();

    render(
      <StrictMode>
        <TaskWorkspace />
      </StrictMode>,
      { wrapper: Wrapper }
    );
    const more = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Move to Trash' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledOnce());

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await act(async () => {
      serverTasks = [task(2, 'StrictMode delayed neighbour')];
      deleteRequest.resolve({ data: undefined });
    });

    const neighbour = screen.getByRole('button', { name: /^Open StrictMode delayed neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  it('moves focus to the next Archived row after restoring from the row menu', async () => {
    let serverTasks = [
      task(1, 'Restore target', { archivedAt: new Date().toISOString() }),
      task(2, 'Restore neighbour', { archivedAt: new Date().toISOString() }),
    ];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'restoreArchive').mockImplementation(async () => {
      const restored = detail(1, 'Restore target');
      serverTasks = [
        restored,
        task(2, 'Restore neighbour', { archivedAt: new Date().toISOString() }),
      ];
      return { data: restored } as never;
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('switch', { name: 'Archived tasks' }));
    const more = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore' }));

    const neighbour = screen.getByRole('button', { name: /^Open Restore neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  it('hands focus to the neighbour once when trashing the open Task', async () => {
    let serverTasks = [task(1, 'Open delete target'), task(2, 'Delete neighbour')];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'softDelete').mockImplementation(async () => {
      serverTasks = [task(2, 'Delete neighbour')];
      return { data: undefined } as never;
    });
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<
        { readonly kind: 'valid'; readonly id: number } | { readonly kind: 'none' }
      >({ kind: 'valid', id: 1 });
      return (
        <TaskWorkspace
          selection={selection}
          onClosePanel={() => setSelection({ kind: 'none' })}
          onDeleted={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Open delete target')).not.toBeInTheDocument());
    const neighbour = screen.getByRole('button', { name: /^Open Delete neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Close task details' })).not.toBeInTheDocument();
  });

  it('closes the open Task when its row action confirms Trash', async () => {
    let serverTasks = [task(1, 'Row delete target'), task(2, 'Row delete neighbour')];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'softDelete').mockImplementation(async () => {
      serverTasks = [task(2, 'Row delete neighbour')];
      return { data: undefined } as never;
    });
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
      return (
        <TaskWorkspace
          selection={selection}
          onClosePanel={() => setSelection({ kind: 'none' })}
          onDeleted={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    const moreActions = await screen.findByRole('button', { name: 'More actions for TASK-1' });
    fireEvent.keyDown(moreActions, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledWith(1));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Close task details' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: /^Open Row delete neighbour\b/ })).toHaveFocus();
  });

  it('hands focus to the neighbour once after trashing the open overlay Task', async () => {
    let serverTasks = [task(1, 'Overlay delete target'), task(2, 'Overlay delete neighbour')];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'softDelete').mockImplementation(async () => {
      serverTasks = [task(2, 'Overlay delete neighbour')];
      return { data: undefined } as never;
    });
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    const { Wrapper } = createWrapper();

    function Harness() {
      const [selection, setSelection] = useState<
        { readonly kind: 'valid'; readonly id: number } | { readonly kind: 'none' }
      >({ kind: 'valid', id: 1 });
      return (
        <TaskWorkspace
          selection={selection}
          onClosePanel={() => setSelection({ kind: 'none' })}
          onDeleted={() => setSelection({ kind: 'none' })}
        />
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    const resizeObserver = TestResizeObserver.instances[0];
    if (!resizeObserver) throw new Error('TaskSplitView did not register its width observer.');
    act(() => resizeObserver.resize(390));
    await screen.findByRole('dialog', { name: 'Task details' });
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Task details' })).not.toBeInTheDocument()
    );
    const neighbour = screen.getByRole('button', { name: /^Open Overlay delete neighbour\b/ });
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  it('keeps the open panel when another Task is trashed from its row', async () => {
    let serverTasks = [task(1, 'Still open'), task(2, 'Other Task to Trash')];
    listSpy.mockImplementation(async () => response(serverTasks) as never);
    vi.spyOn(taskApi, 'softDelete').mockImplementation(async () => {
      serverTasks = [task(1, 'Still open')];
      return { data: undefined } as never;
    });
    const { Wrapper } = createWrapper();

    render(<TaskWorkspace selection={{ kind: 'valid', id: 1 }} onClosePanel={vi.fn()} />, {
      wrapper: Wrapper,
    });
    const more = await screen.findByRole('button', { name: 'More actions for TASK-2' });
    fireEvent.keyDown(more, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Trash' }));

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'Close task details' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Task 1' })).toBeInTheDocument();
  });

  it('keeps a newly opened Task and the user focus after a previous Task delete Retry finishes', async () => {
    listSpy.mockResolvedValue(
      response([task(1, 'Slow delete Task'), task(2, 'Newly opened Task')]) as never
    );
    const retryRequest = deferred<AxiosResponse<void>>();
    vi.spyOn(taskApi, 'softDelete')
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    const { Wrapper } = createWrapper();
    let changeSelection: ((next: TaskSelection) => void) | null = null;

    function Harness() {
      const lifecycle = useTaskLifecycle();
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
      changeSelection = setSelection;
      return (
        <TaskNoticeFocusProvider>
          <button
            type="button"
            onClick={() => void lifecycle.run(1, task(1, 'Slow delete Task'), 'delete')}
          >
            Start failed delete
          </button>
          <TaskWorkspace
            selection={selection}
            onClosePanel={() => setSelection({ kind: 'none' })}
            onDeleted={() => setSelection({ kind: 'none' })}
          />
          <TaskLifecycleNoticeList />
        </TaskNoticeFocusProvider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start failed delete' }));
    await screen.findByRole('button', { name: 'Retry delete for TASK-1' });
    const retries = await screen.findAllByRole('button', { name: /^Retry$/ });
    const headerRetry = retries[1];
    if (!headerRetry) throw new Error('The Task panel Retry button is missing.');
    headerRetry.focus();
    fireEvent.click(headerRetry);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));

    act(() => changeSelection?.({ kind: 'valid', id: 2 }));
    await screen.findByRole('heading', { name: 'Task 2' });
    const sort = screen.getByRole('combobox', { name: 'Sort' });
    sort.focus();

    await act(async () => retryRequest.resolve({ data: undefined } as never));

    expect(sort).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Close task details' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Task 2' })).toBeInTheDocument();
  });

  // @covers BUG-144.32
  it.each([
    ['row', 0],
    ['header', 1],
  ] as const)(
    'closes the selected Task after a successful delete %s Retry',
    async (placement, index) => {
      listSpy.mockResolvedValue(
        response([task(1, 'Retry delete target'), task(2, 'Retry delete neighbour')]) as never
      );
      const deleteSpy = vi
        .spyOn(taskApi, 'softDelete')
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce({ data: undefined } as never);
      const { Wrapper } = createWrapper();
      let closeCalls = 0;

      function Harness() {
        const lifecycle = useTaskLifecycle();
        const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
        return (
          <TaskNoticeFocusProvider>
            <button
              type="button"
              onClick={() => void lifecycle.run(1, task(1, 'Retry delete target'), 'delete')}
            >
              Start failed delete
            </button>
            <TaskWorkspace
              selection={selection}
              onClosePanel={() => {
                closeCalls += 1;
                setSelection({ kind: 'none' });
              }}
            />
            <TaskLifecycleNoticeList />
          </TaskNoticeFocusProvider>
        );
      }

      render(<Harness />, { wrapper: Wrapper });
      await screen.findByRole('heading', { name: 'Task 1' });
      fireEvent.click(screen.getByRole('button', { name: 'Start failed delete' }));
      await screen.findByRole('button', { name: 'Retry delete for TASK-1' });
      const retries = await screen.findAllByRole('button', { name: /^Retry$/ });
      const retry = retries[index];
      if (!retry) throw new Error(`The ${placement} Retry button is missing.`);
      retry.focus();
      fireEvent.click(retry);
      fireEvent.click(retry);

      await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
      const neighbour = screen.getByRole('button', {
        name: /^Open Retry delete neighbour TASK-2\b/,
      });
      await waitFor(() => expect(neighbour).toHaveFocus());
      expect(closeCalls).toBe(1);
      expect(screen.queryByRole('button', { name: 'Close task details' })).not.toBeInTheDocument();
    }
  );

  // @covers BUG-144.32
  it('keeps another selected Task open after a different row delete Retry succeeds', async () => {
    listSpy
      .mockResolvedValueOnce(
        response([task(1, 'Other selected Task'), task(2, 'Retry delete target')]) as never
      )
      .mockResolvedValue(response([task(1, 'Other selected Task')]) as never);
    const deleteSpy = vi
      .spyOn(taskApi, 'softDelete')
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({ data: undefined } as never);
    const { Wrapper } = createWrapper();
    const onClosePanel = vi.fn();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      return (
        <TaskNoticeFocusProvider>
          <button
            type="button"
            onClick={() => void lifecycle.run(1, task(2, 'Retry delete target'), 'delete')}
          >
            Start other failed delete
          </button>
          <TaskWorkspace selection={{ kind: 'valid', id: 1 }} onClosePanel={onClosePanel} />
          <TaskLifecycleNoticeList />
        </TaskNoticeFocusProvider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start other failed delete' }));
    const row = document.querySelector<HTMLElement>('[data-task-row="2"]');
    if (!row) throw new Error('The Task being deleted is missing from the list.');
    const retry = await within(row).findByRole('button', { name: /^Retry$/ });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(row).not.toBeInTheDocument());
    expect(onClosePanel).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Task 1' })).toBeInTheDocument();
  });

  // @covers BUG-144.32
  it('keeps another selected Task open after notice Retry deletes a different Task', async () => {
    listSpy
      .mockResolvedValueOnce(
        response([task(1, 'Selected Task stays open'), task(2, 'Notice delete target')]) as never
      )
      .mockResolvedValue(response([task(1, 'Selected Task stays open')]) as never);
    const deleteSpy = vi
      .spyOn(taskApi, 'softDelete')
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({ data: undefined } as never);
    const { Wrapper } = createWrapper();
    const onClosePanel = vi.fn();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      return (
        <TaskNoticeFocusProvider>
          <button
            type="button"
            onClick={() => void lifecycle.run(1, task(2, 'Notice delete target'), 'delete')}
          >
            Start notice delete for another Task
          </button>
          <TaskWorkspace selection={{ kind: 'valid', id: 1 }} onClosePanel={onClosePanel} />
          <TaskLifecycleNoticeList />
        </TaskNoticeFocusProvider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start notice delete for another Task' }));
    const failedNoticeRetry = await screen.findByRole('button', {
      name: 'Retry delete for TASK-2',
    });
    failedNoticeRetry.focus();
    fireEvent.click(failedNoticeRetry);
    fireEvent.click(failedNoticeRetry);

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
    await screen.findByRole('button', { name: 'Undo TASK-2 delete' });

    expect(onClosePanel).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Task 1' })).toBeInTheDocument();
  });

  // @covers BUG-144.32
  it("keeps the user's focus when notice Retry closes the selected Task after they move on", async () => {
    listSpy.mockResolvedValue(response([task(1, 'Notice retry selected Task')]) as never);
    const retryRequest = deferred<AxiosResponse<void>>();
    const deleteSpy = vi
      .spyOn(taskApi, 'softDelete')
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    const { Wrapper } = createWrapper();
    const onClosePanel = vi.fn();

    function Harness() {
      const lifecycle = useTaskLifecycle();
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
      return (
        <TaskNoticeFocusProvider>
          <button
            type="button"
            onClick={() => void lifecycle.run(1, task(1, 'Notice retry selected Task'), 'delete')}
          >
            Start selected notice delete
          </button>
          <TaskWorkspace
            selection={selection}
            onClosePanel={() => {
              onClosePanel();
              setSelection({ kind: 'none' });
            }}
          />
          <TaskLifecycleNoticeList />
        </TaskNoticeFocusProvider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start selected notice delete' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-1' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));

    const sort = screen.getByRole('combobox', { name: 'Sort' });
    sort.focus();
    await act(async () => retryRequest.resolve({ data: undefined } as never));

    await waitFor(() => expect(onClosePanel).toHaveBeenCalledOnce());
    expect(sort).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Close task details' })).not.toBeInTheDocument();
    expect(deleteSpy).toHaveBeenCalledTimes(2);
  });

  // @covers BUG-144.32
  it('closes the selected Task and focuses the new Undo after notice Retry succeeds', async () => {
    listSpy.mockResolvedValue(
      response([task(1, 'Notice Retry target'), task(2, 'Notice Retry neighbour')]) as never
    );
    const deleteSpy = vi
      .spyOn(taskApi, 'softDelete')
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce({ data: undefined } as never);
    const { Wrapper } = createWrapper();
    let closeCalls = 0;

    function Harness() {
      const lifecycle = useTaskLifecycle();
      const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 1 });
      return (
        <TaskNoticeFocusProvider>
          <button
            type="button"
            onClick={() => void lifecycle.run(1, task(1, 'Notice Retry target'), 'delete')}
          >
            Start notice delete
          </button>
          <TaskWorkspace
            selection={selection}
            onClosePanel={() => {
              closeCalls += 1;
              setSelection({ kind: 'none' });
            }}
          />
          <TaskLifecycleNoticeList />
        </TaskNoticeFocusProvider>
      );
    }

    render(<Harness />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Task 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Start notice delete' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-1' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 delete' });
    await waitFor(() => expect(undo).toHaveFocus());
    expect(closeCalls).toBe(1);
    expect(screen.queryByRole('button', { name: 'Close task details' })).not.toBeInTheDocument();
  });
});
