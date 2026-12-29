import { randomUUID } from 'node:crypto';
import type { Browser, Locator, Page } from '@playwright/test';
import { createApi } from '../support/api';
import { holdRequest } from '../support/network';
import {
  expireSession,
  observePrivateContentOverlap,
  observePrivateContentVisibility,
} from '../support/session';
import { expect, test } from '../support/fixtures';
import { loginUser, registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';
import { pressAndExpectFocus } from '../support/keyboard';
import { settleRequests } from '../support/network';

type ShellApi = ReturnType<typeof createApi>;

const HEIGHTS = [360, 600, 900] as const;
const WIDTHS = [390, 767, 768, 1024, 1151, 1152, 1440] as const;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function registerSecondOwner(browser: Browser, baseURL: string | undefined) {
  if (!baseURL) throw new Error('The real e2e baseURL is required to register a second owner');
  const otherContext = await browser.newContext({ baseURL });
  try {
    return await registerUser(otherContext.request, { label: 'responsive-shell-owner-b' });
  } finally {
    await otherContext.close();
  }
}

async function openDrawer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
  await expectUiInvariants(page, { step: 'after opening navigation drawer' });
}

async function shellGeometry(page: Page) {
  await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
  await expect(page.locator('[data-testid="private-content"] > div')).toBeVisible();
  await expect(page.locator('main')).toBeVisible();
  return page.evaluate(() => {
    const main = document.querySelector('main');
    const sidebar = document.querySelector('aside[aria-label="Navigation sidebar"]');
    const shell = document.querySelector<HTMLElement>('[data-testid="private-content"] > div');
    if (!main || !shell) throw new Error('The authenticated shell geometry is missing');
    const shellRect = shell.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const sidebarRect = sidebar?.getBoundingClientRect();
    const rootFontSize = getComputedStyle(document.documentElement).fontSize;
    const clippedControlCount = Array.from(
      document.querySelectorAll<HTMLElement>('header button, header input, aside button, aside a')
    ).filter((control) => {
      const rect = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0 &&
        (rect.left < shellRect.left || rect.right > shellRect.right)
      );
    }).length;
    return {
      viewportWidth: window.innerWidth,
      rootFontSize,
      remPx: Number.parseFloat(rootFontSize),
      colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      documentScrollWidth: document.documentElement.scrollWidth,
      shellLeft: shellRect.left,
      shellRight: shellRect.right,
      shellWidth: shellRect.width,
      mainLeft: mainRect.left,
      mainRight: mainRect.right,
      mainClientWidth: main.clientWidth,
      mainScrollWidth: main.scrollWidth,
      sidebarWidth: sidebarRect?.width ?? 0,
      sidebarLeft: sidebarRect?.left ?? null,
      sidebarRight: sidebarRect?.right ?? null,
      clippedControlCount,
    };
  });
}

async function assertTaskTitle(api: ShellApi, taskId: number, title: string): Promise<void> {
  const result = await api.getTask(taskId);
  expect(result.status).toBe(200);
  expect(result.task?.title).toBe(title);
}

