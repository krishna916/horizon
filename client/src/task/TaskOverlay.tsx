import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useCallback, useLayoutEffect, useRef } from 'react';

interface TaskOverlayProps {
  readonly open: boolean;
  readonly modal?: boolean;
  readonly onClose: () => void;
  readonly ariaLabel?: string;
  readonly children?: ReactNode;
  readonly workspaceHost: HTMLElement;
  readonly layoutTransition?: boolean;
  readonly onLayoutTransitionFocus?: () => void;
  readonly onContentChange?: (content: HTMLDivElement | null) => void;
  readonly onDetailSlotChange?: (slot: HTMLDivElement | null) => void;
}

export function TaskOverlay({
  open,
  modal = true,
  onClose,
  ariaLabel = 'Task details',
  children,
  workspaceHost,
  layoutTransition = false,
  onLayoutTransitionFocus,
  onContentChange,
  onDetailSlotChange,
}: TaskOverlayProps): React.JSX.Element {
  const openerRef = useRef<HTMLElement | null>(null);
  const hasOpenedRef = useRef(false);
  const setContentRef = useCallback(
    (element: HTMLDivElement | null) => {
      onContentChange?.(element);
    },
    [onContentChange]
  );

  useLayoutEffect(() => {
    if (!open) hasOpenedRef.current = false;
  }, [open]);

  return (
    <Dialog.Root open={open} modal={modal} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <Dialog.Portal container={workspaceHost}>
        <Dialog.Overlay
          data-testid="task-overlay-backdrop"
          className="absolute inset-0 z-40 bg-black/45"
        />
        <Dialog.Content
          ref={setContentRef}
          aria-label={ariaLabel}
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[role="alertdialog"]')) {
              event.preventDefault();
            }
          }}
          onOpenAutoFocus={(event) => {
            const contentAlreadyOpened = hasOpenedRef.current;
            hasOpenedRef.current = true;
            if (layoutTransition && !contentAlreadyOpened) {
              event.preventDefault();
              onLayoutTransitionFocus?.();
              return;
            }
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (layoutTransition) {
              onLayoutTransitionFocus?.();
              return;
            }
            const opener = openerRef.current;
            const fallback =
              document.querySelector<HTMLElement>('[data-task-list-heading]') ??
              document.querySelector<HTMLElement>('h1');
            const canRestoreToOpener = opener?.isConnected && opener !== document.body;
            (canRestoreToOpener ? opener : fallback)?.focus();
          }}
          className="absolute inset-y-0 right-0 z-50 flex h-full max-h-full w-[min(640px,100%)] max-w-full flex-col overflow-y-auto border-l border-border bg-background shadow-2xl outline-none"
        >
          <Dialog.Title className="sr-only">{ariaLabel}</Dialog.Title>
          <div ref={onDetailSlotChange} className="min-h-0 flex-1 overflow-y-auto">
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
