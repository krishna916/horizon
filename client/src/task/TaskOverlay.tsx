import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { focusFirstInScope, focusTargetSafely, isValidFocusTarget } from '@/lib/focus';
import { PageFocusContext } from '@/lib/PageFocusContext';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';

interface TaskOverlayProps {
  readonly open: boolean;
  readonly modal?: boolean;
  readonly onGuardEscape?: (event: Event) => void;
  readonly onClose: () => void;
  readonly focusTaskTitle?: boolean;
  readonly focusCreateTitle?: boolean;
  readonly onRestoreFocus?: () => boolean;
  readonly ariaLabel?: string;
  readonly children?: ReactNode;
  readonly workspaceHost: HTMLElement;
  readonly layoutTransition?: boolean;
  readonly onLayoutTransitionFocus?: () => void;
  readonly onContentChange?: (content: HTMLDivElement | null) => void;
  readonly onDetailSlotChange?: (slot: HTMLDivElement | null) => void;
}

function focusOverlayTitle(content: HTMLDivElement | null, selector: string): void {
  const title = content?.querySelector<HTMLElement>(selector);
  if (!title || !focusTargetSafely(title, content)) {
    if (content) focusTargetSafely(content, content);
  }
}

export function TaskOverlay({
  open,
  modal = true,
  onGuardEscape,
  onClose,
  focusTaskTitle = false,
  focusCreateTitle = false,
  onRestoreFocus,
  ariaLabel = 'Task details',
  children,
  workspaceHost,
  layoutTransition = false,
  onLayoutTransitionFocus,
  onContentChange,
  onDetailSlotChange,
}: TaskOverlayProps): React.JSX.Element {
  const pageFocusContext = useContext(PageFocusContext);
  const { privateContentHidden } = useSessionPrivatePortal();
  const openerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const hasOpenedRef = useRef(false);
  const previousModalRef = useRef(modal);
  const pageNavigationRevisionRef = useRef(pageFocusContext?.getNavigationRevision() ?? 0);
  const setContentRef = useCallback(
    (element: HTMLDivElement | null) => {
      contentRef.current = element;
      onContentChange?.(element);
    },
    [onContentChange]
  );

  useLayoutEffect(() => {
    if (!open) hasOpenedRef.current = false;
  }, [open]);

  useLayoutEffect(() => {
    if (!open) previousModalRef.current = modal;
  }, [modal, open]);

  return (
    <Dialog.Root open={open} modal={modal} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <Dialog.Portal container={workspaceHost}>
        <Dialog.Overlay
          data-testid="task-overlay-backdrop"
          className="absolute inset-0 z-(--z-overlay-backdrop) bg-black/45"
        />
        <Dialog.Content
          ref={setContentRef}
          data-layer-placement="anchored"
          aria-label={ariaLabel}
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (preventPrivateLayerDismissal(event, privateContentHidden)) return;
            const targetIsOpenAlertDialog =
              event.target instanceof Element &&
              event.target.closest('[role="alertdialog"][data-state="open"]') !== null;
            if (!modal && targetIsOpenAlertDialog) {
              event.preventDefault();
            }
            if (!modal) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (preventPrivateLayerDismissal(event, privateContentHidden)) return;
            if (!modal) {
              event.preventDefault();
              const guard = document.querySelector<HTMLElement>(
                '[role="alertdialog"][data-state="open"]'
              );
              if (guard) {
                event.detail.originalEvent.preventDefault();
                const activeElement =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
                if (!isValidFocusTarget(activeElement, guard)) focusFirstInScope(guard);
              }
            }
          }}
          onFocusOutside={(event) => {
            if (preventPrivateLayerDismissal(event, privateContentHidden)) return;
            if (!modal) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (preventPrivateLayerDismissal(event, privateContentHidden)) return;
            if (event.target instanceof Element && event.target.closest('[data-handles-escape]')) {
              event.preventDefault();
            }
            if (!modal) {
              event.preventDefault();
              // This layer is highest during the guard handoff, so send Escape back to the guard.
              onGuardEscape?.(event);
            }
          }}
          onOpenAutoFocus={(event) => {
            pageNavigationRevisionRef.current = pageFocusContext?.getNavigationRevision() ?? 0;
            const contentAlreadyOpened = hasOpenedRef.current;
            hasOpenedRef.current = true;
            const modalityChangedWhileOpen = previousModalRef.current !== modal;
            previousModalRef.current = modal;
            if (modalityChangedWhileOpen) {
              event.preventDefault();
              onLayoutTransitionFocus?.();
              return;
            }
            if (layoutTransition && !contentAlreadyOpened) {
              event.preventDefault();
              onLayoutTransitionFocus?.();
              return;
            }
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            if (focusTaskTitle) {
              event.preventDefault();
              focusOverlayTitle(contentRef.current, '[data-task-field-read="title"]');
              return;
            }
            if (focusCreateTitle) {
              event.preventDefault();
              focusOverlayTitle(contentRef.current, '#task-create-title');
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (
              pageFocusContext &&
              pageFocusContext.getNavigationRevision() !== pageNavigationRevisionRef.current
            ) {
              return;
            }
            if (open && previousModalRef.current !== modal) return;
            if (layoutTransition) {
              onLayoutTransitionFocus?.();
              return;
            }
            if (onRestoreFocus?.()) return;
            const opener = openerRef.current;
            const fallback =
              document.querySelector<HTMLElement>('[data-task-list-heading]') ??
              document.querySelector<HTMLElement>('h1');
            const canRestoreToOpener = opener?.isConnected && opener !== document.body;
            (canRestoreToOpener ? opener : fallback)?.focus();
          }}
          className="absolute inset-y-0 right-0 z-(--z-overlay) flex h-full max-h-full w-[min(640px,100%)] max-w-full flex-col overflow-y-auto scroll-py-3 border-l border-border bg-background shadow-2xl outline-none"
        >
          <Dialog.Title className="sr-only">{ariaLabel}</Dialog.Title>
          <div ref={onDetailSlotChange} className="min-h-0 flex-1 overflow-y-auto scroll-py-3">
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
