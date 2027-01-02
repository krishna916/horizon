import { Archive, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { useContext, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { focusTargetSafely } from '@/lib/focus';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { Button } from '@/components/ui/button';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { useTaskLifecycle } from './TaskLifecycleProvider';
import { useTaskNoticeFocus } from './TaskNoticeFocusContext';
import type { TaskDeletedFocusOptions } from './TaskNoticeFocusContext';
import { TaskListFocusContext } from './TaskListFocusContext';
import type { TaskSummary } from './types';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';

interface TaskLifecycleActionsProps {
  readonly task: TaskSummary;
  readonly userId: number;
  readonly placement: 'row' | 'header';
  readonly onDeleted?: () => void;
  readonly trailingActions?: ReactNode;
}

interface TaskLifecyclePendingMessageProps {
  readonly pending: boolean;
  readonly hasError: boolean;
  readonly operation: 'archive' | 'restore';
}

function TaskLifecyclePendingMessage({
  pending,
  hasError,
  operation,
}: TaskLifecyclePendingMessageProps) {
  if (!pending && !hasError) return null;
  const operationText = operation === 'archive' ? 'Archiving task…' : 'Restoring task…';
  const message = pending ? operationText : null;

  return (
    <div className="sr-only" aria-live="polite">
      {message}
    </div>
  );
}

interface TaskLifecycleErrorMessageProps {
  readonly error: string;
  readonly placement: 'row' | 'header';
  readonly retryButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onRetry: () => void;
}

function TaskLifecycleErrorMessage({
  error,
  placement,
  retryButtonRef,
  onRetry,
}: TaskLifecycleErrorMessageProps) {
  return (
    <div
      role="alert"
      className={`flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm text-destructive ${placement === 'header' ? 'mt-1 w-full' : 'basis-full'}`}
    >
      <p className="min-w-0 flex-1 break-words">{error}</p>
      <Button ref={retryButtonRef} type="button" variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

function startingListControl(
  startingElement: Element | null,
  rowTrigger: HTMLButtonElement | null
): HTMLElement | null {
  if (startingElement instanceof HTMLElement && startingElement.closest('[data-task-row]')) {
    return startingElement;
  }
  return rowTrigger;
}

function canHandOffFromCurrentAction(
  activeElement: Element | null,
  lifecycleAction: HTMLElement | null,
  body: HTMLElement,
  startingElement: Element | null
): boolean {
  return (
    activeElement === lifecycleAction || activeElement === body || activeElement === startingElement
  );
}

function remainsInDeleteFlow(
  activeElement: Element | null,
  body: HTMLElement,
  deleteOpener: HTMLElement | null,
  deleteDialog: HTMLElement | null
): boolean {
  return (
    activeElement === body ||
    activeElement === deleteOpener ||
    (activeElement instanceof HTMLElement && deleteDialog?.contains(activeElement) === true)
  );
}

function runWithDraftGuard(
  draftGuard: ReturnType<typeof useTaskDraftGuard>,
  action: () => void | Promise<void>,
  context: { ownerId: number; taskId: number },
  options?: { afterDialogClose?: boolean }
): void {
  if (draftGuard) {
    draftGuard.requestAction(action, context, options);
  } else {
    void action();
  }
}

export function TaskLifecycleActions({
  task,
  userId,
  placement,
  onDeleted,
  trailingActions,
}: TaskLifecycleActionsProps) {
  const lifecycle = useTaskLifecycle();
  const taskNoticeFocus = useTaskNoticeFocus();
  const draftGuard = useTaskDraftGuard();
  const { portalContainer, portalContainerReady, privateContentHidden } = useSessionPrivatePortal();
  const listFocus = useContext(TaskListFocusContext);
  const { request: requestFocus } = useFocusHandoff();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const state = lifecycle.stateFor(userId, task.id);
  const archived = task.archivedAt !== null;
  const operation = archived ? 'restore' : 'archive';
  const actionContext = { ownerId: userId, taskId: task.id };
  const rowTriggerRef = useRef<HTMLButtonElement>(null);
  const archiveButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  const actionPendingRef = useRef(false);
  const confirmPendingRef = useRef(false);
  const menuOpenRef = useRef(false);
  const menuOpeningDeleteRef = useRef(false);
  const deleteSucceededRef = useRef(false);
  const deleteOpenerRef = useRef<HTMLButtonElement | null>(null);
  const lifecycleActionRef = placement === 'row' ? rowTriggerRef : archiveButtonRef;

  function notifyTaskDeleted(options?: TaskDeletedFocusOptions): void {
    if (taskNoticeFocus) {
      taskNoticeFocus.notifyTaskDeleted(task.id, options);
      return;
    }
    onDeleted?.();
  }

  async function runLifecycleAction(
    run: () => Promise<boolean> = () => lifecycle.run(userId, task, operation)
  ): Promise<void> {
    if (actionPendingRef.current || state.pending) return;

    actionPendingRef.current = true;
    const startingElement = document.activeElement;
    const startingControl = startingListControl(startingElement, rowTriggerRef.current);
    const departure =
      placement === 'row' ? listFocus?.captureDeparture(task.id, startingControl) : undefined;
    try {
      const succeeded = await run();
      if (
        succeeded &&
        departure &&
        canHandOffFromCurrentAction(
          document.activeElement,
          lifecycleActionRef.current,
          document.body,
          startingElement
        )
      ) {
        departure();
      } else if (!succeeded && placement === 'row' && document.activeElement === document.body) {
        requestFocus(() => rowTriggerRef.current);
      }
    } finally {
      actionPendingRef.current = false;
    }
  }

  async function retryDeleteAction(): Promise<void> {
    if (actionPendingRef.current || state.pending) return;

    actionPendingRef.current = true;
    const startingElement = document.activeElement;
    const activatedControl = startingElement instanceof HTMLElement ? startingElement : null;
    listFocus?.captureRemovalDeparture(task.id, activatedControl);
    requestFocus(() => lifecycleActionRef.current);
    try {
      const succeeded = await state.retry();
      if (!succeeded) {
        listFocus?.cancelRemovalDeparture(task.id);
        if (
          document.activeElement === lifecycleActionRef.current ||
          document.activeElement === document.body
        ) {
          requestFocus(() => retryButtonRef.current);
        }
        return;
      }

      const shouldHandOff = canHandOffFromCurrentAction(
        document.activeElement,
        lifecycleActionRef.current,
        document.body,
        startingElement
      );
      notifyTaskDeleted({ preserveFocus: !shouldHandOff });
      if (shouldHandOff) {
        if (listFocus) {
          listFocus.markRemovalDialogClosed(task.id);
          listFocus.requestRemovalDeparture(task.id);
        } else {
          requestFocus(() => {
            const rowTrigger = rowTriggerRef.current;
            if (rowTrigger?.isConnected) return rowTrigger;
            return document.querySelector<HTMLElement>('[data-task-list-heading]');
          });
        }
      } else {
        listFocus?.cancelRemovalDeparture(task.id);
      }
    } finally {
      actionPendingRef.current = false;
    }
  }

  function requestLifecycleAction() {
    if (actionPendingRef.current || state.pending) return;
    runWithDraftGuard(draftGuard, runLifecycleAction, actionContext);
  }

  function retryLifecycleAction() {
    if (actionPendingRef.current || state.pending) return;
    if (state.retryOperation === 'delete') {
      runWithDraftGuard(draftGuard, retryDeleteAction, actionContext, { afterDialogClose: true });
    } else {
      requestFocus(() => lifecycleActionRef.current);
      void runLifecycleAction(state.retry);
    }
  }

  function openDeleteDialog() {
    if (actionPendingRef.current || state.pending) return;
    menuOpeningDeleteRef.current = placement === 'row' && menuOpenRef.current;
    deleteOpenerRef.current = placement === 'row' ? rowTriggerRef.current : deleteButtonRef.current;
    listFocus?.captureRemovalDeparture(task.id, lifecycleActionRef.current);
    setDeleteOpen(true);
  }

  function completeDeleteFocus() {
    if (!listFocus) return;
    const focusRemainsInDeleteFlow = remainsInDeleteFlow(
      document.activeElement,
      document.body,
      deleteOpenerRef.current,
      deleteDialogRef.current
    );
    if (focusRemainsInDeleteFlow) {
      listFocus.markRemovalDialogClosed(task.id);
      listFocus.requestRemovalDeparture(task.id);
    } else {
      listFocus.cancelRemovalDeparture(task.id);
    }
  }

  function requestDelete() {
    if (actionPendingRef.current || state.pending) return;
    runWithDraftGuard(draftGuard, openDeleteDialog, actionContext);
  }

  async function confirmDelete() {
    if (confirmPendingRef.current || state.pending) return;
    confirmPendingRef.current = true;
    try {
      const deleted = await lifecycle.run(userId, task, 'delete');
      if (deleted) {
        deleteSucceededRef.current = true;
        setDeleteOpen(false);
        notifyTaskDeleted();
        if (!deleteDialogRef.current?.isConnected) completeDeleteFocus();
      } else if (!deleteDialogRef.current?.isConnected) {
        listFocus?.cancelRemovalDeparture(task.id);
      } else if (document.activeElement === document.body) {
        requestFocus(() => confirmButtonRef.current);
      }
    } finally {
      confirmPendingRef.current = false;
    }
  }

  const archiveButton = (
    <Button
      ref={archiveButtonRef}
      type="button"
      variant="ghost"
      size="icon"
      aria-label={archived ? 'Restore task' : 'Archive task'}
      aria-disabled={state.pending}
      onClick={requestLifecycleAction}
      className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
    >
      {archived ? (
        <RotateCcw aria-hidden="true" className="size-4" />
      ) : (
        <Archive aria-hidden="true" className="size-4" />
      )}
    </Button>
  );

  const deleteButton = (
    <Button
      ref={deleteButtonRef}
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Move to Trash"
      aria-disabled={state.pending}
      onClick={requestDelete}
      className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
    >
      <Trash2 aria-hidden="true" className="size-4" />
    </Button>
  );

  return (
    <>
      {placement === 'row' ? (
        <>
          <DropdownMenu.Root
            open={menuOpen}
            onOpenChange={(nextOpen) => {
              menuOpenRef.current = nextOpen;
              if (!nextOpen) setMenuOpen(false);
              else if (!state.pending && !actionPendingRef.current) setMenuOpen(true);
            }}
          >
            <DropdownMenu.Trigger asChild>
              <Button
                ref={rowTriggerRef}
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`More actions for ${task.key}`}
                aria-disabled={state.pending}
                className="size-8 shrink-0 scroll-m-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </Button>
            </DropdownMenu.Trigger>
            {portalContainerReady && (
              <DropdownMenu.Portal container={portalContainer ?? undefined}>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  onEscapeKeyDown={(event) => {
                    if (privateContentHidden) event.preventDefault();
                  }}
                  onCloseAutoFocus={(event) => {
                    if (menuOpeningDeleteRef.current) {
                      event.preventDefault();
                      menuOpeningDeleteRef.current = false;
                    }
                  }}
                  className="z-(--z-menu) min-w-40 rounded-md border border-border bg-background p-1 text-sm text-foreground shadow-md"
                >
                  <DropdownMenu.Item
                    onSelect={requestLifecycleAction}
                    className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {archived ? 'Restore' : 'Archive'}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={requestDelete}
                    className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-destructive outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    Move to Trash
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            )}
          </DropdownMenu.Root>
          <TaskLifecyclePendingMessage
            pending={state.pending}
            hasError={Boolean(state.error)}
            operation={operation}
          />
          {state.error && (
            <TaskLifecycleErrorMessage
              error={state.error}
              placement={placement}
              retryButtonRef={retryButtonRef}
              onRetry={retryLifecycleAction}
            />
          )}
        </>
      ) : (
        <div
          className={
            state.error
              ? 'flex min-w-0 max-w-full flex-1 flex-col items-stretch'
              : 'min-w-0 max-w-full shrink-0'
          }
        >
          <div className="flex shrink-0 items-center justify-end gap-1">
            {archiveButton}
            {deleteButton}
            {trailingActions}
          </div>
          <TaskLifecyclePendingMessage
            pending={state.pending}
            hasError={Boolean(state.error)}
            operation={operation}
          />
          {state.error && (
            <TaskLifecycleErrorMessage
              error={state.error}
              placement={placement}
              retryButtonRef={retryButtonRef}
              onRetry={retryLifecycleAction}
            />
          )}
        </div>
      )}

      <Dialog.Root
        open={deleteOpen}
        onOpenChange={(nextOpen) => {
          setDeleteOpen(nextOpen);
        }}
      >
        {portalContainerReady && (
          <Dialog.Portal container={portalContainer ?? undefined}>
            <Dialog.Overlay className="fixed inset-0 z-(--z-confirm-backdrop) bg-black/45" />
            <Dialog.Content
              ref={deleteDialogRef}
              role="alertdialog"
              onEscapeKeyDown={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
              onInteractOutside={(event) =>
                preventPrivateLayerDismissal(event, privateContentHidden)
              }
              onPointerDownOutside={(event) =>
                preventPrivateLayerDismissal(event, privateContentHidden)
              }
              onFocusOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const succeeded = deleteSucceededRef.current;
                deleteSucceededRef.current = false;
                if (succeeded) {
                  completeDeleteFocus();
                } else {
                  listFocus?.markRemovalDialogClosed(task.id);
                  if (!confirmPendingRef.current) listFocus?.cancelRemovalDeparture(task.id);
                  const opener = deleteOpenerRef.current;
                  if (!focusTargetSafely(opener)) {
                    queueMicrotask(() => requestFocus(() => deleteOpenerRef.current));
                  }
                }
              }}
              className="fixed left-1/2 top-1/2 z-(--z-confirm) w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
            >
              <Dialog.Title className="text-base font-semibold text-foreground">
                Move {task.key} to Trash?
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-sm text-muted-foreground">
                You can restore this task from the Undo message after it is moved to Trash.
              </Dialog.Description>
              {state.error && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {state.error}
                </p>
              )}
              {state.pending && (
                <output className="mt-3 block text-sm text-muted-foreground">
                  Moving task to Trash…
                </output>
              )}
              <div className="mt-6 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)}>
                  Cancel
                </Button>
                <Button
                  ref={confirmButtonRef}
                  type="button"
                  variant="destructive"
                  aria-disabled={state.pending}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  onClick={() => void confirmDelete()}
                >
                  {state.pending ? 'Moving…' : 'Move to Trash'}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </>
  );
}
