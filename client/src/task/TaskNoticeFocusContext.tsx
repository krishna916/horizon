/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';

export type TaskNoticeFocusHandler = (taskId: number | null) => void;

export interface TaskDeletedFocusOptions {
  readonly preserveFocus?: boolean;
  readonly resolveFocusTarget?: () => HTMLElement | null;
}

export type TaskDeletedFocusHandler = (options: TaskDeletedFocusOptions) => boolean;

interface RegisteredTaskDeletedHandler {
  readonly handler: TaskDeletedFocusHandler;
}

export interface TaskNoticeFocusContextValue {
  readonly focusTask: TaskNoticeFocusHandler;
  readonly registerWorkspaceFocus: (focusTask: TaskNoticeFocusHandler) => () => void;
  readonly registerTaskDeletedHandler: (
    taskId: number,
    handler: TaskDeletedFocusHandler
  ) => () => void;
  readonly notifyTaskDeleted: (
    taskId: number,
    options?: TaskDeletedFocusOptions,
    fallback?: () => void
  ) => void;
}

const TaskNoticeFocusContext = createContext<TaskNoticeFocusContextValue | null>(null);

export function TaskNoticeFocusProvider({ children }: { readonly children: ReactNode }) {
  const workspaceFocusRef = useRef<TaskNoticeFocusHandler | null>(null);
  const taskDeletedHandlersRef = useRef(new Map<number, RegisteredTaskDeletedHandler>());
  const { request } = useFocusHandoff();

  const registerWorkspaceFocus = useCallback((focusTask: TaskNoticeFocusHandler) => {
    workspaceFocusRef.current = focusTask;
    return () => {
      if (workspaceFocusRef.current === focusTask) workspaceFocusRef.current = null;
    };
  }, []);

  const registerTaskDeletedHandler = useCallback(
    (taskId: number, handler: TaskDeletedFocusHandler) => {
      const registration = { handler };
      taskDeletedHandlersRef.current.set(taskId, registration);
      return () => {
        if (taskDeletedHandlersRef.current.get(taskId) === registration) {
          taskDeletedHandlersRef.current.delete(taskId);
        }
      };
    },
    []
  );

  const notifyTaskDeleted = useCallback(
    (taskId: number, options: TaskDeletedFocusOptions = {}, fallback?: () => void): void => {
      const registration = taskDeletedHandlersRef.current.get(taskId);
      if (registration?.handler(options)) return;
      fallback?.();
    },
    []
  );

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
    () => ({ focusTask, registerWorkspaceFocus, registerTaskDeletedHandler, notifyTaskDeleted }),
    [focusTask, notifyTaskDeleted, registerTaskDeletedHandler, registerWorkspaceFocus]
  );

  return (
    <TaskNoticeFocusContext.Provider value={value}>{children}</TaskNoticeFocusContext.Provider>
  );
}

export function useTaskNoticeFocus(): TaskNoticeFocusContextValue | null {
  return useContext(TaskNoticeFocusContext);
}
