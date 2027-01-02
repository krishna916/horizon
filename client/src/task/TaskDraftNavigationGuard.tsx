/* eslint-disable react-refresh/only-export-components */
import { useBlocker } from '@tanstack/react-router';
import { Dialog } from 'radix-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import {
  findOpenModal,
  focusFirstInScope,
  focusTargetSafely,
  isValidFocusTarget,
} from '@/lib/focus';
import { cancelPendingLogoutNavigations } from '@/user/logoutNavigation';
import { useOptionalAuthSession } from '@/user/session/AuthSessionProvider';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';

export interface TaskDraftRegistration {
  id: string;
  kind: 'create' | 'field' | 'checklist';
  dirty: boolean;
  pending: boolean;
  save?: () => Promise<boolean>;
  discard: () => void;
}

interface DraftGuardApi {
  register: (registration: TaskDraftRegistration | null) => void;
  clear: (id: string) => void;
  requestAction: (
    action: () => void | Promise<void>,
    context?: { ownerId: number; taskId: number },
    options?: { afterDialogClose?: boolean }
  ) => void;
  bypass: (action: () => void | Promise<unknown>) => Promise<void>;
  handleEscape: (event: Event) => void;
  reset: () => void;
  isBlocked: boolean;
  dialogToken: object | null;
  isPending: boolean;
  blockedCreateTraversal: boolean;
}

const DraftGuardContext = createContext<DraftGuardApi | null>(null);
const activeTaskDraftGuards = new Set<() => void>();
const TASK_DRAFT_SCOPE_SELECTOR = '[data-task-draft-scope]';
const TASK_DRAFT_EDITABLE_SELECTOR =
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"]):not([type="hidden"]), textarea, select, [contenteditable="true"]';

interface DraftFocusTarget {
  readonly element: HTMLElement;
  readonly scope: HTMLElement | null;
  readonly allowAriaDisabled?: boolean;
}

function isEditableDraftControl(element: HTMLElement): boolean {
  if (element instanceof HTMLInputElement) {
    return !['button', 'submit', 'reset', 'image', 'hidden'].includes(element.type);
  }
  return (
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element.isContentEditable ||
    element.getAttribute('contenteditable') === 'true'
  );
}

function isChecklistReorderControl(element: HTMLElement): boolean {
  return element.matches('[data-checklist-move]');
}

function findNearestUsableChecklistMove(
  remembered: HTMLElement,
  scope: HTMLElement
): HTMLElement | null {
  const controls = Array.from(scope.querySelectorAll<HTMLElement>('[data-checklist-move]'));
  const rememberedIndex = controls.indexOf(remembered);
  let nearest: HTMLElement | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  controls.forEach((control, index) => {
    if (!isValidFocusTarget(control, scope)) return;
    const distance = Math.abs(index - rememberedIndex);
    if (distance < nearestDistance) {
      nearest = control;
      nearestDistance = distance;
    }
  });

  return nearest;
}

function resolveRememberedDraftFocusTarget(
  remembered: HTMLElement | null,
  rememberedScope: HTMLElement | null,
  rememberedIsReorderControl: boolean
): DraftFocusTarget | null {
  if (
    remembered &&
    rememberedScope &&
    (isEditableDraftControl(remembered) || rememberedIsReorderControl) &&
    isValidFocusTarget(remembered, rememberedScope)
  ) {
    return { element: remembered, scope: rememberedScope };
  }
  if (remembered && rememberedScope && rememberedIsReorderControl) {
    const nearestMove = findNearestUsableChecklistMove(remembered, rememberedScope);
    if (nearestMove) return { element: nearestMove, scope: rememberedScope };
  }
  return null;
}

function resolvePendingFieldSaveFocusTarget(
  scopes: HTMLElement[],
  registration: TaskDraftRegistration | null
): DraftFocusTarget | null {
  if (registration?.kind !== 'field' || !registration.pending) return null;
  for (const scope of scopes) {
    const saveButton = scope.querySelector<HTMLElement>('[data-task-draft-save]');
    if (saveButton && isValidFocusTarget(saveButton, scope, { allowAriaDisabled: true })) {
      return { element: saveButton, scope, allowAriaDisabled: true };
    }
  }
  return null;
}

