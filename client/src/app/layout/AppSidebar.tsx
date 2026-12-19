import type { RefObject } from 'react';
import { useRef } from 'react';
import { AppNavigationContent } from './AppNavigationContent';
import type { AppNavigationContentProps } from './AppNavigationContent';
import { AppNavigationDrawer } from './AppNavigationDrawer';

export interface AppSidebarProps extends Omit<AppNavigationContentProps, 'surface' | 'onNavigate'> {
  readonly drawerOpen: boolean;
  readonly navigationTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly navigationPortalContainer: HTMLElement | null;
  readonly onDrawerOpenChange: (open: boolean) => void;
}

export function AppSidebar({
  drawerOpen,
  navigationTriggerRef,
  navigationPortalContainer,
  onDrawerOpenChange,
  ...navigationProps
}: AppSidebarProps): React.JSX.Element {
  const modeSelectionFocusRef = useRef<HTMLButtonElement | null>(null);
  const inFlowMode = navigationProps.mode !== 'hidden';
  const surface = navigationProps.mode === 'expanded' ? 'expanded' : 'rail';

  return (
    <>
      {inFlowMode && (
        <aside
          aria-label="Navigation sidebar"
          className="h-full shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
          style={{
            width: navigationProps.mode === 'expanded' ? 256 : 64,
            flex: '0 0 auto',
          }}
        >
          <AppNavigationContent
            {...navigationProps}
            modeSelectionFocusRef={modeSelectionFocusRef}
            surface={surface}
          />
        </aside>
      )}
      <AppNavigationDrawer
        {...navigationProps}
        open={drawerOpen}
        onOpenChange={onDrawerOpenChange}
        triggerRef={navigationTriggerRef}
        portalContainer={navigationPortalContainer}
        modeSelectionFocusRef={modeSelectionFocusRef}
      />
    </>
  );
}
