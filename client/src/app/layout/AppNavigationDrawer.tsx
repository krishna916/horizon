import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { RefObject } from 'react';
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

export function AppNavigationDrawer({
  open,
  onOpenChange,
  triggerRef,
  portalContainer,
  ...navigationProps
}: AppNavigationDrawerProps): React.JSX.Element {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {portalContainer && (
        <Dialog.Portal container={portalContainer}>
          <Dialog.Overlay
            data-testid="navigation-drawer-backdrop"
            className="fixed inset-0 z-40 bg-black/40"
          />
          <Dialog.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const activeModal = Array.from(
                document.querySelectorAll<HTMLElement>(
                  'dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
                )
              )
                .filter((modal) => modal !== event.currentTarget)
                .find(
                  (modal) =>
                    !modal.hidden &&
                    !modal.closest('[inert]') &&
                    !modal.closest('[aria-hidden="true"]')
                );
              if (activeModal) {
                if (!activeModal.contains(document.activeElement)) {
                  const focusTarget = activeModal.querySelector<HTMLElement>(
                    '[data-note-modal-initial-focus], button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
                  );
                  (focusTarget ?? activeModal).focus();
                }
                return;
              }
              const trigger = triggerRef.current;
              if (
                trigger?.isConnected &&
                !trigger.disabled &&
                !trigger.closest('[inert]') &&
                !trigger.closest('[aria-hidden="true"]')
              ) {
                trigger.focus();
              }
            }}
            className="fixed inset-y-0 left-0 z-50 flex max-h-[100dvh] max-w-full flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground outline-none"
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
