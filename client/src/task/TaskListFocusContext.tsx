import { createContext } from 'react';

export interface TaskListFocusContextValue {
  readonly captureDeparture: (taskId: number) => () => void;
}

export const TaskListFocusContext = createContext<TaskListFocusContextValue | null>(null);
