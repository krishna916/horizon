import type { Locator, Page, Route } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { taskOpenerName, uniqueTitle } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

const NOTES_CHUNK = '**/assets/notes.index-*.js';
const LOGIN_CHUNK = '**/assets/login-*.js';
const TASK_DETAIL_CHUNK = '**/assets/tasks._id-*.js';
const APP_SHELL_CHUNKS = '**/assets/_authenticated-*.js';
const ERROR_DESCRIPTION =
  "Something went wrong. Changes on this page that weren't saved yet may be lost.";

const VIEWPORTS = [
  { width: 390, height: 360 },
  { width: 390, height: 600 },
  { width: 390, height: 900 },
  { width: 768, height: 360 },
  { width: 768, height: 600 },
  { width: 768, height: 900 },
  { width: 1280, height: 360 },
  { width: 1280, height: 600 },
  { width: 1280, height: 900 },
] as const;

function routeErrorHeading(page: Page): Locator {
  return page.getByRole('main').getByRole('heading', {
    name: "This page couldn't load",
    level: 1,
    exact: true,
  });
}

function notesHeading(page: Page): Locator {
  return page.getByRole('main').getByRole('heading', { name: 'Notes', level: 1, exact: true });
}

function tasksHeading(page: Page): Locator {
  return page.getByRole('main').getByRole('heading', { name: 'All Tasks', level: 1, exact: true });
}

async function keepAssetFailing(page: Page, pattern: string): Promise<() => Promise<void>> {
  const handler = async (route: Route) => {
    await route.abort();
  };
  await page.route(pattern, handler);
  return async () => page.unroute(pattern, handler);
}

interface RouteErrorControls {
  readonly heading: Locator;
  readonly reload: Locator;
  readonly goHome: Locator;
}

async function expectRouteErrorContent(page: Page): Promise<RouteErrorControls> {
  const heading = routeErrorHeading(page);
  const reload = page.getByRole('button', { name: 'Reload page', exact: true });
  const goHome = page.getByRole('button', { name: 'Go to Home', exact: true });

  await expect(heading).toBeVisible();
  // text-3xl is 1.875rem; the unlayered global h1 rule (56px / 36px) must not win.
  await expect
    .poll(() =>
      heading.evaluate((element) => {
        const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
        return Number.parseFloat(getComputedStyle(element).fontSize) / rootSize;
      })
    )
    .toBeCloseTo(1.875, 3);
  await expect(page.getByText(ERROR_DESCRIPTION, { exact: true })).toBeVisible();
  await expect(reload).toBeVisible();
  await expect(reload).toHaveAttribute('data-variant', 'default');
  await expect(goHome).toBeVisible();
  await expect(goHome).toHaveAttribute('data-variant', 'outline');
  await expect(page.getByText('Something went wrong!', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hide Error', exact: true })).toHaveCount(0);
  await expect(page.getByText(/failed to fetch dynamically imported module/i)).toHaveCount(0);
  await expect(page.locator('main h1')).toHaveCount(1);
  await expect(page.locator('pre')).toHaveCount(0);

  return { heading, reload, goHome };
}

async function expectRouteErrorScreen(page: Page, step: string): Promise<RouteErrorControls> {
  const controls = await expectRouteErrorContent(page);
  await expect(controls.heading).toBeFocused();
  await expectUiInvariants(page, { step });
  return controls;
}

async function expectRecoveryControlsInViewport(
  page: Page,
  controls: RouteErrorControls,
  step: string
): Promise<void> {
  const elements: readonly (readonly [string, Locator])[] = [
    ['error heading', controls.heading],
    ['Reload page', controls.reload],
    ['Go to Home', controls.goHome],
  ];

  for (const [name, element] of elements) {
    await element.scrollIntoViewIfNeeded();
    await expect(element).toBeInViewport({ ratio: 1 });
    await expectUiInvariants(page, { step: `${step}: ${name} scrolled into view` });
  }
}

async function enterNotesErrorFromTasks(page: Page, step: string): Promise<() => Promise<void>> {
  const releaseFailure = await keepAssetFailing(page, NOTES_CHUNK);
  await page.goto('/tasks');
  await expect(tasksHeading(page)).toBeVisible();
  await expectUiInvariants(page, { step: `${step}: Tasks loaded`, allowBodyFocus: true });
  await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
  await expectRouteErrorScreen(page, step);
  return releaseFailure;
}

async function expectFullWindowError(page: Page, width: number, height: number): Promise<void> {
  const main = page.getByRole('main');
  await expect(main).toBeVisible();
  const box = await main.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y)).toBeLessThanOrEqual(1);
  expect(box.width).toBeGreaterThanOrEqual(width - 1);
  expect(box.height).toBeGreaterThanOrEqual(height - 1);
}

