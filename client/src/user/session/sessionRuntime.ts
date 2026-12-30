export type SessionUnauthorizedHandler = (requestEpoch: number) => void;
export type SessionNavigationCheckFailureHandler = (requestSequence: number) => void;

export const SESSION_NAVIGATION_CHECK_QUERY_KEY = ['session-navigation-check'] as const;

let currentSessionEpoch = 0;
let currentOwnerRevision = 0;
let currentSessionDecisionSequence = 0;
let unauthorizedHandler: SessionUnauthorizedHandler | null = null;
let navigationCheckFailureHandler: SessionNavigationCheckFailureHandler | null = null;

export function getCurrentSessionEpoch(): number {
  return currentSessionEpoch;
}

export function setCurrentSessionEpoch(epoch: number): void {
  currentSessionEpoch = epoch;
}

export function getCurrentSessionDecisionSequence(): number {
  return currentSessionDecisionSequence;
}

export function recordSessionCheckDecision(): void {
  currentSessionDecisionSequence += 1;
}

export function getCurrentOwnerRevision(): number {
  return currentOwnerRevision;
}

export function setCurrentOwnerRevision(revision: number): void {
  currentOwnerRevision = revision;
}

export function subscribeToSessionUnauthorized(handler: SessionUnauthorizedHandler): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}

export function notifySessionUnauthorized(requestEpoch: number): void {
  if (requestEpoch === currentSessionEpoch) unauthorizedHandler?.(requestEpoch);
}

export function subscribeToSessionNavigationCheckFailed(
  handler: SessionNavigationCheckFailureHandler
): () => void {
  navigationCheckFailureHandler = handler;
  return () => {
    if (navigationCheckFailureHandler === handler) navigationCheckFailureHandler = null;
  };
}

export function notifySessionNavigationCheckFailed(requestSequence: number): void {
  navigationCheckFailureHandler?.(requestSequence);
}
