import { useLayoutEffect, useRef, useState } from 'react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { Button } from '@/components/ui/button';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { useTaskLifecycle } from './TaskLifecycleProvider';
import { useTaskNoticeFocus } from './TaskNoticeFocusContext';
import { findFirstFullyVisibleTaskOpener } from './taskListFocusTarget';

type NoticeAction = 'undo' | 'retry-undo' | 'retry-delete' | 'dismiss';
interface FailedNoticeFocus {
  readonly taskId: number;
  readonly action: 'undo' | 'retry-undo' | 'retry-delete';
}

function stillOwnsFocus(source: HTMLElement): boolean {
  return (
    document.activeElement === source ||
    (!source.isConnected && document.activeElement === document.body)
  );
}

function resolveAction(taskId: number, action: NoticeAction): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-task-notice-task="${taskId}"] [data-task-notice-action="${action}"]`
  );
}

function scrollFailedNoticeActionIntoView(
  region: HTMLElement,
  notice: HTMLElement,
  action: HTMLElement
): void {
  const regionRect = region.getBoundingClientRect();
  const visibleTop = regionRect.top + region.clientTop + 2;
  const visibleBottom = regionRect.top + region.clientTop + region.clientHeight - 2;
  const noticeRect = notice.getBoundingClientRect();
  const targetRect =
    noticeRect.height + 4 <= region.clientHeight ? noticeRect : action.getBoundingClientRect();
  let scrollDelta = 0;
  if (targetRect.top < visibleTop) scrollDelta = targetRect.top - visibleTop;
  else if (targetRect.bottom > visibleBottom) scrollDelta = targetRect.bottom - visibleBottom;
  region.scrollTop += scrollDelta;
}

export function TaskLifecycleNoticeList(): React.JSX.Element | null {
  const lifecycle = useTaskLifecycle();
  const taskNoticeFocus = useTaskNoticeFocus();
  const draftGuard = useTaskDraftGuard();
  const { request: requestFocus } = useFocusHandoff();
  const pendingNoticesRef = useRef(new Set<string>());
  const previousNoticeIdsRef = useRef(new Set<string>());
  const noticeRegionRef = useRef<HTMLElement>(null);
  const failedNoticeFocusRef = useRef<FailedNoticeFocus | null>(null);
  const [retryingUndoIds, setRetryingUndoIds] = useState<ReadonlySet<string>>(() => new Set());
  const [failureFocusRevision, setFailureFocusRevision] = useState(0);

  useLayoutEffect(() => {
    const newestNotice = lifecycle.notices.at(-1);
    const previousIds = previousNoticeIdsRef.current;
    previousNoticeIdsRef.current = new Set(lifecycle.notices.map((notice) => notice.id));
    if (!newestNotice || previousIds.has(newestNotice.id)) return;

    const region = noticeRegionRef.current;
    const newestElement = Array.from(region?.children ?? []).find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element.dataset.taskNoticeId === newestNotice.id
    );
    if (!newestElement) return;
    const newestAction = newestElement.querySelector<HTMLElement>('[data-task-notice-action]');
    const newestScrollTarget = newestAction ?? newestElement;
    if (typeof newestScrollTarget.scrollIntoView !== 'function') return;

    const activeElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusedNoticeControl =
      activeElement && activeElement !== region && region?.contains(activeElement)
        ? activeElement
        : null;

    newestScrollTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });

    if (!focusedNoticeControl || !region) return;
    const regionRect = region.getBoundingClientRect();
    const controlRect = focusedNoticeControl.getBoundingClientRect();
    const visibleTop = regionRect.top + region.clientTop + 2;
    const visibleBottom = regionRect.top + region.clientTop + region.clientHeight - 2;
    if (controlRect.top < visibleTop || controlRect.bottom > visibleBottom) {
      focusedNoticeControl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [lifecycle.notices]);

  useLayoutEffect(() => {
    const failedNoticeFocus = failedNoticeFocusRef.current;
    if (!failedNoticeFocus) return;
    const region = noticeRegionRef.current;
    const action = resolveAction(failedNoticeFocus.taskId, failedNoticeFocus.action);
    if (!region || !action) {
      failedNoticeFocusRef.current = null;
      return;
    }
    if (document.activeElement !== action) {
      failedNoticeFocusRef.current = null;
      return;
    }
    const notice = action.closest<HTMLElement>('[data-task-notice-id]');
    if (notice) scrollFailedNoticeActionIntoView(region, notice, action);
    failedNoticeFocusRef.current = null;
  }, [failureFocusRevision, lifecycle.notices, retryingUndoIds]);

  if (lifecycle.notices.length === 0) return null;

  async function undoNotice(
    noticeId: string,
    taskId: number,
    source: HTMLElement,
    action: 'undo' | 'retry-undo'
  ): Promise<void> {
    if (pendingNoticesRef.current.has(noticeId)) return;
    pendingNoticesRef.current.add(noticeId);
    if (action === 'retry-undo') {
      setRetryingUndoIds((current) => new Set(current).add(noticeId));
    }
    try {
      const succeeded = await lifecycle.undo(noticeId);
      if (!stillOwnsFocus(source)) return;
      if (succeeded) {
        taskNoticeFocus?.focusTask(taskId);
        if (!taskNoticeFocus) {
          requestFocus(() => document.querySelector<HTMLElement>('[data-task-field-read="title"]'));
        }
      } else {
        const failedAction = action === 'undo' ? 'undo' : 'retry-undo';
        failedNoticeFocusRef.current = { taskId, action: failedAction };
        setFailureFocusRevision((current) => current + 1);
        requestFocus(() => resolveAction(taskId, failedAction), { scroll: false });
      }
    } finally {
      pendingNoticesRef.current.delete(noticeId);
      if (action === 'retry-undo') {
        setRetryingUndoIds((current) => {
          const next = new Set(current);
          next.delete(noticeId);
          return next;
        });
      }
    }
  }

  async function runDeleteNoticeRetry(
    noticeId: string,
    taskId: number,
    source: HTMLElement
  ): Promise<void> {
    if (pendingNoticesRef.current.has(noticeId)) return;
    pendingNoticesRef.current.add(noticeId);
    const focusOwner =
      document.activeElement instanceof HTMLElement ? document.activeElement : source;
    try {
      const succeeded = await lifecycle.retryDelete(noticeId);
      if (succeeded) {
        const shouldFocusUndo = stillOwnsFocus(focusOwner);
        if (shouldFocusUndo) requestFocus(() => resolveAction(taskId, 'undo'));
        taskNoticeFocus?.notifyTaskDeleted(taskId, {
          preserveFocus: true,
          resolveFocusTarget: shouldFocusUndo ? () => resolveAction(taskId, 'undo') : undefined,
        });
      } else if (stillOwnsFocus(focusOwner)) {
        failedNoticeFocusRef.current = { taskId, action: 'retry-delete' };
        setFailureFocusRevision((current) => current + 1);
        requestFocus(() => resolveAction(taskId, 'retry-delete'), { scroll: false });
      }
    } finally {
      pendingNoticesRef.current.delete(noticeId);
    }
  }

  function retryDeleteNotice(
    noticeId: string,
    taskId: number,
    ownerId: number,
    source: HTMLElement
  ): void {
    if (pendingNoticesRef.current.has(noticeId)) return;
    const retry = () => runDeleteNoticeRetry(noticeId, taskId, source);
    if (draftGuard) {
      draftGuard.requestAction(retry, { ownerId, taskId }, { afterDialogClose: true });
    } else void retry();
  }

  function dismissNotice(noticeId: string, source: HTMLElement): void {
    const notices = lifecycle.notices;
    const index = notices.findIndex((notice) => notice.id === noticeId);
    const nextTaskId = notices[index + 1]?.taskId;
    const previousTaskId = notices[index - 1]?.taskId;
    const wasFocused = document.activeElement === source;
    const visibleTask = findFirstFullyVisibleTaskOpener(
      document.querySelector<HTMLElement>('[data-testid="task-list-pane"]')
    );
    const hasAdjacentNotice =
      (nextTaskId !== undefined && resolveAction(nextTaskId, 'dismiss') !== null) ||
      (previousTaskId !== undefined && resolveAction(previousTaskId, 'dismiss') !== null);

    lifecycle.dismiss(noticeId);
    if (!wasFocused) return;

    requestFocus(
      () => {
        if (nextTaskId !== undefined) {
          const nextDismiss = resolveAction(nextTaskId, 'dismiss');
          if (nextDismiss) return nextDismiss;
        }
        if (previousTaskId !== undefined) {
          const previousDismiss = resolveAction(previousTaskId, 'dismiss');
          if (previousDismiss) return previousDismiss;
        }
        return (
          (visibleTask?.isConnected ? visibleTask : null) ??
          document.querySelector<HTMLElement>('[data-task-list-heading]') ??
          document.querySelector<HTMLElement>('[data-task-field-read="title"]')
        );
      },
      { scroll: hasAdjacentNotice || visibleTask === null }
    );
  }

  return (
    <section
      ref={noticeRegionRef}
      aria-label="Task updates"
      className="max-h-[30%] shrink-0 space-y-2 overflow-y-auto"
    >
      {lifecycle.notices.map((notice) => (
        <div
          key={notice.id}
          data-task-notice-id={notice.id}
          data-task-notice-task={notice.taskId}
          className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-background px-3 py-2 text-sm"
          role="status"
        >
          <p className="min-w-0 flex-1">
            {notice.kind === 'delete-unconfirmed'
              ? `Couldn't confirm moving ${notice.taskKey} to Trash`
              : `${notice.taskKey} ${notice.action === 'archive' ? 'archived' : 'moved to Trash'}`}
          </p>
          {notice.error && (
            <p className="w-full text-destructive" role="alert">
              {notice.error}
            </p>
          )}
          {notice.kind === 'undo' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="scroll-m-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-disabled={notice.retrying}
              data-task-notice-action="undo"
              onClick={(event) =>
                void undoNotice(notice.id, notice.taskId, event.currentTarget, 'undo')
              }
              aria-label={`Undo ${notice.taskKey} ${notice.action}`}
            >
              {notice.retrying ? 'Restoring…' : 'Undo'}
            </Button>
          )}
          {(notice.kind === 'delete-unconfirmed' ||
            (notice.kind === 'undo' && (notice.error || retryingUndoIds.has(notice.id)))) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="scroll-m-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-disabled={notice.retrying}
              data-task-notice-action={
                notice.kind === 'delete-unconfirmed' ? 'retry-delete' : 'retry-undo'
              }
              onClick={(event) => {
                if (notice.kind === 'delete-unconfirmed') {
                  retryDeleteNotice(notice.id, notice.taskId, notice.userId, event.currentTarget);
                } else {
                  void undoNotice(notice.id, notice.taskId, event.currentTarget, 'retry-undo');
                }
              }}
              aria-label={
                notice.kind === 'delete-unconfirmed'
                  ? `Retry delete for ${notice.taskKey}`
                  : `Retry undo for ${notice.taskKey}`
              }
            >
              {notice.retrying ? 'Retrying…' : 'Retry'}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="scroll-m-2"
            disabled={notice.retrying}
            data-task-notice-action="dismiss"
            onClick={(event) => dismissNotice(notice.id, event.currentTarget)}
            aria-label={`Dismiss ${notice.taskKey} notice`}
          >
            Dismiss
          </Button>
        </div>
      ))}
    </section>
  );
}
