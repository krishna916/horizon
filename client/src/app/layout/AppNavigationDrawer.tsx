import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { RefObject } from 'react';
import {
  findOpenModal,
  focusFirstInScope,
  focusTargetSafely,
  isValidFocusTarget,
} from '@/lib/focus';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';
import { AppNavigationContent } from './AppNavigationContent';
import type { AppNavigationContentProps } from './AppNavigationContent';

export interface AppNavigationDrawerProps extends Omit<
  AppNavigationContentProps,
  'surface' | 'onNavigate'
> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly portalContainer: HTMLElement | null;
}

function focusTaskOverlayReturnTarget(taskOverlay: HTMLElement): boolean {
  const draftField = Array.from(
    taskOverlay.querySelectorAll<HTMLElement>(
      '[data-task-draft-scope] input:not([type="hidden"]), [data-task-draft-scope] textarea, [data-task-draft-scope] select, [data-task-draft-scope] [contenteditable="true"]'
    )
  ).find((candidate) => isValidFocusTarget(candidate, taskOverlay));
  if (draftField && focusTargetSafely(draftField, taskOverlay)) return true;

  const taskTitle = taskOverlay.querySelector<HTMLElement>('[data-task-field-read="title"]');
  return focusTargetSafely(taskTitle, taskOverlay);
}

export function AppNavigationDrawer({
  open,
  onOpenChange,
  triggerRef,
  portalContainer,
  ...navigationProps
}: AppNavigationDrawerProps): React.JSX.Element {
  const { privateContentHidden } = useSessionPrivatePortal();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {portalContainer && (
        <Dialog.Portal container={portalContainer}>
          <Dialog.Overlay
            data-testid="navigation-drawer-backdrop"
            className="fixed inset-0 z-(--z-overlay-backdrop) bg-black/40"
          />
          <Dialog.Content
            aria-describedby={undefined}
            data-layer-placement="anchored"
            data-navigation-drawer
            onEscapeKeyDown={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onInteractOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onPointerDownOutside={(event) =>
              preventPrivateLayerDismissal(event, privateContentHidden)
            }
            onFocusOutside={(event) => preventPrivateLayerDismissal(event, privateContentHidden)}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const activeModal = findOpenModal(event.currentTarget as HTMLElement);
              if (activeModal) {
                if (activeModal.getAttribute('aria-label') === 'Task details') {
                  if (!focusTaskOverlayReturnTarget(activeModal)) focusFirstInScope(activeModal);
                } else if (!activeModal.contains(document.activeElement)) {
                  focusFirstInScope(activeModal);
                }
                return;
              }
              const trigger = triggerRef.current;
              const modeSelection = navigationProps.modeSelectionFocusRef?.current ?? null;
              if (isValidFocusTarget(trigger)) {
                focusTargetSafely(trigger);
              } else if (isValidFocusTarget(modeSelection)) {
                focusTargetSafely(modeSelection);
              }
            }}
            className="fixed inset-y-0 left-0 z-(--z-overlay) flex max-h-[100dvh] max-w-full flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground outline-none"
            style={{ width: 'min(280px, 100vw)' }}
          >
            <div className="flex min-h-14 items-center justify-between border-b border-sidebar-border px-4">
              <Dialog.Title className="text-sm font-semibold text-foreground">
                Navigation
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close navigation"
                  className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
            <AppNavigationContent
              {...navigationProps}
              surface="drawer"
              onNavigate={() => onOpenChange(false)}
            />
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
