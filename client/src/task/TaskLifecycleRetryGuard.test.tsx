import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '@/user/api';
import { taskApi } from './api';
import { TaskCompletionProvider } from './TaskCompletionProvider';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { useTaskLifecycle } from './TaskLifecycleProvider';
import { TaskWorkspace } from './TaskWorkspace';
import { TasksRouteLayout } from './TasksRouteLayout';
import type { TaskDetail, TaskSummary } from './types';
import type { TaskDraftRegistration } from './TaskDraftNavigationGuard';
import type { TaskSelection } from './taskNavigation';

const task = (id: number, title: string): TaskSummary => ({
  id,
  key: `TASK-${id}`,
  title,
  priority: null,
  dueDate: null,
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-10-24T10:00:00Z',
  updatedAt: '2026-10-24T10:00:00Z',
  tags: [],
});

const detail = (id: number, title: string): TaskDetail => ({
  ...task(id, title),
  description: null,
  deletedAt: null,
  checklist: [],
});

const response = <T,>(data: T) => ({ data }) as AxiosResponse<T>;

interface RetryDraftRouteProps {
  readonly draftTaskId: number;
  readonly saveDraft: () => Promise<boolean>;
  readonly discardDraft: () => void;
  readonly focusDialogOnBodyDuringDelete?: boolean;
}

function RetryDraftRegistration({ draftTaskId, saveDraft, discardDraft }: RetryDraftRouteProps) {
  const guard = useTaskDraftGuard();
  const registerDraft = guard?.register;
  const clearDraft = guard?.clear;
  const registrationId = `field:1:${draftTaskId}:description`;

  useEffect(() => {
    const registration: TaskDraftRegistration = {
      id: registrationId,
      kind: 'field',
      dirty: true,
      pending: false,
      save: async () => {
        const saved = await saveDraft();
        if (saved) clearDraft?.(registrationId);
        return saved;
      },
      discard: discardDraft,
    };
    registerDraft?.(registration);
    return () => clearDraft?.(registrationId);
  }, [clearDraft, discardDraft, registerDraft, registrationId, saveDraft]);

  return (
    <textarea aria-label="Draft value" readOnly value={`Unsaved draft on Task ${draftTaskId}`} />
  );
}

function RetryDraftWorkspace({
  draftTaskId,
  saveDraft,
  discardDraft,
  focusDialogOnBodyDuringDelete = false,
}: RetryDraftRouteProps) {
  const lifecycle = useTaskLifecycle();
  const [selection, setSelection] = useState<TaskSelection>({ kind: 'valid', id: 91 });
  const [showDraft, setShowDraft] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const deletePending = lifecycle.stateFor(1, 91).pending;
  const previousPendingRef = useRef(deletePending);

  useLayoutEffect(() => {
    const justStarted = deletePending && !previousPendingRef.current;
    previousPendingRef.current = deletePending;
    if (focusDialogOnBodyDuringDelete && justStarted && document.activeElement === document.body) {
      overlayRef.current?.focus();
    }
  }, [deletePending, focusDialogOnBodyDuringDelete]);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void lifecycle.run(1, task(91, 'Lifecycle test task'), 'delete').then((succeeded) => {
            if (!succeeded) setShowDraft(true);
          });
        }}
      >
        Start failed delete
      </button>
      {focusDialogOnBodyDuringDelete ? (
        <div
          ref={overlayRef}
          role="dialog"
          aria-label="Overlay focus simulation"
          aria-modal="true"
          data-state={selection.kind === 'valid' ? 'open' : 'closed'}
          tabIndex={-1}
        >
          <TaskWorkspace
            selection={selection}
            onClosePanel={() => setSelection({ kind: 'none' })}
          />
        </div>
      ) : (
        <TaskWorkspace selection={selection} onClosePanel={() => setSelection({ kind: 'none' })} />
      )}
      {showDraft && (
        <RetryDraftRegistration
          draftTaskId={draftTaskId}
          saveDraft={saveDraft}
          discardDraft={discardDraft}
        />
      )}
    </>
  );
}

