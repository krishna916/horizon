import { createContext } from 'react';

export interface PageArrival {
  readonly from: string;
  readonly to: string;
  readonly preferredNoteId?: string | null;
}

export interface PendingPageArrival extends PageArrival {
  readonly id: number;
  readonly resolveOverride: (() => HTMLElement | null) | null;
}

export interface PageFocusContextValue {
  readonly pathname: string;
  readonly pendingArrival: PendingPageArrival | null;
  readonly targetRevision?: number;
  readonly getNavigationRevision: () => number;
  readonly registerTarget?: (
    pathname: string,
    resolve: (arrival: PageArrival) => HTMLElement | null
  ) => () => void;
  readonly resolveCurrentTarget?: (
    from: string,
    preferredNoteId?: string | null
  ) => HTMLElement | null;
  readonly override: (resolve: () => HTMLElement | null) => () => void;
  readonly consumeArrival: (arrivalId: number) => void;
}

export const PageFocusContext = createContext<PageFocusContextValue | null>(null);