test(
  'BUG-171.5 retries a one-time Notes chunk failure with the router reload and shows Notes',
  { tag: ['@BUG-171.5'] },
  async ({ owner, page }) => {
    void owner;
    await page.route(NOTES_CHUNK, (route) => route.abort(), { times: 1 });
    await page.goto('/tasks');
    await expect(tasksHeading(page)).toBeVisible();
    await expectUiInvariants(page, {
      step: 'Tasks loaded before the one-time Notes chunk failure',
      allowBodyFocus: true,
    });

    await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
    await expect(notesHeading(page)).toBeVisible();
    await expect(notesHeading(page)).not.toBeFocused();
    await expect(
      page.getByRole('heading', { name: "This page couldn't load", exact: true })
    ).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'Notes loaded after the router one-time reload',
      allowBodyFocus: true,
    });
  }
);

test(
  'BUG-171.1 keeps a Notes code failure inside the app shell without exposing router error text',
  { tag: ['@BUG-171.1'] },
  async ({ owner, page }) => {
    void owner;
    const releaseFailure = await enterNotesErrorFromTasks(page, 'persistent Notes chunk failure');
    try {
      await expect(page.getByRole('complementary', { name: 'Navigation sidebar' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toBeVisible();
    } finally {
      await releaseFailure();
    }
  }
);

test(
  'BUG-171.2 uses keyboard recovery and preserves Back and Forward history after a Notes failure',
  { tag: ['@BUG-171.2'] },
  async ({ owner, page }) => {
    void owner;
    const releaseFailure = await enterNotesErrorFromTasks(
      page,
      'keyboard recovery from Notes failure'
    );
    try {
      const { heading, reload, goHome } = await expectRouteErrorScreen(
        page,
        'keyboard recovery screen ready'
      );
      await pressAndExpectFocus(page, 'Tab', reload, {
        target: heading,
        step: 'Tab from the route error heading to Reload page',
      });
      await expectUiInvariants(page, { step: 'after tabbing to Reload page' });

      await pressAndExpectFocus(page, 'Tab', goHome, {
        target: reload,
        step: 'Tab from Reload page to Go to Home',
      });
      await expectUiInvariants(page, { step: 'after tabbing to Go to Home' });

      const homeHeading = page
        .getByRole('main')
        .getByRole('heading', { name: /^Good (morning|afternoon|evening), /, level: 1 });
      await pressAndExpectFocus(page, 'Enter', homeHeading, {
        target: goHome,
        step: 'activate Go to Home',
      });
      await expectUiInvariants(page, { step: 'Home after Go to Home' });

      await releaseFailure();
      await page.goBack();
      await expectRouteErrorScreen(page, 'Back returns to the failed Notes route');

      await page.goForward();
      await expect(homeHeading).toBeFocused();
      await expectUiInvariants(page, { step: 'Forward returns to Home from the error screen' });

      await page.goBack();
      const restoredErrorScreen = await expectRouteErrorScreen(
        page,
        'Back restores the failed Notes route after Forward'
      );
      await pressAndExpectFocus(page, 'Tab', restoredErrorScreen.reload, {
        target: restoredErrorScreen.heading,
        step: 'Tab to Reload page after restoring the error route',
      });
      await expectUiInvariants(page, { step: 'Reload page focused after Back and Forward' });

      const documentLoaded = page.waitForEvent('load');
      await pressAndExpectFocus(page, 'Enter', page.locator('body'), {
        target: restoredErrorScreen.reload,
        step: 'reload the failed Notes route after the chunk is unblocked',
      });
      await documentLoaded;
      await expect(notesHeading(page)).toBeVisible();
      await expect(notesHeading(page)).not.toBeFocused();
      await expectUiInvariants(page, {
        step: 'Notes loaded after Reload page',
        allowBodyFocus: true,
      });
    } finally {
      await releaseFailure();
    }
  }
);

test(
  'BUG-171.2 keeps focus on the sidebar link when leaving the route error screen',
  { tag: ['@BUG-171.2'] },
  async ({ owner, page }) => {
    void owner;
    const releaseFailure = await enterNotesErrorFromTasks(
      page,
      'sidebar navigation from route error'
    );
    try {
      const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true }).first();
      await tasksLink.click();
      await expect(tasksHeading(page)).toBeVisible();
      await expect(tasksLink).toBeFocused();
      await expectUiInvariants(page, {
        step: 'Tasks after leaving the route error from the sidebar',
      });
    } finally {
      await releaseFailure();
    }
  }
);

test(
  'BUG-171.2 preserves sidebar focus when the Notes error screen returns after its automatic reload',
  { tag: ['@BUG-171.2'] },
  async ({ owner, page }) => {
    void owner;
    const releaseFailure = await enterNotesErrorFromTasks(
      page,
      'initial Notes failure before checking preserved focus'
    );
    try {
      const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true }).first();
      await tasksLink.click();
      await expect(tasksHeading(page)).toBeVisible();
      await expect(tasksLink).toBeFocused();
      await expectUiInvariants(page, {
        step: 'Tasks focused after leaving the first Notes failure',
      });

      const notesLink = page.getByRole('link', { name: 'Notes', exact: true }).first();
      await notesLink.click();
      await expectRouteErrorContent(page);
      await expect(notesLink).toBeFocused();
      await expectUiInvariants(page, {
        step: 'Notes route error returned without stealing sidebar focus',
      });
    } finally {
      await releaseFailure();
    }
  }
);