function findFirstUsableScopedEditableFocusTarget(scopes: HTMLElement[]): DraftFocusTarget | null {
  for (const scope of scopes) {
    if (!isValidFocusTarget(scope, scope)) continue;
    for (const element of scope.querySelectorAll<HTMLElement>(TASK_DRAFT_EDITABLE_SELECTOR)) {
      if (isEditableDraftControl(element) && isValidFocusTarget(element, scope)) {
        return { element, scope };
      }
    }
  }
  return null;
}

function resolveTaskCloseFocusTarget(
  registration: TaskDraftRegistration | null
): DraftFocusTarget | null {
  const closeSelector =
    registration?.kind === 'create'
      ? '[aria-label="Close create task"]'
      : '[aria-label="Close task details"]';
  const closeButton = document.querySelector<HTMLElement>(closeSelector);
  return isValidFocusTarget(closeButton) ? { element: closeButton, scope: null } : null;
}

function resolveDraftFocusTarget(
  remembered: HTMLElement | null,
  registration: TaskDraftRegistration | null
): DraftFocusTarget | null {
  const rememberedScope = remembered?.closest<HTMLElement>(TASK_DRAFT_SCOPE_SELECTOR) ?? null;
  const rememberedIsReorderControl = remembered ? isChecklistReorderControl(remembered) : false;
  const rememberedTarget = resolveRememberedDraftFocusTarget(
    remembered,
    rememberedScope,
    rememberedIsReorderControl
  );
  if (rememberedTarget) return rememberedTarget;

  const scopes = Array.from(document.querySelectorAll<HTMLElement>(TASK_DRAFT_SCOPE_SELECTOR));
  const pendingSaveTarget = resolvePendingFieldSaveFocusTarget(scopes, registration);
  if (pendingSaveTarget) return pendingSaveTarget;

  const scopedEditableTarget = findFirstUsableScopedEditableFocusTarget(scopes);
  if (scopedEditableTarget) return scopedEditableTarget;

  const title = document.querySelector<HTMLElement>('[data-task-field-read="title"]');
  if (isValidFocusTarget(title)) return { element: title, scope: null };

  return resolveTaskCloseFocusTarget(registration);
}

export function discardActiveTaskDrafts(): void {
  activeTaskDraftGuards.forEach((discard) => discard());
}

