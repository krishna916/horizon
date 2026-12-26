import { createContext } from 'react';

export interface TaskListFocusContextValue {
  readonly captureDeparture: (taskId: number, activatedControl?: HTMLElement | null) => () => void;
  readonly captureRemovalDeparture: (taskId: number, activatedControl?: HTMLElement | null) => void;
  readonly markRemovalDialogClosed: (taskId: number) => void;
  readonly requestRemovalDeparture: (taskId: number) => void;
  readonly cancelRemovalDeparture: (taskId: number) => void;
}

export const TaskListFocusContext = createContext<TaskListFocusContextValue | null>(null);
