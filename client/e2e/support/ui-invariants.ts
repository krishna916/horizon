import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export interface UiInvariantOptions {
  /** Human label for failure messages, e.g. 'after opening drawer at 390×600'. */
  readonly step: string;
  /**
   * Set only for steps where no user action has happened yet (initial page load) or the
   * product intentionally leaves focus on body. Default false.
   */
  readonly allowBodyFocus?: boolean;
}

const CONTROL_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type=hidden])',
  'select',
  'textarea',
  '[role=button]',
  '[role=link]',
  '[role=menuitem]',
  '[role=tab]',
  '[role=checkbox]',
  '[role=switch]',
  '[contenteditable=true]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const MODAL_SELECTOR = [
  'dialog:modal',
  'dialog[open][aria-modal="true"]',
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"][aria-modal="true"]',
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
].join(', ');

export async function expectUiInvariants(page: Page, options: UiInvariantOptions): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );

  const violations = await page.evaluate(
    ({ allowBodyFocus, controlSelector, modalSelector }) => {
      const found: string[] = [];
      const documentElement = document.documentElement;
      const overflowX = documentElement.scrollWidth - documentElement.clientWidth;
      const overflowY = documentElement.scrollHeight - documentElement.clientHeight;

      if (overflowX > 1 || overflowY > 1) {
        found.push(
          `document overflow: x=${Math.max(0, overflowX)}px, y=${Math.max(0, overflowY)}px`
        );
      }

      function describe(element: Element | null): string {
        if (!element) return 'null';

        const tag = element.tagName.toLowerCase();
        const id = element.id ? `#${element.id}` : '';
        const role = element.getAttribute('role');
        const roleLabel = role ? `[role=${role}]` : '';
        const ariaLabel = element.getAttribute('aria-label')?.trim();
        const text = element.textContent?.replace(/\s+/g, ' ').trim();
        const rawLabel = ariaLabel || text;
        const label = rawLabel
          ? `[${ariaLabel ? 'aria-label' : 'text'}=${rawLabel.length > 30 ? `${rawLabel.slice(0, 27)}...` : rawLabel}]`
          : '';

        return `${tag}${id}${roleLabel}${label}`;
      }

      function isExposed(element: HTMLElement): boolean {
        const rect = element.getBoundingClientRect();
        return (
          element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          rect.width > 0 &&
          rect.height > 0 &&
          !element.closest('[inert], [aria-hidden="true"]')
        );
      }

      const exposedModals = Array.from(
        document.querySelectorAll<HTMLElement>(modalSelector)
      ).filter(
        (modal) => !modal.closest('[data-radix-popper-content-wrapper]') && isExposed(modal)
      );
      let topmostModal: HTMLElement | null = null;
      for (const modal of exposedModals) {
        const rect = modal.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        if (hit && modal.contains(hit)) topmostModal = modal;
      }

      if (exposedModals.length > 0 && !topmostModal) {
        found.push(`no topmost modal: ${exposedModals.map(describe).join(', ')}`);
      }

      const activeElement = document.activeElement;
      if (
        !allowBodyFocus &&
        (!activeElement || activeElement === document.body || activeElement === documentElement)
      ) {
        found.push(`focus on body: active=${describe(activeElement)}`);
      }

      if (topmostModal && activeElement !== topmostModal && !topmostModal.contains(activeElement)) {
        found.push(
          `focus outside topmost modal: active=${describe(activeElement)} topmost=${describe(topmostModal)}`
        );
      }

      const controls = Array.from(document.querySelectorAll<HTMLElement>(controlSelector)).filter(
        (control) => {
          if (!isExposed(control)) return false;
          return (
            exposedModals.length === 0 ||
            (topmostModal !== null && (control === topmostModal || topmostModal.contains(control)))
          );
        }
      );

      const overlapControls = controls.filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      });

      for (let firstIndex = 0; firstIndex < overlapControls.length; firstIndex += 1) {
        const first = overlapControls[firstIndex];
        if (!first) continue;
        const firstRect = first.getBoundingClientRect();

        for (
          let secondIndex = firstIndex + 1;
          secondIndex < overlapControls.length;
          secondIndex += 1
        ) {
          const second = overlapControls[secondIndex];
          if (!second) continue;
          if (first.contains(second) || second.contains(first)) continue;

          const secondRect = second.getBoundingClientRect();
          const left = Math.max(firstRect.left, secondRect.left);
          const right = Math.min(firstRect.right, secondRect.right);
          const top = Math.max(firstRect.top, secondRect.top);
          const bottom = Math.min(firstRect.bottom, secondRect.bottom);
          if (right - left <= 1 || bottom - top <= 1) continue;

          const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          // If another layer covers both controls, neither is the hit target and this pair is
          // not an overlap violation. If the hit lands inside either control, the other one
          // is visibly covered and cannot receive a click at that point.
          if (hit && (first.contains(hit) || second.contains(hit))) {
            found.push(`overlap: ${describe(first)} × ${describe(second)}`);
          }
        }
      }

      function getNearestScrollContainer(control: HTMLElement): HTMLElement | null {
        for (
          let ancestor = control.parentElement;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          const style = window.getComputedStyle(ancestor);
          const hasScrollOverflow =
            ancestor.scrollHeight > ancestor.clientHeight ||
            ancestor.scrollWidth > ancestor.clientWidth;
          const hasScrollingOverflowStyle = [style.overflowX, style.overflowY].some((value) =>
            ['auto', 'scroll', 'hidden'].includes(value)
          );
          if (hasScrollOverflow && hasScrollingOverflowStyle) return ancestor;
        }
        return null;
      }

      for (const control of controls) {
        const initialRect = control.getBoundingClientRect();
        const clippedToOnePixel = initialRect.width <= 1 || initialRect.height <= 1;
        if (clippedToOnePixel && control.tabIndex < 0) continue;

        const scrollContainer = getNearestScrollContainer(control);
        const scrollPositions: Array<{
          readonly element: HTMLElement;
          readonly top: number;
          readonly left: number;
        }> = [];

        for (
          let ancestor = control.parentElement;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          const style = window.getComputedStyle(ancestor);
          const hasScrollOverflow =
            ancestor.scrollHeight > ancestor.clientHeight ||
            ancestor.scrollWidth > ancestor.clientWidth;
          const hasScrollingOverflowStyle = [style.overflowX, style.overflowY].some((value) =>
            ['auto', 'scroll', 'hidden'].includes(value)
          );
          if (hasScrollOverflow && hasScrollingOverflowStyle) {
            scrollPositions.push({
              element: ancestor,
              top: ancestor.scrollTop,
              left: ancestor.scrollLeft,
            });
          }
        }
        const viewportScroll = { x: window.scrollX, y: window.scrollY };

        try {
          control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          if (clippedToOnePixel) continue;

          const rect = control.getBoundingClientRect();
          const containerLeft = scrollContainer
            ? scrollContainer.getBoundingClientRect().left + scrollContainer.clientLeft
            : 0;
          const containerTop = scrollContainer
            ? scrollContainer.getBoundingClientRect().top + scrollContainer.clientTop
            : 0;
          const containerRight = scrollContainer
            ? containerLeft + scrollContainer.clientWidth
            : window.innerWidth;
          const containerBottom = scrollContainer
            ? containerTop + scrollContainer.clientHeight
            : window.innerHeight;
          const containerDx = Math.max(0, containerLeft - rect.left, rect.right - containerRight);
          const containerDy = Math.max(0, containerTop - rect.top, rect.bottom - containerBottom);
          const viewportDx = Math.max(0, -rect.left, rect.right - window.innerWidth);
          const viewportDy = Math.max(0, -rect.top, rect.bottom - window.innerHeight);
          const dx = Math.max(containerDx, viewportDx);
          const dy = Math.max(containerDy, viewportDy);

          if (dx > 1 || dy > 1) {
            found.push(
              `unreachable: ${describe(control)} outside ${scrollContainer ? describe(scrollContainer) : 'viewport'} by ${dx.toFixed(1)},${dy.toFixed(1)}`
            );
          }
        } finally {
          for (const position of scrollPositions) {
            position.element.scrollTop = position.top;
            position.element.scrollLeft = position.left;
          }
          window.scrollTo(viewportScroll.x, viewportScroll.y);
        }
      }

      return found;
    },
    {
      allowBodyFocus: options.allowBodyFocus ?? false,
      controlSelector: CONTROL_SELECTOR,
      modalSelector: MODAL_SELECTOR,
    }
  );

  expect(violations, options.step).toEqual([]);
}
