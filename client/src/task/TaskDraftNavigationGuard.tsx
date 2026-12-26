/* eslint-disable react-refresh/only-export-components */
import { useBlocker } from '@tanstack/react-router';
import { Dialog } from 'radix-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  const ownerRevision = useOptionalAuthSession()?.ownerRevision;
  const ownerRevisionRef = useRef(ownerRevision);
  const registrationOwnerRevisionRef = useRef(ownerRevision);
  const registrationGenerationRef = useRef(0);
  const handledEscapeEventsRef = useRef(new WeakSet<Event>());
  const queuedActionRef = useRef<QueuedAction | null>(null);
  const actionAfterDialogCloseRef = useRef<(() => void | Promise<void>) | null>(null);
  const saveInProgressRef = useRef(false);
  const skipBlocker = useRef(false);
  const [registrationState, setRegistrationState] = useState<TaskDraftRegistration | null>(null);
  const [queuedAction, setQueuedAction] = useState<QueuedAction | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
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

  useEffect(() => {
    const discardDraft = () => {
      registrationRef.current?.discard();
      registrationRef.current = null;
      registrationGenerationRef.current += 1;
      queuedActionRef.current = null;
      actionAfterDialogCloseRef.current = null;
      setQueuedAction(null);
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
    registrationGenerationRef.current += 1;
    queuedActionRef.current = null;
    actionAfterDialogCloseRef.current = null;
    setQueuedAction(null);
    setRegistrationState(null);
    setSaveFailed(false);
    if (blockerRef.current.status === 'blocked') blockerRef.current.reset();
  }, [ownerRevision]);

  const register = useCallback((registration: TaskDraftRegistration | null) => {
    const previous = registrationRef.current;
    registrationRef.current = registration;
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
    if (!registration?.dirty && !registration?.pending && blockerRef.current.status === 'blocked') {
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
      if (queued.afterDialogClose) actionAfterDialogCloseRef.current = queued.action;
      else void queued.action();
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
    setRegistrationState(null);
    if (blocker.status === 'blocked') blocker.proceed();
    if (queuedAction && queuedActionIsCurrent) {
      if (queuedAction.afterDialogClose) actionAfterDialogCloseRef.current = queuedAction.action;
      else void queuedAction.action();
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
      setRegistrationState(null);
      if (currentBlocker.status === 'blocked') {
        if (currentBlocker.proceed === originalProceed) currentBlocker.proceed();
        else currentBlocker.reset();
      }
    } finally {
      saveInProgressRef.current = false;
    }
  }

  return (
    <DraftGuardContext.Provider value={api}>
      {children}
      <Dialog.Root open={blocker.status === 'blocked' || queuedAction !== null}>
        <Dialog.Portal>
          <Dialog.Overlay
            data-testid="task-draft-navigation-backdrop"
            className="fixed inset-0 z-[100] bg-black/45"
          />
          <Dialog.Content
            role="alertdialog"
            aria-describedby="task-draft-description"
            onKeyDownCapture={(event) => {
              if (event.key === 'Escape') keepEditingFromEscape(event.nativeEvent);
            }}
            onCloseAutoFocus={(event) => {
              const dialogContent = event.currentTarget as HTMLElement;
              const pendingAction = actionAfterDialogCloseRef.current;
              actionAfterDialogCloseRef.current = null;
              const runPendingAction = () => {
                if (pendingAction) queueMicrotask(() => void pendingAction());
              };
              const activeModal = findOpenModal(dialogContent);
              if (activeModal) {
                event.preventDefault();
                if (!activeModal.contains(document.activeElement)) focusFirstInScope(activeModal);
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
              keepEditingFromEscape(event);
            }}
            className="fixed left-1/2 top-1/2 z-[101] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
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
                  {(current?.kind === 'field' || current?.kind === 'checklist') && current.save && (
                    <Button type="button" variant="outline" onClick={() => void saveAndProceed()}>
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
      </Dialog.Root>
    </DraftGuardContext.Provider>
  );
}

export function useTaskDraftGuard(): DraftGuardApi | null {
  return useContext(DraftGuardContext);
}
