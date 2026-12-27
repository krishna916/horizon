import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';
import { findOpenModal, focusTargetSafely } from './focus';

export interface FocusHandoff {
  readonly request: (
    resolveTarget: () => HTMLElement | null,
    options?: { readonly scroll?: boolean }
  ) => void;
  readonly cancel: () => void;
}

interface PendingFocusHandoff {
  readonly resolveTarget: () => HTMLElement | null;
  readonly origin: Element | null;
  readonly scroll: boolean;
}

export function useFocusHandoff(): FocusHandoff {
  const pendingRef = useRef<PendingFocusHandoff | null>(null);
  const removeFocusListenerRef = useRef<(() => void) | null>(null);
  const [, forceCommit] = useReducer((commitCount: number) => commitCount + 1, 0);

  const clearPending = useCallback((expected?: PendingFocusHandoff) => {
    if (expected && pendingRef.current !== expected) return;
    pendingRef.current = null;
    removeFocusListenerRef.current?.();
    removeFocusListenerRef.current = null;
  }, []);

  const request = useCallback(
    (resolveTarget: () => HTMLElement | null, options?: { readonly scroll?: boolean }) => {
      clearPending();
      pendingRef.current = {
        resolveTarget,
        origin: document.activeElement,
        scroll: options?.scroll !== false,
      };
      forceCommit();
    },
    [clearPending, forceCommit]
  );

  const cancel = useCallback(() => {
    clearPending();
  }, [clearPending]);

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    let focusingTarget = false;
    const onFocusIn = (event: FocusEvent) => {
      if (!focusingTarget && event.target !== pending.origin) clearPending(pending);
    };
    document.addEventListener('focusin', onFocusIn);
    const removeListener = () => document.removeEventListener('focusin', onFocusIn);
    removeFocusListenerRef.current = removeListener;

    const activeElement = document.activeElement;
    if (
      activeElement &&
      activeElement.isConnected &&
      activeElement !== document.body &&
      activeElement !== pending.origin
    ) {
      clearPending(pending);
      return;
    }

    const target = pending.resolveTarget();
    const openModal = findOpenModal();
    if (openModal && target && !openModal.contains(target)) {
      clearPending(pending);
      return;
    }

    focusingTarget = true;
    const focused = target && focusTargetSafely(target, undefined, { allowAriaDisabled: true });
    focusingTarget = false;
    if (target && focused) {
      if (pending.scroll && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      clearPending(pending);
    }

    return () => {
      removeListener();
      if (removeFocusListenerRef.current === removeListener) {
        removeFocusListenerRef.current = null;
      }
    };
  });

  useLayoutEffect(
    () => () => {
      clearPending();
    },
    [clearPending]
  );

  return { request, cancel };
}