async function assertShortSidebarControls(
  page: Page,
  modeButtonNames: readonly string[],
  viewportWidth: number,
  viewportHeight: number
): Promise<void> {
  const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
  await expect(sidebar).toBeVisible();
  const controls: Array<{ name: string; locator: Locator }> = [
    ...['Home', 'Today', 'Inbox', 'Tasks', 'Notes'].map((name) => ({
      name,
      locator: sidebar.getByRole('link', { name, exact: true }),
    })),
    ...modeButtonNames.map((name) => ({
      name,
      locator: sidebar.getByRole('button', { name, exact: true }),
    })),
    { name: 'Settings', locator: sidebar.getByRole('link', { name: 'Settings', exact: true }) },
    { name: 'Sign out', locator: sidebar.getByRole('button', { name: 'Sign out', exact: true }) },
  ];

  async function expectControlInsideViewport(
    name: string,
    control: Locator,
    phase: string
  ): Promise<void> {
    const bounds = await control.boundingBox();
    const scrollport = await sidebar.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const left = rect.left + element.clientLeft;
      const top = rect.top + element.clientTop;
      return {
        left,
        top,
        right: left + element.clientWidth,
        bottom: top + element.clientHeight,
      };
    });
    const tolerance = 1;
    expect(
      bounds,
      `${name}: ${phase} has a non-zero box at ${viewportWidth}×${viewportHeight}`
    ).not.toBeNull();
    expect(bounds?.width ?? 0, `${name}: ${phase} width`).toBeGreaterThan(0);
    expect(bounds?.height ?? 0, `${name}: ${phase} height`).toBeGreaterThan(0);
    expect(bounds?.x ?? -1, `${name}: ${phase} left bound`).toBeGreaterThanOrEqual(-tolerance);
    expect(bounds?.y ?? -1, `${name}: ${phase} top bound`).toBeGreaterThanOrEqual(-tolerance);
    expect(
      (bounds?.x ?? 0) + (bounds?.width ?? 0),
      `${name}: ${phase} right bound at ${viewportWidth}×${viewportHeight}`
    ).toBeLessThanOrEqual(viewportWidth + tolerance);
    expect(
      (bounds?.y ?? 0) + (bounds?.height ?? 0),
      `${name}: ${phase} bottom bound at ${viewportWidth}×${viewportHeight}`
    ).toBeLessThanOrEqual(viewportHeight + tolerance);
    expect(bounds?.x ?? -1, `${name}: ${phase} left of aside scrollport`).toBeGreaterThanOrEqual(
      scrollport.left - tolerance
    );
    expect(
      (bounds?.x ?? 0) + (bounds?.width ?? 0),
      `${name}: ${phase} right of aside scrollport`
    ).toBeLessThanOrEqual(scrollport.right + tolerance);
    expect(bounds?.y ?? -1, `${name}: ${phase} above aside scrollport`).toBeGreaterThanOrEqual(
      scrollport.top - tolerance
    );
    expect(
      (bounds?.y ?? 0) + (bounds?.height ?? 0),
      `${name}: ${phase} below aside scrollport`
    ).toBeLessThanOrEqual(scrollport.bottom + tolerance);
  }

  for (const { name, locator } of controls) {
    await locator.scrollIntoViewIfNeeded();
    await locator.hover();
    await expect(locator).toBeVisible();
    await expectControlInsideViewport(name, locator, 'pointer');
  }
  const sidebarScroll = await sidebar.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  if (sidebarScroll.scrollHeight > sidebarScroll.clientHeight + 1) {
    expect(
      sidebarScroll.scrollTop,
      `${viewportWidth}×${viewportHeight} pointer traversal scrolls the sidebar locally`
    ).toBeGreaterThan(0);
  } else {
    expect(
      sidebarScroll.scrollTop,
      `${viewportWidth}×${viewportHeight} pointer traversal leaves a fitting sidebar at top`
    ).toBe(0);
  }

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (const { name, locator } of controls) {
    let reachedByTab = false;
    for (let step = 0; step < 80; step += 1) {
      // g4-exempt: reachability scan
      await page.keyboard.press('Tab');
      const reachedByCurrentTab = await locator.evaluate(
        (element) => element === document.activeElement
      );
      if (reachedByCurrentTab) {
        reachedByTab = true;
        break;
      }
    }
    expect(reachedByTab, `Tab reaches ${name} at ${viewportWidth}×${viewportHeight}`).toBe(true);
    await expectUiInvariants(page, {
      step: `after reaching ${name} by Tab at ${viewportWidth}×${viewportHeight}`,
    });
    await expectControlInsideViewport(name, locator, 'keyboard');
  }

  const documentSize = await page.evaluate(() => ({
    clientHeight: document.documentElement.clientHeight,
    scrollHeight: document.documentElement.scrollHeight,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(
    documentSize.scrollHeight,
    `${viewportWidth}×${viewportHeight} document vertical scroll`
  ).toBe(documentSize.clientHeight);
  expect(
    documentSize.scrollWidth,
    `${viewportWidth}×${viewportHeight} document horizontal scroll`
  ).toBe(documentSize.clientWidth);
}

test.describe('AC-100 responsive shell modes and geometry', () => {
  test.use({ viewport: { width: 1280, height: 844 } });

  test(
    'measures every shell band and preserves independent desktop and tablet preferences',
    { tag: ['@AC-100.1', '@AC-100.2', '@AC-100.6'] },
    async ({ owner, page }, testInfo) => {
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();
      await expect(page.locator('html')).toHaveClass(/\blight\b/);
      await expectUiInvariants(page, { step: 'initial Today page', allowBodyFocus: true });

      const samples: Array<Record<string, number | string | null | boolean>> = [];
      const drawerBounds: Array<Record<string, number | string>> = [];
      const matrix = [
        { width: 390, sidebarWidth: 0 },
        { width: 767, sidebarWidth: 0 },
        { width: 768, sidebarWidth: 64 },
        { width: 1024, sidebarWidth: 64 },
        { width: 1151, sidebarWidth: 64 },
        { width: 1152, sidebarWidth: 256 },
        { width: 1440, sidebarWidth: 256 },
      ];

      for (const expected of matrix) {
        await page.setViewportSize({ width: expected.width, height: 844 });
        if (expected.sidebarWidth === 0) {
          await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
          await expect(
            page.getByRole('button', { name: 'Open navigation', exact: true })
          ).toBeVisible();
          await expect(page.getByRole('searchbox')).toHaveCount(0);
          await expect(
            page.getByRole('button', { name: 'Notifications', exact: true })
          ).toHaveCount(0);
          await expect(page.getByRole('button', { name: 'Help', exact: true })).toHaveCount(0);
        } else {
          const sidebar = page.locator('aside[aria-label="Navigation sidebar"]');
          await expect(sidebar).toBeVisible();
          await expect(
            page.getByRole('button', { name: 'Open navigation', exact: true })
          ).toHaveCount(0);
          await expect
            .poll(() => sidebar.evaluate((element) => element.getBoundingClientRect().width))
            .toBe(expected.sidebarWidth);
          await expect(page.getByRole('searchbox')).toBeVisible();
        }

        const geometry = await shellGeometry(page);
        expect(geometry.documentScrollWidth).toBeLessThanOrEqual(expected.width);
        expect(geometry.shellLeft).toBe(0);
        expect(geometry.shellRight).toBe(expected.width);
        expect(geometry.shellWidth).toBe(expected.width);
        expect(geometry.mainLeft).toBe(expected.sidebarWidth);
        expect(geometry.mainRight).toBe(expected.width);
        expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
        expect(geometry.mainClientWidth).toBe(expected.width - expected.sidebarWidth);
        expect(geometry.clippedControlCount).toBe(0);
        if (expected.sidebarWidth > 0) expect(geometry.sidebarLeft).toBe(0);
        samples.push({ ...geometry, expectedSidebarWidth: expected.sidebarWidth });
        await expectUiInvariants(page, {
          step: `after shell geometry at ${expected.width}×844`,
          allowBodyFocus: true,
        });
      }

      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveClass(/\blight\b/);
      await expectUiInvariants(page, {
        step: 'after restoring light color scheme',
        allowBodyFocus: true,
      });
      const search = page.getByRole('searchbox');
      await expect(search).toBeVisible();
      expect(await search.evaluate((element) => getComputedStyle(element).transitionProperty)).toBe(
        'none'
      );
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await expectUiInvariants(page, {
        step: 'after switching to dark color scheme',
        allowBodyFocus: true,
      });
      expect(await search.evaluate((element) => getComputedStyle(element).transitionProperty)).toBe(
        'none'
      );

      await page.setViewportSize({ width: 1280, height: 844 });
      // readiness: search box visible at 1280px
      await expect(page.getByRole('searchbox')).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing to desktop width',
        allowBodyFocus: true,
      });
      const historyLength = await page.evaluate(() => window.history.length);
      await page.getByRole('button', { name: 'Compact', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await expectUiInvariants(page, { step: 'after selecting Compact sidebar' });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding the desktop sidebar' });
      await openDrawer(page);
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const desktopDrawerBox = await drawer.boundingBox();
      expect(desktopDrawerBox).not.toBeNull();
      expect(desktopDrawerBox?.width).toBe(280);
      expect(desktopDrawerBox?.x).toBe(0);
      expect((desktopDrawerBox?.x ?? 0) + (desktopDrawerBox?.width ?? 0)).toBe(280);
      drawerBounds.push({
        viewportWidth: 1280,
        left: desktopDrawerBox?.x ?? 0,
        right: (desktopDrawerBox?.x ?? 0) + (desktopDrawerBox?.width ?? 0),
        top: desktopDrawerBox?.y ?? 0,
        bottom: (desktopDrawerBox?.y ?? 0) + (desktopDrawerBox?.height ?? 0),
        width: desktopDrawerBox?.width ?? 0,
      });
      await testInfo.attach('responsive-shell-desktop-drawer.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
      const openNavigation = page.getByRole('button', { name: 'Open navigation', exact: true });
      await pressAndExpectFocus(page, 'Escape', openNavigation, {
        step: 'close desktop navigation drawer with Escape',
      });
      await expect(drawer).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after dismissing desktop navigation drawer' });
      expect(await page.evaluate(() => window.history.length)).toBe(historyLength);

      await openDrawer(page);
      await page.getByRole('button', { name: 'Expanded', exact: true }).click();
      expect(await page.evaluate(() => window.history.length)).toBe(historyLength);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expectUiInvariants(page, { step: 'after restoring Expanded sidebar' });
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expectUiInvariants(page, {
        step: 'after reloading with Expanded sidebar',
        allowBodyFocus: true,
      });

      await page.setViewportSize({ width: 1024, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await expectUiInvariants(page, {
        step: 'after resizing to tablet width',
        allowBodyFocus: true,
      });
      const tabletHistoryLength = await page.evaluate(() => window.history.length);
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding the tablet sidebar' });
      expect(await page.evaluate(() => window.history.length)).toBe(tabletHistoryLength);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      // readiness: navigation trigger visible at 390px
      await expect(
        page.getByRole('button', { name: 'Open navigation', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing to mobile width',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      const mobileDrawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const mobileDrawerBox = await mobileDrawer.boundingBox();
      expect(mobileDrawerBox).not.toBeNull();
      expect(mobileDrawerBox?.x).toBe(0);
      expect(mobileDrawerBox?.width).toBe(280);
      expect((mobileDrawerBox?.x ?? 0) + (mobileDrawerBox?.width ?? 0)).toBe(280);
      drawerBounds.push({
        viewportWidth: 390,
        left: mobileDrawerBox?.x ?? 0,
        right: (mobileDrawerBox?.x ?? 0) + (mobileDrawerBox?.width ?? 0),
        top: mobileDrawerBox?.y ?? 0,
        bottom: (mobileDrawerBox?.y ?? 0) + (mobileDrawerBox?.height ?? 0),
        width: mobileDrawerBox?.width ?? 0,
      });
      await testInfo.attach('responsive-shell-mobile-drawer.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
      await page.setViewportSize({ width: 1024, height: 844 });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after resizing with drawer open to tablet width',
        allowBodyFocus: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after resizing with drawer closed to mobile width',
        allowBodyFocus: true,
      });
      await page.setViewportSize({ width: 1024, height: 844 });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after resizing tablet layout before reload',
        allowBodyFocus: true,
      });
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after reloading tablet layout',
        allowBodyFocus: true,
      });
      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expectUiInvariants(page, {
        step: 'after restoring desktop width',
        allowBodyFocus: true,
      });

      await testInfo.attach('responsive-shell-geometry.json', {
        body: Buffer.from(JSON.stringify({ samples, drawerBounds }, null, 2)),
        contentType: 'application/json',
      });
      await page.setViewportSize({ width: 390, height: 844 });
      // readiness: navigation trigger visible at 390px
      await expect(
        page.getByRole('button', { name: 'Open navigation', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing to mobile screenshot width',
        allowBodyFocus: true,
      });
      await testInfo.attach('responsive-shell-mobile.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
      await page.setViewportSize({ width: 1440, height: 844 });
      // readiness: search box visible at 1440px
      await expect(page.getByRole('searchbox')).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing to wide desktop screenshot width',
        allowBodyFocus: true,
      });
      await testInfo.attach('responsive-shell-desktop.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
    }
  );

  for (const height of HEIGHTS) {
    for (const width of WIDTHS) {
      test(
        `measures shell geometry at ${width}×${height}`,
        { tag: ['@AC-100.1', '@AC-100.2', '@AC-100.6'] },
        async ({ owner, page }) => {
          void owner;
          await page.goto('/today');
          await expect(
            page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
          ).toBeVisible();
          const expectedSidebarWidth = width < 768 ? 0 : width < 1152 ? 64 : 256;
          await expectUiInvariants(page, {
            step: `initial shell geometry at ${width}×${height}`,
            allowBodyFocus: true,
          });
          await page.setViewportSize({ width, height });
          const resizedGeometry = await shellGeometry(page);
          await expectUiInvariants(page, {
            step: `after resizing shell geometry to ${width}×${height}`,
            allowBodyFocus: true,
          });
          expect(resizedGeometry.documentScrollWidth).toBeLessThanOrEqual(width);
          expect(resizedGeometry.shellLeft).toBe(0);
          expect(resizedGeometry.shellRight).toBe(width);
          expect(resizedGeometry.shellWidth).toBe(width);
          expect(resizedGeometry.mainLeft).toBe(expectedSidebarWidth);
          expect(resizedGeometry.mainRight).toBe(width);
          expect(resizedGeometry.mainScrollWidth).toBeLessThanOrEqual(
            resizedGeometry.mainClientWidth
          );
          expect(resizedGeometry.mainClientWidth).toBe(width - expectedSidebarWidth);
          expect(resizedGeometry.clippedControlCount).toBe(0);
          if (expectedSidebarWidth > 0) expect(resizedGeometry.sidebarLeft).toBe(0);
        }
      );
    }
  }

  test(
    'keeps in-flow sidebar destinations and footer controls reachable at short heights',
    { tag: ['@AC-100.6'] },
    async ({ owner, page }) => {
      void owner;
      await page.goto('/today');
      // readiness: Expanded mode control visible at 1280px
      await expect(page.getByRole('button', { name: 'Expanded', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial short-height Today page',
        allowBodyFocus: true,
      });
      for (const viewportHeight of HEIGHTS) {
        await page.setViewportSize({ width: 1280, height: viewportHeight });
        await expect(page.getByRole('button', { name: 'Expanded', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true'
        );
        await expectUiInvariants(page, {
          step: `after resizing expanded sidebar to 1280×${viewportHeight}`,
          allowBodyFocus: true,
        });
        await assertShortSidebarControls(
          page,
          ['Expanded', 'Compact', 'Hidden'],
          1280,
          viewportHeight
        );

        const expandedSidebar = page.locator('aside[aria-label="Navigation sidebar"]');
        const compactMode = expandedSidebar.getByRole('button', { name: 'Compact', exact: true });
        await compactMode.scrollIntoViewIfNeeded();
        await compactMode.click();
        await expect(expandedSidebar).toHaveCSS('width', '64px');
        await expectUiInvariants(page, { step: `after compact mode at 1280×${viewportHeight}` });
        await assertShortSidebarControls(
          page,
          ['Expanded sidebar', 'Compact sidebar', 'Hide sidebar'],
          1280,
          viewportHeight
        );

        await page.setViewportSize({ width: 1024, height: viewportHeight });
        const tabletSidebar = page.locator('aside[aria-label="Navigation sidebar"]');
        await expect(tabletSidebar).toHaveCSS('width', '64px');
        await expectUiInvariants(page, {
          step: `after resizing compact sidebar to 1024×${viewportHeight}`,
          allowBodyFocus: true,
        });
        await assertShortSidebarControls(
          page,
          ['Compact sidebar', 'Hide sidebar'],
          1024,
          viewportHeight
        );

        await page.setViewportSize({ width: 1440, height: viewportHeight });
        // readiness: expanded sidebar control visible at 1440px
        await expect(
          page.getByRole('button', { name: 'Expanded sidebar', exact: true })
        ).toBeVisible();
        await expectUiInvariants(page, {
          step: `after resizing tablet sidebar to 1440×${viewportHeight}`,
          allowBodyFocus: true,
        });
        await page.getByRole('button', { name: 'Expanded sidebar', exact: true }).click();
        await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
          'width',
          '256px'
        );
        await expectUiInvariants(page, {
          step: `after expanding sidebar at 1440×${viewportHeight}`,
        });
      }
      const footerBounds = await page
        .locator('aside[aria-label="Navigation sidebar"]')
        .evaluate((sidebar) => {
          const footer = sidebar.querySelector<HTMLElement>('div.mt-auto');
          if (!footer) throw new Error('The sidebar footer container is missing');
          return {
            asideBottom: sidebar.getBoundingClientRect().bottom,
            footerBottom: footer.getBoundingClientRect().bottom,
          };
        });
      expect(Math.abs(footerBounds.asideBottom - footerBounds.footerBottom)).toBeLessThanOrEqual(1);
    }
  );
});

test.describe('AC-100 mobile shell drawer', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test(
    'supports touch and keyboard navigation, short-height scrolling, focus and transient dismissal',
    { tag: ['@AC-100.6'] },
    async ({ owner, page }, testInfo) => {
      void owner;
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto('/today');
      await expect(page.locator('html')).toHaveClass(/\blight\b/);
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await expect(trigger).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial mobile Today page',
        allowBodyFocus: true,
      });
      await trigger.focus();
      await expect(trigger).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing mobile navigation trigger' });

      let drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const closeNavigation = drawer.getByRole('button', {
        name: 'Close navigation',
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', closeNavigation, {
        target: trigger,
        step: 'open mobile navigation with Enter',
      });
      await expect(drawer).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening mobile drawer with Enter' });
      const touchDrawerBox = await drawer.boundingBox();
      expect(touchDrawerBox).not.toBeNull();
      expect(touchDrawerBox?.x).toBe(0);
      expect(touchDrawerBox?.width).toBe(280);
      expect((touchDrawerBox?.x ?? 0) + (touchDrawerBox?.width ?? 0)).toBe(280);
      const shellMetrics = await page.evaluate(() => {
        const main = document.querySelector('main');
        const sidebar = document.querySelector('aside[aria-label="Navigation sidebar"]');
        const rootFontSize = getComputedStyle(document.documentElement).fontSize;
        const rect = (element: Element | null) => {
          if (!element) return null;
          const bounds = element.getBoundingClientRect();
          return {
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
            width: bounds.width,
            height: bounds.height,
          };
        };
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
          rootFontSize,
          remPx: Number.parseFloat(rootFontSize),
          document: {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            scrollTop: document.scrollingElement?.scrollTop ?? 0,
          },
          main: main
            ? {
                clientWidth: main.clientWidth,
                scrollWidth: main.scrollWidth,
                clientHeight: main.clientHeight,
                scrollHeight: main.scrollHeight,
                scrollTop: main.scrollTop,
                bounds: rect(main),
              }
            : null,
          sidebar: rect(sidebar),
        };
      });
      await testInfo.attach('responsive-shell-mobile-touch-drawer.json', {
        body: JSON.stringify(
          {
            ...shellMetrics,
            drawer: {
              left: touchDrawerBox?.x ?? 0,
              right: (touchDrawerBox?.x ?? 0) + (touchDrawerBox?.width ?? 0),
              top: touchDrawerBox?.y ?? 0,
              bottom: (touchDrawerBox?.y ?? 0) + (touchDrawerBox?.height ?? 0),
              width: touchDrawerBox?.width ?? 0,
              height: touchDrawerBox?.height ?? 0,
            },
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
      await testInfo.attach('responsive-shell-mobile-touch-drawer.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
      const keyboardOpenHistory = await page.evaluate(() => window.history.length);
      await expect(drawer.getByRole('link', { name: 'Today', exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      );
      const capture = drawer.getByRole('button', { name: 'Capture', exact: true });
      await pressAndExpectFocus(page, 'Tab', capture, {
        step: 'move focus from Today to Capture in mobile drawer',
      });
      const focusState = await page.evaluate(() => ({
        withinDrawer: Boolean(
          document.activeElement &&
          document.querySelector('[role="dialog"]')?.contains(document.activeElement)
        ),
        keyboardVisible:
          document.activeElement instanceof HTMLElement &&
          document.activeElement.matches(':focus-visible'),
        hasFocusRing:
          document.activeElement instanceof HTMLElement &&
          getComputedStyle(document.activeElement).boxShadow !== 'none',
      }));
      expect(focusState).toEqual({ withinDrawer: true, keyboardVisible: true, hasFocusRing: true });
      await expectUiInvariants(page, { step: 'after tabbing within the mobile drawer' });
      await pressAndExpectFocus(page, 'Escape', trigger, {
        step: 'close mobile navigation with Escape',
      });
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expectUiInvariants(page, { step: 'after Escape closes mobile drawer' });
      expect(await page.evaluate(() => window.history.length)).toBe(keyboardOpenHistory);

      await page.setViewportSize({ width: 390, height: 360 });
      // readiness: navigation trigger visible at 390px
      await expect(trigger).toBeVisible();
      const triggerBox = await trigger.boundingBox();
      if (!triggerBox) throw new Error('The mobile navigation trigger is not visible');
      await expectUiInvariants(page, {
        step: 'after resizing mobile viewport to short height',
        allowBodyFocus: true,
      });
      await page.touchscreen.tap(
        triggerBox.x + triggerBox.width / 2,
        triggerBox.y + triggerBox.height / 2
      );
      drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening mobile drawer by touch' });
      const scrollState = await drawer.evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        width: element.getBoundingClientRect().width,
        viewportHeight: window.innerHeight,
        scrollableDescendants: Array.from(element.querySelectorAll<HTMLElement>('*')).filter(
          (child) => child.scrollHeight > child.clientHeight
        ).length,
      }));
      expect(scrollState.width).toBeLessThanOrEqual(280);
      expect(scrollState.width).toBe(280);
      expect(scrollState.clientHeight).toBeLessThanOrEqual(scrollState.viewportHeight);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390
      );
      expect(
        scrollState.scrollHeight > scrollState.clientHeight || scrollState.scrollableDescendants > 0
      ).toBe(true);
      const signOut = drawer.getByRole('button', { name: 'Sign out', exact: true });
      await signOut.scrollIntoViewIfNeeded();
      const signOutBounds = await signOut.boundingBox();
      const drawerBounds = await drawer.boundingBox();
      expect(signOutBounds).not.toBeNull();
      expect(drawerBounds).not.toBeNull();
      expect(signOutBounds!.y + signOutBounds!.height).toBeLessThanOrEqual(
        drawerBounds!.y + drawerBounds!.height + 1
      );
      expect(signOutBounds!.y).toBeGreaterThanOrEqual(drawerBounds!.y - 1);
      await drawer.getByRole('button', { name: 'Close navigation', exact: true }).click();
      await expect(drawer).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after closing short-height drawer by button' });
      expect(await page.evaluate(() => window.history.length)).toBe(keyboardOpenHistory);
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();

      await openDrawer(page);
      const outsideDismissHistory = await page.evaluate(() => window.history.length);
      await page.getByTestId('navigation-drawer-backdrop').click({ position: { x: 350, y: 180 } });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after dismissing mobile drawer by backdrop' });
      expect(await page.evaluate(() => window.history.length)).toBe(outsideDismissHistory);

      await page.setViewportSize({ width: 240, height: 844 });
      // readiness: navigation trigger visible at 240px
      await expect(trigger).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing to 240px width',
        allowBodyFocus: true,
      });
      await trigger.click();
      drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening drawer at 240px width' });
      await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(240);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        240
      );
      await drawer.getByRole('button', { name: 'Close navigation', exact: true }).click();
      await expect(drawer).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after closing 240px navigation drawer' });
    }
  );
});

test.describe('AC-100 in-flow mode keyboard focus', () => {
  test.use({ viewport: { width: 1280, height: 844 } });

  test(
    'moves focus to the selected desktop mode and to Open navigation when hidden',
    { tag: ['@AC-100.6'] },
    async ({ owner, page }) => {
      void owner;
      await page.goto('/today');
      const compact = page.getByRole('button', { name: 'Compact', exact: true });
      // readiness: Compact mode control visible at 1280px
      await expect(compact).toBeVisible();
      await expectUiInvariants(page, { step: 'initial in-flow mode page', allowBodyFocus: true });
      await compact.focus();
      await expect(compact).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing Compact mode' });
      const compactRail = page.getByRole('button', { name: 'Compact sidebar', exact: true });
      await pressAndExpectFocus(page, 'Enter', compactRail, {
        target: compact,
        step: 'select Compact mode with Enter',
      });
      await expect(compactRail).toHaveAttribute('aria-pressed', 'true');
      await expect(compactRail).toBeFocused();
      await expectUiInvariants(page, { step: 'after selecting Compact mode by keyboard' });

      const expandedRail = page.getByRole('button', { name: 'Expanded sidebar', exact: true });
      await expandedRail.focus();
      await expect(expandedRail).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing Expanded mode' });
      const expanded = page.getByRole('button', { name: 'Expanded', exact: true });
      await pressAndExpectFocus(page, 'Space', expanded, {
        target: expandedRail,
        step: 'select Expanded mode with Space',
      });
      await expect(expanded).toHaveAttribute('aria-pressed', 'true');
      await expect(expanded).toBeFocused();
      await expectUiInvariants(page, { step: 'after selecting Expanded mode by keyboard' });

      const hide = page.getByRole('button', { name: 'Hidden', exact: true });
      await hide.focus();
      await expect(hide).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing Hidden mode' });
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await pressAndExpectFocus(page, 'Enter', trigger, {
        target: hide,
        step: 'select Hidden mode with Enter',
      });
      await expect(trigger).toBeFocused();
      await expectUiInvariants(page, { step: 'after hiding sidebar by keyboard' });
      const navigationDialog = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const closeNavigation = navigationDialog.getByRole('button', {
        name: 'Close navigation',
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', closeNavigation, {
        target: trigger,
        step: 'open navigation with Enter in hidden mode',
      });
      await expect(navigationDialog).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening navigation with Enter' });
    }
  );

  test(
    'moves focus to Open navigation after hiding the tablet rail by keyboard',
    { tag: ['@AC-100.6'] },
    async ({ owner, page }) => {
      void owner;
      await page.setViewportSize({ width: 1024, height: 844 });
      await page.goto('/today');
      const hide = page.getByRole('button', { name: 'Hide sidebar', exact: true });
      // readiness: Hide sidebar mode control visible at 1024px
      await expect(hide).toBeVisible();
      await expectUiInvariants(page, { step: 'initial tablet mode page', allowBodyFocus: true });

      await hide.focus();
      await expect(hide).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing Hide sidebar' });
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await pressAndExpectFocus(page, 'Space', trigger, {
        target: hide,
        step: 'hide tablet rail with Space',
      });
      await expect(trigger).toBeFocused();
      await expectUiInvariants(page, { step: 'after hiding tablet rail by keyboard' });
      const navigationDialog = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const closeNavigation = navigationDialog.getByRole('button', {
        name: 'Close navigation',
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', closeNavigation, {
        target: trigger,
        step: 'open navigation with Enter after hiding tablet rail',
      });
      await expect(navigationDialog).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening navigation with Enter' });
    }
  );
});

test.describe('AC-100 navigation', () => {
  test.use({ viewport: { width: 1024, height: 844 } });

  test(
    'browses every destination from the rail and drawer and preserves canonical Notes and Task routes',
    { tag: ['@AC-100.5', '@AC-100.7'] },
    async ({ api, page }) => {
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();
      await expectUiInvariants(page, { step: 'initial Today route', allowBodyFocus: true });
      await page.goto('/notes/new');
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Notes', level: 2 })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after direct navigation to new Note',
        allowBodyFocus: true,
      });
      await page.reload();
      await expect(page).toHaveURL(/\/notes\/new$/);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after reloading new Note route',
        allowBodyFocus: true,
      });

      const destinations = [
        { label: 'Home', path: '/', content: null },
        { label: 'Today', path: '/today', content: 'Today Workspace (Placeholder)' },
        { label: 'Inbox', path: '/inbox', content: 'Inbox review (Placeholder)' },
        { label: 'Tasks', path: '/tasks', content: null },
        { label: 'Notes', path: '/notes', content: null },
        { label: 'Settings', path: '/settings', content: 'Settings (Placeholder)' },
      ];

      for (const destination of destinations) {
        const navigation = page.getByRole('navigation', {
          name: destination.label === 'Settings' ? 'Footer navigation' : 'Primary navigation',
          exact: true,
        });
        const link = navigation.getByRole('link', { name: destination.label, exact: true });
        await expect(link).toBeVisible();
        await link.click();
        if (destination.path === '/') await expect(page).toHaveURL(/\/$/);
        else
          await expect(page).toHaveURL(
            new RegExp(`${destination.path.replaceAll('/', '\\/')}\\/?$`)
          );
        await expect(
          page.getByRole('banner').getByRole('heading', { name: destination.label, level: 2 })
        ).toBeVisible();
        await expect(
          page
            .getByRole('navigation', {
              name: destination.label === 'Settings' ? 'Footer navigation' : 'Primary navigation',
              exact: true,
            })
            .getByRole('link', { name: destination.label, exact: true })
        ).toHaveAttribute('aria-current', 'page');
        if (destination.content)
          await expect(page.getByRole('main')).toContainText(destination.content);
        const geometry = await shellGeometry(page);
        expect(geometry.documentScrollWidth).toBeLessThanOrEqual(1024);
        expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
        await expectUiInvariants(page, { step: `after navigating to ${destination.label}` });
      }

      await page.setViewportSize({ width: 390, height: 844 });
      // readiness: navigation trigger visible at 390px
      await expect(
        page.getByRole('button', { name: 'Open navigation', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing navigation test to mobile width',
        allowBodyFocus: true,
      });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after opening mobile Today route',
        allowBodyFocus: true,
      });
      let expectedHistoryLength = await page.evaluate(() => window.history.length);
      for (const destination of destinations) {
        await openDrawer(page);
        const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
        const drawerNavigation = drawer.getByRole('navigation', {
          name: destination.label === 'Settings' ? 'Footer navigation' : 'Primary navigation',
          exact: true,
        });
        await drawerNavigation.getByRole('link', { name: destination.label, exact: true }).click();
        expectedHistoryLength += 1;
        expect(await page.evaluate(() => window.history.length)).toBe(expectedHistoryLength);
        if (destination.path === '/') await expect(page).toHaveURL(/\/$/);
        else
          await expect(page).toHaveURL(
            new RegExp(`${destination.path.replaceAll('/', '\\/')}\\/?$`)
          );
        await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
        await expect(
          page.getByRole('banner').getByRole('heading', { name: destination.label, level: 2 })
        ).toBeVisible();
        if (destination.content)
          await expect(page.getByRole('main')).toContainText(destination.content);
        await expectUiInvariants(page, {
          step: `after mobile drawer navigates to ${destination.label}`,
        });
      }

      const noteTitle = uniqueTitle('Responsive navigation canonical Note');
      const note = await api.createNote({
        title: noteTitle,
        content: textDocument('Canonical note content remains available after refresh.'),
      });
      await page.goto('/notes');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after navigating to Notes workspace',
        allowBodyFocus: true,
      });
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        noteTitle
      );
      await expectUiInvariants(page, {
        step: 'after opening canonical Note route',
        allowBodyFocus: true,
      });
      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        noteTitle
      );
      await expectUiInvariants(page, {
        step: 'after reloading canonical Note route',
        allowBodyFocus: true,
      });
      // Back after a direct route load and reload crosses document entries, not an app navigation.
      await page.goBack();
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expectUiInvariants(page, {
        step: 'after returning to Notes workspace',
        allowBodyFocus: true,
      });

      const taskTitle = uniqueTitle('Responsive navigation canonical Task');
      const task = await api.createTask({ title: taskTitle });
      const taskRow = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after opening Tasks workspace',
        allowBodyFocus: true,
      });
      await taskRow.click();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening Task side panel' });
      await page.getByRole('button', { name: 'Open full page', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await expect(page.locator('[data-task-field-read="title"]')).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after opening full Task page',
      });
      await page.reload();
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after reloading full Task page',
        allowBodyFocus: true,
      });
      // Back after reload can restore another document, outside the page-focus handoff.
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after returning to Task side panel',
        allowBodyFocus: true,
      });

      for (const width of [390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        // readiness: main visible at ${width}px
        await expect(page.getByRole('main')).toBeVisible();
        await expectUiInvariants(page, {
          step: `after resizing to ${width}px workspace`,
          allowBodyFocus: true,
        });
        await page.goto('/tasks');
        await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: `after opening Tasks at ${width}px`,
          allowBodyFocus: true,
        });
        const geometry = await shellGeometry(page);
        expect(geometry.documentScrollWidth).toBeLessThanOrEqual(width);
        expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
        await expectUiInvariants(page, {
          step: `after measuring Tasks at ${width}px`,
          allowBodyFocus: true,
        });
      }
    }
  );

  for (const viewport of [
    { width: 390, height: 800 },
    { width: 1024, height: 844 },
    { width: 1280, height: 600 },
    { width: 1280, height: 900 },
  ] as const) {
    test(
      `opens a Task full page with focus on its title at ${viewport.width}x${viewport.height}`,
      { tag: ['@BUG-141.1'] },
      async ({ api, page }) => {
        const taskTitle = uniqueTitle('Task full-page focus');
        const task = await api.createTask({ title: taskTitle });
        await page.setViewportSize(viewport);
        await page.goto('/tasks');
        const row = page.getByRole('button', {
          name: `Open ${taskTitle} ${task.key}`,
          exact: true,
        });
        await expect(row).toBeVisible();
        await expectUiInvariants(page, {
          step: `after loading a Task before full-page navigation at ${viewport.width}x${viewport.height}`,
          allowBodyFocus: true,
        });
        await row.focus();
        await expectUiInvariants(page, {
          step: `after focusing the Task row at ${viewport.width}x${viewport.height}`,
        });
        const panelTarget =
          viewport.width < 845
            ? page.getByRole('button', { name: `Task title: ${taskTitle}`, exact: true })
            : row;
        await pressAndExpectFocus(page, 'Enter', panelTarget, {
          target: row,
          step: `after opening the Task panel at ${viewport.width}x${viewport.height}`,
        });
        await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
        await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: `after opening the Task panel at ${viewport.width}x${viewport.height}`,
        });
        const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
        await openFullPage.focus();
        await expectUiInvariants(page, {
          step: `after focusing Open full page at ${viewport.width}x${viewport.height}`,
        });
        const titleRead = page.getByRole('button', {
          name: `Task title: ${taskTitle}`,
          exact: true,
        });
        await pressAndExpectFocus(page, 'Enter', titleRead, {
          target: openFullPage,
          step: `after opening the full Task page at ${viewport.width}x${viewport.height}`,
        });
        await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
        await expect(titleRead).toBeVisible();
        await expectUiInvariants(page, {
          step: `after opening the full Task page at ${viewport.width}x${viewport.height}`,
        });
      }
    );
  }
});

