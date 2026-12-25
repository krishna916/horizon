/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';

export type TaskNoticeFocusHandler = (taskId: number | null) => void;

export interface TaskNoticeFocusContextValue {
  readonly focusTask: TaskNoticeFocusHandler;
  readonly registerWorkspaceFocus: (focusTask: TaskNoticeFocusHandler) => () => void;
}

const TaskNoticeFocusContext = createContext<TaskNoticeFocusContextValue | null>(null);

export function TaskNoticeFocusProvider({ children }: { readonly children: ReactNode }) {
  const workspaceFocusRef = useRef<TaskNoticeFocusHandler | null>(null);
  const { request } = useFocusHandoff();

  const registerWorkspaceFocus = useCallback((focusTask: TaskNoticeFocusHandler) => {
    workspaceFocusRef.current = focusTask;
    return () => {
      if (workspaceFocusRef.current === focusTask) workspaceFocusRef.current = null;
    };
  }, []);

  const focusTask = useCallback(
    (taskId: number | null) => {
      const workspaceFocus = workspaceFocusRef.current;
      if (workspaceFocus) {
        workspaceFocus(taskId);
        return;
      }
      request(() => document.querySelector<HTMLElement>('[data-task-field-read="title"]'));
    },
    [request]
  );

  const value = useMemo(
    () => ({ focusTask, registerWorkspaceFocus }),
    [focusTask, registerWorkspaceFocus]
  );

  return (
    <TaskNoticeFocusContext.Provider value={value}>{children}</TaskNoticeFocusContext.Provider>
  );
}

export function useTaskNoticeFocus(): TaskNoticeFocusContextValue | null {
  return useContext(TaskNoticeFocusContext);
}
