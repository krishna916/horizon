import { createContext, useContext } from 'react';

interface ShellNavigationState {
  readonly drawerOpen: boolean;
  readonly closeDrawer: () => void;
}

const noCloseDrawer = (): void => undefined;

export const ShellNavigationContext = createContext<ShellNavigationState>({
  drawerOpen: false,
  closeDrawer: noCloseDrawer,
});

export function useShellNavigation(): ShellNavigationState {
  return useContext(ShellNavigationContext);
}
