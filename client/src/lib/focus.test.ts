import { describe, expect, it } from 'vitest';
import { findOpenModal, focusFirstInScope, isValidFocusTarget } from './focus';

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
});