for (const viewport of VIEWPORTS) {
  test(
    `BUG-171.1 and BUG-171.2 keep the error screen usable at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-171.1', '@BUG-171.2'] },
    async ({ owner, page }) => {
      void owner;
      await page.route(NOTES_CHUNK, (route) => route.abort());
      await page.setViewportSize(viewport);
      await expectUiInvariants(page, {
        step: `after setting viewport to ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      await page.goto('/notes');
      const errorScreen = await expectRouteErrorScreen(
        page,
        `route error at ${viewport.width}x${viewport.height}`
      );
      await expectRecoveryControlsInViewport(
        page,
        errorScreen,
        `shell viewport ${viewport.width}x${viewport.height}`
      );
      const main = page.getByRole('main');
      if (viewport.height === 600 || viewport.height === 900) {
        const { scrollHeight, clientHeight } = await main.evaluate((element) => ({
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        }));
        expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
      }
      const box = await main.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
      }

      if (viewport.width === 390 && viewport.height === 600) {
        const navigationTrigger = page.getByRole('button', {
          name: 'Open navigation',
          exact: true,
        });
        await navigationTrigger.click();
        const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
        const closeNavigation = drawer.getByRole('button', {
          name: 'Close navigation',
          exact: true,
        });
        await expect(drawer).toBeVisible();
        await expect(closeNavigation).toBeFocused();
        await expectUiInvariants(page, {
          step: 'navigation drawer open over the route error screen',
        });

        await pressAndExpectFocus(page, 'Escape', navigationTrigger, {
          target: closeNavigation,
          step: 'close the navigation drawer over the route error screen',
        });
        await expect(drawer).toHaveCount(0);
        await expect(routeErrorHeading(page)).toBeVisible();
        await expectUiInvariants(page, {
          step: 'navigation drawer closed over the route error screen',
        });
      }
    }
  );
}

