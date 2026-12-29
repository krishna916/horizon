import { ExternalLink, X } from 'lucide-react';
import { isAxiosError } from 'axios';
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { JSX } from 'react';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import { useCurrentUser } from '@/user/hooks/useCurrentUser';
import { TaskDetailView } from './TaskDetailView';
import { TaskLifecycleActions } from './TaskLifecycleActions';
import { TaskPanelShell } from './TaskPanelShell';
import type { TaskDetail } from './types';
import { useTaskDetail } from './useTaskDetail';

interface TaskDetailSurfaceProps {
  readonly taskId: number | null;
  readonly surface: 'panel' | 'page';
  readonly routePathname?: string;
  readonly onClose?: () => void;
  readonly onOpenFullPage?: () => void;
  readonly onCompletionIntent?: (taskId: number, completed: boolean) => void;
  readonly onDeleted?: () => void;
  readonly focusTitleOnMount?: boolean;
  readonly onTitleAvailable?: (taskId: number, target: HTMLElement) => void;
  readonly onFocusSettled?: (taskId: number, unavailable: boolean, retrySucceeded: boolean) => void;
  readonly onPanelFocusChange?: (taskId: number, target: HTMLElement, panel: HTMLElement) => void;
}

type PanelDetailFocusStatus = 'loading' | 'error' | 'available' | 'unavailable';
type SettledPanelDetailFocusStatus = Exclude<PanelDetailFocusStatus, 'loading'>;

function isMissingTask(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 404;
}

interface PanelDetailFocusStatusSnapshot {
  readonly taskId: number;
  readonly status: PanelDetailFocusStatus;
  readonly lastSettledStatus: SettledPanelDetailFocusStatus | null;
}

