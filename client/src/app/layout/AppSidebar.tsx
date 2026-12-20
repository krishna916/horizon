import type { RefObject } from 'react';
import { useLayoutEffect, useRef } from 'react';
import { findOpenModal, focusTargetSafely } from '@/lib/focus';
import { AppNavigationContent } from './AppNavigationContent';
import type { AppNavigationContentProps } from './AppNavigationContent';
import { AppNavigationDrawer } from './AppNavigationDrawer';
import type { SidebarMode } from './shellLayout';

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
  const pendingModeFocusRef = useRef<SidebarMode | null>(null);
  const inFlowMode = navigationProps.mode !== 'hidden';
  const surface = navigationProps.mode === 'expanded' ? 'expanded' : 'rail';

  useLayoutEffect(() => {
    const pendingMode = pendingModeFocusRef.current;
    if (pendingMode === null) return;
    pendingModeFocusRef.current = null;
    if (pendingMode !== navigationProps.mode) return;
    if (findOpenModal()) return;

    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      (activeElement.matches('input, textarea, [role="textbox"]') ||
        activeElement.isContentEditable ||
        activeElement.closest('dialog[open], [role="dialog"], [role="alertdialog"]'))
    ) {
      return;
    }

    const target =
      pendingMode === 'hidden'
        ? document.querySelector<HTMLElement>('[data-shell-navigation-trigger]')
        : modeSelectionFocusRef.current;
    focusTargetSafely(target);
  }, [navigationProps.mode]);

  const handleInFlowModeChange = (nextMode: SidebarMode) => {
    if (nextMode !== navigationProps.mode) pendingModeFocusRef.current = nextMode;
    navigationProps.onModeChange(nextMode);
  };

  return (
    <>
      {inFlowMode && (
        <aside
          aria-label="Navigation sidebar"
          className="relative flex h-full shrink-0 flex-col overflow-y-auto overscroll-contain border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
          style={{
            width: navigationProps.mode === 'expanded' ? 256 : 64,
            flex: '0 0 auto',
          }}
        >
          <AppNavigationContent
            {...navigationProps}
            onModeChange={handleInFlowModeChange}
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
