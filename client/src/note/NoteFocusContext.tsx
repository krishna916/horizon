/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';

export type NoteRemovalFocusHandler = (
  candidateNoteIds: readonly number[],
  origin: Element | null
) => void;

export interface NoteFocusContextValue {
  readonly registerWorkspaceFocus: (handler: NoteRemovalFocusHandler) => () => void;
  readonly requestRemovalFocus: (
    candidateNoteIds: readonly number[],
    origin: Element | null
  ) => void;
}

const NoteFocusContext = createContext<NoteFocusContextValue | null>(null);

export function NoteFocusProvider({ children }: { readonly children: ReactNode }) {
  const workspaceFocusRef = useRef<NoteRemovalFocusHandler | null>(null);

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

  const value = useMemo(
    () => ({ registerWorkspaceFocus, requestRemovalFocus }),
    [registerWorkspaceFocus, requestRemovalFocus]
  );

  return <NoteFocusContext.Provider value={value}>{children}</NoteFocusContext.Provider>;
}

export function useNoteFocus(): NoteFocusContextValue | null {
  return useContext(NoteFocusContext);
}
