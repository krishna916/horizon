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
  readonly ownerId: number;
  readonly ownerRevision: number;
  readonly navigationRevision: number;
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

function belongsToCurrentOwner(
  snapshot: SessionFocusSnapshot,
  verifiedUserId: number | null,
  ownerRevision: number
): boolean {
  return snapshot.ownerId === verifiedUserId && snapshot.ownerRevision === ownerRevision;
}

function remainsOnCurrentPage(
  snapshot: SessionFocusSnapshot,
  pageFocus: PageFocusContextValue | null
): boolean {
  return (
    !pageFocus ||
    (pageFocus.getNavigationRevision() === snapshot.navigationRevision &&
      pageFocus.pathname === snapshot.pathname)
  );
}

function resolveReturnFocusTarget(
  snapshot: SessionFocusSnapshot,
  pageFocus: PageFocusContextValue | null
): HTMLElement | null {
  let target = isValidFocusTarget(snapshot.element) ? snapshot.element : null;
  if (!target && snapshot.wasInsideNavigationDrawer) {
    const navigationTrigger = document.querySelector<HTMLElement>('[aria-label="Open navigation"]');
    if (isValidFocusTarget(navigationTrigger)) target = navigationTrigger;
  }
  if (!target && snapshot.noteId !== null) {
    const noteTarget = document.querySelector<HTMLElement>(
      `[data-note-id="${snapshot.noteId}"] a[href]`
    );
    if (noteTarget && isValidFocusTarget(noteTarget)) {
      noteTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      target = noteTarget;
    }
  }
  if (!target) target = pageFocus?.resolveCurrentTarget?.(snapshot.pathname) ?? null;
  return target;
}

function applyReturnFocus(snapshot: SessionFocusSnapshot, target: HTMLElement): boolean {
  const openModal = findOpenModal();
  const focusedTarget =
    openModal && !openModal.contains(target)
      ? focusFirstInScope(openModal)
      : focusTargetSafely(target, openModal);
  if (focusedTarget && target === snapshot.element) restoreSelection(snapshot, target);
  return Boolean(focusedTarget);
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
} {
  const session = useAuthSession();
  const registerBeforeVerification = session.registerBeforeVerification;
  const pageFocus = useContext(PageFocusContext);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const sessionRef = useRef<SessionFocusState>(session);
  const pageFocusRef = useRef(pageFocus);
  const pendingReturnFocusRef = useRef<SessionFocusSnapshot | null>(null);
  const returnFocusCheckRef = useRef(false);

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
      const noteId = element.closest<HTMLElement>('[data-note-id]')?.dataset.noteId ?? null;
      return {
        element,
        ownerId: currentSession.verifiedUserId,
        ownerRevision: currentSession.ownerRevision,
        navigationRevision: currentPageFocus?.getNavigationRevision() ?? 0,
        pathname: currentPageFocus?.pathname ?? window.location.pathname,
        noteId,
        wasInsideNavigationDrawer: element.closest('[data-navigation-drawer]') !== null,
        inputSelection: captureInputSelection(element),
        editableSelection: captureEditableSelection(element),
      };
    };

    return registerBeforeVerification?.(() => {
      const activeElement = document.activeElement;
      pendingReturnFocusRef.current =
        activeElement instanceof HTMLElement ? capture(activeElement) : null;
      returnFocusCheckRef.current = true;
    });
  }, [registerBeforeVerification]);

  useLayoutEffect(() => {
    const snapshot = pendingReturnFocusRef.current;
    if (session.phase === 'unauthenticated') {
      pendingReturnFocusRef.current = null;
      returnFocusCheckRef.current = false;
      return;
    }

    if (session.phase === 'retryable-error') {
      if (returnFocusCheckRef.current) focusTargetSafely(retryButtonRef.current);
      return;
    }

    if (session.phase !== 'verified' || !returnFocusCheckRef.current) return;
    if (!snapshot) {
      returnFocusCheckRef.current = false;
      return;
    }
    if (!belongsToCurrentOwner(snapshot, session.verifiedUserId, session.ownerRevision)) {
      pendingReturnFocusRef.current = null;
      returnFocusCheckRef.current = false;
      return;
    }
    const currentPageFocus = pageFocusRef.current;
    if (!remainsOnCurrentPage(snapshot, currentPageFocus)) {
      pendingReturnFocusRef.current = null;
      returnFocusCheckRef.current = false;
      return;
    }

    const activeElement = document.activeElement;
    if (activeElement !== document.body && activeElement?.isConnected) {
      pendingReturnFocusRef.current = null;
      returnFocusCheckRef.current = false;
      return;
    }

    const target = resolveReturnFocusTarget(snapshot, currentPageFocus);
    if (!target) return;

    if (!applyReturnFocus(snapshot, target)) return;

    pendingReturnFocusRef.current = null;
    returnFocusCheckRef.current = false;
  }, [
    pageFocus?.pathname,
    pageFocus?.targetRevision,
    session.ownerRevision,
    session.phase,
    session.verifiedUserId,
  ]);

  return { retryButtonRef };
}
