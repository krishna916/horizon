import { createContext } from 'react';

export interface PageArrival {
  readonly from: string;
  readonly to: string;
}

export interface PendingPageArrival extends PageArrival {
  readonly id: number;
  readonly resolveOverride: (() => HTMLElement | null) | null;
}

export interface PageFocusContextValue {
  readonly pathname: string;
  readonly pendingArrival: PendingPageArrival | null;
  readonly getNavigationRevision: () => number;
  readonly override: (resolve: () => HTMLElement | null) => () => void;
  readonly consumeArrival: (arrivalId: number) => void;
}

export const PageFocusContext = createContext<PageFocusContextValue | null>(null);