export function TaskDetailSurface({
  taskId,
  surface,
  routePathname,
  onClose,
  onOpenFullPage,
  onCompletionIntent,
  onDeleted,
  focusTitleOnMount = false,
  onTitleAvailable,
  onFocusSettled,
  onPanelFocusChange,
}: TaskDetailSurfaceProps): JSX.Element {
  const currentUser = useCurrentUser();
  const userId = currentUser.isPending || currentUser.isError ? undefined : currentUser.data?.id;
  const taskQuery = useTaskDetail(userId, taskId);
  const validTaskId = taskId !== null && Number.isSafeInteger(taskId) && taskId > 0;
  let panelDetailFocusStatus: PanelDetailFocusStatus = 'available';
  if (currentUser.isPending || (validTaskId && taskQuery.isPending)) {
    panelDetailFocusStatus = 'loading';
  } else if (currentUser.isError || !validTaskId) {
    panelDetailFocusStatus = 'unavailable';
  } else if (isMissingTask(taskQuery.error)) {
    panelDetailFocusStatus = 'unavailable';
  } else if (taskQuery.isError && !taskQuery.data) {
    panelDetailFocusStatus = 'error';
  } else if (taskQuery.data?.deletedAt !== null) {
    panelDetailFocusStatus = 'unavailable';
  }
  const panelDetailFocusStatusRef = useRef<PanelDetailFocusStatusSnapshot | null>(null);
  const resolvePageFocusTarget = useCallback(
    () =>
      document.querySelector<HTMLElement>('[data-task-field-read="title"]') ??
      document.querySelector<HTMLElement>('[data-task-back]'),
    []
  );
  const pageFocusReady =
    surface === 'page' &&
    !currentUser.isPending &&
    (currentUser.isError || !validTaskId || !taskQuery.isPending);
  usePageFocusTarget(
    surface === 'page' ? (routePathname ?? `/tasks/${taskId ?? ''}`) : null,
    resolvePageFocusTarget,
    pageFocusReady
  );

  useLayoutEffect(() => {
    if (surface !== 'panel' || !validTaskId || taskId === null) {
      panelDetailFocusStatusRef.current = null;
      return;
    }

    const previous = panelDetailFocusStatusRef.current;
    if (previous?.taskId !== taskId) {
      panelDetailFocusStatusRef.current = {
        taskId,
        status: panelDetailFocusStatus,
        lastSettledStatus: panelDetailFocusStatus === 'loading' ? null : panelDetailFocusStatus,
      };
      return;
    }

    if (previous.status === panelDetailFocusStatus) return;

    const previousSettledStatus =
      previous.status === 'loading' ? previous.lastSettledStatus : previous.status;
    panelDetailFocusStatusRef.current = {
      taskId,
      status: panelDetailFocusStatus,
      lastSettledStatus:
        panelDetailFocusStatus === 'loading' ? previousSettledStatus : panelDetailFocusStatus,
    };
    if (panelDetailFocusStatus === 'loading') return;

    const settledFromLoading = previous.status === 'loading';
    const settledFromError = previousSettledStatus === 'error';
    const becameUnavailable =
      previousSettledStatus === 'available' && panelDetailFocusStatus === 'unavailable';
    if (!settledFromLoading && !settledFromError && !becameUnavailable) return;

    onFocusSettled?.(
      taskId,
      panelDetailFocusStatus === 'error' || panelDetailFocusStatus === 'unavailable',
      settledFromError && panelDetailFocusStatus === 'available'
    );
  }, [onFocusSettled, panelDetailFocusStatus, surface, taskId, validTaskId]);
  const cachedDetailView =
    validTaskId && currentUser.data && taskQuery.data && taskQuery.data.deletedAt === null ? (
      <TaskDetailView
        key={`${currentUser.data.id}:${taskQuery.data.id}`}
        task={taskQuery.data}
        userId={currentUser.data.id}
        onCompletionIntent={surface === 'panel' ? onCompletionIntent : undefined}
        focusTitleOnMount={focusTitleOnMount}
        onTitleAvailable={onTitleAvailable}
      />
    ) : null;

  let content: JSX.Element;
  let taskKey: string | undefined;
  let taskForActions: TaskDetail | undefined;
  if (currentUser.isPending) {
    content = <output className="text-sm text-muted-foreground">Loading task details…</output>;
  } else if (currentUser.isError || !currentUser.data) {
    content = (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <p className="text-muted-foreground">
          We couldn&apos;t verify your session. Please try again.
        </p>
        <button
          type="button"
          onClick={() => void currentUser.refetch()}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Retry session
        </button>
      </div>
    );
  } else if (!validTaskId) {
    content = <UnavailableTask />;
  } else if (taskQuery.isPending) {
    content = <output className="text-sm text-muted-foreground">Loading task details…</output>;
  } else if (isMissingTask(taskQuery.error)) {
    content = <UnavailableTask />;
  } else if (taskQuery.isError && !taskQuery.data) {
    content = (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <p className="text-muted-foreground">We couldn&apos;t load this task. Please try again.</p>
        <button
          type="button"
          onClick={() => void taskQuery.refetch()}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Retry task details
        </button>
      </div>
    );
  } else if (!taskQuery.data || taskQuery.data.deletedAt !== null) {
    content = <UnavailableTask />;
  } else {
    taskKey = taskQuery.data.key;
    taskForActions = taskQuery.data;
    content = (
      <div>
        <div>{cachedDetailView ?? <UnavailableTask />}</div>
      </div>
    );
  }

  if (surface === 'page') {
    return (
      <div className="min-h-0">
        <div className="flex items-center justify-between gap-3 border-b border-border px-6 py-3">
          <p className="min-w-0 truncate text-sm font-medium text-muted-foreground">
            {taskKey ?? 'Task details'}
          </p>
          {taskForActions && userId !== undefined && (
            <TaskLifecycleActions
              task={taskForActions}
              userId={userId}
              placement="header"
              onDeleted={onDeleted}
            />
          )}
        </div>
        <div className="overflow-y-auto scroll-py-3">{content}</div>
      </div>
    );
  }

  const panelTrailingActions = (
    <>
      {onOpenFullPage && (
        <button
          type="button"
          aria-label="Open full page"
          onClick={onOpenFullPage}
          className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ExternalLink aria-hidden="true" className="size-4" />
        </button>
      )}
      {onClose && (
        <button
          type="button"
          aria-label="Close task details"
          onClick={onClose}
          className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </>
  );
  const panelActions =
    taskForActions && userId !== undefined ? (
      <TaskLifecycleActions
        task={taskForActions}
        userId={userId}
        placement="header"
        onDeleted={onDeleted ?? onClose}
        trailingActions={panelTrailingActions}
      />
    ) : (
      <div className="flex shrink-0 items-center gap-1">{panelTrailingActions}</div>
    );

  return (
    <TaskPanelShell
      onFocusCapture={(event) => {
        if (
          taskId !== null &&
          event.target instanceof HTMLElement &&
          event.currentTarget instanceof HTMLElement
        ) {
          onPanelFocusChange?.(taskId, event.target, event.currentTarget);
        }
      }}
    >
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4 has-[role=alert]:py-2">
        <p className="min-w-0 truncate text-sm font-medium text-muted-foreground">
          {taskKey ?? 'Task details'}
        </p>
        {panelActions}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-py-3">{content}</div>
    </TaskPanelShell>
  );
}

function UnavailableTask() {
  return (
    <p role="alert" className="px-6 py-7 text-sm text-muted-foreground">
      This task is unavailable.
    </p>
  );
}
