/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';

export type NoteRemovalFocusHandler = (
  candidateNoteIds: readonly number[],
  origin: Element | null
) => void;

export type NoteNoticeFocusIntent =
  | { readonly kind: 'page' }
  | { readonly kind: 'restored-note'; readonly noteId: number; readonly waitForNote: boolean }
  | { readonly kind: 'delete-retry'; readonly noteId: number };

export type NoteNoticeFocusHandler = (
  intent: NoteNoticeFocusIntent,
  origin: Element | null
) => void;

export interface NoteFocusContextValue {
  readonly registerWorkspaceFocus: (handler: NoteRemovalFocusHandler) => () => void;
  readonly requestRemovalFocus: (
    candidateNoteIds: readonly number[],
    origin: Element | null
  ) => void;
  readonly registerNoticeFocus: (handler: NoteNoticeFocusHandler) => () => void;
  readonly requestNoticeFocus: (intent: NoteNoticeFocusIntent, origin: Element | null) => void;
}

const NoteFocusContext = createContext<NoteFocusContextValue | null>(null);

export function NoteFocusProvider({ children }: { readonly children: ReactNode }) {
  const workspaceFocusRef = useRef<NoteRemovalFocusHandler | null>(null);
  const noticeFocusRef = useRef<NoteNoticeFocusHandler | null>(null);

  const registerWorkspaceFocus = useCallback((handler: NoteRemovalFocusHandler) => {
    workspaceFocusRef.current = handler;
    return () => {
      if (workspaceFocusRef.current === handler) workspaceFocusRef.current = null;
    };
  }, []);

  const requestRemovalFocus = useCallback(
    (candidateNoteIds: readonly number[], origin: Element | null) => {
      workspaceFocusRef.current?.(candidateNoteIds, origin);
    },
    []
  );

  const registerNoticeFocus = useCallback((handler: NoteNoticeFocusHandler) => {
    noticeFocusRef.current = handler;
    return () => {
      if (noticeFocusRef.current === handler) noticeFocusRef.current = null;
    };
  }, []);

  const requestNoticeFocus = useCallback(
    (intent: NoteNoticeFocusIntent, origin: Element | null) => {
      noticeFocusRef.current?.(intent, origin);
    },
    []
  );

  const value = useMemo(
    () => ({
      registerWorkspaceFocus,
      requestRemovalFocus,
      registerNoticeFocus,
      requestNoticeFocus,
    }),
    [registerNoticeFocus, registerWorkspaceFocus, requestNoticeFocus, requestRemovalFocus]
  );

  return <NoteFocusContext.Provider value={value}>{children}</NoteFocusContext.Provider>;
}

export function useNoteFocus(): NoteFocusContextValue | null {
  return useContext(NoteFocusContext);
}
