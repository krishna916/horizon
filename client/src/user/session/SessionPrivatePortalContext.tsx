import { createContext, useContext } from 'react';

interface SessionPrivatePortalValue {
  readonly portalContainer: HTMLDivElement | null;
  readonly privateContentHidden: boolean;
}

export const SessionPrivatePortalContext = createContext<SessionPrivatePortalValue | null>(null);

export function preventPrivateLayerDismissal(
  event: { preventDefault: () => void },
  privateContentHidden: boolean
): boolean {
  if (!privateContentHidden) return false;
  event.preventDefault();
  return true;
}

export function useSessionPrivatePortal(): {
  readonly portalContainer: HTMLDivElement | null;
  readonly privateContentHidden: boolean;
  readonly portalContainerReady: boolean;
} {
  const sessionPrivatePortal = useContext(SessionPrivatePortalContext);
  return {
    portalContainer: sessionPrivatePortal?.portalContainer ?? null,
    privateContentHidden: sessionPrivatePortal?.privateContentHidden ?? false,
    portalContainerReady:
      sessionPrivatePortal === null || sessionPrivatePortal.portalContainer !== null,
  };
}
