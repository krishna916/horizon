import { useBlocker } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNoteModal } from './useNoteModal';
import type { NoteAttachmentEntry } from './attachments/NoteAttachmentCoordinator';

export function NoteEditorNavigationGuard({
  canLeaveNow,
  holdQueuedWritesForNavigation,
  releaseQueuedWritesForNavigation,
  getNavigationSaveStateNow,
  persistedNoteIdNow,
  phase,
  hasTagOnlyDraft = false,
  writeInFlight,
  outcomeUncertain,
  flush,
  retry,
  discardDraft,
  attachmentEntries = [],
  waitForAttachments = async () => undefined,
  retryAttachments = () => undefined,
  abandonFailedAttachments = () => undefined,
  children,
}: {
  readonly canLeaveNow: () => boolean;
  readonly holdQueuedWritesForNavigation: () => void;
  readonly releaseQueuedWritesForNavigation: () => void;
  readonly getNavigationSaveStateNow: () => {
    writeInFlight: boolean;
    outcomeUncertain: boolean;
    hasUnsavedChanges: boolean;
    persistedNoteId: number | null;
    attachmentMutationBusy?: boolean;
    attachmentOutcomeUnknown?: boolean;
    hasUnresolvedAttachments?: boolean;
  };
  readonly persistedNoteIdNow: () => number | null;
  readonly phase: string;
  readonly hasTagOnlyDraft?: boolean;
  readonly writeInFlight: boolean;
  readonly outcomeUncertain: boolean;
  readonly flush: () => Promise<void>;
  readonly retry: () => Promise<void>;
  readonly discardDraft: () => void;
  readonly attachmentEntries?: NoteAttachmentEntry[];
  readonly waitForAttachments?: () => Promise<void>;
  readonly retryAttachments?: () => void | Promise<void>;
  readonly abandonFailedAttachments?: () => void;
  readonly children: ReactNode;
}) {
  const [confirmUncertainLogout, setConfirmUncertainLogout] = useState(false);
  const [confirmDiscardAttachments, setConfirmDiscardAttachments] = useState(false);
  const [discardBlockedBySentWrite, setDiscardBlockedBySentWrite] = useState(false);
  const [decisionSawSentWrite, setDecisionSawSentWrite] = useState(false);
  const heldForDecision = useRef(false);

  const recordCurrentWriteState = useCallback(() => {
    const latest = getNavigationSaveStateNow();
    if (
      latest.writeInFlight ||
      latest.outcomeUncertain ||
      latest.attachmentMutationBusy ||
      latest.attachmentOutcomeUnknown
    )
      setDecisionSawSentWrite(true);
    return latest;
  }, [getNavigationSaveStateNow]);

  const holdForDecision = useCallback(() => {
    setDecisionSawSentWrite(false);
    if (!heldForDecision.current) {
      heldForDecision.current = true;
      holdQueuedWritesForNavigation();
    }
    recordCurrentWriteState();
  }, [holdQueuedWritesForNavigation, recordCurrentWriteState]);

  const releaseDecisionHold = useCallback(() => {
    if (!heldForDecision.current) return;
    heldForDecision.current = false;
    releaseQueuedWritesForNavigation();
  }, [releaseQueuedWritesForNavigation]);

  const blocker = useBlocker({
    withResolver: true,
    shouldBlockFn: ({ current, next }) => {
      if (canLeaveNow() && !hasTagOnlyDraft) return false;
      // The first confirmed POST replaces /notes/new with its canonical ID in place.
      if (
        current.pathname === '/notes/new' &&
        persistedNoteIdNow() !== null &&
        next.pathname === `/notes/${persistedNoteIdNow()}`
      )
        return false;
      holdForDecision();
      return true;
    },
    enableBeforeUnload: () => !canLeaveNow() || hasTagOnlyDraft,
  });

  useEffect(() => {
    if (blocker.status === 'blocked') return;
    releaseDecisionHold();
  }, [blocker.status, releaseDecisionHold]);

  const stay = useCallback(() => {
    releaseDecisionHold();
    setDecisionSawSentWrite(false);
    setConfirmUncertainLogout(false);
    setConfirmDiscardAttachments(false);
    setDiscardBlockedBySentWrite(false);
    blocker.reset?.();
  }, [blocker, releaseDecisionHold]);
  const leaveDialogRef = useNoteModal(blocker.status === 'blocked', stay);
  const isExplicitLogout = blocker.status === 'blocked' && blocker.next.pathname === '/login';
  const latestNavigationState = getNavigationSaveStateNow();
  const currentWriteIsActive =
    latestNavigationState.writeInFlight ||
    latestNavigationState.outcomeUncertain ||
    latestNavigationState.attachmentMutationBusy ||
    latestNavigationState.attachmentOutcomeUnknown;
  if (blocker.status === 'blocked' && currentWriteIsActive && !decisionSawSentWrite)
    setDecisionSawSentWrite(true);
  const hasSentWriteDuringDecision =
    decisionSawSentWrite || writeInFlight || outcomeUncertain || currentWriteIsActive;
  const hasUnresolvedAttachments = latestNavigationState.hasUnresolvedAttachments ?? false;
  const canRetryAttachments =
    attachmentEntries.some((entry) => entry.retryable) ||
    latestNavigationState.attachmentOutcomeUnknown === true;
  const canDiscardFailedAttachments =
    !hasSentWriteDuringDecision &&
    attachmentEntries.some((entry) => entry.phase === 'failed' || entry.phase === 'expired') &&
    attachmentEntries
      .filter((entry) => entry.phase !== 'attached')
      .every((entry) => entry.phase === 'failed' || entry.phase === 'expired');
  const hasActiveAttachments = attachmentEntries.some(
    (entry) => entry.phase !== 'attached' && entry.phase !== 'failed' && entry.phase !== 'expired'
  );
  const hasSaveWorkToWaitFor =
    phase === 'dirty' ||
    phase === 'saving' ||
    latestNavigationState.hasUnsavedChanges ||
    hasSentWriteDuringDecision ||
    hasActiveAttachments;
  const isTagOnlyDraft =
    blocker.status === 'blocked' &&
    hasTagOnlyDraft &&
    !hasSentWriteDuringDecision &&
    !hasUnresolvedAttachments;

  async function waitAndLeave() {
    if (phase === 'failed' || phase === 'conflict' || phase === 'paused') return;
    releaseDecisionHold();
    await flush();
    await waitForAttachments();
    if (canLeaveNow() && blocker.status === 'blocked') blocker.proceed();
  }

  async function retryAndLeave() {
    releaseDecisionHold();
    await retry();
    await retryAttachments();
    await flush();
    await waitForAttachments();
    if (canLeaveNow() && blocker.status === 'blocked') blocker.proceed();
  }

  function discardUnsentAndLeave() {
    const latest = recordCurrentWriteState();
    if (decisionSawSentWrite || latest.writeInFlight || latest.outcomeUncertain) {
      setConfirmUncertainLogout(true);
      return;
    }
    discardDraft();
    blocker.proceed?.();
  }

  function signOutAnyway() {
    recordCurrentWriteState();
    discardDraft();
    blocker.proceed?.();
  }

  function discardFailedUploadsAndLeave() {
    const latest = recordCurrentWriteState();
    if (
      decisionSawSentWrite ||
      latest.writeInFlight ||
      latest.outcomeUncertain ||
      latest.attachmentMutationBusy ||
      latest.attachmentOutcomeUnknown
    ) {
      setConfirmDiscardAttachments(false);
      setDiscardBlockedBySentWrite(true);
      return;
    }
    setDiscardBlockedBySentWrite(false);
    if (!confirmDiscardAttachments) {
      setConfirmDiscardAttachments(true);
      return;
    }
    abandonFailedAttachments();
    discardDraft();
    blocker.proceed?.();
  }

  let title = 'Your note has unsaved changes';
  if (isTagOnlyDraft) {
    title = 'Leave without adding these Tags?';
  } else if (isExplicitLogout) {
    title = 'Sign out with an unsaved note?';
  }
  let description =
    'Wait for the note to save before leaving. Your draft will stay open if saving fails.';
  if (hasUnresolvedAttachments) {
    description = latestNavigationState.attachmentOutcomeUnknown
      ? 'An attachment request may have completed. Check its status before leaving.'
      : 'Wait for the attachments to finish, retry failed uploads, or stay and review them.';
  }
  if (isTagOnlyDraft) {
    description =
      'These Tags are staged for this new note. Stay to keep them, or discard them and leave.';
  } else if (isExplicitLogout && hasSentWriteDuringDecision) {
    description =
      'A save request has already been sent. It may still be applied even if you sign out.';
  } else if (isExplicitLogout) {
    description = 'This note has unsent changes. You can discard them and sign out.';
  }

  return (
    <>
      {children}
      {blocker.status === 'blocked' && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/30 p-4">
          <dialog
            ref={leaveDialogRef}
            aria-modal="true"
            aria-labelledby="note-leave-title"
            className="relative m-0 w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-xl"
          >
            <h2 id="note-leave-title" className="text-lg font-medium">
              {title}
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">{description}</p>
            {discardBlockedBySentWrite && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                A save or attachment request is in progress or uncertain. Resolve it before
                discarding.
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={stay}
                className="rounded-md px-3 py-2 text-sm hover:bg-muted"
              >
                Stay
              </button>
              {!isTagOnlyDraft && phase === 'failed' && (
                <button
                  type="button"
                  onClick={() => void retryAndLeave()}
                  className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
                >
                  {isExplicitLogout ? 'Retry save and sign out' : 'Retry and leave'}
                </button>
              )}
              {!isTagOnlyDraft && canRetryAttachments && phase !== 'conflict' && (
                <button
                  type="button"
                  onClick={retryAndLeave}
                  className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
                >
                  Retry uploads and leave
                </button>
              )}
              {!isTagOnlyDraft &&
                phase !== 'failed' &&
                phase !== 'conflict' &&
                phase !== 'paused' &&
                hasSaveWorkToWaitFor && (
                  <button
                    type="button"
                    onClick={() => void waitAndLeave()}
                    className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
                  >
                    {isExplicitLogout ? 'Wait for save and sign out' : 'Wait for save'}
                  </button>
                )}
              {isExplicitLogout && hasSentWriteDuringDecision && !confirmUncertainLogout && (
                <button
                  type="button"
                  onClick={() => {
                    recordCurrentWriteState();
                    setConfirmUncertainLogout(true);
                  }}
                  className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
                >
                  Sign out without waiting
                </button>
              )}
              {isExplicitLogout && hasSentWriteDuringDecision && confirmUncertainLogout && (
                <button
                  type="button"
                  onClick={signOutAnyway}
                  className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
                >
                  Sign out anyway — changes may already have saved
                </button>
              )}
              {isTagOnlyDraft && !isExplicitLogout && (
                <button
                  type="button"
                  onClick={discardUnsentAndLeave}
                  className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
                >
                  Discard Tags and Leave
                </button>
              )}
              {isExplicitLogout && isTagOnlyDraft && (
                <button
                  type="button"
                  onClick={discardUnsentAndLeave}
                  className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
                >
                  Discard Tags and sign out
                </button>
              )}
              {isExplicitLogout && !isTagOnlyDraft && !hasSentWriteDuringDecision && (
                <button
                  type="button"
                  onClick={discardUnsentAndLeave}
                  className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
                >
                  Discard unsent changes and sign out
                </button>
              )}
              {blocker.status === 'blocked' &&
                !isExplicitLogout &&
                !isTagOnlyDraft &&
                canDiscardFailedAttachments && (
                  <button
                    type="button"
                    onClick={discardFailedUploadsAndLeave}
                    className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
                  >
                    {confirmDiscardAttachments
                      ? 'Confirm discard uploads and changes'
                      : 'Discard failed uploads and changes'}
                  </button>
                )}
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}
