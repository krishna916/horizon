import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthenticatedSessionBoundary } from '@/app/layout/AuthenticatedSessionBoundary';
import { SessionOwnedTree } from '@/app/SessionOwnedTree';
import { PageFocusProvider } from '@/lib/PageFocusProvider';
import { Route as AuthenticatedRoute } from '@/routes/_authenticated';
import { AuthSessionProvider } from '@/user/session/AuthSessionProvider';
import { userApi } from '@/user/api';
import type { CurrentUserResponse } from '@/user/types';
import { taskApi } from './api';
import { TasksListPage } from './TasksListPage';
import { TasksRouteLayout } from './TasksRouteLayout';
import type { TaskDetail, TaskListResponse, TaskSummary } from './types';

const response = <T,>(data: T) => ({ data }) as AxiosResponse<T>;

const task = (id: number, title: string): TaskSummary => ({
  id,
  key: `TASK-${id}`,
  title,
  priority: null,
  dueDate: null,
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-10-18T10:00:00Z',
  updatedAt: '2026-10-18T10:00:00Z',
  tags: [],
});

const taskDetail = (id: number): TaskDetail => ({
  ...task(id, id === 1 ? 'Alpha' : 'Beta'),
  description: null,
  deletedAt: null,
  checklist: [],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

class SessionResizeObserver {
  static instances: SessionResizeObserver[] = [];
  readonly targets = new Set<Element>();
  readonly callback: ResizeObserverCallback;
  resizeCount = 0;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    SessionResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  disconnect() {}

  resize(width: number) {
    this.resizeCount += 1;
    const entries = Array.from(this.targets, (target) => ({
      target,
      contentRect: { width, height: 800 } as DOMRectReadOnly,
    })) as ResizeObserverEntry[];
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

interface SessionControl {
  failCurrentChecks: boolean;
}

function installSessionApi() {
  const session: SessionControl = { failCurrentChecks: false };
  vi.spyOn(userApi, 'getCurrentUser').mockImplementation(async () => {
    if (session.failCurrentChecks) {
      throw Object.assign(new Error('Unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      });
    }
    return response<CurrentUserResponse>({ id: 1, email: 'task-focus@example.com' });
  });
  return session;
}

function installTaskApi(items: TaskSummary[]) {
  const listSpy = vi
    .spyOn(taskApi, 'list')
    .mockResolvedValue(response<TaskListResponse>({ items }) as never);
  const detailSpy = vi
    .spyOn(taskApi, 'get')
    .mockImplementation(async (id) => response(taskDetail(id)) as never);
  return { listSpy, detailSpy };
}

function renderTaskRoute(initialPath = '/tasks') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
    component: () => (
      <PageFocusProvider>
        <AuthenticatedSessionBoundary>
          <Outlet />
        </AuthenticatedSessionBoundary>
      </PageFocusProvider>
    ),
  });
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    beforeLoad: (args) => AuthenticatedRoute.options.beforeLoad?.(args as never),
    component: TasksRouteLayout,
  });
  const workspaceRoute = createRoute({
    getParentRoute: () => tasksRoute,
    id: 'task-session-return-focus-workspace',
    component: () => (
      <>
        <TasksListPage />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => workspaceRoute,
    path: '/',
    validateSearch: (search: Record<string, unknown>) => ({
      task:
        typeof search.task === 'string' || typeof search.task === 'number'
          ? search.task
          : undefined,
      create: search.create === true || search.create === 'true' ? true : undefined,
    }),
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      tasksRoute.addChildren([workspaceRoute.addChildren([indexRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    context: { queryClient },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <SessionOwnedTree>
          <RouterProvider router={router} />
        </SessionOwnedTree>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return { queryClient, router };
}

async function setWorkspaceWidth(width: number) {
  const workspace = await screen.findByTestId('task-split-view');
  await waitFor(() => {
    expect(
      SessionResizeObserver.instances.some((observer) => observer.targets.has(workspace))
    ).toBe(true);
  });
  const observer = SessionResizeObserver.instances.find((item) => item.targets.has(workspace));
  if (!observer) throw new Error('TaskSplitView did not observe its workspace width.');
  act(() => observer.resize(width));
  await waitFor(() =>
    expect(workspace).toHaveAttribute('data-layout', width < 844 ? 'overlay' : 'split')
  );
}

async function showRetryAfterTabReturn(session: SessionControl) {
  session.failCurrentChecks = true;
  act(() => window.dispatchEvent(new Event('focus')));
  const retry = await screen.findByRole('button', { name: 'Retry session verification' });
  return retry;
}

async function finishRetry(session: SessionControl, retry: HTMLElement) {
  session.failCurrentChecks = false;
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
}

describe('Task session return focus with the real app providers', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    SessionResizeObserver.instances = [];
    localStorage.clear();
  });

  function setup() {
    vi.stubGlobal('ResizeObserver', SessionResizeObserver);
    const session = installSessionApi();
    const { listSpy, detailSpy } = installTaskApi([task(1, 'Alpha'), task(2, 'Beta')]);
    const app = renderTaskRoute();
    return { app, detailSpy, listSpy, session };
  }

  it('restores Beta after a failed tab return when no Task is open', async () => {
    const { session } = setup();
    await setWorkspaceWidth(1280);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    beta.focus();

    const retry = await showRetryAfterTabReturn(session);
    await finishRetry(session, retry);

    await waitFor(() => expect(beta).toHaveFocus());
  });

  it('restores Beta after a failed tab return while Alpha is open in split view', async () => {
    const { session } = setup();
    await setWorkspaceWidth(1280);
    const alpha = await screen.findByRole('button', { name: /^Open Alpha\b/ });
    fireEvent.click(alpha);
    await screen.findByRole('button', { name: 'Close task details' });
    const beta = screen.getByRole('button', { name: /^Open Beta\b/ });
    beta.focus();

    const retry = await showRetryAfterTabReturn(session);
    await finishRetry(session, retry);

    await waitFor(() => expect(beta).toHaveFocus());
  });

  // @covers BUG-163.4
  it.each(['fast', 'held'] as const)(
    'restores the Beta row after opening Beta in split view with %s detail response',
    async (responseSpeed) => {
      const { app, detailSpy, session } = setup();
      await setWorkspaceWidth(1280);
      const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
      const heldDetail = deferred<AxiosResponse<TaskDetail>>();
      if (responseSpeed === 'held') {
        detailSpy.mockImplementation((id) =>
          id === 2 ? heldDetail.promise : Promise.resolve(response(taskDetail(id)))
        );
      }
      beta.focus();
      const retry = await showRetryAfterTabReturn(session);
      session.failCurrentChecks = false;
      await act(async () => {
        await app.router.navigate({ to: '/tasks', search: { task: 2 } as never });
      });
      await waitFor(() => expect(app.router.state.location.search).toMatchObject({ task: 2 }));
      if (responseSpeed === 'held') await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(2));
      const currentBeta = document.querySelector<HTMLElement>(
        '[data-task-row="2"] [data-task-open]'
      );
      if (!currentBeta) throw new Error('The Beta Task row did not render.');
      await finishRetry(session, retry);

      await waitFor(() => expect(currentBeta).toHaveFocus());
      if (responseSpeed === 'held') {
        await act(async () => {
          heldDetail.resolve(response(taskDetail(2)));
        });
        expect(currentBeta).toHaveFocus();
      }
    }
  );

  // @covers BUG-163.4
  it('waits for split layout measurement before focusing the first opened Task row', async () => {
    const { app, detailSpy, session } = setup();
    const workspace = await screen.findByTestId('task-split-view');
    await waitFor(() => {
      expect(
        SessionResizeObserver.instances.some((observer) => observer.targets.has(workspace))
      ).toBe(true);
    });
    const observer = SessionResizeObserver.instances.find((item) => item.targets.has(workspace));
    if (!observer) throw new Error('TaskSplitView did not observe its workspace width.');
    expect(observer.resizeCount).toBe(0);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    const heldDetail = deferred<AxiosResponse<TaskDetail>>();
    detailSpy.mockImplementation((id) =>
      id === 2 ? heldDetail.promise : Promise.resolve(response(taskDetail(id)))
    );
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    expect(document.body).toHaveFocus();

    const retry = await showRetryAfterTabReturn(session);
    session.failCurrentChecks = false;
    await act(async () => {
      await app.router.navigate({ to: '/tasks', search: { task: 2 } as never });
    });
    await waitFor(() => expect(app.router.state.location.search).toMatchObject({ task: 2 }));
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(2));
    await finishRetry(session, retry);

    expect(document.body).toHaveFocus();
    expect(observer.resizeCount).toBe(0);
    act(() => observer.resize(1280));

    await waitFor(() => expect(beta).toHaveFocus());
    await act(async () => {
      heldDetail.resolve(response(taskDetail(2)));
    });
    expect(beta).toHaveFocus();
  });

  // @covers BUG-163.4
  it('waits for the held list before restoring Beta while its split panel is open', async () => {
    const { app, listSpy, session } = setup();
    await setWorkspaceWidth(1280);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    beta.focus();
    const retry = await showRetryAfterTabReturn(session);
    session.failCurrentChecks = false;
    await act(async () => {
      await app.router.navigate({ to: '/tasks', search: { task: 2 } as never });
    });
    await waitFor(() => expect(app.router.state.location.search).toMatchObject({ task: 2 }));
    await waitFor(() =>
      expect(document.querySelector('[aria-label="Close task details"]')).not.toBeNull()
    );
    const pendingList = deferred<AxiosResponse<TaskListResponse>>();
    listSpy.mockImplementation(() => pendingList.promise as never);
    await act(async () => {
      void app.queryClient.resetQueries({ queryKey: ['tasks', 1], exact: true });
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    expect(document.querySelector('[data-task-row="2"] [data-task-open]')).toBeNull();

    await finishRetry(session, retry);
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      void app.queryClient.refetchQueries({ queryKey: ['tasks', 1], exact: true });
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(3));

    await act(async () => {
      pendingList.resolve(
        response<TaskListResponse>({ items: [task(1, 'Alpha'), task(2, 'Beta')] })
      );
    });
    const restoredBeta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    await waitFor(() => expect(restoredBeta).toHaveFocus());
  });

  it('uses the list heading after the ready list confirms that Beta is gone', async () => {
    const { app, listSpy, session } = setup();
    await setWorkspaceWidth(1280);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    beta.focus();
    const retry = await showRetryAfterTabReturn(session);
    listSpy.mockResolvedValueOnce(
      response<TaskListResponse>({ items: [task(1, 'Alpha')] }) as never
    );
    await act(async () => {
      await app.queryClient.resetQueries({ queryKey: ['tasks', 1], exact: true });
    });
    expect(screen.queryByRole('button', { name: /^Open Beta\b/ })).not.toBeInTheDocument();

    await finishRetry(session, retry);

    const heading = screen.getByRole('heading', { name: 'All Tasks' });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  // @covers BUG-163.4
  it('focuses the loaded Task title when Retry restores focus to the saved overlay dialog', async () => {
    const { detailSpy, session } = setup();
    await setWorkspaceWidth(800);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    const heldDetail = deferred<AxiosResponse<TaskDetail>>();
    detailSpy.mockImplementation((id) =>
      id === 2 ? heldDetail.promise : Promise.resolve(response(taskDetail(id)))
    );
    fireEvent.click(beta);
    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    await waitFor(() => expect(dialog).toHaveFocus());

    const retry = await showRetryAfterTabReturn(session);
    await act(async () => {
      heldDetail.resolve(response(taskDetail(2)));
    });
    await waitFor(() => {
      const title = document.querySelector('[data-task-field-read="title"]');
      expect(title).not.toBeNull();
    });

    await finishRetry(session, retry);

    const title = document.querySelector<HTMLElement>('[data-task-field-read="title"]');
    expect(title).not.toBeNull();
    if (!title) throw new Error('The Beta Task title did not render.');
    await waitFor(() => expect(title).toHaveFocus());
  });

  // @covers BUG-163.4
  it('keeps focus on the overlay dialog after Retry until the held Task title arrives', async () => {
    const { detailSpy, session } = setup();
    await setWorkspaceWidth(800);
    const beta = await screen.findByRole('button', { name: /^Open Beta\b/ });
    const heldDetail = deferred<AxiosResponse<TaskDetail>>();
    detailSpy.mockImplementation((id) =>
      id === 2 ? heldDetail.promise : Promise.resolve(response(taskDetail(id)))
    );
    fireEvent.click(beta);
    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    await waitFor(() => expect(dialog).toHaveFocus());

    const retry = await showRetryAfterTabReturn(session);
    await finishRetry(session, retry);
    await waitFor(() => expect(detailSpy).toHaveBeenCalledTimes(2));
    expect(dialog).toHaveFocus();

    await act(async () => {
      heldDetail.resolve(response(taskDetail(2)));
    });
    const title = await screen.findByRole('button', { name: 'Task title: Beta' });
    await waitFor(() => expect(title).toHaveFocus());
  });

  // @covers BUG-163.4
  it('focuses the Task title after Retry when the overlay detail response is held', async () => {
    const { app, detailSpy, session } = setup();
    await setWorkspaceWidth(800);
    await screen.findByRole('button', { name: /^Open Beta\b/ });
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    expect(document.body).toHaveFocus();
    const heldDetail = deferred<AxiosResponse<TaskDetail>>();
    detailSpy.mockImplementation((id) =>
      id === 2 ? heldDetail.promise : Promise.resolve(response(taskDetail(id)))
    );
    const retry = await showRetryAfterTabReturn(session);
    session.failCurrentChecks = false;
    await act(async () => {
      await app.router.navigate({ to: '/tasks', search: { task: 2 } as never });
    });
    await waitFor(() => expect(app.router.state.location.search).toMatchObject({ task: 2 }));
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(2));
    expect(document.querySelector('[role="dialog"][aria-label="Task details"]')).not.toBeNull();
    await finishRetry(session, retry);
    await act(async () => {
      void app.queryClient.refetchQueries({
        queryKey: ['tasks', 1, 'detail', 2],
        exact: true,
      });
    });
    await waitFor(() => expect(detailSpy).toHaveBeenCalledTimes(2));

    await act(async () => {
      heldDetail.resolve(response(taskDetail(2)));
    });
    const title = await waitFor(() => {
      const target = document.querySelector<HTMLElement>('[data-task-field-read="title"]');
      expect(target).not.toBeNull();
      return target;
    });
    if (!title) throw new Error('The Task title did not render after its detail loaded.');
    await waitFor(() => expect(title).toHaveFocus());
  });
});