function createRetryDraftRouter(props: RetryDraftRouteProps) {
  const rootRoute = createRootRoute({
    component: () => (
      <TaskCompletionProvider>
        <Outlet />
      </TaskCompletionProvider>
    ),
  });
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: TasksRouteLayout,
  });
  const tasksIndexRoute = createRoute({
    getParentRoute: () => tasksRoute,
    path: '/',
    component: () => <RetryDraftWorkspace {...props} />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([tasksRoute.addChildren([tasksIndexRoute])]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
}

function renderRetryDraftRoute(router: ReturnType<typeof createRetryDraftRouter>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(userApi, 'getCurrentUser').mockResolvedValue({
    data: { id: 1, email: 'tasks@example.com' },
  } as never);
  vi.spyOn(taskApi, 'list').mockResolvedValue(
    response({ items: [task(91, 'Lifecycle test task'), task(92, 'Retry neighbour')] }) as never
  );
  vi.spyOn(taskApi, 'get').mockImplementation(
    async (taskId) =>
      ({ data: detail(taskId, taskId === 91 ? 'Lifecycle test task' : 'Retry neighbour') }) as never
  );
  vi.spyOn(taskApi, 'softDelete')
    .mockRejectedValueOnce(new Error('response lost'))
    .mockResolvedValue({ data: undefined } as never);
  vi.spyOn(taskApi, 'update').mockImplementation(
    async (taskId) => ({ data: detail(taskId, 'Lifecycle test task') }) as never
  );

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

type RetryPlacement = 'row' | 'header' | 'notice';
type DraftResolution = 'keep editing' | 'discard' | 'save';
const retryDraftCases: Array<[RetryPlacement, DraftResolution]> = (
  ['row', 'header', 'notice'] as const
).flatMap((placement) =>
  (['keep editing', 'discard', 'save'] as const).map(
    (resolution): [RetryPlacement, DraftResolution] => [placement, resolution]
  )
);

function findRetry(placement: RetryPlacement): HTMLElement {
  if (placement === 'notice') {
    return screen.getByRole('button', { name: 'Retry delete for TASK-91' });
  }
  if (placement === 'row') {
    const row = document.querySelector<HTMLElement>('[data-task-row="91"]');
    if (!row) throw new Error('The Task row is missing.');
    return within(row).getByRole('button', { name: 'Retry' });
  }
  const panel = screen.getByRole('region', { name: 'Task details' });
  return within(panel).getByRole('button', { name: 'Retry' });
}

async function prepareRetryDraftScenario(draftTaskId = 91, focusDialogOnBodyDuringDelete = false) {
  const saveDraft = vi.fn(async () => true);
  const discardDraft = vi.fn();
  const router = createRetryDraftRouter({
    draftTaskId,
    saveDraft,
    discardDraft,
    focusDialogOnBodyDuringDelete,
  });
  renderRetryDraftRoute(router);

  await screen.findByRole('heading', { name: 'Lifecycle test task' });
  fireEvent.click(screen.getByRole('button', { name: 'Start failed delete' }));
  await screen.findByRole('button', { name: 'Retry delete for TASK-91' });
  await screen.findByLabelText('Draft value');

  return { saveDraft, discardDraft, retry: (placement: RetryPlacement) => findRetry(placement) };
}

describe('Task lifecycle delete Retry draft guard', () => {
  afterEach(() => vi.restoreAllMocks());

  // @covers BUG-144.32
  it('keeps overlay header Retry focused through the guard and hands off to the neighbour', async () => {
    let resolveRetry!: (value: AxiosResponse<void>) => void;
    const retryRequest = new Promise<AxiosResponse<void>>((resolve) => {
      resolveRetry = resolve;
    });
    const { retry } = await prepareRetryDraftScenario(91, true);
    vi.mocked(taskApi.softDelete).mockReturnValueOnce(retryRequest);

    fireEvent.click(retry('header'));
    const guard = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
    fireEvent.click(within(guard).getByRole('button', { name: 'Discard and continue' }));

    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Archive task' })).toHaveFocus();

    await act(async () => resolveRetry(response(undefined)));
    const neighbour = document.querySelector<HTMLElement>('[data-task-row="92"] [data-task-open]');
    if (!neighbour) throw new Error('The remaining Task row is missing.');
    await waitFor(() => expect(neighbour).toHaveFocus());
  });

  // @covers BUG-144.32
  it.each(['row', 'header'] as const)(
    '%s Retry returns focus after a second delete failure',
    async (placement) => {
      let rejectRetry!: (reason: Error) => void;
      const retryRequest = new Promise<AxiosResponse<void>>((_, reject) => {
        rejectRetry = reject;
      });
      const { retry } = await prepareRetryDraftScenario(92, true);
      vi.mocked(taskApi.softDelete).mockReturnValueOnce(retryRequest);
      const retryButton = retry(placement);
      retryButton.focus();
      fireEvent.click(retryButton);

      const movedFocusTarget = screen.getByRole('button', {
        name: placement === 'row' ? 'More actions for TASK-91' : 'Archive task',
      });
      await waitFor(() => expect(movedFocusTarget).toHaveFocus());

      await act(async () => rejectRetry(new Error('still offline')));
      const currentRetry =
        placement === 'row'
          ? within(document.querySelector<HTMLElement>('[data-task-row="91"]')!).getByRole(
              'button',
              { name: 'Retry' }
            )
          : within(screen.getByRole('region', { name: 'Task details' })).getByRole('button', {
              name: 'Retry',
            });
      await waitFor(() => expect(currentRetry).toHaveFocus());
    }
  );

  // @covers BUG-144.32
  it('does not return focus to Retry after the user moves elsewhere during a failed retry', async () => {
    let rejectRetry!: (reason: Error) => void;
    const retryRequest = new Promise<AxiosResponse<void>>((_, reject) => {
      rejectRetry = reject;
    });
    const { retry } = await prepareRetryDraftScenario(92, true);
    vi.mocked(taskApi.softDelete).mockReturnValueOnce(retryRequest);
    fireEvent.click(retry('header'));
    const archive = screen.getByRole('button', { name: 'Archive task' });
    await waitFor(() => expect(archive).toHaveFocus());

    const close = screen.getByRole('button', { name: 'Close task details' });
    close.focus();
    await act(async () => rejectRetry(new Error('still offline')));

    expect(close).toHaveFocus();
  });

  // @covers BUG-144.32
  it.each(retryDraftCases)(
    '%s Retry asks about the matching draft and honors %s before deleting',
    async (placement, resolution) => {
      const { saveDraft, discardDraft, retry } = await prepareRetryDraftScenario();
      const activatedRetry = retry(placement);
      activatedRetry.focus();
      fireEvent.click(activatedRetry);
      fireEvent.click(activatedRetry);

      const guard = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
      expect(taskApi.softDelete).toHaveBeenCalledTimes(1);
      expect(within(guard).getByText('Your task draft has unsaved changes.')).toBeInTheDocument();

      if (resolution === 'keep editing') {
        fireEvent.click(within(guard).getByRole('button', { name: 'Keep editing' }));

        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(taskApi.softDelete).toHaveBeenCalledTimes(1);
        expect(screen.getByLabelText('Draft value')).toHaveValue('Unsaved draft on Task 91');
        expect(discardDraft).not.toHaveBeenCalled();
        expect(saveDraft).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { name: 'Lifecycle test task' })).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: 'Retry delete for TASK-91' })
        ).toBeInTheDocument();
        return;
      }

      if (resolution === 'discard') {
        fireEvent.click(within(guard).getByRole('button', { name: 'Discard and continue' }));
        expect(discardDraft).toHaveBeenCalledOnce();
        expect(saveDraft).not.toHaveBeenCalled();
      } else {
        fireEvent.click(within(guard).getByRole('button', { name: 'Save and continue' }));
        await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
        expect(discardDraft).not.toHaveBeenCalled();
      }

      await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
      const undo = screen.getByRole('button', { name: 'Undo TASK-91 delete' });
      if (placement === 'notice') {
        await waitFor(() => expect(undo).toHaveFocus());
      } else {
        const neighbour = document.querySelector<HTMLElement>(
          '[data-task-row="92"] [data-task-open]'
        );
        if (!neighbour) throw new Error('The remaining Task row is missing.');
        await waitFor(() => expect(neighbour).toHaveFocus());
      }
      expect(screen.queryByRole('region', { name: 'Task details' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Retry delete for TASK-91' })
      ).not.toBeInTheDocument();
    }
  );

  // @covers BUG-144.32
  it.each(['row', 'header', 'notice'] as const)(
    '%s Retry does not wait for a draft belonging to another Task',
    async (placement) => {
      const { saveDraft, discardDraft, retry } = await prepareRetryDraftScenario(92);
      fireEvent.click(retry(placement));

      await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('alertdialog', { name: 'Discard draft?' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Draft value')).toHaveValue('Unsaved draft on Task 92');
      expect(discardDraft).not.toHaveBeenCalled();
      expect(saveDraft).not.toHaveBeenCalled();
    }
  );
});