test.describe('AC-100 Task detail transitions and guards', () => {
  test.use({ viewport: { width: 900, height: 844 } });

  test(
    'keeps the open drawer focused while a hidden-mode Task workspace crosses into overlay',
    { tag: ['@AC-100.6', '@BUG-140.1'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Drawer transition Task');
      const task = await api.createTask({ title });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'initial Task workspace', allowBodyFocus: true });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding sidebar before Task route' });
      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      const taskSplitView = page.getByTestId('task-split-view');
      await expect(taskSplitView).toHaveAttribute('data-layout', 'split');
      await expect
        .poll(async () => (await taskSplitView.boundingBox())?.width ?? 0)
        .toBeGreaterThanOrEqual(845);
      await expectUiInvariants(page, {
        step: 'after opening Task side panel',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      const closeNavigation = drawer.getByRole('button', {
        name: 'Close navigation',
        exact: true,
      });
      await expect(closeNavigation).toBeFocused();

      await page.setViewportSize({ width: 844, height: 844 });
      const taskDialog = page.locator('[role="dialog"][aria-label="Task details"]');
      // readiness: Task overlay visible at 844px workspace
      await expect(taskDialog).toBeVisible();
      // readiness: navigation drawer visible at 844px workspace
      await expect(drawer).toBeVisible();
      await expect
        .poll(() => drawer.evaluate((element) => element.contains(document.activeElement)))
        .toBe(true);
      await expectUiInvariants(page, {
        step: 'after resizing Task workspace into overlay mode',
        allowBodyFocus: true,
      });

      const taskTitleButton = taskDialog.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      });
      await pressAndExpectFocus(page, 'Escape', taskTitleButton, {
        step: 'close the drawer over a Task overlay and focus the Task title',
      });
      await expect(drawer).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after Escape closes drawer over Task overlay' });
    }
  );

  for (const closeAction of ['Escape', 'Close button', 'backdrop'] as const) {
    test(
      `BUG-140.1 closes the navigation drawer over a Task overlay with ${closeAction} and focuses the Task title`,
      { tag: ['@BUG-140.1'] },
      async ({ api, page }) => {
        const title = uniqueTitle('Task overlay drawer focus');
        const task = await api.createTask({ title });
        await page.goto('/tasks');
        const allTasks = page.getByRole('heading', { name: 'All Tasks', exact: true });
        await expect(allTasks).toBeVisible();
        await expectUiInvariants(page, {
          step: 'initial Task list in BUG-140.1 focus test',
          allowBodyFocus: true,
        });
        await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
        await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
        await expectUiInvariants(page, { step: 'after hiding sidebar in BUG-140.1 focus test' });
        await page.goto(`/tasks?task=${task.id}`);
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after opening Task overlay route in BUG-140.1 focus test',
          allowBodyFocus: true,
        });
        await openDrawer(page);
        const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
        const closeNavigation = drawer.getByRole('button', {
          name: 'Close navigation',
          exact: true,
        });
        await expect(closeNavigation).toBeFocused();

        await page.setViewportSize({ width: 844, height: 844 });
        const taskDialog = page.locator('[role="dialog"][aria-label="Task details"]');
        await expect(taskDialog).toBeVisible();
        await expect(drawer).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after resizing Task overlay focus test to 844px',
          allowBodyFocus: true,
        });
        const taskTitleButton = page.getByRole('button', {
          name: `Task title: ${title}`,
          exact: true,
        });
        if (closeAction === 'Escape') {
          await pressAndExpectFocus(page, 'Escape', taskTitleButton, {
            target: closeNavigation,
            step: 'close the Task overlay drawer with Escape',
          });
        } else if (closeAction === 'Close button') {
          await pressAndExpectFocus(page, 'Enter', taskTitleButton, {
            target: closeNavigation,
            step: 'close the Task overlay drawer with its Close button',
          });
        } else {
          await page.getByTestId('navigation-drawer-backdrop').click({
            position: { x: 500, y: 20 },
          });
          await expect(taskTitleButton).toBeFocused();
        }
        await expect(drawer).toHaveCount(0);
        await expect(taskDialog).toBeVisible();
        await expect(taskTitleButton).toBeFocused();
        await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
        await expectUiInvariants(page, {
          step: `after ${closeAction} closes the drawer over the Task overlay`,
        });
      }
    );
  }

  test(
    'preserves Task draft, focus, caret and scroll through 844/845 workspace transitions',
    { tag: ['@AC-100.6'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Responsive transition Task');
      const description = {
        type: 'doc',
        content: Array.from({ length: 40 }, (_, index) => ({
          type: 'paragraph',
          content: [{ type: 'text', text: `Scrollable detail line ${index + 1}` }],
        })),
      };
      const task = await api.createTask({ title, description });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial Task transition workspace',
        allowBodyFocus: true,
      });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding sidebar for Task transition' });
      await page.goto(`/tasks?task=${task.id}`);
      const taskRow = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'split');
      await expect
        .poll(async () => (await page.getByTestId('task-split-view').boundingBox())?.width)
        .toBe(900);
      await expectUiInvariants(page, {
        step: 'after opening Task transition route',
        allowBodyFocus: true,
      });

      const main = page.getByRole('main');
      await main.evaluate((element) => {
        element.setAttribute('data-issue100-host-marker', 'stable');
      });
      const titleButton = page.getByRole('button', { name: `Task title: ${title}`, exact: true });
      await titleButton.dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await expect(titleInput).toBeVisible();
      await expectUiInvariants(page, { step: 'after entering Task title edit mode' });
      const draftTitle = `${title} draft`;
      await titleInput.fill(draftTitle);
      await expect(titleInput).toHaveValue(draftTitle);
      await expectUiInvariants(page, { step: 'after filling Task title draft' });
      await pressAndExpectFocus(page, 'End', titleInput, {
        target: titleInput,
        step: 'move caret to end of Task title draft',
      });
      await expectUiInvariants(page, { step: 'after moving Task title caret to end' });
      await titleInput.evaluate((element) => {
        const input = element as HTMLTextAreaElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after restoring Task title caret' });

      const scrollRegion = page
        .locator('section[aria-label="Task details"] div.overflow-y-auto')
        .last();
      const initialScrollTop = await scrollRegion.evaluate((element) => {
        element.scrollTop = Math.min(48, element.scrollHeight);
        return element.scrollTop;
      });
      expect(initialScrollTop).toBeGreaterThan(0);
      await expectUiInvariants(page, { step: 'after scrolling Task detail region' });
      await page.setViewportSize({ width: 845, height: 844 });
      await expectUiInvariants(page, {
        step: 'after resizing Task workspace to 845px',
        allowBodyFocus: true,
      });
      await page.setViewportSize({ width: 844, height: 844 });
      const taskDialog = page.getByRole('dialog', { name: 'Task details', exact: true });
      await expect(taskDialog).toBeVisible();
      await expect(titleInput).toHaveValue(draftTitle);
      expect(
        await titleInput.evaluate((element) => ({
          active: document.activeElement === element,
          caret: (element as HTMLTextAreaElement).selectionStart,
        }))
      ).toEqual({ active: true, caret: draftTitle.length });
      expect(await main.getAttribute('data-issue100-host-marker')).toBe('stable');
      await expect
        .poll(() => scrollRegion.evaluate((element) => element.scrollTop))
        .toBe(initialScrollTop);
      const taskDialogBounds = await taskDialog.boundingBox();
      expect(taskDialogBounds).not.toBeNull();
      expect(taskDialogBounds!.x).toBeGreaterThanOrEqual(0);
      expect(taskDialogBounds!.x + taskDialogBounds!.width).toBeLessThanOrEqual(844);
      expect(taskDialogBounds!.y).toBeGreaterThanOrEqual(0);
      expect(taskDialogBounds!.y + taskDialogBounds!.height).toBeLessThanOrEqual(844);
      await expectUiInvariants(page, {
        step: 'after resizing Task workspace to 844px',
        allowBodyFocus: true,
      });

      await page.keyboard.type(' overlay');
      const overlayDraft = `${draftTitle} overlay`;
      await expect(titleInput).toHaveValue(overlayDraft);
      await expectUiInvariants(page, { step: 'after typing in Task overlay title' });
      await page.setViewportSize({ width: 845, height: 844 });
      await expect(taskDialog).toHaveCount(0);
      await expect(titleInput).toHaveValue(overlayDraft);
      expect(
        await titleInput.evaluate((element) => ({
          active: document.activeElement === element,
          caret: (element as HTMLTextAreaElement).selectionStart,
        }))
      ).toEqual({ active: true, caret: overlayDraft.length });
      expect(await main.getAttribute('data-issue100-host-marker')).toBe('stable');
      await expect
        .poll(() => scrollRegion.evaluate((element) => element.scrollTop))
        .toBe(initialScrollTop);
      await expectUiInvariants(page, {
        step: 'after returning Task overlay to split layout',
        allowBodyFocus: true,
      });

      await page.setViewportSize({ width: 900, height: 844 });
      await expect(titleInput).toHaveValue(overlayDraft);
      await expectUiInvariants(page, {
        step: 'after resizing Task workspace back to split width',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', {
          name: 'Compact',
          exact: true,
        })
        .click();
      await expect(taskDialog).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(titleInput).toHaveValue(overlayDraft);
      expect(await taskDialog.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after selecting Compact in navigation drawer' });

      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      const titleButtonAfterCancel = page.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      });
      await expect(titleButtonAfterCancel).toBeVisible();
      await expectUiInvariants(page, { step: 'after cancelling Task title edit' });
      await pressAndExpectFocus(page, 'Escape', taskRow, {
        step: 'close Task overlay with Escape and focus its Task row',
      });
      await expect(taskDialog).toHaveCount(0);
      await expect(taskRow).toBeFocused();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              document.activeElement instanceof HTMLElement &&
              document.activeElement !== document.body &&
              document.activeElement.isConnected &&
              document.activeElement.getClientRects().length > 0
          )
        )
        .toBe(true);
      await expectUiInvariants(page, { step: 'after closing Task overlay with Escape' });
      await assertTaskTitle(api, task.id, title);
    }
  );

  test(
    'keeps the real Task guard focused during resize, cancels then confirms drawer navigation, and cancels sign out without mutation',
    { tag: ['@AC-100.5', '@AC-100.6', '@BUG-144.61', '@BUG-144.62'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Responsive guarded Task');
      const task = await api.createTask({ title });
      let logoutRequests = 0;
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname === '/api/v1/auth/logout'
        )
          logoutRequests += 1;
      });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial guarded Task workspace',
        allowBodyFocus: true,
      });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding sidebar before guarded Task route' });
      await page.goto(`/tasks?task=${task.id}`);
      const taskTitleButton = page.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      });
      await expect(taskTitleButton).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after opening guarded Task route',
        allowBodyFocus: true,
      });
      await taskTitleButton.dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await expect(titleInput).toBeVisible();
      await expectUiInvariants(page, { step: 'after entering guarded Task title edit mode' });
      const shellNavigationTrigger = page.getByRole('button', {
        name: 'Open navigation',
        exact: true,
      });
      let draftTitle = `${title} kept in draft`;
      await titleInput.fill(draftTitle);
      const middleCaret = Math.floor(draftTitle.length / 2);
      await titleInput.evaluate((element, caret) => {
        const input = element as HTMLTextAreaElement;
        input.focus();
        input.setSelectionRange(caret, caret);
      }, middleCaret);
      await expect(titleInput).toHaveValue(draftTitle);
      await expectUiInvariants(page, { step: 'after filling guarded Task title draft' });

      await openDrawer(page);
      const sidebarNotes = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        });
      const taskGuard = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      const keepEditing = taskGuard.getByRole('button', { name: 'Keep editing', exact: true });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: sidebarNotes,
        step: 'request Notes navigation from the keyboard in the drawer',
      });
      await expect(taskGuard).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      expect(await taskGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await expectUiInvariants(page, { step: 'after requesting guarded navigation to Notes' });

      await page.setViewportSize({ width: 800, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(taskGuard).toBeVisible();
      expect(await taskGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await expectUiInvariants(page, {
        step: 'after resizing while Task draft guard is open',
      });
      await page.getByTestId('task-draft-navigation-backdrop').click({ position: { x: 8, y: 8 } });
      await expect(taskGuard).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(keepEditing).toBeFocused();
      await expectUiInvariants(page, { step: 'after clicking Task guard backdrop' });
      const hiddenTaskDialog = page.getByRole('dialog', {
        name: 'Task details',
        exact: true,
        includeHidden: true,
      });
      await expect(hiddenTaskDialog).toBeVisible();
      await expect(
        hiddenTaskDialog.getByRole('textbox', {
          name: 'Title',
          exact: true,
          includeHidden: true,
        })
      ).toHaveValue(draftTitle);
      await pressAndExpectFocus(page, 'Escape', titleInput, {
        target: keepEditing,
        step: 'keep Task draft and close guard with Escape',
      });
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after Escape keeps Task draft in editor' });
      const titleCaret = middleCaret;
      await pressAndExpectFocus(page, 'x', titleInput, {
        target: titleInput,
        step: 'type after Escape returns to the middle of the Task title',
      });
      draftTitle = `${draftTitle.slice(0, titleCaret)}x${draftTitle.slice(titleCaret)}`;
      await expect(titleInput).toHaveValue(draftTitle);
      await expectUiInvariants(page, { step: 'after typing into the restored title caret' });

      await page.setViewportSize({ width: 900, height: 844 });
      await expectUiInvariants(page, {
        step: 'after resizing Task back to split width',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      const sidebarNotesAfterResize = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: sidebarNotesAfterResize,
        step: 'request Notes navigation by keyboard after returning to split width',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after requesting guarded Notes navigation again',
      });

      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: keepEditing,
        step: 'Keep editing returns to the Task title after sidebar navigation',
      });
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(shellNavigationTrigger).toBeVisible();
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after keeping Task draft from navigation guard' });

      const escapeCaret = Math.floor(draftTitle.length / 2);
      await titleInput.evaluate((element, caret) => {
        const input = element as HTMLTextAreaElement;
        input.setSelectionRange(caret, caret);
      }, escapeCaret);
      await openDrawer(page);
      const sidebarNotesAgain = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: sidebarNotesAgain,
        step: 'request Notes navigation for the repeated Task draft guard',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after requesting guarded Notes navigation a third time',
      });
      await pressAndExpectFocus(page, 'Escape', titleInput, {
        target: keepEditing,
        step: 'Escape returns to the Task title after a repeated sidebar request',
      });
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(shellNavigationTrigger).toBeVisible();
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after Escape keeps Task draft from guard again' });
      await pressAndExpectFocus(page, 'y', titleInput, {
        target: titleInput,
        step: 'type at the restored title caret after Escape from Notes',
      });
      draftTitle = `${draftTitle.slice(0, escapeCaret)}y${draftTitle.slice(escapeCaret)}`;
      await expect(titleInput).toHaveValue(draftTitle);
      await expectUiInvariants(page, {
        step: 'after typing at the restored Escape caret',
      });

      await openDrawer(page);
      const sidebarNotesAtOverlay = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: sidebarNotesAtOverlay,
        step: 'request Notes navigation at overlay width',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after requesting guarded navigation at overlay width',
      });
      await page.setViewportSize({ width: 800, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing while guard is open at overlay width',
      });
      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: keepEditing,
        step: 'Keep editing returns to Task title at overlay width',
      });
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after keeping Task draft after overlay resize' });

      await page.setViewportSize({ width: 900, height: 844 });
      await expectUiInvariants(page, {
        step: 'after returning Task to split width before discard',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      const sidebarNotesBeforeDiscard = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        });
      const discardAndContinue = taskGuard.getByRole('button', {
        name: 'Discard and continue',
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: sidebarNotesBeforeDiscard,
        step: 'request final Notes navigation with the dirty Task draft',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, { step: 'after requesting final guarded Notes navigation' });
      await pressAndExpectFocus(
        page,
        'Enter',
        page.getByRole('main').getByRole('heading', {
          name: 'Notes',
          exact: true,
        }),
        {
          target: discardAndContinue,
          step: 'Discard and continue navigates to Notes heading',
        }
      );
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after discarding Task draft and navigating to Notes',
      });
      await assertTaskTitle(api, task.id, title);

      await page.goto(`/tasks?task=${task.id}`);
      const signOutTitleButton = page.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      });
      await expect(signOutTitleButton).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after reopening Task for sign-out guard',
        allowBodyFocus: true,
      });
      await signOutTitleButton.dblclick();
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'after entering Task title edit for sign-out guard' });
      await page
        .getByRole('textbox', { name: 'Title', exact: true })
        .fill(`${title} signout draft`);
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
        `${title} signout draft`
      );
      await expectUiInvariants(page, { step: 'after filling Task sign-out draft' });
      await openDrawer(page);
      const finalSignOut = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', {
          name: 'Sign out',
          exact: true,
        });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: finalSignOut,
        step: 'request Sign out from the keyboard with a dirty Task title',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, { step: 'after requesting sign out with Task draft' });
      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: keepEditing,
        step: 'Keep editing cancels Sign out and returns to Task title',
      });
      expect(logoutRequests).toBe(0);
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
      await expectUiInvariants(page, { step: 'after cancelling sign out and keeping Task draft' });

      await openDrawer(page);
      const signOutBeforeEscape = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', { name: 'Sign out', exact: true });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: signOutBeforeEscape,
        step: 'request Sign out before keeping the Task title with Escape',
      });
      await expect(taskGuard).toBeVisible();
      await pressAndExpectFocus(page, 'Escape', titleInput, {
        target: keepEditing,
        step: 'Escape keeps the Task title after requesting Sign out',
      });
      await expect(taskGuard).toHaveCount(0);
      await expect(titleInput).toBeFocused();
      expect(logoutRequests).toBe(0);
      await expectUiInvariants(page, { step: 'after Escape cancels Sign out with Task draft' });

      await openDrawer(page);
      const signOut = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', {
          name: 'Sign out',
          exact: true,
        });
      await pressAndExpectFocus(page, 'Enter', keepEditing, {
        target: signOut,
        step: 'request the final Sign out with a dirty Task title',
      });
      await expect(taskGuard).toBeVisible();
      await expectUiInvariants(page, { step: 'after requesting sign out again with Task draft' });
      const logoutResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/auth/logout'
      );
      const discardSignOut = taskGuard.getByRole('button', {
        name: 'Discard and continue',
        exact: true,
      });
      await pressAndExpectFocus(
        page,
        'Enter',
        page.getByRole('heading', { name: 'Welcome back' }),
        {
          target: discardSignOut,
          step: 'discard the dirty Task title and continue Sign out',
        }
      );
      await expect(page).toHaveURL(/\/login\/?$/);
      expect((await logoutResponse).status()).toBe(204);
      expect(logoutRequests).toBe(1);
    }
  );

  test(
    'BUG-144.61 Keep editing and Escape return to a dirty Task title after Notes from the drawer over its overlay',
    { tag: ['@BUG-144.61'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Dirty overlay drawer prompt');
      const task = await api.createTask({ title });
      await page.setViewportSize({ width: 900, height: 844 });
      await page.goto('/tasks');
      const row = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      const titleRead = page.getByRole('button', { name: `Task title: ${title}`, exact: true });
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: 'before opening Task overlay draft prompt',
        allowBodyFocus: true,
      });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await pressAndExpectFocus(page, 'Enter', row, { target: row });
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await pressAndExpectFocus(page, 'Enter', titleInput, { target: titleRead });
      const draft = `${title} dirty`;
      await titleInput.fill(draft);
      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      const keep = prompt.getByRole('button', { name: 'Keep editing', exact: true });

      await openDrawer(page);
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after opening the drawer at 900px and resizing it to overlay width',
        allowBodyFocus: true,
      });
      const drawerNotes = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', { name: 'Notes', exact: true });
      await pressAndExpectFocus(page, 'Enter', keep, { target: drawerNotes });
      await expect(prompt).toBeVisible();
      await expectUiInvariants(page, { step: 'after Notes opens dirty overlay prompt' });
      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: keep,
        step: 'Keep editing returns to title in Task overlay',
      });
      await expect(prompt).toHaveCount(0);
      await expect(titleInput).toHaveValue(draft);
      await expect(titleInput).toBeFocused();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expectUiInvariants(page, { step: 'after keeping dirty overlay Task title' });

      await page.setViewportSize({ width: 900, height: 844 });
      await openDrawer(page);
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      const drawerNotesAgain = page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', { name: 'Notes', exact: true });
      await pressAndExpectFocus(page, 'Enter', keep, { target: drawerNotesAgain });
      await expect(prompt).toBeVisible();
      await pressAndExpectFocus(page, 'Escape', titleInput, {
        target: keep,
        step: 'Escape returns to title in Task overlay',
      });
      await expect(prompt).toHaveCount(0);
      await expect(titleInput).toBeFocused();
      await expect(close).toBeVisible();
      await expectUiInvariants(page, { step: 'after Escape keeps dirty overlay Task title' });
    }
  );
});

