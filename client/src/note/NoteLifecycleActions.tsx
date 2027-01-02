import { Archive, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import { Dialog, DropdownMenu } from 'radix-ui';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';
import { useNoteFocus } from './NoteFocusContext';
import { useNoteLifecycle } from './NoteLifecycleProvider';
import type { NoteLifecycleOperation, NoteLifecycleTarget } from './types';

interface NoteLifecycleActionsProps {
  readonly target: NoteLifecycleTarget;
  readonly placement: 'card' | 'list' | 'editor';
  readonly label: string;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly requestPending?: boolean;
  readonly onExecute?: (
    operation: NoteLifecycleOperation,
    target: NoteLifecycleTarget
  ) => Promise<void>;
  readonly onRetry?: (
    operation: NoteLifecycleOperation,
    target: NoteLifecycleTarget
  ) => Promise<boolean>;
}

function noteIdIn(element: Element | null): number | null {
  if (!(element instanceof HTMLElement)) return null;
  const noteRow = element.matches('[data-note-id]')
    ? element
    : element.querySelector<HTMLElement>('[data-note-id]');
  const noteId = noteRow?.dataset.noteId;
  return noteId && /^[1-9]\d*$/.test(noteId) ? Number(noteId) : null;
}

function captureCandidateNoteIds(trigger: HTMLElement | null): number[] {
  const nearestRow = trigger?.closest<HTMLElement>('[data-note-row]');
  const row = nearestRow?.parentElement?.closest<HTMLElement>('[data-note-row]') ?? nearestRow;
  const following = noteIdIn(row?.nextElementSibling ?? null);
  const preceding = noteIdIn(row?.previousElementSibling ?? null);
  return [following, preceding].filter((noteId): noteId is number => noteId !== null);
}

function actionIsOwned(origin: Element | null): boolean {
  const activeElement = document.activeElement;
  return (
    activeElement === origin ||
    (activeElement === document.body && origin !== null && !origin.isConnected)
  );
}

export function NoteLifecycleActions({
  target,
  placement,
  label,
  disabled: disabledByCaller = false,
  pending: pendingByCaller = false,
  requestPending: requestPendingByCaller = false,
  onExecute,
  onRetry,
}: NoteLifecycleActionsProps) {
  const lifecycle = useNoteLifecycle();
  const noteFocus = useNoteFocus();
  const { request } = useFocusHandoff();
  const { portalContainer, portalContainerReady, privateContentHidden } = useSessionPrivatePortal();
  const { ownerId } = lifecycle;
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [localPending, setLocalPending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const actionPendingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const deleteOpenRef = useRef(false);
  const focusDestinationRef = useRef<readonly number[]>([]);
  const deleteOriginRef = useRef<Element | null>(null);
  const deleteSucceededRef = useRef(false);
  const state = lifecycle.stateFor(ownerId, target.id);
  const archived = target.archivedAt !== null;
  const operation = archived ? 'restore' : 'archive';
  const pending = state.pending || localPending || pendingByCaller;
  const deletePending = state.pending || localPending;
  const requestPending = state.pending || localPending || requestPendingByCaller;
  const blocked = state.recoveryRequired || disabledByCaller;
  const canRetryUnconfirmedEditorDelete =
    placement === 'editor' && state.outcomeUnknown && state.retryOperation === 'delete';
  const retryBlocked =
    state.recoveryRequired || (disabledByCaller && !canRetryUnconfirmedEditorDelete);
  const retryPending =
    state.pending || localPending || (pendingByCaller && !canRetryUnconfirmedEditorDelete);
  const editorRouteOwnsDeleteFocus = placement === 'editor' && onExecute !== undefined;
  const buttonPendingClass = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

  function beginDeleteDialog() {
    if (blocked || actionPendingRef.current) return;
    focusDestinationRef.current = captureCandidateNoteIds(triggerRef.current);
    deleteOriginRef.current = null;
    deleteSucceededRef.current = false;
    deleteOpenRef.current = true;
    setDeleteOpen(true);
  }

  async function execute(action: NoteLifecycleOperation) {
    if (blocked || pending || actionPendingRef.current) return;
    const focusDestination = captureCandidateNoteIds(triggerRef.current);
    const origin = triggerRef.current;
    actionPendingRef.current = true;
    setLocalPending(true);
    try {
      if (onExecute) {
        await onExecute(action, target);
      } else if (await lifecycle.run(ownerId, target, action)) {
        noteFocus?.requestRemovalFocus(focusDestination, origin);
      }
    } finally {
      actionPendingRef.current = false;
      setLocalPending(false);
    }
  }

  async function confirmDelete() {
    if (blocked || pending || actionPendingRef.current) return;
    const triggerOrigin = triggerRef.current;
    actionPendingRef.current = true;
    deleteOriginRef.current = document.activeElement;
    setLocalPending(true);
    try {
      if (onExecute) {
        await onExecute('delete', target);
        deleteSucceededRef.current = placement === 'editor' && !triggerRef.current?.isConnected;
        changeDeleteOpen(false);
      } else if (await lifecycle.run(ownerId, target, 'delete')) {
        deleteSucceededRef.current = true;
        if (deleteOpenRef.current) {
          changeDeleteOpen(false);
        } else if (!editorRouteOwnsDeleteFocus) {
          const origin = triggerOrigin?.isConnected ? triggerOrigin : deleteOriginRef.current;
          noteFocus?.requestRemovalFocus(focusDestinationRef.current, origin);
        }
      }
    } finally {
      actionPendingRef.current = false;
      setLocalPending(false);
    }
  }

  async function retryLifecycleAction() {
    if (retryBlocked || retryPending || actionPendingRef.current) return;
    const retryOperation = state.retryOperation;
    if (!retryOperation) return;

    const origin = triggerRef.current;
    focusDestinationRef.current = captureCandidateNoteIds(origin);
    actionPendingRef.current = true;
    setLocalPending(true);
    request(() => triggerRef.current);

    try {
      let succeeded: boolean;
      if (placement === 'editor' && onRetry && retryOperation !== 'delete') {
        succeeded = await onRetry(retryOperation, state.retryTarget ?? target);
      } else {
        const retryResult = await state.retry();
        succeeded = retryResult !== null && retryResult !== false;
      }

      if (!succeeded) {
        if (document.activeElement === triggerRef.current) {
          request(() => retryRef.current);
        }
      } else if (placement !== 'editor' && actionIsOwned(origin)) {
        noteFocus?.requestRemovalFocus(focusDestinationRef.current, origin);
      }
    } finally {
      actionPendingRef.current = false;
      setLocalPending(false);
    }
  }

  async function checkNoteStatus() {
    if (!state.recoveryRequired || pending || actionPendingRef.current) return;
    actionPendingRef.current = true;
    setLocalPending(true);
    try {
      await state.checkStatus();
    } finally {
      actionPendingRef.current = false;
      setLocalPending(false);
    }
  }

  function cancelDelete() {
    if (deletePending || actionPendingRef.current) return;
    changeDeleteOpen(false);
  }

  function changeDeleteOpen(nextOpen: boolean) {
    deleteOpenRef.current = nextOpen;
    setDeleteOpen(nextOpen);
  }

  function changeMenuOpen(nextOpen: boolean) {
    if (nextOpen && (blocked || pending || actionPendingRef.current)) return;
    setMenuOpen(nextOpen);
  }

  const actions = (
    <>
      {placement === 'editor' ? (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            aria-disabled={pending || blocked || undefined}
            className={buttonPendingClass}
            onClick={() => void execute(operation)}
          >
            {archived ? (
              <RotateCcw aria-hidden="true" className="mr-2 size-4" />
            ) : (
              <Archive aria-hidden="true" className="mr-2 size-4" />
            )}
            {archived ? 'Restore from Archive' : 'Archive'}
          </Button>
          <DropdownMenu.Root open={menuOpen} onOpenChange={changeMenuOpen}>
            <DropdownMenu.Trigger asChild>
              <Button
                ref={triggerRef}
                type="button"
                data-session-focus-key="notes-more-actions"
                variant="outline"
                size="icon"
                aria-disabled={pending || blocked || undefined}
                className={buttonPendingClass}
                aria-label={`More actions for ${label}`}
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
                  className="z-(--z-menu) min-w-40 rounded-md border border-border bg-background p-1 text-sm text-foreground shadow-md"
                >
                  <DropdownMenu.Item
                    onSelect={beginDeleteDialog}
                    className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-destructive outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                    Move to Trash
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            )}
          </DropdownMenu.Root>
        </div>
      ) : (
        <DropdownMenu.Root open={menuOpen} onOpenChange={changeMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              data-session-focus-key="notes-more-actions"
              variant="ghost"
              size="icon"
              aria-label={`More actions for ${label}`}
              aria-disabled={pending || blocked || undefined}
              className={`size-8 shrink-0 ${buttonPendingClass}`}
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
                className="z-(--z-menu) min-w-40 rounded-md border border-border bg-background p-1 text-sm text-foreground shadow-md"
              >
                <DropdownMenu.Item
                  onSelect={() => void execute(operation)}
                  className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {archived ? 'Restore' : 'Archive'}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={beginDeleteDialog}
                  className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-destructive outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  Move to Trash
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          )}
        </DropdownMenu.Root>
      )}

      {(requestPending || blocked || state.error) && (
        <output className="sr-only" aria-live="polite">
          {requestPending ? 'Saving note action…' : null}
        </output>
      )}
      {state.error && (
        <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          <p>{state.error}</p>
          {state.retryOperation && (
            <Button
              ref={retryRef}
              type="button"
              variant="outline"
              size="sm"
              aria-disabled={retryPending || retryBlocked || undefined}
              className={buttonPendingClass}
              onClick={() => void retryLifecycleAction()}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {state.recoveryRequired && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={pending || undefined}
          className={buttonPendingClass}
          onClick={() => void checkNoteStatus()}
        >
          Check note status
        </Button>
      )}

      <Dialog.Root open={deleteOpen} onOpenChange={changeDeleteOpen}>
        {portalContainerReady && (
          <Dialog.Portal container={portalContainer ?? undefined}>
            <Dialog.Overlay className="fixed inset-0 z-(--z-confirm-backdrop) bg-black/45" />
            <Dialog.Content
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
                if (deleteSucceededRef.current) {
                  deleteSucceededRef.current = false;
                  if (!editorRouteOwnsDeleteFocus) {
                    noteFocus?.requestRemovalFocus(
                      focusDestinationRef.current,
                      deleteOriginRef.current
                    );
                  }
                } else if (triggerRef.current?.isConnected) {
                  triggerRef.current.focus();
                }
              }}
              className="fixed left-1/2 top-1/2 z-(--z-confirm) w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
            >
              <Dialog.Title className="text-base font-semibold text-foreground">
                {placement === 'editor' ? 'Move note to Trash?' : `Move ${label} to Trash?`}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-sm text-muted-foreground">
                {placement === 'editor'
                  ? 'This note and its contents remain recoverable from Trash.'
                  : 'You can restore this note from the Undo message after it is moved to Trash.'}
              </Dialog.Description>
              {state.error && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {state.error}
                </p>
              )}
              {deletePending && (
                <output className="mt-3 block text-sm text-muted-foreground">
                  Moving note to Trash…
                </output>
              )}
              <div className="mt-6 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  aria-disabled={deletePending || undefined}
                  className={buttonPendingClass}
                  onClick={cancelDelete}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  aria-disabled={pending || blocked || undefined}
                  className={buttonPendingClass}
                  onClick={() => void confirmDelete()}
                >
                  {deletePending ? 'Moving…' : 'Move to Trash'}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </>
  );

  return placement === 'card' ? (
    <div className="absolute right-2 top-2 z-(--z-raised)">{actions}</div>
  ) : (
    <div className="flex shrink-0 flex-col items-end gap-1">{actions}</div>
  );
}
