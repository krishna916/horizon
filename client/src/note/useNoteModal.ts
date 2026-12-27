import { useEffect, useLayoutEffect, useRef } from 'react';
import { isNewNotePromotion, readHistoryLocationKey } from '@/lib/pageFocusNavigation';
import { focusTargetSafely, isValidFocusTarget } from '@/lib/focus';
import { useSessionPrivatePortal } from '@/user/session/SessionPrivatePortalContext';

interface ModalOpeningSnapshot {
  readonly previousFocus: HTMLElement | null;
  readonly openedPathname: string;
  readonly openedLocationKey: ReturnType<typeof readHistoryLocationKey>;
}

const MODAL_CONTROL_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

function focusInitialModalControl(dialog: HTMLDialogElement): void {
  (
    dialog.querySelector<HTMLElement>('[data-note-modal-initial-focus]') ??
    dialog.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex="0"]'
    )
  )?.focus();
}

function showModal(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeModal(dialog: HTMLDialogElement): void {
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function isUsableModalControl(
  element: HTMLElement | null,
  dialog: HTMLDialogElement
): element is HTMLElement {
  return Boolean(
    element &&
    element !== dialog &&
    element.matches(MODAL_CONTROL_SELECTOR) &&
    isValidFocusTarget(element, dialog)
  );
}

function restoreOpeningFocus(
  snapshot: ModalOpeningSnapshot,
  restoreFallbackWhenPreviousFocusIsUnsafe: boolean,
  restorePreviousFocus: boolean,
  restoreFallbackFocus: (() => void) | undefined
): void {
  const currentPathname = window.location.pathname;
  if (
    currentPathname !== snapshot.openedPathname &&
    !isNewNotePromotion(
      snapshot.openedPathname,
      currentPathname,
      window.history.state,
      snapshot.openedLocationKey
    )
  ) {
    return;
  }
  if (!restorePreviousFocus) {
    restoreFallbackFocus?.();
    return;
  }

  const previousFocus = snapshot.previousFocus;
  const previousFocusIsSafe =
    previousFocus?.isConnected &&
    (!restoreFallbackWhenPreviousFocusIsUnsafe ||
      (previousFocus !== document.body &&
        !previousFocus.closest('[inert]') &&
        !previousFocus.closest('[aria-hidden="true"]')));
  if (previousFocusIsSafe) previousFocus.focus();
  if (!previousFocusIsSafe || document.activeElement !== previousFocus) {
    restoreFallbackFocus?.();
  }
}

export function useNoteModal(
  open: boolean,
  onCancel: () => void,
  onRestoreFallbackFocus?: () => void,
  restoreFallbackWhenPreviousFocusIsUnsafe = false,
  restorePreviousFocus = true
) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openingSnapshotRef = useRef<ModalOpeningSnapshot | null>(null);
  const suspendedFocusRef = useRef<HTMLElement | null>(null);
  const sessionSuspendedRef = useRef(false);
  const openRef = useRef(open);
  const privateContentHiddenRef = useRef(false);
  const onCancelRef = useRef(onCancel);
  const onRestoreFallbackFocusRef = useRef(onRestoreFallbackFocus);
  const restorePreviousFocusRef = useRef(restorePreviousFocus);
  const { privateContentHidden } = useSessionPrivatePortal();

  useLayoutEffect(() => {
    onCancelRef.current = onCancel;
    onRestoreFallbackFocusRef.current = onRestoreFallbackFocus;
    restorePreviousFocusRef.current = restorePreviousFocus;
  }, [onCancel, onRestoreFallbackFocus, restorePreviousFocus]);

  useLayoutEffect(() => {
    openRef.current = open;
    privateContentHiddenRef.current = privateContentHidden;
    const dialog = dialogRef.current;
    if (!dialog || !open) return;

    if (privateContentHidden) {
      if (!sessionSuspendedRef.current) {
        const activeElement = document.activeElement;
        suspendedFocusRef.current =
          activeElement instanceof HTMLElement && dialog.contains(activeElement)
            ? activeElement
            : null;
        sessionSuspendedRef.current = true;
        closeModal(dialog);
      }
      return;
    }

    if (!sessionSuspendedRef.current) return;

    showModal(dialog);
    const suspendedFocus = suspendedFocusRef.current;
    suspendedFocusRef.current = null;
    sessionSuspendedRef.current = false;
    if (isUsableModalControl(suspendedFocus, dialog)) {
      focusTargetSafely(suspendedFocus, dialog);
    } else {
      focusInitialModalControl(dialog);
    }
  }, [open, privateContentHidden]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!openingSnapshotRef.current) {
      openingSnapshotRef.current = {
        previousFocus:
          document.activeElement instanceof HTMLElement ? document.activeElement : null,
        openedPathname: window.location.pathname,
        openedLocationKey: readHistoryLocationKey(window.history.state),
      };
    }

    if (privateContentHiddenRef.current) {
      sessionSuspendedRef.current = true;
    } else {
      showModal(dialog);
      focusInitialModalControl(dialog);
    }

    const cancel = (event: Event) => {
      event.preventDefault();
      onCancelRef.current();
    };
    const containFocus = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (
        event.shiftKey &&
        (document.activeElement === first || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('keydown', containFocus);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('keydown', containFocus);
      closeModal(dialog);

      if (privateContentHiddenRef.current || sessionSuspendedRef.current) {
        if (!openRef.current) {
          openingSnapshotRef.current = null;
          suspendedFocusRef.current = null;
          sessionSuspendedRef.current = false;
        }
        return;
      }

      const snapshot = openingSnapshotRef.current;
      openingSnapshotRef.current = null;
      suspendedFocusRef.current = null;
      sessionSuspendedRef.current = false;
      if (!snapshot) return;
      restoreOpeningFocus(
        snapshot,
        restoreFallbackWhenPreviousFocusIsUnsafe,
        restorePreviousFocusRef.current,
        onRestoreFallbackFocusRef.current
      );
    };
  }, [open, restoreFallbackWhenPreviousFocusIsUnsafe]);

  return dialogRef;
}