export function TaskDraftNavigationGuard({ children }: { children: React.ReactNode }) {
  type QueuedAction = {
    action: () => void | Promise<void>;
    registrationId: string;
    generation: number;
    afterDialogClose: boolean;
  };
  const registrationRef = useRef<TaskDraftRegistration | null>(null);
  const lastFocusedDraftControlRef = useRef<HTMLElement | null>(null);
  const promptOpenerRef = useRef<HTMLElement | null>(null);
  const returnToDraftFieldRef = useRef(false);
  const closeBeforeContinueRef = useRef(false);
  const ownerRevision = useOptionalAuthSession()?.ownerRevision;
  const { portalContainer, privateContentHidden, portalContainerReady } = useSessionPrivatePortal();
  const ownerRevisionRef = useRef(ownerRevision);
  const registrationOwnerRevisionRef = useRef(ownerRevision);
  const registrationGenerationRef = useRef(0);
  const handledEscapeEventsRef = useRef(new WeakSet<Event>());
  const queuedActionRef = useRef<QueuedAction | null>(null);
  const actionAfterDialogCloseRef = useRef<(() => void | Promise<void>) | null>(null);
  const saveInProgressRef = useRef(false);
  const skipBlocker = useRef(false);
  const [registrationState, setRegistrationState] = useState<TaskDraftRegistration | null>(null);
  const previousRegistrationStateRef = useRef(registrationState);
  const [queuedAction, setQueuedAction] = useState<QueuedAction | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [closeBeforeContinue, setCloseBeforeContinue] = useState(false);

  useEffect(() => {
    const rememberEditableDraftControl = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        !target.closest(TASK_DRAFT_SCOPE_SELECTOR) ||
        (!isEditableDraftControl(target) && !isChecklistReorderControl(target))
      ) {
        return;
      }
      lastFocusedDraftControlRef.current = target;
    };
    document.addEventListener('focusin', rememberEditableDraftControl);
    return () => {
      document.removeEventListener('focusin', rememberEditableDraftControl);
      lastFocusedDraftControlRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const previous = previousRegistrationStateRef.current;
    previousRegistrationStateRef.current = registrationState;
    if (
      !previous?.pending ||
      !registrationState ||
      registrationState.id !== previous.id ||
      registrationState.pending ||
      !registrationState.dirty ||
      registrationState.kind !== 'field'
    ) {
      return;
    }

    const activeElement = document.activeElement;
    if (
      !(activeElement instanceof HTMLElement) ||
      !activeElement.matches('[data-task-draft-save]')
    ) {
      return;
    }

    const remembered = lastFocusedDraftControlRef.current;
    const scope = remembered?.closest<HTMLElement>(TASK_DRAFT_SCOPE_SELECTOR) ?? null;
    if (remembered && scope && isValidFocusTarget(remembered, scope)) {
      focusTargetSafely(remembered, scope);
    }
  }, [registrationState]);
  const shouldBlockNavigation = useCallback(
    () =>
      !skipBlocker.current &&
      registrationOwnerRevisionRef.current === ownerRevisionRef.current &&
      Boolean(registrationRef.current?.dirty || registrationRef.current?.pending),
    []
  );
  const blocker = useBlocker({
    shouldBlockFn: shouldBlockNavigation,
    enableBeforeUnload: () =>
      registrationOwnerRevisionRef.current === ownerRevisionRef.current &&
      Boolean(registrationRef.current?.dirty || registrationRef.current?.pending),
    withResolver: true,
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);

  useLayoutEffect(() => {
    const promptIsOpen =
      (!closeBeforeContinue && blocker.status === 'blocked') || queuedAction !== null;
    if (!saveFailed || !promptIsOpen) return;

    const dialogContent = document.querySelector<HTMLElement>(
      '[data-task-draft-navigation-dialog]'
    );
    const activeElement = document.activeElement;
    if (
      activeElement !== dialogContent &&
      activeElement !== document.body &&
      (activeElement instanceof HTMLElement ? activeElement.isConnected : Boolean(activeElement))
    ) {
      return;
    }

    const saveAndContinue =
      dialogContent?.querySelector<HTMLElement>('[data-task-draft-save-continue]') ?? null;
    if (isValidFocusTarget(saveAndContinue, dialogContent)) {
      focusTargetSafely(saveAndContinue, dialogContent);
    }
  }, [blocker.status, closeBeforeContinue, queuedAction, registrationState?.pending, saveFailed]);

  useEffect(() => {
    const discardDraft = () => {
      registrationRef.current?.discard();
      registrationRef.current = null;
      lastFocusedDraftControlRef.current = null;
      returnToDraftFieldRef.current = false;
      registrationGenerationRef.current += 1;
      queuedActionRef.current = null;
      actionAfterDialogCloseRef.current = null;
      setQueuedAction(null);
      closeBeforeContinueRef.current = false;
      setCloseBeforeContinue(false);
      setRegistrationState(null);
      setSaveFailed(false);
      if (blockerRef.current.status === 'blocked') blockerRef.current.reset();
    };
    activeTaskDraftGuards.add(discardDraft);
    return () => {
      activeTaskDraftGuards.delete(discardDraft);
    };
  }, []);

  useEffect(() => {
    if (ownerRevisionRef.current === ownerRevision) return;
    ownerRevisionRef.current = ownerRevision;
    registrationRef.current?.discard();
    registrationRef.current = null;
    lastFocusedDraftControlRef.current = null;
    returnToDraftFieldRef.current = false;
    registrationGenerationRef.current += 1;
    queuedActionRef.current = null;
    actionAfterDialogCloseRef.current = null;
    setQueuedAction(null);
    closeBeforeContinueRef.current = false;
    setCloseBeforeContinue(false);
    setRegistrationState(null);
    setSaveFailed(false);
    if (blockerRef.current.status === 'blocked') blockerRef.current.reset();
  }, [ownerRevision]);

  const register = useCallback((registration: TaskDraftRegistration | null) => {
    const previous = registrationRef.current;
    registrationRef.current = registration;
    if (previous?.id && previous.id !== registration?.id) {
      lastFocusedDraftControlRef.current = null;
    }
    if (!registration) lastFocusedDraftControlRef.current = null;
    if (registration) registrationOwnerRevisionRef.current = ownerRevisionRef.current;
    if (previous?.id !== registration?.id) {
      registrationGenerationRef.current += 1;
      if (
        !saveInProgressRef.current &&
        queuedActionRef.current &&
        registration?.id !== queuedActionRef.current.registrationId
      ) {
        queuedActionRef.current = null;
        setQueuedAction(null);
      }
    }
    if (
      previous?.id !== registration?.id ||
      previous?.kind !== registration?.kind ||
      previous?.dirty !== registration?.dirty ||
      previous?.pending !== registration?.pending
    ) {
      setRegistrationState(registration);
    }
    if (
      !registration?.dirty &&
      !registration?.pending &&
      blockerRef.current.status === 'blocked' &&
      !closeBeforeContinueRef.current
    ) {
      blockerRef.current.reset();
    }
  }, []);

  const clear = useCallback(
    (id: string) => {
      if (registrationRef.current?.id === id) register(null);
    },
    [register]
  );

  const bypass = useCallback(async (action: () => void | Promise<unknown>) => {
    skipBlocker.current = true;
    try {
      await action();
    } finally {
      skipBlocker.current = false;
    }
  }, []);

  const requestAction = useCallback(
    (
      action: () => void | Promise<void>,
      context?: { ownerId: number; taskId: number },
      options?: { afterDialogClose?: boolean }
    ) => {
      const active = registrationRef.current;
      const registrationMatchesContext =
        !context ||
        active?.id.startsWith(`field:${context.ownerId}:${context.taskId}:`) ||
        active?.id === `checklist:${context.ownerId}:${context.taskId}`;
      if (!registrationMatchesContext || (!active?.dirty && !active?.pending)) {
        void action();
        return;
      }
      if (queuedActionRef.current) return;
      const queued = {
        action,
        registrationId: active.id,
        generation: registrationGenerationRef.current,
        afterDialogClose: options?.afterDialogClose ?? false,
      };
      queuedActionRef.current = queued;
      setQueuedAction(queued);
      setSaveFailed(false);
    },
    []
  );

  const takeQueuedAction = useCallback((allowSavedDraftClear = false) => {
    const queued = queuedActionRef.current;
    queuedActionRef.current = null;
    setQueuedAction(null);
    if (
      queued &&
      ((registrationRef.current?.id === queued.registrationId &&
        registrationGenerationRef.current === queued.generation) ||
        (allowSavedDraftClear &&
          registrationRef.current === null &&
          registrationGenerationRef.current === queued.generation + 1))
    ) {
      actionAfterDialogCloseRef.current = queued.action;
    }
  }, []);

  const current = registrationState;
  const isPending = Boolean(current?.pending);
  const blockedCreateTraversal =
    blocker.status === 'blocked' &&
    isPending &&
    current?.kind === 'create' &&
    (blocker.action === 'BACK' || blocker.action === 'FORWARD') &&
    blocker.current !== undefined &&
    'create' in blocker.current.search &&
    blocker.current.search.create === true;
  const keepEditing = useCallback(() => {
    if (blocker.status === 'blocked' || queuedActionRef.current !== null) {
      returnToDraftFieldRef.current = true;
    }
    cancelPendingLogoutNavigations();
    setSaveFailed(false);
    queuedActionRef.current = null;
    actionAfterDialogCloseRef.current = null;
    setQueuedAction(null);
    if (blocker.status === 'blocked') blocker.reset();
  }, [blocker]);
  const keepEditingFromEscape = useCallback(
    (event: Event) => {
      if (handledEscapeEventsRef.current.has(event)) return;
      handledEscapeEventsRef.current.add(event);
      event.preventDefault();
      keepEditing();
    },
    [keepEditing]
  );
  const api = useMemo<DraftGuardApi>(
    () => ({
      register,
      clear,
      requestAction,
      bypass,
      handleEscape: keepEditingFromEscape,
      reset: () => {
        if (blocker.status === 'blocked') blocker.reset();
      },
      isBlocked: blocker.status === 'blocked',
      dialogToken: blocker.status === 'blocked' ? blocker.current : queuedAction,
      isPending,
      blockedCreateTraversal,
    }),
    [
      register,
      clear,
      requestAction,
      bypass,
      keepEditingFromEscape,
      blocker,
      queuedAction,
      isPending,
      blockedCreateTraversal,
    ]
  );

  async function discardAndProceed() {
    const active = registrationRef.current;
    const queuedAction = queuedActionRef.current;
    const queuedActionIsCurrent = Boolean(
      queuedAction &&
      active?.id === queuedAction.registrationId &&
      registrationGenerationRef.current === queuedAction.generation
    );
    queuedActionRef.current = null;
    setQueuedAction(null);
    active?.discard();
    setSaveFailed(false);
    registrationRef.current = null;
    lastFocusedDraftControlRef.current = null;
    setRegistrationState(null);
    if (queuedAction && queuedActionIsCurrent) {
      actionAfterDialogCloseRef.current = queuedAction.action;
    }
    if (blocker.status === 'blocked') {
      const queuedAfterClose = actionAfterDialogCloseRef.current;
      actionAfterDialogCloseRef.current = async () => {
        await queuedAfterClose?.();
        const currentBlocker = blockerRef.current;
        if (currentBlocker.status === 'blocked') await currentBlocker.proceed();
      };
      closeBeforeContinueRef.current = true;
      setCloseBeforeContinue(true);
    }
  }

  async function saveAndProceed() {
    if (saveInProgressRef.current) return;
    const active = registrationRef.current;
    if (!active?.save) return;
    saveInProgressRef.current = true;
    const activeId = active.id;
    const generation = registrationGenerationRef.current;
    const originalProceed = blockerRef.current.proceed;
    try {
      const saved = await active.save();
      const registrationIsCurrent =
        registrationRef.current?.id === activeId &&
        registrationGenerationRef.current === generation;
      const queuedSaveClearedDraft =
        saved &&
        queuedActionRef.current?.registrationId === activeId &&
        queuedActionRef.current.generation === generation &&
        registrationRef.current === null &&
        registrationGenerationRef.current === generation + 1;
      if (!registrationIsCurrent && !queuedSaveClearedDraft) {
        return;
      }
      const currentBlocker = blockerRef.current;
      if (!saved) {
        if (currentBlocker.status === 'blocked' || queuedActionRef.current) setSaveFailed(true);
        return;
      }
      setSaveFailed(false);
      if (queuedActionRef.current) takeQueuedAction(true);
      registrationRef.current = null;
      lastFocusedDraftControlRef.current = null;
      setRegistrationState(null);
      if (currentBlocker.status === 'blocked') {
        if (currentBlocker.proceed === originalProceed) {
          const queuedAfterClose = actionAfterDialogCloseRef.current;
          actionAfterDialogCloseRef.current = async () => {
            await queuedAfterClose?.();
            const latestBlocker = blockerRef.current;
            if (latestBlocker.status !== 'blocked') return;
            if (latestBlocker.proceed === originalProceed) await latestBlocker.proceed();
            else latestBlocker.reset();
          };
          closeBeforeContinueRef.current = true;
          setCloseBeforeContinue(true);
        } else {
          currentBlocker.reset();
        }
      }
    } finally {
      saveInProgressRef.current = false;
    }
  }

  return (
    <DraftGuardContext.Provider value={api}>
      {children}
      <Dialog.Root
        open={(!closeBeforeContinue && blocker.status === 'blocked') || queuedAction !== null}
      >
        {portalContainerReady && (
          <Dialog.Portal container={portalContainer ?? undefined}>
            <Dialog.Overlay
              data-testid="task-draft-navigation-backdrop"
              className="fixed inset-0 z-(--z-dialog-backdrop) bg-black/45"
              onPointerDown={(event) => event.preventDefault()}
            />
            <Dialog.Content
              role="alertdialog"
              aria-describedby="task-draft-description"
              data-task-draft-navigation-dialog
              onOpenAutoFocus={() => {
                promptOpenerRef.current =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
              }}
              onKeyDownCapture={(event) => {
                if (event.key === 'Escape' && !privateContentHidden) {
                  keepEditingFromEscape(event.nativeEvent);
                }
              }}
              onCloseAutoFocus={(event) => {
                const dialogContent = event.currentTarget as HTMLElement;
                const promptOpener = promptOpenerRef.current;
                promptOpenerRef.current = null;
                const returnToDraftField = returnToDraftFieldRef.current;
                returnToDraftFieldRef.current = false;
                const pendingAction = actionAfterDialogCloseRef.current;
                const runPendingAction = () => {
                  if (pendingAction) {
                    queueMicrotask(() => {
                      void bypass(pendingAction).finally(() => {
                        if (actionAfterDialogCloseRef.current === pendingAction) {
                          actionAfterDialogCloseRef.current = null;
                        }
                        closeBeforeContinueRef.current = false;
                        setCloseBeforeContinue(false);
                      });
                    });
                  }
                };
                if (returnToDraftField) {
                  const target = resolveDraftFocusTarget(
                    lastFocusedDraftControlRef.current,
                    registrationRef.current
                  );
                  if (target) {
                    event.preventDefault();
                    focusTargetSafely(target.element, target.scope, {
                      allowAriaDisabled: target.allowAriaDisabled,
                    });
                    runPendingAction();
                    return;
                  }
                }
                const activeModal = findOpenModal(dialogContent);
                if (activeModal) {
                  event.preventDefault();
                  if (!activeModal.contains(document.activeElement)) focusFirstInScope(activeModal);
                  runPendingAction();
                  return;
                }

                if (pendingAction) {
                  event.preventDefault();
                  if (!activeModal && isValidFocusTarget(promptOpener)) {
                    focusTargetSafely(promptOpener);
                  }
                  runPendingAction();
                  return;
                }

                const activeElement = document.activeElement;
                if (
                  activeElement instanceof HTMLElement &&
                  activeElement !== document.body &&
                  !dialogContent.contains(activeElement) &&
                  isValidFocusTarget(activeElement)
                ) {
                  runPendingAction();
                  return;
                }

                const fallback = document.querySelector<HTMLButtonElement>(
                  '[data-shell-navigation-trigger]'
                );
                if (isValidFocusTarget(fallback)) {
                  event.preventDefault();
                  focusTargetSafely(fallback);
                }
                runPendingAction();
              }}
              onEscapeKeyDown={(event) => {
                if (!preventPrivateLayerDismissal(event, privateContentHidden)) {
                  keepEditingFromEscape(event);
                }
              }}
              onInteractOutside={(event) =>
                preventPrivateLayerDismissal(event, privateContentHidden)
              }
              onPointerDownOutside={(event) =>
                preventPrivateLayerDismissal(event, privateContentHidden)
              }
              onFocusOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
              className="fixed left-1/2 top-1/2 z-(--z-dialog) w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
            >
              <Dialog.Title className="text-base font-semibold text-foreground">
                {isPending
                  ? current?.kind === 'create'
                    ? 'Creating task…'
                    : current?.kind === 'checklist'
                      ? 'Saving checklist…'
                      : 'Saving field…'
                  : 'Discard draft?'}
              </Dialog.Title>
              <Dialog.Description
                id="task-draft-description"
                className="mt-2 text-sm text-muted-foreground"
              >
                {isPending
                  ? 'Your changes are being saved. Stay here while the request finishes.'
                  : saveFailed
                    ? current?.kind === 'checklist'
                      ? 'Could not save this checklist. Your draft is still here. Try saving again.'
                      : 'Could not save this field. Your draft is still here. Try saving again.'
                    : 'Your task draft has unsaved changes.'}
              </Dialog.Description>
              <div
                role="group"
                aria-label="Draft actions"
                className="mt-6 flex flex-wrap justify-end gap-2"
              >
                {isPending ? (
                  <Button type="button" variant="outline" onClick={keepEditing}>
                    Stay here
                  </Button>
                ) : (
                  <>
                    <Button type="button" variant="outline" onClick={keepEditing}>
                      Keep editing
                    </Button>
                    {(current?.kind === 'field' || current?.kind === 'checklist') &&
                      current.save && (
                        <Button
                          type="button"
                          variant="outline"
                          data-task-draft-save-continue
                          onClick={() => void saveAndProceed()}
                        >
                          Save and continue
                        </Button>
                      )}
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={() => void discardAndProceed()}
                    >
                      {current?.kind === 'field'
                        ? 'Discard and continue'
                        : current?.kind === 'checklist'
                          ? 'Discard checklist draft'
                          : 'Discard draft'}
                    </Button>
                  </>
                )}
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </DraftGuardContext.Provider>
  );
}

export function useTaskDraftGuard(): DraftGuardApi | null {
  return useContext(DraftGuardContext);
}
