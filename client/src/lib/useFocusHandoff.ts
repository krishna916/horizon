import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';
import { findOpenModal, focusTargetSafely } from './focus';

export interface FocusHandoff {
  readonly request: (resolveTarget: () => HTMLElement | null) => void;
  readonly cancel: () => void;
}

interface PendingFocusHandoff {
  readonly resolveTarget: () => HTMLElement | null;
  readonly origin: Element | null;
}

export function useFocusHandoff(): FocusHandoff {
  const pendingRef = useRef<PendingFocusHandoff | null>(null);
  const [, forceCommit] = useReducer((commitCount: number) => commitCount + 1, 0);

  const request = useCallback(
    (resolveTarget: () => HTMLElement | null) => {
      pendingRef.current = { resolveTarget, origin: document.activeElement };
      forceCommit();
    },
    [forceCommit]
  );

  const cancel = useCallback(() => {
    pendingRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending) return;

    const activeElement = document.activeElement;
    if (
      activeElement &&
      activeElement.isConnected &&
      activeElement !== document.body &&
      activeElement !== pending.origin
    ) {
      pendingRef.current = null;
      return;
    }

    const target = pending.resolveTarget();
    const openModal = findOpenModal();
    if (openModal && target && !openModal.contains(target)) {
      pendingRef.current = null;
      return;
    }

    if (target && focusTargetSafely(target, undefined, { allowAriaDisabled: true })) {
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      pendingRef.current = null;
    }
  });

  useLayoutEffect(
    () => () => {
      pendingRef.current = null;
    },
    []
  );

  return { request, cancel };
}
