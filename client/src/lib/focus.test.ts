import { describe, expect, it, vi } from 'vitest';
import { findOpenModal, focusFirstInScope, focusTargetSafely, isValidFocusTarget } from './focus';

describe('focus helpers', () => {
  it('accepts only connected, visible targets inside the permitted scope', () => {
    const scope = document.createElement('section');
    const valid = document.createElement('button');
    const hidden = document.createElement('button');
    const disabled = document.createElement('button');
    scope.append(valid, hidden, disabled);
    document.body.append(scope);

    hidden.hidden = true;
    disabled.disabled = true;

    expect(isValidFocusTarget(valid, scope)).toBe(true);
    expect(isValidFocusTarget(hidden, scope)).toBe(false);
    expect(isValidFocusTarget(disabled, scope)).toBe(false);
    expect(isValidFocusTarget(valid, document.createElement('div'))).toBe(false);

    const inertParent = document.createElement('div');
    const inertTarget = document.createElement('button');
    inertParent.inert = true;
    inertParent.append(inertTarget);
    document.body.append(inertParent);
    expect(isValidFocusTarget(inertTarget)).toBe(false);

    const ariaHiddenParent = document.createElement('div');
    const ariaHiddenTarget = document.createElement('button');
    ariaHiddenParent.setAttribute('aria-hidden', 'true');
    ariaHiddenParent.append(ariaHiddenTarget);
    document.body.append(ariaHiddenParent);
    expect(isValidFocusTarget(ariaHiddenTarget)).toBe(false);

    const transparentParent = document.createElement('div');
    const transparentTarget = document.createElement('button');
    transparentParent.style.opacity = '0';
    transparentParent.append(transparentTarget);
    document.body.append(transparentParent);
    expect(isValidFocusTarget(transparentTarget)).toBe(false);
    expect(isValidFocusTarget(valid, scope)).toBe(true);

    scope.remove();
    inertParent.remove();
    ariaHiddenParent.remove();
    transparentParent.remove();
    expect(isValidFocusTarget(valid, scope)).toBe(false);
  });

  it('allows an aria-disabled target only when explicitly requested', () => {
    const scope = document.createElement('section');
    const target = document.createElement('button');
    target.setAttribute('aria-disabled', 'true');
    scope.append(target);
    document.body.append(scope);

    expect(isValidFocusTarget(target)).toBe(false);
    expect(isValidFocusTarget(target, scope, { allowAriaDisabled: true })).toBe(true);
    expect(focusTargetSafely(target, scope, { allowAriaDisabled: true })).toBe(true);
    expect(target).toHaveFocus();

    scope.setAttribute('aria-disabled', 'true');
    expect(isValidFocusTarget(target, scope, { allowAriaDisabled: true })).toBe(false);

    scope.remove();
  });

  it('allows an opacity-zero target only when explicitly requested for that target', () => {
    const scope = document.createElement('section');
    const target = document.createElement('button');
    const other = document.createElement('button');
    target.style.opacity = '0';
    other.style.opacity = '0';
    scope.append(target, other);
    document.body.append(scope);

    expect(isValidFocusTarget(target)).toBe(false);
    expect(isValidFocusTarget(target, scope, { allowOpacityZero: true })).toBe(true);
    expect(focusTargetSafely(target, scope, { allowOpacityZero: true })).toBe(true);
    expect(target).toHaveFocus();
    expect(isValidFocusTarget(other)).toBe(false);

    scope.style.opacity = '0';
    expect(isValidFocusTarget(target, scope, { allowOpacityZero: true })).toBe(false);

    scope.remove();
  });

  it('passes the opacity exception to checkVisibility only for the captured target', () => {
    const target = document.createElement('button');
    const other = document.createElement('button');
    target.style.opacity = '0';
    other.style.opacity = '0.5';
    const targetCheck = vi.fn(
      (options?: { checkOpacity?: boolean }) => options?.checkOpacity === false
    );
    const otherCheck = vi.fn(
      (options?: { checkOpacity?: boolean }) => options?.checkOpacity === false
    );
    Object.defineProperty(target, 'checkVisibility', { configurable: true, value: targetCheck });
    Object.defineProperty(other, 'checkVisibility', { configurable: true, value: otherCheck });
    document.body.append(target, other);

    expect(isValidFocusTarget(target, undefined, { allowOpacityZero: true })).toBe(true);
    expect(targetCheck).toHaveBeenCalledWith({ checkOpacity: false, checkVisibilityCSS: true });
    expect(isValidFocusTarget(other)).toBe(false);
    expect(otherCheck).toHaveBeenCalledWith({ checkOpacity: true, checkVisibilityCSS: true });

    target.remove();
    other.remove();
  });

  it('finds the modal containing focus and excludes a closing modal', () => {
    const olderModal = document.createElement('div');
    const activeModal = document.createElement('div');
    const focusedControl = document.createElement('button');
    olderModal.setAttribute('role', 'dialog');
    olderModal.dataset.state = 'open';
    activeModal.setAttribute('role', 'alertdialog');
    activeModal.dataset.state = 'open';
    activeModal.append(focusedControl);
    document.body.append(olderModal, activeModal);
    focusedControl.focus();

    expect(findOpenModal()).toBe(activeModal);
    expect(findOpenModal(activeModal)).toBe(olderModal);

    olderModal.remove();
    activeModal.remove();
  });

  it('counts only modal native dialogs and keeps Radix modal entries', () => {
    const popup = document.createElement('dialog');
    popup.setAttribute('open', '');
    const modalDialog = document.createElement('dialog');
    modalDialog.setAttribute('open', '');
    modalDialog.setAttribute('aria-modal', 'true');
    const radixDialog = document.createElement('div');
    radixDialog.setAttribute('role', 'dialog');
    radixDialog.dataset.state = 'open';
    document.body.append(popup);
    expect(findOpenModal()).toBeNull();

    document.body.append(modalDialog, radixDialog);

    expect(findOpenModal()).toBe(radixDialog);
    radixDialog.remove();
    expect(findOpenModal()).toBe(modalDialog);

    popup.remove();
    modalDialog.remove();
  });

  it('finds an open modal inside a display-contents portal container', () => {
    const previousCheckVisibility = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'checkVisibility'
    );
    Object.defineProperty(HTMLElement.prototype, 'checkVisibility', {
      configurable: true,
      value: vi.fn(function (this: HTMLElement) {
        return window.getComputedStyle(this).display !== 'contents';
      }),
    });

    const portalContainer = document.createElement('div');
    portalContainer.style.display = 'contents';
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.dataset.state = 'open';
    const focusedControl = document.createElement('button');
    modal.append(focusedControl);
    portalContainer.append(modal);
    document.body.append(portalContainer);

    try {
      focusedControl.focus();

      expect(findOpenModal()).toBe(modal);
      expect(isValidFocusTarget(focusedControl, modal)).toBe(true);
    } finally {
      portalContainer.remove();
      if (previousCheckVisibility) {
        Object.defineProperty(HTMLElement.prototype, 'checkVisibility', previousCheckVisibility);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'checkVisibility');
      }
    }
  });

  it('focuses the first valid logical control within a scope', () => {
    const scope = document.createElement('section');
    const disabled = document.createElement('button');
    const hidden = document.createElement('button');
    const target = document.createElement('button');
    disabled.disabled = true;
    hidden.hidden = true;
    target.textContent = 'Continue';
    scope.append(disabled, hidden, target);
    document.body.append(scope);

    expect(focusFirstInScope(scope)).toBe(target);
    expect(target).toHaveFocus();

    scope.remove();
  });

  it('falls through when an earlier eligible focus target refuses focus', () => {
    const scope = document.createElement('section');
    const first = document.createElement('button');
    const second = document.createElement('button');
    first.textContent = 'Unavailable first target';
    second.textContent = 'Available next target';
    vi.spyOn(first, 'focus').mockImplementation(() => {});
    scope.append(first, second);
    document.body.append(scope);

    expect(focusFirstInScope(scope)).toBe(second);
    expect(second).toHaveFocus();

    scope.remove();
  });
});
