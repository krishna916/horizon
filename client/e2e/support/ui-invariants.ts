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
  /** Skip the animation-frame settle when the page clock has been paused by a test. */
  readonly clockControlled?: boolean;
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
  if (!options.clockControlled) {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
  }

  const violations = await page.evaluate(
    ({ allowBodyFocus, controlSelector, modalSelector }) => {
      const found: string[] = [];
      const documentElement = document.documentElement;
      const overflowX = documentElement.scrollWidth - documentElement.clientWidth;
      const overflowY = documentElement.scrollHeight - documentElement.clientHeight;
      // This boundary wraps AppShell at every responsive width; the navigation trigger is conditional.
      const shellMounted = document.querySelector('[data-testid="private-content"]') !== null;

      if (overflowX > 1 || (shellMounted && overflowY > 1)) {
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

      function describeBox(rect: DOMRect): string {
        return `{left=${rect.left.toFixed(1)}px, top=${rect.top.toFixed(1)}px, right=${rect.right.toFixed(1)}px, bottom=${rect.bottom.toFixed(1)}px, width=${rect.width.toFixed(1)}px, height=${rect.height.toFixed(1)}px}`;
      }

      for (const modal of exposedModals) {
        const rect = modal.getBoundingClientRect();
        const layer = describe(modal);
        const box = describeBox(rect);
        const outsideViewport =
          rect.left < 0 ||
          rect.top < 0 ||
          rect.right > window.innerWidth ||
          rect.bottom > window.innerHeight;

        if (outsideViewport) {
          found.push(
            `modal outside viewport: ${layer} box=${box} viewport={width=${window.innerWidth}px, height=${window.innerHeight}px}`
          );
        }

        const anchored = modal.closest('[data-layer-placement="anchored"]') !== null;
        if (!anchored) {
          const deltaX = Math.abs(rect.left + rect.width / 2 - window.innerWidth / 2);
          const deltaY = Math.abs(rect.top + rect.height / 2 - window.innerHeight / 2);
          if (deltaX > 2 || deltaY > 2) {
            found.push(
              `modal off-centre: ${layer} box=${box} viewport-centre={x=${(window.innerWidth / 2).toFixed(1)}px, y=${(window.innerHeight / 2).toFixed(1)}px} delta={x=${deltaX.toFixed(1)}px, y=${deltaY.toFixed(1)}px}`
            );
          }
        }
      }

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

      const allowedModalBodyFocus = allowBodyFocus && activeElement === document.body;
      if (
        topmostModal &&
        activeElement !== topmostModal &&
        !topmostModal.contains(activeElement) &&
        !allowedModalBodyFocus
      ) {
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
        if (rect.width <= 1 || rect.height <= 1) return false;

        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        if (
          centerX < 0 ||
          centerX >= window.innerWidth ||
          centerY < 0 ||
          centerY >= window.innerHeight
        ) {
          return false;
        }

        for (
          let ancestor = control.parentElement;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          const style = window.getComputedStyle(ancestor);
          const clipsX = ['auto', 'scroll', 'hidden', 'clip', 'overlay'].includes(style.overflowX);
          const clipsY = ['auto', 'scroll', 'hidden', 'clip', 'overlay'].includes(style.overflowY);
          if (!clipsX && !clipsY) continue;

          const ancestorRect = ancestor.getBoundingClientRect();
          const left = ancestorRect.left + ancestor.clientLeft;
          const top = ancestorRect.top + ancestor.clientTop;
          const right = left + ancestor.clientWidth;
          const bottom = top + ancestor.clientHeight;
          if (
            (clipsX && (centerX < left || centerX >= right)) ||
            (clipsY && (centerY < top || centerY >= bottom))
          ) {
            return false;
          }
        }

        return true;
      });

      // Sample each control's own centre so a corner overlap does not fail when both controls
      // still receive pointer hits at their centres. Ignore normal scroll-under at sticky/fixed
      // layers; nested controls are intentionally ignored.
      for (const control of overlapControls) {
        const rect = control.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        if (!hit) continue;

        const coveringControl = overlapControls.find(
          (other) =>
            other !== control &&
            !control.contains(other) &&
            !other.contains(control) &&
            other.contains(hit)
        );
        if (coveringControl && !isScrollUnderOverlap(coveringControl, control)) {
          found.push(`overlap: ${describe(control)} × ${describe(coveringControl)}`);
        }
      }

      function getNearestScrollContainer(
        control: HTMLElement,
        axis: 'x' | 'y'
      ): HTMLElement | null {
        for (
          let ancestor = control.parentElement;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          const style = window.getComputedStyle(ancestor);
          const overflow = axis === 'x' ? style.overflowX : style.overflowY;
          const hasScrollOverflow =
            axis === 'x'
              ? ancestor.scrollWidth > ancestor.clientWidth
              : ancestor.scrollHeight > ancestor.clientHeight;
          if (['auto', 'scroll'].includes(overflow) && hasScrollOverflow) return ancestor;
        }
        return null;
      }

      function getStickyOrFixedAncestor(control: HTMLElement): HTMLElement | null {
        for (
          let ancestor: HTMLElement | null = control;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          const position = window.getComputedStyle(ancestor).position;
          if (position === 'sticky' || position === 'fixed') return ancestor;
        }
        return null;
      }

      function isScrollUnderOverlap(covering: HTMLElement, covered: HTMLElement): boolean {
        const coveringLayer = getStickyOrFixedAncestor(covering);
        return (
          coveringLayer !== null &&
          !coveringLayer.contains(covered) &&
          getStickyOrFixedAncestor(covered) === null &&
          (getNearestScrollContainer(covered, 'x') !== null ||
            getNearestScrollContainer(covered, 'y') !== null)
        );
      }

      function usesViewportBounds(control: HTMLElement): boolean {
        if (control.closest('dialog:modal')) return true;
        for (
          let ancestor: HTMLElement | null = control;
          ancestor && ancestor !== documentElement;
          ancestor = ancestor.parentElement
        ) {
          if (window.getComputedStyle(ancestor).position === 'fixed') return true;
        }
        return false;
      }

      function intersectsAtLeastOnePixel(
        rect: DOMRect,
        bounds: {
          readonly left: number;
          readonly top: number;
          readonly right: number;
          readonly bottom: number;
        }
      ): boolean {
        return (
          Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left) >= 1 &&
          Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top) >= 1
        );
      }

      for (const control of controls) {
        const initialRect = control.getBoundingClientRect();
        const clippedToOnePixel = initialRect.width <= 1 || initialRect.height <= 1;
        if (clippedToOnePixel && control.tabIndex < 0) continue;

        const viewportOnly = usesViewportBounds(control);
        const scrollContainerX = viewportOnly ? null : getNearestScrollContainer(control, 'x');
        const scrollContainerY = viewportOnly ? null : getNearestScrollContainer(control, 'y');
        const scrollPositions: Array<{
          readonly element: HTMLElement;
          readonly top: number;
          readonly left: number;
          readonly scrollableX: boolean;
          readonly scrollableY: boolean;
          readonly clipsX: boolean;
          readonly clipsY: boolean;
        }> = [];

        if (!viewportOnly) {
          for (
            let ancestor = control.parentElement;
            ancestor && ancestor !== documentElement;
            ancestor = ancestor.parentElement
          ) {
            const style = window.getComputedStyle(ancestor);
            const clipsX = style.overflowX !== 'visible';
            const clipsY = style.overflowY !== 'visible';
            const scrollableX =
              ['auto', 'scroll'].includes(style.overflowX) &&
              ancestor.scrollWidth > ancestor.clientWidth;
            const scrollableY =
              ['auto', 'scroll'].includes(style.overflowY) &&
              ancestor.scrollHeight > ancestor.clientHeight;
            if (clipsX || clipsY) {
              scrollPositions.push({
                element: ancestor,
                top: ancestor.scrollTop,
                left: ancestor.scrollLeft,
                scrollableX,
                scrollableY,
                clipsX,
                clipsY,
              });
            }
          }
        }
        const viewportScroll = { x: window.scrollX, y: window.scrollY };

        try {
          control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          if (clippedToOnePixel) continue;

          // `scrollIntoView` can also scroll overflow:hidden ancestors programmatically. Restore
          // those axes before measuring because they are clips, not user-scrollable containers.
          for (const position of scrollPositions) {
            if (!position.scrollableX) position.element.scrollLeft = position.left;
            if (!position.scrollableY) position.element.scrollTop = position.top;
          }

          const rect = control.getBoundingClientRect();
          const boundsFor = (element: HTMLElement) => {
            const containerRect = element.getBoundingClientRect();
            return {
              left: containerRect.left + element.clientLeft,
              top: containerRect.top + element.clientTop,
              right: containerRect.left + element.clientLeft + element.clientWidth,
              bottom: containerRect.top + element.clientTop + element.clientHeight,
            };
          };
          const containerBoundsX = scrollContainerX ? boundsFor(scrollContainerX) : null;
          const containerBoundsY = scrollContainerY ? boundsFor(scrollContainerY) : null;
          const viewportBounds = {
            left: 0,
            top: 0,
            right: window.innerWidth,
            bottom: window.innerHeight,
          };
          const outsideViewport = !intersectsAtLeastOnePixel(rect, viewportBounds);
          const outsideContainerX =
            containerBoundsX !== null &&
            Math.min(rect.right, containerBoundsX.right) -
              Math.max(rect.left, containerBoundsX.left) <
              1;
          const outsideContainerY =
            containerBoundsY !== null &&
            Math.min(rect.bottom, containerBoundsY.bottom) -
              Math.max(rect.top, containerBoundsY.top) <
              1;
          const clippedAncestor = scrollPositions.find((position) => {
            const bounds = boundsFor(position.element);
            const clippedX =
              position.clipsX &&
              Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left) < 1;
            const clippedY =
              position.clipsY &&
              Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top) < 1;
            return clippedX || clippedY;
          });
          const failedContainer =
            clippedAncestor?.element ??
            (outsideContainerX ? scrollContainerX : outsideContainerY ? scrollContainerY : null);
          const failureBounds = failedContainer ? boundsFor(failedContainer) : viewportBounds;
          const containerDx = failedContainer
            ? Math.max(0, failureBounds.left + 1 - rect.right, rect.left + 1 - failureBounds.right)
            : 0;
          const containerDy = failedContainer
            ? Math.max(0, failureBounds.top + 1 - rect.bottom, rect.top + 1 - failureBounds.bottom)
            : 0;
          const viewportDx = Math.max(0, -rect.left, rect.right - window.innerWidth);
          const viewportDy = Math.max(0, -rect.top, rect.bottom - window.innerHeight);
          const dx = failedContainer ? containerDx : viewportDx;
          const dy = failedContainer ? containerDy : viewportDy;

          if (failedContainer || outsideViewport) {
            found.push(
              `unreachable: ${describe(control)} outside ${failedContainer ? describe(failedContainer) : 'viewport'} by ${dx.toFixed(1)},${dy.toFixed(1)}`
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
