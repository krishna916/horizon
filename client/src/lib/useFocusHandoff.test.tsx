import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFocusHandoff } from './useFocusHandoff';

describe('useFocusHandoff', () => {
  it('focuses the target once it is rendered', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    document.body.append(origin, target);
    origin.focus();

    const { result } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));

    expect(target).toHaveFocus();
  });

  it('scrolls a successfully handed-off target into the nearest view', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    document.body.append(origin, target);
    origin.focus();

    const { result } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));

    expect(target).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('keeps the current list position when a caller disables scroll on the handoff', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    document.body.append(origin, target);
    origin.focus();

    const { result } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target, { scroll: false }));

    expect(target).toHaveFocus();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('waits while the target is missing', () => {
    const origin = document.createElement('button');
    document.body.append(origin);
    origin.focus();
    let target: HTMLButtonElement | null = null;

    const { result, rerender } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));
    expect(origin).toHaveFocus();

    target = document.createElement('button');
    document.body.append(target);
    rerender();

    expect(target).toHaveFocus();
  });

  it('drops an unresolved request on the first focus move even if focus returns to its origin', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    const other = document.createElement('button');
    target.disabled = true;
    document.body.append(origin, target, other);
    origin.focus();

    const { result, rerender } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));
    expect(origin).toHaveFocus();

    other.focus();
    origin.focus();
    target.disabled = false;
    rerender();

    expect(origin).toHaveFocus();
    expect(target).not.toHaveFocus();
  });

  it('drops the request when the user has moved focus', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    const other = document.createElement('button');
    document.body.append(origin, target, other);
    origin.focus();

    const { result, rerender } = renderHook(() => useFocusHandoff());
    act(() => {
      result.current.request(() => target);
      other.focus();
    });
    rerender();

    expect(other).toHaveFocus();
  });

  it('does not take focus out of an open modal', () => {
    const modal = document.createElement('div');
    const origin = document.createElement('button');
    const target = document.createElement('button');
    modal.setAttribute('role', 'dialog');
    modal.dataset.state = 'open';
    modal.append(origin);
    document.body.append(modal, target);
    origin.focus();

    const { result, rerender } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));
    expect(origin).toHaveFocus();

    modal.remove();
    rerender();
    expect(target).not.toHaveFocus();
  });

  it('cancel prevents a later handoff', () => {
    const origin = document.createElement('button');
    document.body.append(origin);
    origin.focus();
    let target: HTMLButtonElement | null = null;

    const { result, rerender } = renderHook(() => useFocusHandoff());
    act(() => {
      result.current.request(() => target);
      result.current.cancel();
    });

    target = document.createElement('button');
    document.body.append(target);
    rerender();
    expect(origin).toHaveFocus();
  });

  it('accepts an aria-disabled target', () => {
    const origin = document.createElement('button');
    const target = document.createElement('button');
    target.setAttribute('aria-disabled', 'true');
    document.body.append(origin, target);
    origin.focus();

    const { result } = renderHook(() => useFocusHandoff());
    act(() => result.current.request(() => target));

    expect(target).toHaveFocus();
  });

  it('a newer request replaces the older one', () => {
    const origin = document.createElement('button');
    const firstTarget = document.createElement('button');
    const secondTarget = document.createElement('button');
    document.body.append(origin, firstTarget, secondTarget);
    origin.focus();

    const { result } = renderHook(() => useFocusHandoff());
    act(() => {
      result.current.request(() => firstTarget);
      result.current.request(() => secondTarget);
    });

    expect(secondTarget).toHaveFocus();
    expect(firstTarget).not.toHaveFocus();
  });

  it('keeps request and cancel stable across commits', () => {
    const { result, rerender } = renderHook(() => useFocusHandoff());
    const { request, cancel } = result.current;

    rerender();

    expect(result.current.request).toBe(request);
    expect(result.current.cancel).toBe(cancel);
  });
});
