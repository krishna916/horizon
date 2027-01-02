/* eslint-disable react-refresh/only-export-components */
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';
import { taskApi } from './api';
import type { TaskDetail, TaskSummary } from './types';

interface CompletionIntent {
  userId: number;
  taskId: number;
  taskKey: string;
  unfinishedCount: number;
}

export interface TaskCompletionGateState {
  readonly requestToggle: (
    trigger?: HTMLElement,
    onAccepted?: () => void,
    completedNow?: boolean
  ) => boolean;
  readonly checking: boolean;
  readonly error: string | null;
  readonly retry: (onAccepted?: () => void, completedNow?: boolean) => boolean;
  readonly unfinishedCount: number | null;
  readonly confirm: () => void;
  readonly cancel: () => void;
  readonly restoreFocus: () => void;
}

export function TaskCompletionGateControls({
  taskKey,
  gate,
  onRetry,
}: {
  readonly taskKey: string;
  readonly gate: TaskCompletionGateState;
  readonly onRetry?: () => void;
}) {
  return (
    <>
      {gate.checking && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          Checking checklist…
        </p>
      )}
      {gate.error && (
        <div role="alert" className="mt-2 flex items-center gap-2 text-xs text-destructive">
          <span>{gate.error}</span>
          <button
            type="button"
            onClick={() => (onRetry ?? gate.retry)()}
            className="underline underline-offset-2"
          >
            Retry checklist check
          </button>
        </div>
      )}
      <TaskCompletionGateDialog
        taskKey={taskKey}
        unfinishedCount={gate.unfinishedCount}
        onConfirm={gate.confirm}
        onCancel={gate.cancel}
        onRestoreFocus={gate.restoreFocus}
      />
    </>
  );
}

export function useTaskCompletionGate(
  userId: number,
  task: TaskSummary,
  completed: boolean,
  proceed: (fromConfirmation: boolean) => void
): TaskCompletionGateState {
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<CompletionIntent | null>(null);
  const sequence = useRef(0);
  const checkingRef = useRef(false);
  const mounted = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreFocusOnCloseRef = useRef(false);
  const { request: requestFocus } = useFocusHandoff();
  const latest = useRef({ userId, task, completed, proceed });
  const identity = useRef({ userId, taskId: task.id });

  const proceedCompletion = useCallback(
    (current: typeof latest.current, fromConfirmation: boolean) => {
      latest.current = { ...latest.current, completed: !current.completed };
      current.proceed(fromConfirmation);
    },
    []
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
    };
  }, []);

  useEffect(() => {
    latest.current = { userId, task, completed, proceed };
  }, [completed, proceed, task, userId]);

  useEffect(() => {
    if (identity.current.userId === userId && identity.current.taskId === task.id) return;
    identity.current = { userId, taskId: task.id };
    sequence.current += 1;
    checkingRef.current = false;
    setChecking(false);
    setError(null);
    setConfirmation(null);
    openerRef.current = null;
    restoreFocusOnCloseRef.current = false;
  }, [task.id, userId]);

  const requestToggle = useCallback(
    (trigger?: HTMLElement, onAccepted?: () => void, completedNow?: boolean) => {
      if (checkingRef.current) return false;
      if (trigger) openerRef.current = trigger;
      const current = { ...latest.current, completed: completedNow ?? latest.current.completed };
      const requestId = ++sequence.current;
      if (current.completed) {
        onAccepted?.();
        setChecking(false);
        setError(null);
        setConfirmation(null);
        proceedCompletion(current, false);
        openerRef.current = null;
        return true;
      }

      checkingRef.current = true;
      onAccepted?.();
      setChecking(true);
      setError(null);
      setConfirmation(null);
      void taskApi
        .get(current.task.id)
        .then(({ data }) => {
          if (!mounted.current || sequence.current !== requestId) return;
          const active = latest.current;
          if (active.userId !== current.userId || active.task.id !== current.task.id) return;
          queryClient.setQueryData<TaskDetail>(
            ['tasks', current.userId, 'detail', current.task.id],
            (cached) => (cached ? { ...cached, checklist: data.checklist } : data)
          );
          checkingRef.current = false;
          setChecking(false);
          if (latest.current.completed) return;
          const unfinishedCount = data.checklist.filter((item) => item.completedAt === null).length;
          if (unfinishedCount === 0) {
            proceedCompletion(latest.current, false);
            openerRef.current = null;
            return;
          }
          setConfirmation({
            userId: current.userId,
            taskId: current.task.id,
            taskKey: current.task.key,
            unfinishedCount,
          });
        })
        .catch(() => {
          if (!mounted.current || sequence.current !== requestId) return;
          checkingRef.current = false;
          setChecking(false);
          setError('Could not check checklist items.');
        });
      return true;
    },
    [proceedCompletion, queryClient]
  );

  const retryChecklistCheck = useCallback(
    (onAccepted?: () => void, completedNow?: boolean) => {
      const accepted = requestToggle(undefined, onAccepted, completedNow);
      if (!accepted) return false;
      const opener = openerRef.current;
      if (opener) requestFocus(() => opener);
      return true;
    },
    [requestFocus, requestToggle]
  );

  const cancel = useCallback(() => {
    restoreFocusOnCloseRef.current = true;
    sequence.current += 1;
    checkingRef.current = false;
    setChecking(false);
    setError(null);
    setConfirmation(null);
  }, []);

  const restoreFocus = useCallback(() => {
    if (!restoreFocusOnCloseRef.current) return;
    restoreFocusOnCloseRef.current = false;
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener) {
      // Radix removes its aria-hidden siblings after this callback returns.
      queueMicrotask(() => requestFocus(() => opener));
    }
  }, [requestFocus]);

  const confirm = useCallback(() => {
    const intent = confirmation;
    const current = latest.current;
    setConfirmation(null);
    if (
      !intent ||
      intent.userId !== current.userId ||
      intent.taskId !== current.task.id ||
      current.completed
    ) {
      return;
    }
    restoreFocusOnCloseRef.current = true;
    proceedCompletion(current, true);
  }, [confirmation, proceedCompletion]);

  const visibleConfirmation =
    confirmation?.userId === userId && confirmation.taskId === task.id ? confirmation : null;

  return {
    requestToggle,
    checking,
    error,
    retry: retryChecklistCheck,
    unfinishedCount: visibleConfirmation?.unfinishedCount ?? null,
    confirm,
    cancel,
    restoreFocus,
  };
}

