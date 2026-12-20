import { randomUUID } from 'node:crypto';
import type { Browser, Locator, Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { holdRequest } from '../support/network';
import { expireSession } from '../support/session';
import { expect, test } from '../support/fixtures';
import { loginUser, registerUser } from '../support/users';

type ShellApi = ReturnType<typeof createApi>;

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
  viewportWidth: number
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
    expect(bounds, `${name}: ${phase} has a non-zero box at ${viewportWidth}×360`).not.toBeNull();
    expect(bounds?.width ?? 0, `${name}: ${phase} width`).toBeGreaterThan(0);
    expect(bounds?.height ?? 0, `${name}: ${phase} height`).toBeGreaterThan(0);
    expect(bounds?.x ?? -1, `${name}: ${phase} left bound`).toBeGreaterThanOrEqual(-tolerance);
    expect(bounds?.y ?? -1, `${name}: ${phase} top bound`).toBeGreaterThanOrEqual(-tolerance);
    expect(
      (bounds?.x ?? 0) + (bounds?.width ?? 0),
      `${name}: ${phase} right bound at ${viewportWidth}×360`
    ).toBeLessThanOrEqual(viewportWidth + tolerance);
    expect(
      (bounds?.y ?? 0) + (bounds?.height ?? 0),
      `${name}: ${phase} bottom bound at ${viewportWidth}×360`
    ).toBeLessThanOrEqual(360 + tolerance);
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
  expect(
    await sidebar.evaluate((element) => element.scrollTop),
    `${viewportWidth}×360 pointer traversal scrolls the sidebar locally`
  ).toBeGreaterThan(0);

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (const { name, locator } of controls) {
    let reachedByTab = false;
    for (let step = 0; step < 80; step += 1) {
      await page.keyboard.press('Tab');
      if (await locator.evaluate((element) => element === document.activeElement)) {
        reachedByTab = true;
        break;
      }
    }
    expect(reachedByTab, `Tab reaches ${name} at ${viewportWidth}×360`).toBe(true);
    await expectControlInsideViewport(name, locator, 'keyboard');
  }

  const documentSize = await page.evaluate(() => ({
    clientHeight: document.documentElement.clientHeight,
    scrollHeight: document.documentElement.scrollHeight,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(documentSize.scrollHeight, `${viewportWidth}×360 document vertical scroll`).toBe(
    documentSize.clientHeight
  );
  expect(documentSize.scrollWidth, `${viewportWidth}×360 document horizontal scroll`).toBe(
    documentSize.clientWidth
  );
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
      }

      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveClass(/\blight\b/);
      const search = page.getByRole('searchbox');
      await expect(search).toBeVisible();
      expect(await search.evaluate((element) => getComputedStyle(element).transitionProperty)).toBe(
        'none'
      );
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      expect(await search.evaluate((element) => getComputedStyle(element).transitionProperty)).toBe(
        'none'
      );

      await page.setViewportSize({ width: 1280, height: 844 });
      const historyLength = await page.evaluate(() => window.history.length);
      await page.getByRole('button', { name: 'Compact', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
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
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      expect(await page.evaluate(() => window.history.length)).toBe(historyLength);

      await openDrawer(page);
      await page.getByRole('button', { name: 'Expanded', exact: true }).click();
      expect(await page.evaluate(() => window.history.length)).toBe(historyLength);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );

      await page.setViewportSize({ width: 1024, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      const tabletHistoryLength = await page.evaluate(() => window.history.length);
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      expect(await page.evaluate(() => window.history.length)).toBe(tabletHistoryLength);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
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
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await page.setViewportSize({ width: 1024, height: 844 });
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );

      await testInfo.attach('responsive-shell-geometry.json', {
        body: Buffer.from(JSON.stringify({ samples, drawerBounds }, null, 2)),
        contentType: 'application/json',
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await testInfo.attach('responsive-shell-mobile.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
      await page.setViewportSize({ width: 1440, height: 844 });
      await testInfo.attach('responsive-shell-desktop.png', {
        body: await page.screenshot({ mask: [page.getByText(owner.email, { exact: true })] }),
        contentType: 'image/png',
      });
    }
  );

  test(
    'keeps in-flow sidebar destinations and footer controls reachable at short heights',
    { tag: ['@AC-100.6'] },
    async ({ owner, page }) => {
      void owner;
      await page.setViewportSize({ width: 1280, height: 360 });
      await page.goto('/today');
      await expect(page.getByRole('button', { name: 'Expanded', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await assertShortSidebarControls(page, ['Expanded', 'Compact', 'Hidden'], 1280);

      const expandedSidebar = page.locator('aside[aria-label="Navigation sidebar"]');
      const compactMode = expandedSidebar.getByRole('button', { name: 'Compact', exact: true });
      await compactMode.scrollIntoViewIfNeeded();
      await compactMode.click();
      await expect(expandedSidebar).toHaveCSS('width', '64px');
      await assertShortSidebarControls(
        page,
        ['Expanded sidebar', 'Compact sidebar', 'Hide sidebar'],
        1280
      );

      await page.setViewportSize({ width: 1024, height: 360 });
      const tabletSidebar = page.locator('aside[aria-label="Navigation sidebar"]');
      await expect(tabletSidebar).toHaveCSS('width', '64px');
      await assertShortSidebarControls(page, ['Compact sidebar', 'Hide sidebar'], 1024);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Expanded sidebar', exact: true }).click();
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
      await trigger.focus();
      await page.keyboard.press('Enter');

      let drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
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
      await page.keyboard.press('Tab');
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
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => window.history.length)).toBe(keyboardOpenHistory);

      await page.setViewportSize({ width: 390, height: 360 });
      const triggerBox = await trigger.boundingBox();
      if (!triggerBox) throw new Error('The mobile navigation trigger is not visible');
      await page.touchscreen.tap(
        triggerBox.x + triggerBox.width / 2,
        triggerBox.y + triggerBox.height / 2
      );
      drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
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
      expect(await page.evaluate(() => window.history.length)).toBe(keyboardOpenHistory);
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();

      await openDrawer(page);
      const outsideDismissHistory = await page.evaluate(() => window.history.length);
      await page.getByTestId('navigation-drawer-backdrop').click({ position: { x: 350, y: 180 } });
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => window.history.length)).toBe(outsideDismissHistory);

      await page.setViewportSize({ width: 240, height: 844 });
      await trigger.click();
      drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(240);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        240
      );
      await drawer.getByRole('button', { name: 'Close navigation', exact: true }).click();
      await expect(drawer).toHaveCount(0);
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
      await compact.focus();
      await page.keyboard.press('Enter');
      const compactRail = page.getByRole('button', { name: 'Compact sidebar', exact: true });
      await expect(compactRail).toHaveAttribute('aria-pressed', 'true');
      await expect(compactRail).toBeFocused();

      const expandedRail = page.getByRole('button', { name: 'Expanded sidebar', exact: true });
      await expandedRail.focus();
      await page.keyboard.press('Space');
      const expanded = page.getByRole('button', { name: 'Expanded', exact: true });
      await expect(expanded).toHaveAttribute('aria-pressed', 'true');
      await expect(expanded).toBeFocused();

      const hide = page.getByRole('button', { name: 'Hidden', exact: true });
      await hide.focus();
      await page.keyboard.press('Enter');
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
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
      await hide.focus();
      await page.keyboard.press('Space');
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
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
      await page.goto('/notes/new');
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Notes', level: 2 })
      ).toBeVisible();
      await page.reload();
      await expect(page).toHaveURL(/\/notes\/new$/);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();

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
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/today');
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
      }

      const noteTitle = uniqueTitle('Responsive navigation canonical Note');
      const note = await api.createNote({
        title: noteTitle,
        content: textDocument('Canonical note content remains available after refresh.'),
      });
      await page.goto('/notes');
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        noteTitle
      );
      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        noteTitle
      );
      await page.goBack();
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();

      const taskTitle = uniqueTitle('Responsive navigation canonical Task');
      const task = await api.createTask({ title: taskTitle });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await page
        .getByRole('button', { name: `Open ${task.key}: ${taskTitle}`, exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await page.getByRole('button', { name: 'Open full page', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));

      for (const width of [390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/tasks');
        const geometry = await shellGeometry(page);
        expect(geometry.documentScrollWidth).toBeLessThanOrEqual(width);
        expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
      }
    }
  );
});

test.describe('AC-100 Task detail transitions and guards', () => {
  test.use({ viewport: { width: 900, height: 844 } });

  test(
    'keeps the open drawer focused while a hidden-mode Task workspace crosses into overlay',
    { tag: ['@AC-100.6'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Drawer transition Task');
      const task = await api.createTask({ title });
      await page.goto('/tasks');
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      const taskSplitView = page.getByTestId('task-split-view');
      await expect(taskSplitView).toHaveAttribute('data-layout', 'split');
      await expect
        .poll(async () => (await taskSplitView.boundingBox())?.width ?? 0)
        .toBeGreaterThanOrEqual(845);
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
      await expect
        .poll(() => drawer.evaluate((element) => element.contains(document.activeElement)))
        .toBe(true);

      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect
        .poll(() => taskDialog.evaluate((element) => element.contains(document.activeElement)))
        .toBe(true);
    }
  );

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
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect
        .poll(async () => (await page.getByTestId('task-split-view').boundingBox())?.width)
        .toBe(900);

      const main = page.getByRole('main');
      await main.evaluate((element) => {
        element.setAttribute('data-issue100-host-marker', 'stable');
      });
      const titleButton = page.getByRole('button', { name: `Task title: ${title}`, exact: true });
      await titleButton.dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      const draftTitle = `${title} draft`;
      await titleInput.fill(draftTitle);
      await titleInput.press('End');
      await titleInput.evaluate((element) => {
        const input = element as HTMLTextAreaElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });

      const scrollRegion = page
        .locator('section[aria-label="Task details"] div.overflow-y-auto')
        .last();
      const initialScrollTop = await scrollRegion.evaluate((element) => {
        element.scrollTop = Math.min(48, element.scrollHeight);
        return element.scrollTop;
      });
      expect(initialScrollTop).toBeGreaterThan(0);
      await page.setViewportSize({ width: 845, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'split');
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

      await page.keyboard.type(' overlay');
      const overlayDraft = `${draftTitle} overlay`;
      await expect(titleInput).toHaveValue(overlayDraft);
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

      await page.setViewportSize({ width: 900, height: 844 });
      await expect(titleInput).toHaveValue(overlayDraft);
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

      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(
        page.getByRole('button', { name: `Task title: ${title}`, exact: true })
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(taskDialog).toHaveCount(0);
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
      await assertTaskTitle(api, task.id, title);
    }
  );

  test(
    'keeps the real Task guard focused during resize, cancels then confirms drawer navigation, and cancels sign out without mutation',
    { tag: ['@AC-100.5', '@AC-100.6'] },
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
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await page.goto(`/tasks?task=${task.id}`);
      await page.getByRole('button', { name: `Task title: ${title}`, exact: true }).dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      const shellNavigationTrigger = page.getByRole('button', {
        name: 'Open navigation',
        exact: true,
      });
      const draftTitle = `${title} kept in draft`;
      await titleInput.fill(draftTitle);

      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        })
        .click();
      const taskGuard = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      await expect(taskGuard).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      expect(await taskGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );

      await page.setViewportSize({ width: 800, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(taskGuard).toBeVisible();
      expect(await taskGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await page.getByTestId('task-draft-navigation-backdrop').click({ position: { x: 8, y: 8 } });
      await expect(taskGuard).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      expect(await taskGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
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
      await page.keyboard.press('Escape');
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(titleInput).toBeFocused();

      await page.setViewportSize({ width: 900, height: 844 });
      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();

      await taskGuard.getByRole('button', { name: 'Keep editing', exact: true }).click();
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(shellNavigationTrigger).toBeVisible();
      await expect(shellNavigationTrigger).toBeFocused();

      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();
      await taskGuard.getByRole('button', { name: 'Keep editing', exact: true }).click();
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(shellNavigationTrigger).toBeVisible();
      await expect(shellNavigationTrigger).toBeFocused();

      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();
      await page.setViewportSize({ width: 800, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(taskGuard).toBeVisible();
      await taskGuard.getByRole('button', { name: 'Keep editing', exact: true }).click();
      await expect(taskGuard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(titleInput).toHaveValue(draftTitle);
      await expect(titleInput).toBeFocused();

      await page.setViewportSize({ width: 900, height: 844 });
      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('link', {
          name: 'Notes',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();
      await taskGuard.getByRole('button', { name: 'Discard and continue', exact: true }).click();
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();
      await assertTaskTitle(api, task.id, title);

      await page.goto(`/tasks?task=${task.id}`);
      await page.getByRole('button', { name: `Task title: ${title}`, exact: true }).dblclick();
      await page
        .getByRole('textbox', { name: 'Title', exact: true })
        .fill(`${title} signout draft`);
      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', {
          name: 'Sign out',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();
      await taskGuard.getByRole('button', { name: 'Keep editing', exact: true }).click();
      expect(logoutRequests).toBe(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));

      await openDrawer(page);
      await page
        .getByRole('dialog', { name: 'Navigation', exact: true })
        .getByRole('button', {
          name: 'Sign out',
          exact: true,
        })
        .click();
      await expect(taskGuard).toBeVisible();
      const logoutResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/auth/logout'
      );
      await taskGuard.getByRole('button', { name: 'Discard and continue', exact: true }).click();
      await expect(page).toHaveURL(/\/login\/?$/);
      expect((await logoutResponse).status()).toBe(204);
      expect(logoutRequests).toBe(1);
    }
  );
});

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
      const updatedTitle = `${title} saved after guard`;
      await titleInput.fill(updatedTitle);
      await patchStarted;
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

      await page.setViewportSize({ width: 768, height: 844 });
      await expect(noteGuard).toBeVisible();
      expect(await noteGuard.evaluate((element) => element.matches(':modal'))).toBe(true);
      expect(await noteGuard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      const waitForSave = noteGuard.getByRole('button', { name: 'Wait for save', exact: true });
      await expect(waitForSave).toBeVisible();
      await waitForSave.click();
      releasePatch();
      await expect(page).toHaveURL(/\/$/);
      const persisted = await api.getNote(note.id);
      expect(persisted.status).toBe(200);
      expect(persisted.note?.title).toBe(updatedTitle);
    }
  );

  test(
    'retains the same-owner Note draft through session reverify',
    { tag: ['@AC-100.5'] },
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
      const draftTitle = `${title} unsaved local draft`;
      await titleInput.fill(draftTitle);
      try {
        await patchStarted;
        const currentUserResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/users/me' &&
            response.request().method() === 'GET'
        );
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        expect((await currentUserResponse).status()).toBe(200);
        await expect(titleInput).toHaveValue(draftTitle);
        await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
      } finally {
        releasePatch();
      }
      await expect.poll(async () => (await api.getNote(note.id)).note?.title).toBe(draftTitle);
    }
  );

  test(
    'isolates layout preferences by real owner and removes the open drawer on expiry or owner change',
    { tag: ['@AC-100.6'] },
    async ({ browser, owner, page, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto('/today');
      await page.getByRole('button', { name: 'Compact', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await page.setViewportSize({ width: 1024, height: 844 });
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await openDrawer(page);
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer.getByText(owner.email, { exact: true })).toBeVisible();

      const otherOwner = await registerSecondOwner(browser, baseURL);
      const ownerBCookie = await loginUser(page.request, otherOwner.email, otherOwner.password);
      await page.context().addCookies([ownerBCookie]);
      const ownerSwitch = await holdRequest(page, '**/api/v1/users/me');
      const userResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/users/me' &&
          response.request().method() === 'GET'
      );
      try {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await ownerSwitch.seen;
        await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
        await expect(drawer).toHaveCount(0);
        await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
      } finally {
        ownerSwitch.released();
      }
      expect((await userResponse).status()).toBe(200);
      await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await expect(
        page.getByRole('img', { name: `Profile: ${otherOwner.email}`, exact: true })
      ).toBeVisible();

      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await page.reload();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );

      await page.setViewportSize({ width: 390, height: 844 });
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
        await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
        await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(0);
        await expect(page.getByText(otherOwner.email, { exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
      } finally {
        expiredSession.released();
      }
      expect((await expiredUserResponse).status()).toBe(401);
      await expect(page).toHaveURL(/\/login\/?$/);
    }
  );
});
