import { PanelLeft, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import type { RefObject } from 'react';
import { cn } from '@/lib/utils';
import { useSessionPrivatePortal } from '@/user/session/SessionPrivatePortalContext';
import { getAvailableSidebarModes } from './shellLayout';
import type { SidebarMode, ViewportBand } from './shellLayout';
import type { NavigationSurface } from './AppNavigationContent';

export interface SidebarLayoutSelectorProps {
  readonly band: ViewportBand;
  readonly mode: SidebarMode;
  readonly surface: NavigationSurface;
  readonly onModeChange: (mode: SidebarMode) => void;
  readonly focusRef?: RefObject<HTMLButtonElement | null>;
}

const modeLabels: Record<SidebarMode, string> = {
  expanded: 'Expanded',
  compact: 'Compact',
  hidden: 'Hidden',
};

const modeAccessibleLabels: Record<SidebarMode, string> = {
  expanded: 'Expanded sidebar',
  compact: 'Compact sidebar',
  hidden: 'Hide sidebar',
};

const modeIcons = {
  expanded: PanelLeftOpen,
  compact: PanelLeft,
  hidden: PanelLeftClose,
} satisfies Record<SidebarMode, typeof PanelLeft>;

export function SidebarLayoutSelector({
  band,
  mode,
  surface,
  onModeChange,
  focusRef,
}: SidebarLayoutSelectorProps): React.JSX.Element | null {
  const { portalContainer, portalContainerReady } = useSessionPrivatePortal();
  if (band === 'mobile') return null;

  const modes = getAvailableSidebarModes(band);
  const isRail = surface === 'rail';

  return (
    <div
      role="group"
      aria-label="Sidebar layout"
      className={cn(isRail ? 'flex flex-col items-center gap-1' : 'flex flex-wrap gap-1')}
    >
      {!isRail && (
        <span className="mb-1 w-full text-xs font-medium text-muted-foreground">
          Sidebar layout
        </span>
      )}
      {isRail ? (
        <Tooltip.Provider delayDuration={0}>
          {modes.map((choice) => {
            const Icon = modeIcons[choice];
            return (
              <Tooltip.Root key={choice}>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    ref={mode === choice ? focusRef : undefined}
                    aria-label={modeAccessibleLabels[choice]}
                    aria-pressed={mode === choice}
                    onClick={() => onModeChange(choice)}
                    className={cn(
                      'flex h-10 w-10 items-center justify-center rounded-md border border-sidebar-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      mode === choice
                        ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent'
                    )}
                  >
                    <Icon aria-hidden="true" className="h-4 w-4" />
                  </button>
                </Tooltip.Trigger>
                {portalContainerReady && (
                  <Tooltip.Portal container={portalContainer ?? undefined}>
                    <Tooltip.Content
                      side="right"
                      sideOffset={6}
                      className="z-(--z-tooltip) rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                    >
                      {modeAccessibleLabels[choice]}
                    </Tooltip.Content>
                  </Tooltip.Portal>
                )}
              </Tooltip.Root>
            );
          })}
        </Tooltip.Provider>
      ) : (
        modes.map((choice) => {
          const Icon = modeIcons[choice];
          return (
            <button
              key={choice}
              type="button"
              ref={mode === choice ? focusRef : undefined}
              aria-pressed={mode === choice}
              onClick={() => onModeChange(choice)}
              className={cn(
                'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-sidebar-border px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                mode === choice
                  ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground hover:bg-sidebar-accent'
              )}
            >
              <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>{modeLabels[choice]}</span>
            </button>
          );
        })
      )}
    </div>
  );
}