export function TaskCompletionGateDialog({
  taskKey,
  unfinishedCount,
  onConfirm,
  onCancel,
  onRestoreFocus,
}: {
  readonly taskKey: string;
  readonly unfinishedCount: number | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly onRestoreFocus: () => void;
}) {
  const open = unfinishedCount !== null;
  const { portalContainer, portalContainerReady, privateContentHidden } = useSessionPrivatePortal();
  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => !nextOpen && onCancel()}>
      {portalContainerReady && (
        <Dialog.Portal container={portalContainer ?? undefined}>
          <Dialog.Overlay className="fixed inset-0 z-(--z-dialog-backdrop) bg-black/45" />
          <Dialog.Content
            role="alertdialog"
            aria-describedby="task-completion-gate-description"
            onEscapeKeyDown={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onInteractOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onPointerDownOutside={(event) =>
              preventPrivateLayerDismissal(event, privateContentHidden)
            }
            onFocusOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              onRestoreFocus();
            }}
            className="fixed left-1/2 top-1/2 z-(--z-dialog) w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-background p-6 shadow-xl outline-none"
          >
            <Dialog.Title className="text-base font-semibold text-foreground">
              Complete {taskKey} with unfinished items?
            </Dialog.Title>
            <Dialog.Description
              id="task-completion-gate-description"
              className="mt-2 text-sm text-muted-foreground"
            >
              {unfinishedCount === 1
                ? '1 checklist item is unfinished. You can still complete this task.'
                : `${unfinishedCount} checklist items are unfinished. You can still complete this task.`}
            </Dialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  onCancel();
                  onRestoreFocus();
                }}
                className="rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Cancel completion
              </button>
              <button
                type="button"
                onClick={() => {
                  onConfirm();
                  onRestoreFocus();
                }}
                className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Complete Anyway
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
