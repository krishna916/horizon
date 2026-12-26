const MODAL_SELECTOR =
  'dialog[open][aria-modal="true"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
const FOCUSABLE_SELECTOR =
  '[data-note-modal-initial-focus], button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export interface FocusOptions {
  readonly allowAriaDisabled?: boolean;
  readonly allowOpacityZero?: boolean;
}

function isExposed(target: HTMLElement, options?: FocusOptions): boolean {
  if (!target.isConnected || target.hidden || target.inert || target.matches(':disabled'))
    return false;
  if (target.getAttribute('aria-disabled') === 'true' && !options?.allowAriaDisabled) return false;

  for (let current: HTMLElement | null = target; current; current = current.parentElement) {
    if (
      current.hidden ||
      current.inert ||
      current.getAttribute('aria-hidden') === 'true' ||
      (current.getAttribute('aria-disabled') === 'true' &&
        !(current === target && options?.allowAriaDisabled))
    ) {
      return false;
    }

    const style = window.getComputedStyle(current);
    const opacityIsAllowed = current === target && options?.allowOpacityZero;
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      (style.opacity === '0' && !opacityIsAllowed)
    ) {
      return false;
    }
    const visibilityCheck = current as HTMLElement & {
      checkVisibility?: (options?: {
        checkOpacity?: boolean;
        checkVisibilityCSS?: boolean;
      }) => boolean;
    };
    if (
      (current === target || style.display !== 'contents') &&
      visibilityCheck.checkVisibility &&
      !visibilityCheck.checkVisibility({
        checkOpacity: !opacityIsAllowed,
        checkVisibilityCSS: true,
      })
    ) {
      return false;
    }
  }

  return true;
}

export function isValidFocusTarget(
  target: HTMLElement | null,
  permittedScope?: HTMLElement | null,
  options?: FocusOptions
): target is HTMLElement {
  if (!target || !isExposed(target, options)) return false;
  if (!permittedScope) return true;
  return (
    isExposed(permittedScope, permittedScope === target ? options : undefined) &&
    (target === permittedScope || permittedScope.contains(target))
  );
}

export function findOpenModal(exclude?: HTMLElement | null): HTMLElement | null {
  const modals = Array.from(document.querySelectorAll<HTMLElement>(MODAL_SELECTOR)).filter(
    (modal) => modal !== exclude && isExposed(modal)
  );
  const activeElement = document.activeElement;
  return modals.find((modal) => modal.contains(activeElement)) ?? modals.at(-1) ?? null;
}

export function focusTargetSafely(
  target: HTMLElement | null,
  scope?: HTMLElement | null,
  options?: FocusOptions
): boolean {
  if (!isValidFocusTarget(target, scope, options)) return false;
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
  return document.activeElement === target;
}

export function focusFirstInScope(scope: HTMLElement): HTMLElement | null {
  for (const candidate of scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) {
    if (isValidFocusTarget(candidate, scope) && focusTargetSafely(candidate, scope))
      return candidate;
  }
  return focusTargetSafely(scope, scope) ? scope : null;
}