test(
  'Task draft prompt backdrop keeps Keep editing focused on a phone',
  { tag: ['@BUG-143.1'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Phone Task prompt backdrop');
    const task = await api.createTask({ title });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/tasks?task=${task.id}`);
    const titleRead = page.getByRole('button', { name: `Task title: ${title}`, exact: true });
    await expect(titleRead).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading a Task for the phone prompt backdrop case',
      allowBodyFocus: true,
    });
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    const hiddenTitleInput = page.locator('textarea[aria-label="Title"]');
    await pressAndExpectFocus(page, 'Enter', titleInput, { target: titleRead });
    const draft = `${title} dirty`;
    await titleInput.fill(draft);
    await expect(hiddenTitleInput).toHaveValue(draft);
    const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
    const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await pressAndExpectFocus(page, 'Enter', keepEditing, { target: close });
    await expect(prompt).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the phone Task draft prompt' });

    await page.getByTestId('task-draft-navigation-backdrop').click({ position: { x: 8, y: 8 } });

    await expect(prompt).toBeVisible();
    await expect(keepEditing).toBeFocused();
    await expect(hiddenTitleInput).toHaveValue(draft);
    await expectUiInvariants(page, { step: 'after clicking the phone Task prompt backdrop' });
  }
);

test.describe('AC-100 Note guard and session boundaries', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test(
    'keeps the native Note guard in the top layer while an in-flight save blocks drawer navigation and resize',
    { tag: ['@AC-100.5', '@AC-100.7'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Responsive in-flight Note');
      const note = await api.createNote({ title, content: textDocument('Original note text') });
      let releasePatch = () => {};
      let markPatchStarted = () => {};
      const patchStarted = new Promise<void>((resolve) => {
        markPatchStarted = resolve;
      });
      const patchGate = new Promise<void>((resolve) => {
        releasePatch = resolve;
      });
      await page.route(`**/api/v1/notes/${note.id}`, async (route) => {
        if (route.request().method() !== 'PATCH') {
          await route.continue();
          return;
        }
        markPatchStarted();
        await patchGate;
        await route.continue();
      });

      await page.goto(`/notes/${note.id}`);
      const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(titleInput).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial in-flight Note route',
        allowBodyFocus: true,
      });
      const updatedTitle = `${title} saved after guard`;
      await titleInput.fill(updatedTitle);
      await expect(titleInput).toHaveValue(updatedTitle);
      await expectUiInvariants(page, { step: 'after editing in-flight Note title' });
      await patchStarted;
      await expect(titleInput).toHaveValue(updatedTitle);
      await expectUiInvariants(page, { step: 'after in-flight Note save starts' });
      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Home',
          exact: true,
        })
        .click();

      const noteGuard = page.locator('dialog[open]');
      await expect(noteGuard).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
      expect(await noteGuard.evaluate((element) => element.matches(':modal'))).toBe(true);
      expect(await noteGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      const noteGuardBounds = await noteGuard.boundingBox();
      const noteGuardWaitBounds = await noteGuard
        .getByRole('button', { name: 'Wait for save', exact: true })
        .boundingBox();
      expect(noteGuardBounds).not.toBeNull();
      expect(noteGuardWaitBounds).not.toBeNull();
      expect(noteGuardBounds!.x).toBeGreaterThanOrEqual(0);
      expect(noteGuardBounds!.x + noteGuardBounds!.width).toBeLessThanOrEqual(390);
      expect(noteGuardWaitBounds!.x).toBeGreaterThanOrEqual(noteGuardBounds!.x);
      expect(noteGuardWaitBounds!.x + noteGuardWaitBounds!.width).toBeLessThanOrEqual(
        noteGuardBounds!.x + noteGuardBounds!.width
      );
      await expectUiInvariants(page, { step: 'after requesting Home during in-flight Note save' });

      await page.setViewportSize({ width: 768, height: 844 });
      await expect(noteGuard).toBeVisible();
      expect(await noteGuard.evaluate((element) => element.matches(':modal'))).toBe(true);
      expect(await noteGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      const waitForSave = noteGuard.getByRole('button', { name: 'Wait for save', exact: true });
      await expect(waitForSave).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing while in-flight Note guard is open',
        allowBodyFocus: true,
      });
      await waitForSave.click();
      releasePatch();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after the in-flight Note save navigates Home',
      });
      const persisted = await api.getNote(note.id);
      expect(persisted.status).toBe(200);
      expect(persisted.note?.title).toBe(updatedTitle);
    }
  );

  test(
    'focuses the Home heading after deferred Note navigation completes',
    { tag: ['@BUG-139.1'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Deferred focus Note');
      const note = await api.createNote({ title, content: textDocument('Original note text') });
      let releasePatch = () => {};
      let markPatchStarted = () => {};
      const patchStarted = new Promise<void>((resolve) => {
        markPatchStarted = resolve;
      });
      const patchGate = new Promise<void>((resolve) => {
        releasePatch = resolve;
      });
      await page.route(`**/api/v1/notes/${note.id}`, async (route) => {
        if (route.request().method() !== 'PATCH') {
          await route.continue();
          return;
        }
        markPatchStarted();
        await patchGate;
        await route.continue();
      });

      try {
        await page.goto(`/notes/${note.id}`);
        const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
        await expect(titleInput).toBeVisible();
        await expectUiInvariants(page, {
          step: 'initial deferred Note route',
          allowBodyFocus: true,
        });
        await titleInput.fill(`${title} deferred draft`);
        await expect(titleInput).toHaveValue(`${title} deferred draft`);
        await expectUiInvariants(page, { step: 'after editing deferred Note title' });
        await patchStarted;
        await openDrawer(page);
        await page
          .getByRole('dialog', { name: 'Navigation', exact: true })
          .getByRole('link', { name: 'Home', exact: true })
          .click();
        const noteGuard = page.locator('dialog[open]');
        await expect(noteGuard).toBeVisible();
        await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
        await expectUiInvariants(page, { step: 'after requesting deferred Home navigation' });
        await page.setViewportSize({ width: 768, height: 844 });
        // readiness: Note guard remains open at 768px
        await expect(noteGuard).toBeVisible();
        const waitForSave = noteGuard.getByRole('button', { name: 'Wait for save', exact: true });
        // readiness: Wait for save is available in the Note guard at 768px
        await expect(waitForSave).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after resizing deferred Note guard to 768×844',
          allowBodyFocus: true,
        });
        await waitForSave.click();
        releasePatch();
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByRole('main')).toBeVisible();
        const homeHeading = page.locator('main h1');
        await expect(homeHeading).toBeFocused();
        await expectUiInvariants(page, {
          step: 'after deferred Note navigation reaches Home',
        });
      } finally {
        releasePatch();
      }
    }
  );

  test(
    'BUG-144.65 retains the same-owner Note draft without hiding it during a held return check',
    { tag: ['@AC-100.5', '@BUG-144.65'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Same-owner reverify Note');
      const note = await api.createNote({ title, content: textDocument('Saved baseline') });
      let releasePatch = () => {};
      let markPatchStarted = () => {};
      const patchStarted = new Promise<void>((resolve) => {
        markPatchStarted = resolve;
      });
      const patchGate = new Promise<void>((resolve) => {
        releasePatch = resolve;
      });
      await page.route(`**/api/v1/notes/${note.id}`, async (route) => {
        if (route.request().method() !== 'PATCH') {
          await route.continue();
          return;
        }
        markPatchStarted();
        await patchGate;
        await route.continue();
      });
      await page.goto(`/notes/${note.id}`);
      const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(titleInput).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial same-owner reverify Note route',
        allowBodyFocus: true,
      });
      const draftTitle = `${title} unsaved local draft`;
      await titleInput.fill(draftTitle);
      await expect(titleInput).toHaveValue(draftTitle);
      await expectUiInvariants(page, { step: 'after editing same-owner Note draft' });
      let heldCheck: Awaited<ReturnType<typeof holdRequest>> | undefined;
      try {
        await patchStarted;
        heldCheck = await holdRequest(page, '**/api/v1/users/me');
        const finishVisibilityTrace = await observePrivateContentVisibility(page);
        const currentUserResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/users/me' &&
            response.request().method() === 'GET'
        );
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await heldCheck.seen;
        await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
        await expect(page.getByTestId('private-content')).not.toHaveAttribute(
          'aria-hidden',
          'true'
        );
        await expect(titleInput).toHaveValue(draftTitle);
        await expect(titleInput).toBeFocused();
        await expectUiInvariants(page, {
          step: 'while the same-owner return check is held',
        });
        heldCheck.released();
        expect((await currentUserResponse).status()).toBe(200);
        expect(await finishVisibilityTrace()).toBe(false);
        await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
        await expect(titleInput).toHaveValue(draftTitle);
      } finally {
        heldCheck?.released();
        releasePatch();
      }
      await expect.poll(async () => (await api.getNote(note.id)).note?.title).toBe(draftTitle);
    }
  );

  test(
    'isolates layout preferences by real owner and removes the open drawer on expiry or owner change',
    { tag: ['@AC-100.6', '@BUG-144.67'] },
    async ({ browser, owner, page, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto('/today');
      // readiness: Compact mode control visible at 1280px
      await expect(page.getByRole('button', { name: 'Compact', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'initial owner preference Today page',
        allowBodyFocus: true,
      });
      await page.getByRole('button', { name: 'Compact', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await expectUiInvariants(page, { step: 'after selecting Compact for first owner' });
      await page.setViewportSize({ width: 1024, height: 844 });
      // readiness: Hide sidebar mode control visible at 1024px
      await expect(page.getByRole('button', { name: 'Hide sidebar', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing first owner to tablet width',
        allowBodyFocus: true,
      });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after hiding first owner tablet sidebar' });
      await openDrawer(page);
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer.getByText(owner.email, { exact: true })).toBeVisible();

      const otherOwner = await registerSecondOwner(browser, baseURL);
      const ownerBCookie = await loginUser(page.request, otherOwner.email, otherOwner.password);
      await page.context().addCookies([ownerBCookie]);
      const ownerSwitch = await holdRequest(page, '**/api/v1/users/me');
      const finishVisibilityTrace = await observePrivateContentVisibility(page);
      const userResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/users/me' &&
          response.request().method() === 'GET'
      );
      try {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await ownerSwitch.seen;
        await expect(page.getByTestId('private-content')).not.toHaveAttribute(
          'aria-hidden',
          'true'
        );
        await expect(drawer).toBeVisible();
        await expect(page.getByText(owner.email, { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: 'while the changed-owner return check is held',
          allowBodyFocus: true,
        });
      } finally {
        ownerSwitch.released();
      }
      expect((await userResponse).status()).toBe(200);
      expect(await finishVisibilityTrace()).toBe(false);
      await expect(page.getByTestId('private-content')).not.toHaveAttribute('aria-hidden', 'true');
      await expect(drawer).toHaveCount(0);
      await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await expect(
        page.getByRole('img', { name: `Profile: ${otherOwner.email}`, exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after cross-tab owner switch resolves',
        allowBodyFocus: true,
      });

      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expectUiInvariants(page, {
        step: 'after resizing new owner to desktop width',
        allowBodyFocus: true,
      });
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expectUiInvariants(page, {
        step: 'after reloading new owner layout preferences',
        allowBodyFocus: true,
      });

      await page.setViewportSize({ width: 390, height: 844 });
      const mobileTrigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      // readiness: navigation trigger visible at 390px
      await expect(mobileTrigger).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after resizing new owner to mobile width',
        allowBodyFocus: true,
      });
      await openDrawer(page);
      await expect(
        page.getByRole('dialog', { name: 'Navigation', exact: true }).getByText(otherOwner.email, {
          exact: true,
        })
      ).toBeVisible();
      if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
      await expireSession(page.context(), baseURL);
      const expiredSession = await holdRequest(page, '**/api/v1/users/me');
      const expiredUserResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/users/me' &&
          response.request().method() === 'GET'
      );
      try {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expiredSession.seen;
        await expect(page.getByTestId('private-content')).not.toHaveAttribute(
          'aria-hidden',
          'true'
        );
        await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
        await expect(page.getByText(otherOwner.email, { exact: true })).toBeVisible();
      } finally {
        expiredSession.released();
      }
      expect((await expiredUserResponse).status()).toBe(401);
      await expect(page).toHaveURL(/\/login\/?$/);
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.getByText(otherOwner.email, { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    }
  );

  test(
    'BUG-144.67 holds new Note and Task creates through an owner change without writing to the new account',
    { tag: ['@BUG-144.67'] },
    async ({ api, browser, owner, page, baseURL }) => {
      const otherOwner = await registerSecondOwner(browser, baseURL);
      const ownerATaskTitle = 'Account A task before owner change';
      const ownerBTaskTitle = 'Account B task after owner change';
      await api.createTask({ title: ownerATaskTitle });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/notes/new');
      const noteTitle = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(noteTitle).toBeVisible();

      const taskPage = await page.context().newPage();
      let notePosts = 0;
      let taskPosts = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/notes') {
          notePosts += 1;
        }
      });
      taskPage.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
          taskPosts += 1;
        }
      });
      await taskPage.setViewportSize({ width: 1280, height: 900 });
      await taskPage.goto('/tasks');
      await expect(taskPage.getByText(ownerATaskTitle, { exact: true })).toBeVisible();
      const openCreate = taskPage.getByRole('button', {
        name: 'Add a task to Active…',
        exact: true,
      });
      await openCreate.click();
      const taskTitle = taskPage.getByRole('textbox', { name: 'Title', exact: true });
      const createTask = taskPage.getByRole('button', { name: 'Create', exact: true });
      await expect(taskTitle).toBeVisible();

      const ownerBCookie = await loginUser(page.request, otherOwner.email, otherOwner.password);
      await page.context().addCookies([ownerBCookie]);
      await createApi(page.request).createTask({ title: ownerBTaskTitle });
      await page.clock.install();
      const noteCheck = await holdRequest(page, '**/api/v1/users/me');
      const taskCheck = await holdRequest(taskPage, '**/api/v1/users/me');
      const finishNoteVisibilityTrace = await observePrivateContentVisibility(page);
      const finishTaskVisibilityTrace = await observePrivateContentVisibility(taskPage);
      const finishTaskOwnerOverlapTrace = await observePrivateContentOverlap(
        taskPage,
        ownerATaskTitle,
        ownerBTaskTitle
      );
      const noteResponse = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/v1/users/me'
      );
      const taskResponse = taskPage.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/v1/users/me'
      );
      try {
        const dispatchReturn = (currentPage: Page) =>
          currentPage.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', {
              configurable: true,
              value: 'hidden',
            });
            window.dispatchEvent(new Event('blur'));
            document.dispatchEvent(new Event('visibilitychange'));
            Object.defineProperty(document, 'visibilityState', {
              configurable: true,
              value: 'visible',
            });
            document.dispatchEvent(new Event('visibilitychange'));
            window.dispatchEvent(new Event('focus'));
          });
        await dispatchReturn(page);
        await dispatchReturn(taskPage);
        await noteCheck.seen;
        await taskCheck.seen;

        await noteTitle.fill('Held Note draft for owner B');
        await taskTitle.fill('Held Task draft for owner B');
        await createTask.click();
        await expect(
          taskPage.getByRole('button', { name: 'Creating…', exact: true })
        ).toBeVisible();
        await page.clock.fastForward(1_100);
        await settleRequests(page);
        await settleRequests(taskPage);
        expect(notePosts).toBe(0);
        expect(taskPosts).toBe(0);
        await expect(noteTitle).toHaveValue('Held Note draft for owner B');
        await expect(taskTitle).toHaveValue('Held Task draft for owner B');

        const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
        await backToNotes.click();
        const leaveDialog = page.getByRole('dialog', {
          name: 'Your note has unsaved changes',
          exact: true,
        });
        await expect(leaveDialog).toBeVisible();
        const leaveStay = leaveDialog.getByRole('button', { name: 'Stay', exact: true });
        await expect(leaveStay).toBeFocused();
        await pressAndExpectFocus(page, 'Enter', backToNotes, {
          target: leaveStay,
          step: 'staying in the unsaved Note while the session check is held',
        });
        await expect(noteTitle).toHaveValue('Held Note draft for owner B');

        const signOutButton = page.getByRole('button', { name: 'Sign out', exact: true });
        await signOutButton.click();
        const signOutDialog = page.getByRole('dialog', {
          name: 'Sign out with an unsaved note?',
          exact: true,
        });
        await expect(signOutDialog).toBeVisible();
        const signOutStay = signOutDialog.getByRole('button', { name: 'Stay', exact: true });
        await expect(signOutStay).toBeFocused();
        await pressAndExpectFocus(page, 'Enter', signOutButton, {
          target: signOutStay,
          step: 'staying in the Note instead of signing out during the held check',
        });
        await expect(noteTitle).toHaveValue('Held Note draft for owner B');

        noteCheck.released();
        taskCheck.released();
        expect((await noteResponse).status()).toBe(200);
        expect((await taskResponse).status()).toBe(200);
        expect(await finishNoteVisibilityTrace()).toBe(false);
        expect(await finishTaskVisibilityTrace()).toBe(false);
        await expect(page.getByText(otherOwner.email, { exact: true })).toBeVisible();
        await expect(taskPage.getByText(otherOwner.email, { exact: true })).toBeVisible();
        await expect(taskPage.getByText(ownerATaskTitle, { exact: true })).toHaveCount(0);
        await expect(taskPage.getByText(ownerBTaskTitle, { exact: true })).toBeVisible();
        expect(await finishTaskOwnerOverlapTrace()).toBe(false);
        await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);
        await expect(taskPage.getByText(owner.email, { exact: true })).toHaveCount(0);

        const notesResponse = await page.request.get('/api/v1/notes');
        const tasksResponse = await page.request.get('/api/v1/tasks');
        expect(notesResponse.status()).toBe(200);
        expect(tasksResponse.status()).toBe(200);
        expect((await notesResponse.json()).items).toEqual([]);
        expect(
          (await tasksResponse.json()).items.map((task: { title: string }) => task.title)
        ).toEqual([ownerBTaskTitle]);
        expect(notePosts).toBe(0);
        expect(taskPosts).toBe(0);
      } finally {
        noteCheck.released();
        taskCheck.released();
        await taskPage.close();
      }
    }
  );
});
