import { Archive, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { useContext, useRef, useState } from 'react';
import { focusTargetSafely } from '@/lib/focus';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { Button } from '@/components/ui/button';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { useTaskLifecycle } from './TaskLifecycleProvider';
import { TaskListFocusContext } from './TaskListFocusContext';
import type { TaskSummary } from './types';

interface TaskLifecycleActionsProps {
  readonly task: TaskSummary;
  readonly userId: number;
  readonly placement: 'row' | 'header';
  readonly onDeleted?: () => void;
}

export function TaskLifecycleActions({
  task,
  userId,
  placement,
  onDeleted,
}: TaskLifecycleActionsProps) {
  const lifecycle = useTaskLifecycle();
  const draftGuard = useTaskDraftGuard();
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
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  const actionPendingRef = useRef(false);
  const confirmPendingRef = useRef(false);
  const menuOpenRef = useRef(false);
  const menuOpeningDeleteRef = useRef(false);
  const deleteSucceededRef = useRef(false);
  const deleteOpenerRef = useRef<HTMLButtonElement | null>(null);
  const lifecycleActionRef = placement === 'row' ? rowTriggerRef : archiveButtonRef;

  function canHandOffFromCurrentAction(startingElement: Element | null): boolean {
    const activeElement = document.activeElement;
    return (
      activeElement === lifecycleActionRef.current ||
      activeElement === document.body ||
      activeElement === startingElement
    );
  }

  async function runLifecycleAction(
    run: () => Promise<boolean> = () => lifecycle.run(userId, task, operation)
  ): Promise<void> {
    if (actionPendingRef.current || state.pending) return;

    actionPendingRef.current = true;
    const startingElement = document.activeElement;
    const startingListControl =
      startingElement instanceof HTMLElement && startingElement.closest('[data-task-row]')
        ? startingElement
        : rowTriggerRef.current;
    const departure =
      placement === 'row' ? listFocus?.captureDeparture(task.id, startingListControl) : undefined;
    try {
      const succeeded = await run();
      if (succeeded && departure && canHandOffFromCurrentAction(startingElement)) {
        departure();
      } else if (!succeeded && placement === 'row' && document.activeElement === document.body) {
        requestFocus(() => rowTriggerRef.current);
      }
    } finally {
      actionPendingRef.current = false;
    }
  }

  function requestLifecycleAction() {
    if (actionPendingRef.current || state.pending) return;
    if (draftGuard) {
      draftGuard.requestAction(runLifecycleAction, actionContext);
    } else {
      void runLifecycleAction();
    }
  }

  function retryLifecycleAction() {
    if (actionPendingRef.current || state.pending) return;
    requestFocus(() => lifecycleActionRef.current);
    void runLifecycleAction(state.retry);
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
    const activeElement = document.activeElement;
    const remainsInDeleteFlow =
      activeElement === document.body ||
      activeElement === deleteOpenerRef.current ||
      (activeElement instanceof HTMLElement && deleteDialogRef.current?.contains(activeElement));
    if (remainsInDeleteFlow) {
      listFocus.markRemovalDialogClosed(task.id);
      listFocus.requestRemovalDeparture(task.id);
    } else {
      listFocus.cancelRemovalDeparture(task.id);
    }
  }

  function requestDelete() {
    if (actionPendingRef.current || state.pending) return;
    if (draftGuard) draftGuard.requestAction(openDeleteDialog, actionContext);
    else openDeleteDialog();
  }

  async function confirmDelete() {
    if (confirmPendingRef.current || state.pending) return;
    confirmPendingRef.current = true;
    try {
      const deleted = await lifecycle.run(userId, task, 'delete');
      if (deleted) {
        deleteSucceededRef.current = true;
        setDeleteOpen(false);
        onDeleted?.();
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
      size={placement === 'header' ? 'icon' : 'sm'}
      aria-label={placement === 'header' ? 'Move to Trash' : undefined}
      aria-disabled={state.pending}
      onClick={requestDelete}
      className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
    >
      {placement === 'header' ? (
        <Trash2 aria-hidden="true" className="size-4" />
      ) : (
        <span>Move to Trash</span>
      )}
    </Button>
  );

  return (
    <>
      {placement === 'row' ? (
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
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              onCloseAutoFocus={(event) => {
                if (menuOpeningDeleteRef.current) {
                  event.preventDefault();
                  menuOpeningDeleteRef.current = false;
                }
              }}
              className="z-50 min-w-40 rounded-md border border-border bg-background p-1 text-sm text-foreground shadow-md"
            >
              <DropdownMenu.Item
                onSelect={requestLifecycleAction}
                className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 outline-none focus:bg-muted"
              >
                {archived ? 'Restore' : 'Archive'}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={requestDelete}
                className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-destructive outline-none focus:bg-muted"
              >
                Move to Trash
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          {archiveButton}
          {deleteButton}
        </div>
      )}

      {(state.pending || state.error) && (
        <div className="sr-only" aria-live="polite">
          {state.pending ? (operation === 'archive' ? 'Archiving task…' : 'Restoring task…') : null}
        </div>
      )}
      {state.error && (
        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          <p>{state.error}</p>
          <Button type="button" variant="outline" size="sm" onClick={retryLifecycleAction}>
            Retry
          </Button>
        </div>
      )}

      <Dialog.Root
        open={deleteOpen}
        onOpenChange={(nextOpen) => {
          setDeleteOpen(nextOpen);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[110] bg-black/45" />
          <Dialog.Content
            ref={deleteDialogRef}
            role="alertdialog"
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
            className="fixed left-1/2 top-1/2 z-[111] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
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
      </Dialog.Root>
    </>
  );
}