test(
  'BUG-171.1 keeps the error screen active until a second-tab sign-out returns both tabs to Login',
  { tag: ['@BUG-171.1'] },
  async ({ owner, page }) => {
    void owner;
    const releaseFailure = await enterNotesErrorFromTasks(
      page,
      'route error before second-tab sign-out'
    );
    let secondPage: Page | undefined;
    try {
      secondPage = await page.context().newPage();
      await secondPage.setViewportSize({ width: 390, height: 800 });
      await expectUiInvariants(secondPage, {
        step: 'after setting the second tab to the mobile viewport',
        allowBodyFocus: true,
      });
      await secondPage.goto('/tasks');
      await expect(tasksHeading(secondPage)).toBeVisible();
      await expectUiInvariants(page, {
        step: 'error screen remains visible before second-tab sign-out',
      });
      await expectUiInvariants(secondPage, {
        step: 'Tasks loaded in the second tab',
        allowBodyFocus: true,
      });

      const navigationTrigger = secondPage.getByRole('button', {
        name: 'Open navigation',
        exact: true,
      });
      await navigationTrigger.click();
      const drawer = secondPage.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await expectUiInvariants(secondPage, { step: 'navigation drawer open in the second tab' });

      const logoutResponse = secondPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/auth/logout' &&
          response.request().method() === 'POST'
      );
      await drawer.getByRole('button', { name: 'Sign out', exact: true }).click();
      expect((await logoutResponse).status()).toBe(204);
      await expect(secondPage).toHaveURL(/\/login\/?$/);
      await expect(page).toHaveURL(/\/login\/?$/);
      await expect(
        secondPage.getByRole('heading', { name: 'Welcome back', exact: true })
      ).toBeFocused();
      await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
      await expectUiInvariants(secondPage, { step: 'Login after sign-out in the second tab' });
      await expectUiInvariants(page, {
        step: 'Login after second-tab sign-out reaches the first tab',
      });
    } finally {
      await releaseFailure();
      await secondPage?.close().catch(() => undefined);
    }
  }
);

for (const viewport of VIEWPORTS) {
  test(
    `BUG-171.4 shows the full-window error screen when Login code fails at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-171.4'] },
    async ({ page }) => {
      await page.context().clearCookies();
      await page.route(LOGIN_CHUNK, (route) => route.abort());
      await page.setViewportSize(viewport);
      await expectUiInvariants(page, {
        step: `after setting the signed-out viewport to ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      await page.goto('/login');
      const errorScreen = await expectRouteErrorScreen(
        page,
        `Login chunk error at ${viewport.width}x${viewport.height}`
      );
      await expectRecoveryControlsInViewport(
        page,
        errorScreen,
        `full-window Login viewport ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toHaveCount(
        0
      );
      await expectFullWindowError(page, viewport.width, viewport.height);
      await expectUiInvariants(page, {
        step: `full-window Login error at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

test(
  'BUG-171.1 shows a failed Task detail page inside the Tasks layout',
  { tag: ['@BUG-171.1'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Task detail route error') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await expectUiInvariants(page, {
      step: 'after setting the Task detail route error viewport',
      allowBodyFocus: true,
    });
    await page.route(TASK_DETAIL_CHUNK, (route) => route.abort());
    await page.goto('/tasks');

    const taskOpener = page.getByRole('button', { name: taskOpenerName(task) });
    await expect(taskOpener).toBeVisible();
    await expectUiInvariants(page, {
      step: 'Task row loaded before opening the full detail page',
      allowBodyFocus: true,
    });
    await taskOpener.click();

    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await expect(openFullPage).toBeVisible();
    await expectUiInvariants(page, { step: 'Task detail pane opened from the Tasks list' });
    await openFullPage.click();

    const { heading } = await expectRouteErrorScreen(page, 'Task detail route chunk failure');
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
    await expect(heading).toBeInViewport({ ratio: 1 });

    const main = page.getByRole('main');
    const { scrollHeight, clientHeight } = await main.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
    await expectUiInvariants(page, { step: 'Task route error inside the Tasks layout' });
  }
);

test(
  'BUG-171.4 fills the window when the AppShell chunk fails',
  { tag: ['@BUG-171.4'] },
  async ({ owner, page }) => {
    void owner;
    await page.route(APP_SHELL_CHUNKS, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      if (source.includes('Navigation sidebar')) {
        await route.abort();
      } else {
        await route.fulfill({ response });
      }
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await expectUiInvariants(page, {
      step: 'after setting the AppShell failure viewport',
      allowBodyFocus: true,
    });
    await page.goto('/tasks');
    await expectRouteErrorScreen(page, 'AppShell chunk error');
    await expect(page.getByRole('complementary', { name: 'Navigation sidebar' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toHaveCount(0);
    await expectFullWindowError(page, 1280, 900);
  }
);
