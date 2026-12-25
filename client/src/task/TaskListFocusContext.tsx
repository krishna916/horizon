import { createContext } from 'react';

export interface TaskListFocusContextValue {
  readonly captureDeparture: (taskId: number) => () => void;
  readonly captureRemovalDeparture: (taskId: number) => void;
  readonly markRemovalDialogClosed: (taskId: number) => void;
  readonly requestRemovalDeparture: (taskId: number) => void;
  readonly cancelRemovalDeparture: (taskId: number) => void;
}

export const TaskListFocusContext = createContext<TaskListFocusContextValue | null>(null);
