import { useEffect, useLayoutEffect, useRef } from 'react';
import { isNewNotePromotion, readHistoryLocationKey } from '@/lib/pageFocusNavigation';

export function useNoteModal(
  open: boolean,
  onCancel: () => void,
  onRestoreFallbackFocus?: () => void,
  restoreFallbackWhenPreviousFocusIsUnsafe = false,
  restorePreviousFocus = true
) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCancelRef = useRef(onCancel);
  const onRestoreFallbackFocusRef = useRef(onRestoreFallbackFocus);
  const restorePreviousFocusRef = useRef(restorePreviousFocus);

  useLayoutEffect(() => {
    onCancelRef.current = onCancel;
    onRestoreFallbackFocusRef.current = onRestoreFallbackFocus;
    restorePreviousFocusRef.current = restorePreviousFocus;
  }, [onCancel, onRestoreFallbackFocus, restorePreviousFocus]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const openedPathname = window.location.pathname;
    const openedLocationKey = readHistoryLocationKey(window.history.state);

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (
      dialog.querySelector<HTMLElement>('[data-note-modal-initial-focus]') ??
      dialog.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex="0"]'
      )
    )?.focus();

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
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      const currentPathname = window.location.pathname;
      if (
        currentPathname !== openedPathname &&
        !isNewNotePromotion(
          openedPathname,
          currentPathname,
          window.history.state,
          openedLocationKey
        )
      ) {
        return;
      }
      if (!restorePreviousFocusRef.current) {
        onRestoreFallbackFocusRef.current?.();
        return;
      }
      const previousFocusIsSafe =
        previousFocus?.isConnected &&
        (!restoreFallbackWhenPreviousFocusIsUnsafe ||
          (previousFocus !== document.body &&
            !previousFocus.closest('[inert]') &&
            !previousFocus.closest('[aria-hidden="true"]')));
      if (previousFocusIsSafe) previousFocus.focus();
      if (!previousFocusIsSafe || document.activeElement !== previousFocus) {
        onRestoreFallbackFocusRef.current?.();
      }
    };
  }, [open, restoreFallbackWhenPreviousFocusIsUnsafe]);

  return dialogRef;
}
