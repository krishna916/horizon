import { useBlocker } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cancelPendingLogoutNavigations } from '@/user/logoutNavigation';
import { useNoteModal } from './useNoteModal';
import type { NoteAttachmentEntry } from './attachments/NoteAttachmentCoordinator';
import type { NoteImageEntry } from './images/NoteImageCoordinator';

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
  imageEntries = [],
  waitForImages = async () => undefined,
  retryImages = () => undefined,
  abandonFailedImages = () => undefined,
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
    imageMutationBusy?: boolean;
    imageOutcomeUnknown?: boolean;
    hasUnresolvedImages?: boolean;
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
  readonly imageEntries?: NoteImageEntry[];
  readonly waitForImages?: () => Promise<void>;
  readonly retryImages?: () => void | Promise<void>;
  readonly abandonFailedImages?: () => void;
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
      latest.attachmentOutcomeUnknown ||
      latest.imageMutationBusy ||
      latest.imageOutcomeUnknown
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
    cancelPendingLogoutNavigations();
    releaseDecisionHold();
    setDecisionSawSentWrite(false);
    setConfirmUncertainLogout(false);
    setConfirmDiscardAttachments(false);
    setDiscardBlockedBySentWrite(false);
    blocker.reset?.();
  }, [blocker, releaseDecisionHold]);
  const restoreShellFocus = useCallback(() => {
    const target = document.querySelector<HTMLButtonElement>('[data-shell-navigation-trigger]');
    if (
      target?.isConnected &&
      !target.disabled &&
      !target.closest('[inert]') &&
      !target.closest('[aria-hidden="true"]')
    ) {
      target.focus();
    }
  }, []);
  const leaveDialogRef = useNoteModal(blocker.status === 'blocked', stay, restoreShellFocus, true);
  const isExplicitLogout = blocker.status === 'blocked' && blocker.next.pathname === '/login';
  const latestNavigationState = getNavigationSaveStateNow();
  const currentWriteIsActive =
    latestNavigationState.writeInFlight ||
    latestNavigationState.outcomeUncertain ||
    latestNavigationState.attachmentMutationBusy ||
    latestNavigationState.attachmentOutcomeUnknown ||
    latestNavigationState.imageMutationBusy ||
    latestNavigationState.imageOutcomeUnknown;
  if (blocker.status === 'blocked' && currentWriteIsActive && !decisionSawSentWrite)
    setDecisionSawSentWrite(true);
  const hasSentWriteDuringDecision =
    decisionSawSentWrite || writeInFlight || outcomeUncertain || currentWriteIsActive;
  const hasUnresolvedAttachments = latestNavigationState.hasUnresolvedAttachments ?? false;
  const hasUnresolvedImages = latestNavigationState.hasUnresolvedImages ?? false;
  const canRetryAttachments =
    attachmentEntries.some((entry) => entry.retryable) ||
    latestNavigationState.attachmentOutcomeUnknown === true ||
    imageEntries.some((entry) => entry.retryable) ||
    latestNavigationState.imageOutcomeUnknown === true;
  const canDiscardFailedAttachments =
    !hasSentWriteDuringDecision &&
    attachmentEntries.some((entry) => entry.phase === 'failed' || entry.phase === 'expired') &&
    attachmentEntries
      .filter((entry) => entry.phase !== 'attached')
      .every((entry) => entry.phase === 'failed' || entry.phase === 'expired') &&
    imageEntries.every(
      (entry) =>
        entry.phase === 'attached' ||
        entry.phase === 'failed' ||
        entry.phase === 'expired' ||
        entry.phase === 'needs-placement'
    );
  const hasActiveAttachments = attachmentEntries.some(
    (entry) => entry.phase !== 'attached' && entry.phase !== 'failed' && entry.phase !== 'expired'
  );
  const hasActiveImages = imageEntries.some(
    (entry) =>
      entry.phase !== 'attached' &&
      entry.phase !== 'failed' &&
      entry.phase !== 'expired' &&
      entry.phase !== 'needs-placement'
  );
  const hasSaveWorkToWaitFor =
    phase === 'dirty' ||
    phase === 'saving' ||
    latestNavigationState.hasUnsavedChanges ||
    hasSentWriteDuringDecision ||
    hasActiveAttachments ||
    hasActiveImages;
  const isTagOnlyDraft =
    blocker.status === 'blocked' &&
    hasTagOnlyDraft &&
    !hasSentWriteDuringDecision &&
    !hasUnresolvedAttachments &&
    !hasUnresolvedImages;

  async function waitAndLeave() {
    if (phase === 'failed' || phase === 'conflict' || phase === 'paused') return;
    releaseDecisionHold();
    await flush();
    await waitForAttachments();
    await waitForImages();
    if (canLeaveNow() && blocker.status === 'blocked') blocker.proceed();
  }

  async function retryAndLeave() {
    releaseDecisionHold();
    await retry();
    await retryAttachments();
    await retryImages();
    await flush();
    await waitForAttachments();
    await waitForImages();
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
      latest.attachmentOutcomeUnknown ||
      latest.imageMutationBusy ||
      latest.imageOutcomeUnknown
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
    abandonFailedImages();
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
  if (hasUnresolvedAttachments || hasUnresolvedImages) {
    description =
      latestNavigationState.attachmentOutcomeUnknown || latestNavigationState.imageOutcomeUnknown
        ? 'A file or image request may have completed. Check its status before leaving.'
        : 'Wait for file and image uploads to finish, retry failed work, or stay and review it.';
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
                A save, file, or image request is in progress or uncertain. Resolve it before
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
                <Button
                  type="button"
                  onClick={() => {
                    recordCurrentWriteState();
                    setConfirmUncertainLogout(true);
                  }}
                  variant="destructive"
                  size="lg"
                  className="rounded-md px-3"
                >
                  Sign out without waiting
                </Button>
              )}
              {isExplicitLogout && hasSentWriteDuringDecision && confirmUncertainLogout && (
                <Button
                  type="button"
                  onClick={signOutAnyway}
                  variant="destructive"
                  size="lg"
                  className="rounded-md px-3"
                >
                  Sign out anyway — changes may already have saved
                </Button>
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
                <Button
                  type="button"
                  onClick={discardUnsentAndLeave}
                  variant="destructive"
                  size="lg"
                  className="rounded-md px-3"
                >
                  Discard Tags and sign out
                </Button>
              )}
              {isExplicitLogout && !isTagOnlyDraft && !hasSentWriteDuringDecision && (
                <Button
                  type="button"
                  onClick={discardUnsentAndLeave}
                  variant="destructive"
                  size="lg"
                  className="rounded-md px-3"
                >
                  Discard unsent changes and sign out
                </Button>
              )}
              {blocker.status === 'blocked' &&
                !isExplicitLogout &&
                !isTagOnlyDraft &&
                canDiscardFailedAttachments && (
                  <Button
                    type="button"
                    onClick={discardFailedUploadsAndLeave}
                    variant="destructive"
                    size="lg"
                    className="rounded-md px-3"
                  >
                    {confirmDiscardAttachments
                      ? 'Confirm discard uploads and changes'
                      : 'Discard failed uploads and changes'}
                  </Button>
                )}
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}
