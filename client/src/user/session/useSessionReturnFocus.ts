import { useContext, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import {
  findOpenModal,
  focusFirstInScope,
  focusTargetSafely,
  isValidFocusTarget,
} from '@/lib/focus';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';
import { useAuthSession } from './AuthSessionProvider';

interface InputSelectionSnapshot {
  readonly start: number;
  readonly end: number;
  readonly direction: 'forward' | 'backward' | 'none' | null;
}

interface EditableSelectionSnapshot {
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

interface SessionFocusSnapshot {
  readonly element: HTMLElement;
  readonly stableKey: string | null;
  readonly ownerId: number;
  readonly ownerRevision: number;
  readonly navigationRevision: number;
  readonly hasPendingPageArrival: boolean;
  readonly pathname: string;
  readonly noteId: string | null;
  readonly wasInsideNavigationDrawer: boolean;
  readonly inputSelection: InputSelectionSnapshot | null;
  readonly editableSelection: EditableSelectionSnapshot | null;
}

type SessionFocusState = Pick<
  ReturnType<typeof useAuthSession>,
  'phase' | 'verifiedUserId' | 'ownerRevision'
>;

interface SessionFocusRestoreRefs {
  readonly pendingReturnFocusRef: { current: SessionFocusSnapshot | null };
  readonly returnFocusCheckRef: { current: boolean };
}

function belongsToCurrentOwner(
  snapshot: SessionFocusSnapshot,
  verifiedUserId: number | null,
  ownerRevision: number
): boolean {
  return snapshot.ownerId === verifiedUserId && snapshot.ownerRevision === ownerRevision;
}

function isSavedOpenDialog(
  activeElement: Element | null,
  snapshot: SessionFocusSnapshot | null
): boolean {
  return (
    activeElement instanceof HTMLElement &&
    activeElement === snapshot?.element &&
    activeElement.matches('[role="dialog"]')
  );
}

function remainsOnCurrentPage(
  snapshot: SessionFocusSnapshot,
  pageFocus: PageFocusContextValue | null
): boolean {
  return (
    !snapshot.hasPendingPageArrival &&
    (!pageFocus || pageFocus.getNavigationRevision() === snapshot.navigationRevision)
  );
}

function findStableFocusTarget(snapshot: SessionFocusSnapshot): HTMLElement | null {
  if (snapshot.stableKey === null) return null;
  const candidates = document.querySelectorAll<HTMLElement>('[data-session-focus-key]');
  for (const candidate of candidates) {
    if (candidate.dataset.sessionFocusKey !== snapshot.stableKey) continue;
    if (
      snapshot.noteId !== null &&
      candidate.closest<HTMLElement>('[data-note-id]')?.dataset.noteId !== snapshot.noteId
    ) {
      continue;
    }
    if (isValidFocusTarget(candidate)) return candidate;
  }
  return null;
}

function resolveReturnFocusTarget(
  snapshot: SessionFocusSnapshot,
  pageFocus: PageFocusContextValue | null
): HTMLElement | null {
  const targetOptions = { allowOpacityZero: true } as const;
  let target = isValidFocusTarget(snapshot.element, undefined, targetOptions)
    ? snapshot.element
    : null;
  if (target?.matches('[role="dialog"]')) {
    const taskTitle = target.querySelector<HTMLElement>('[data-task-field-read="title"]');
    if (isValidFocusTarget(taskTitle)) target = taskTitle;
  }
  target ??= findStableFocusTarget(snapshot);
  if (!target && snapshot.wasInsideNavigationDrawer) {
    const navigationTrigger = document.querySelector<HTMLElement>('[aria-label="Open navigation"]');
    if (isValidFocusTarget(navigationTrigger)) target = navigationTrigger;
  }
  target ??= pageFocus?.resolveCurrentTarget?.(snapshot.pathname, snapshot.noteId) ?? null;
  return target;
}

function focusCurrentPageTarget(
  pageFocus: PageFocusContextValue | null,
  privateContent: HTMLDivElement | null
): boolean {
  if (!pageFocus) return false;
  privateContent?.setAttribute('data-session-focus-settling', '');
  privateContent?.getBoundingClientRect();
  try {
    const target = pageFocus.resolveCurrentTarget?.(pageFocus.pathname, null) ?? null;
    return focusTargetSafely(target);
  } finally {
    privateContent?.removeAttribute('data-session-focus-settling');
  }
}

function applyReturnFocus(snapshot: SessionFocusSnapshot, target: HTMLElement): boolean {
  const openModal = findOpenModal();
  const targetOptions = target === snapshot.element ? { allowOpacityZero: true } : undefined;
  const focusedTarget =
    openModal && !openModal.contains(target)
      ? focusFirstInScope(openModal)
      : focusTargetSafely(target, openModal, targetOptions);
  if (focusedTarget && target === snapshot.element) restoreSelection(snapshot, target);
  return Boolean(focusedTarget);
}

function restoreFocusAfterRemovedPrivateElement(
  snapshot: SessionFocusSnapshot | null,
  session: SessionFocusState,
  pageFocus: PageFocusContextValue | null
): void {
  if (!snapshot || !belongsToCurrentOwner(snapshot, session.verifiedUserId, session.ownerRevision))
    return;
  if (snapshot.element.isConnected || document.activeElement !== document.body) return;
  if (!remainsOnCurrentPage(snapshot, pageFocus)) return;
  const target = resolveReturnFocusTarget(snapshot, pageFocus);
  if (target) applyReturnFocus(snapshot, target);
}

function clearSessionFocusRestore(refs: SessionFocusRestoreRefs): void {
  refs.pendingReturnFocusRef.current = null;
  refs.returnFocusCheckRef.current = false;
}

function shouldRestoreAfterSessionPhase(
  phase: SessionFocusState['phase'],
  refs: SessionFocusRestoreRefs,
  retryButton: HTMLButtonElement | null
): boolean {
  if (phase === 'unauthenticated') {
    clearSessionFocusRestore(refs);
    return false;
  }
  if (phase === 'retryable-error') {
    refs.returnFocusCheckRef.current = true;
    focusTargetSafely(retryButton);
    return false;
  }
  return phase === 'verified' && refs.returnFocusCheckRef.current;
}

function isFocusOwnedByAnotherControl(
  activeElement: Element | null,
  snapshot: SessionFocusSnapshot | null
): boolean {
  return (
    activeElement !== document.body &&
    activeElement?.isConnected === true &&
    !isSavedOpenDialog(activeElement, snapshot)
  );
}

function restoreVerifiedSessionFocus(
  snapshot: SessionFocusSnapshot | null,
  session: SessionFocusState,
  pageFocus: PageFocusContextValue | null,
  privateContent: HTMLDivElement | null,
  refs: SessionFocusRestoreRefs
): void {
  if (isFocusOwnedByAnotherControl(document.activeElement, snapshot)) {
    clearSessionFocusRestore(refs);
    return;
  }
  if (!snapshot) {
    if (focusCurrentPageTarget(pageFocus, privateContent)) {
      refs.returnFocusCheckRef.current = false;
    }
    return;
  }
  if (
    !belongsToCurrentOwner(snapshot, session.verifiedUserId, session.ownerRevision) ||
    !remainsOnCurrentPage(snapshot, pageFocus)
  ) {
    clearSessionFocusRestore(refs);
    return;
  }

  privateContent?.setAttribute('data-session-focus-settling', '');
  // Apply transition suppression before checking whether the focus target is visible.
  privateContent?.getBoundingClientRect();
  try {
    const target = resolveReturnFocusTarget(snapshot, pageFocus);
    if (!target || !applyReturnFocus(snapshot, target)) return;

    clearSessionFocusRestore(refs);
  } finally {
    privateContent?.removeAttribute('data-session-focus-settling');
  }
}

function isTextControl(element: HTMLElement): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

function captureInputSelection(element: HTMLElement): InputSelectionSnapshot | null {
  if (!isTextControl(element)) return null;
  try {
    if (element.selectionStart === null || element.selectionEnd === null) return null;
    return {
      start: element.selectionStart,
      end: element.selectionEnd,
      direction: element.selectionDirection,
    };
  } catch {
    return null;
  }
}

function captureEditableSelection(element: HTMLElement): EditableSelectionSnapshot | null {
  const isEditable =
    element.isContentEditable || element.getAttribute('contenteditable') === 'true';
  if (!isEditable) return null;
  const selection = document.getSelection();
  if (
    !selection?.anchorNode ||
    !selection.focusNode ||
    !element.contains(selection.anchorNode) ||
    !element.contains(selection.focusNode)
  ) {
    return null;
  }
  return {
    anchorNode: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode,
    focusOffset: selection.focusOffset,
  };
}

function isBrowserFrame(element: HTMLElement): boolean {
  return (
    element instanceof HTMLIFrameElement ||
    element instanceof HTMLEmbedElement ||
    element instanceof HTMLObjectElement
  );
}

function restoreSelection(snapshot: SessionFocusSnapshot, target: HTMLElement): void {
  if (target !== snapshot.element) return;
  if (snapshot.inputSelection && isTextControl(target)) {
    try {
      target.setSelectionRange(
        snapshot.inputSelection.start,
        snapshot.inputSelection.end,
        snapshot.inputSelection.direction ?? undefined
      );
    } catch {
      return;
    }
  }

  const editableSelection = snapshot.editableSelection;
  if (
    editableSelection &&
    editableSelection.anchorNode.isConnected &&
    editableSelection.focusNode.isConnected &&
    target.contains(editableSelection.anchorNode) &&
    target.contains(editableSelection.focusNode)
  ) {
    const selection = document.getSelection();
    if (!selection) return;
    if (typeof selection.setBaseAndExtent === 'function') {
      selection.setBaseAndExtent(
        editableSelection.anchorNode,
        editableSelection.anchorOffset,
        editableSelection.focusNode,
        editableSelection.focusOffset
      );
      if (
        selection.anchorNode === editableSelection.anchorNode &&
        selection.anchorOffset === editableSelection.anchorOffset &&
        selection.focusNode === editableSelection.focusNode &&
        selection.focusOffset === editableSelection.focusOffset
      ) {
        return;
      }
    }
    const range = document.createRange();
    range.setStart(editableSelection.anchorNode, editableSelection.anchorOffset);
    range.setEnd(editableSelection.focusNode, editableSelection.focusOffset);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

export function useSessionReturnFocus(): {
  readonly retryButtonRef: RefObject<HTMLButtonElement | null>;
  readonly privateContentRef: RefObject<HTMLDivElement | null>;
} {
  const session = useAuthSession();
  const registerBeforeVerification = session.registerBeforeVerification;
  const registerBeforeAndAfterRefresh = session.registerBeforeAndAfterRefresh;
  const pageFocus = useContext(PageFocusContext);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const privateContentRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<SessionFocusState>(session);
  const pageFocusRef = useRef(pageFocus);
  const pendingReturnFocusRef = useRef<SessionFocusSnapshot | null>(null);
  const returnFocusCheckRef = useRef(false);
  const pendingRefreshSnapshotRef = useRef<SessionFocusSnapshot | null>(null);
  const refreshFrameRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useLayoutEffect(() => {
    pageFocusRef.current = pageFocus;
  }, [pageFocus]);

  useLayoutEffect(() => {
    const capture = (element: HTMLElement): SessionFocusSnapshot | null => {
      const currentSession = sessionRef.current;
      if (
        currentSession.phase !== 'verified' ||
        currentSession.verifiedUserId === null ||
        element === document.body ||
        !element.isConnected ||
        isBrowserFrame(element)
      ) {
        return null;
      }
      const currentPageFocus = pageFocusRef.current;
      const pendingArrival = currentPageFocus?.pendingArrival;
      const noteId = element.closest<HTMLElement>('[data-note-id]')?.dataset.noteId ?? null;
      return {
        element,
        ownerId: currentSession.verifiedUserId,
        ownerRevision: currentSession.ownerRevision,
        navigationRevision: currentPageFocus?.getNavigationRevision() ?? 0,
        hasPendingPageArrival: Boolean(pendingArrival && pendingArrival.from !== pendingArrival.to),
        pathname: currentPageFocus?.pathname ?? window.location.pathname,
        noteId,
        stableKey: element.dataset.sessionFocusKey ?? null,
        wasInsideNavigationDrawer: element.closest('[data-navigation-drawer]') !== null,
        inputSelection: captureInputSelection(element),
        editableSelection: captureEditableSelection(element),
      };
    };

    const unregisterBeforeVerification = registerBeforeVerification?.(() => {
      const activeElement = document.activeElement;
      pendingReturnFocusRef.current =
        activeElement instanceof HTMLElement ? capture(activeElement) : null;
      returnFocusCheckRef.current = true;
    });

    const unregisterRefreshCallbacks = registerBeforeAndAfterRefresh?.({
      beforeRefresh: () => {
        const activeElement = document.activeElement;
        pendingRefreshSnapshotRef.current =
          activeElement instanceof HTMLElement ? capture(activeElement) : null;
      },
      afterRefresh: (isCurrentRefresh) => {
        const snapshot = pendingRefreshSnapshotRef.current;
        pendingRefreshSnapshotRef.current = null;
        if (refreshFrameRef.current !== null) {
          window.cancelAnimationFrame(refreshFrameRef.current);
        }
        refreshFrameRef.current = window.requestAnimationFrame(() => {
          refreshFrameRef.current = null;
          if (!isCurrentRefresh()) return;
          restoreFocusAfterRemovedPrivateElement(
            snapshot,
            sessionRef.current,
            pageFocusRef.current
          );
        });
      },
    });

    return () => {
      if (refreshFrameRef.current !== null) {
        window.cancelAnimationFrame(refreshFrameRef.current);
        refreshFrameRef.current = null;
      }
      unregisterBeforeVerification?.();
      unregisterRefreshCallbacks?.();
    };
  }, [registerBeforeAndAfterRefresh, registerBeforeVerification]);

  useLayoutEffect(() => {
    const refs = { pendingReturnFocusRef, returnFocusCheckRef };
    const snapshot = pendingReturnFocusRef.current;
    if (!shouldRestoreAfterSessionPhase(session.phase, refs, retryButtonRef.current)) return;
    restoreVerifiedSessionFocus(
      snapshot,
      {
        phase: session.phase,
        verifiedUserId: session.verifiedUserId,
        ownerRevision: session.ownerRevision,
      },
      pageFocusRef.current,
      privateContentRef.current,
      refs
    );
  }, [
    pageFocus?.pathname,
    pageFocus?.targetRevision,
    session.ownerRevision,
    session.phase,
    session.verifiedUserId,
  ]);

  return { retryButtonRef, privateContentRef };
}
