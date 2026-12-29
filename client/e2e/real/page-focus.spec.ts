import { randomUUID } from 'node:crypto';
import { test, expect } from '../support/fixtures';
import type { ElementHandle, Locator, Page, Route } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import {
  expireSession,
  observePrivateContentVisibility,
  signOutThroughUi,
} from '../support/session';
import { taskOpenerName } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';
import { nextEmail } from '../support/users';

const BACK_CASES = [
  { path: '/', nextPath: '/today', label: 'Home', kind: 'home' },
  { path: '/today', nextPath: '/inbox', label: 'Today', kind: 'named' },
  { path: '/inbox', nextPath: '/settings', label: 'Inbox', kind: 'named' },
  { path: '/settings', nextPath: '/today', label: 'Settings', kind: 'named' },
] as const;

const VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 900 },
] as const;

function pageHeading(page: Page, item: (typeof BACK_CASES)[number]) {
  return item.kind === 'home'
    ? page.locator('main h1')
    : page.locator('main').getByRole('heading', { name: item.label, exact: true });
}

function taskTitleReadButton(page: Page, title: string) {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

async function expectTaskRowWithOutlineRoom(row: Locator) {
  await expect
    .poll(
      () =>
        row.evaluate((element) => {
          const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
          if (!pane) return false;
          const rowRect = element.getBoundingClientRect();
          const paneRect = pane.getBoundingClientRect();
          const top = paneRect.top + pane.clientTop;
          const bottom = top + pane.clientHeight;
          return rowRect.top >= top + 4 && rowRect.bottom <= bottom - 4;
        }),
      { message: 'the focused Task row stays inside the list pane with outline room' }
    )
    .toBe(true);
}

async function measureTaskRowScreenTop(row: Locator): Promise<number> {
  return row.evaluate(async (element) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return element.getBoundingClientRect().top;
  });
}

function expectTaskRowScreenTop(actual: number, expected: number, step: string): void {
  expect(
    Math.abs(actual - expected),
    `${step}: Task row stays within 2px on screen`
  ).toBeLessThanOrEqual(2);
}

const TASK_RETURN_VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const;

async function navigateFromShell(page: Page, label: string) {
  const link = page.getByRole('link', { name: label, exact: true }).first();
  if (await link.isVisible().catch(() => false)) {
    await link.click();
  } else {
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: label, exact: true }).click();
  }
}

async function dispatchTabReturnEvent(page: Page, visibilityState: 'hidden' | 'visible') {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: state,
    });
    if (state === 'hidden') {
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      return;
    }
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  }, visibilityState);
}

async function returnFromSecondPage(
  page: Page,
  options: {
    readonly blurActive?: boolean;
    readonly expectedOutcome?: 'exposed' | 'signed-out';
    readonly failCheckThenRetry?: boolean;
    readonly retryTo?: Locator;
    readonly whileHidden?: (page: Page) => Promise<void>;
    readonly whileHeld?: (page: Page) => Promise<void>;
    readonly whileAway?: (secondPage: Page) => Promise<void>;
  } = {}
) {
  const heldCheck = options.failCheckThenRetry
    ? null
    : await holdRequest(page, '**/api/v1/users/me');
  let releaseFailedCheck!: () => void;
  let markFailedCheckStarted!: () => void;
  let failNextCheck = true;
  const failedCheckGate = new Promise<void>((resolve) => {
    releaseFailedCheck = resolve;
  });
  const failedCheckStarted = new Promise<void>((resolve) => {
    markFailedCheckStarted = resolve;
  });
  const failedCheckHandler = async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    if (!failNextCheck) {
      await route.fallback();
      return;
    }
    failNextCheck = false;
    markFailedCheckStarted();
    await failedCheckGate;
    await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
  };
  const finishVisibilityTrace =
    options.expectedOutcome === 'signed-out' || options.failCheckThenRetry
      ? null
      : await observePrivateContentVisibility(page);
  if (options.failCheckThenRetry) {
    await page.route('**/api/v1/users/me', failedCheckHandler);
  }
  const secondPage = await page.context().newPage();
  try {
    await secondPage.goto('about:blank');
    await secondPage.bringToFront();
    // Headless Chromium does not emit tab focus/visibility events for bringToFront.
    await dispatchTabReturnEvent(page, 'hidden');
    await options.whileAway?.(secondPage);
    await page.bringToFront();
    const userResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/users/me' &&
        response.request().method() === 'GET'
    );
    await dispatchTabReturnEvent(page, 'visible');
    if (heldCheck) {
      await heldCheck.seen;
      if (options.expectedOutcome !== 'signed-out') {
        await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
        await expect(page.getByTestId('private-content')).not.toHaveAttribute(
          'aria-hidden',
          'true'
        );
        await options.whileHeld?.(page);
      }
      if (options.blurActive) {
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
      }
      heldCheck.released();
      const status = (await userResponse).status();
      expect(status).toBe(options.expectedOutcome === 'signed-out' ? 401 : 200);
      if (finishVisibilityTrace) {
        expect(await finishVisibilityTrace()).toBe(false);
      }
    } else {
      await failedCheckStarted;
      releaseFailedCheck();
      expect((await userResponse).status()).toBe(503);
      await expect(page.getByTestId('private-content')).toHaveAttribute('inert');
      await options.whileHidden?.(page);
      await expectUiInvariants(page, {
        step: 'while a failed same-owner return check hides the page',
        allowBodyFocus: true,
      });
      const retry = page.getByRole('button', {
        name: 'Retry session verification',
        exact: true,
      });
      await expect(retry).toBeFocused();
      if (!options.retryTo) throw new Error('A failed return check must name its focus target.');
      await page.unroute('**/api/v1/users/me', failedCheckHandler);
      const retriedUserResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/users/me' &&
          response.request().method() === 'GET'
      );
      await pressAndExpectFocus(page, 'Enter', options.retryTo, {
        target: retry,
        step: 'after retrying a failed return check',
      });
      expect((await retriedUserResponse).status()).toBe(200);
    }
  } finally {
    heldCheck?.released();
    releaseFailedCheck();
    await secondPage.close();
  }
  if (options.expectedOutcome === 'signed-out') {
    await expect(page).toHaveURL(/\/login$/);
  } else {
    await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
  }
}

function noteDocument(text = '') {
  return {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph',
        content: text ? [{ type: 'text', text }] : [],
      },
    ],
  };
}

async function waitUntilTransitionedOutOfView(target: ElementHandle<Element>) {
  await expect
    .poll(() => target.evaluate((element) => getComputedStyle(element).visibility))
    .toBe('hidden');
}

async function waitUntilDetached(target: ElementHandle<Element>) {
  await expect
    .poll(() => target.evaluate((element) => element.isConnected).catch(() => false))
    .toBe(false);
}

async function expectFullyVisibleInMain(target: Locator) {
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const main = element.closest('main');
        if (!(main instanceof HTMLElement)) return false;
        const mainRect = main.getBoundingClientRect();
        const targetRect = element.getBoundingClientRect();
        return (
          targetRect.top >= mainRect.top + main.clientTop + 4 &&
          targetRect.bottom <= mainRect.top + main.clientTop + main.clientHeight - 4
        );
      })
    )
    .toBe(true);
}

async function seedNotes(
  api: { createNote(input: { title: string }): Promise<{ id: number; title: string | null }> },
  prefix: string,
  count = 22
) {
  const notes = [];
  for (let index = 0; index < count; index += 1) {
    notes.push(await api.createNote({ title: `${prefix} ${index} ${randomUUID()}` }));
  }
  return notes;
}

async function seedTallCardNotes(
  api: {
    createNote(input: {
      title: string;
      content: unknown;
    }): Promise<{ id: number; title: string | null }>;
  },
  prefix: string,
  count = 12
) {
  const text = Array.from(
    { length: 80 },
    (_, index) => `Long preview line ${index} ${randomUUID()}`
  ).join(' ');
  const notes = [];
  for (let index = 0; index < count; index += 1) {
    notes.push(
      await api.createNote({
        title: `${prefix} ${index} ${randomUUID()}`,
        content: noteDocument(text),
      })
    );
  }
  return notes;
}

async function loadTallCardNotesPage(page: Page, expectedCount: number) {
  await page.goto('/notes');
  const cards = page.getByRole('list', { name: 'Notes cards', exact: true });
  await expect(cards).toBeVisible();
  await expect(cards.locator('[data-note-id]')).toHaveCount(expectedCount);
  await expect
    .poll(() =>
      page
        .locator('main [data-note-id]')
        .first()
        .evaluate((element) => {
          const main = element.closest('main');
          return (
            main instanceof HTMLElement &&
            element.getBoundingClientRect().height > main.clientHeight
          );
        })
    )
    .toBe(true);
}

async function positionTallCardsAndChooseNote(page: Page) {
  const main = page.locator('main');
  const links = page.locator('main [aria-label="Notes cards"] [data-note-id] a[href]');
  await expect(links).toHaveCount(12);
  await links.nth(8).evaluate((element) => {
    const main = element.closest('main');
    const row = element.closest('li');
    if (!(main instanceof HTMLElement) || !row)
      throw new Error('Tall Note card layout is missing.');
    const mainRect = main.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const rowTopInMain = rowRect.top - mainRect.top - main.clientTop + main.scrollTop;
    main.scrollTop = rowTopInMain + 200;
  });
  const actionLink = links.nth(9);
  await actionLink.focus();
  const actionId = await actionLink.evaluate(
    (element) => element.closest<HTMLElement>('[data-note-id]')?.dataset.noteId ?? null
  );
  const fallbackId = await mostVisibleNoteId(page);
  if (!fallbackId || !actionId || fallbackId === actionId) {
    throw new Error('The most visible tall Note must remain after removing a neighbouring Note.');
  }
  expect(await firstFullyVisibleNoteIds(page)).toHaveLength(0);
  const originalScrollTop = await main.evaluate((element) => element.scrollTop);
  return { actionId, fallbackId, originalScrollTop };
}

async function mostVisibleNoteId(page: Page) {
  return page.locator('main [data-note-id] a[href]').evaluateAll((elements) => {
    const main = elements[0]?.closest('main');
    if (!(main instanceof HTMLElement)) return null;
    const mainRect = main.getBoundingClientRect();
    const top = mainRect.top + main.clientTop;
    const bottom = Math.min(top + main.clientHeight, window.innerHeight);
    let bestId: string | null = null;
    let bestOverlap = 0;
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
      const id = element.closest<HTMLElement>('[data-note-id]')?.dataset.noteId;
      if (id && overlap > bestOverlap) {
        bestId = id;
        bestOverlap = overlap;
      }
    }
    return bestId;
  });
}

async function loadNotesListPage(page: Page, minimumNotes = 22) {
  await page.goto('/notes');
  const listButton = page.getByRole('button', { name: 'List', exact: true });
  await listButton.focus();
  await pressAndExpectFocus(page, 'Enter', listButton, { target: listButton });
  await expect(page.getByRole('list', { name: 'Notes list', exact: true })).toBeVisible();
  const loadMore = page.getByRole('button', { name: /^(Load more notes|Loading more…)$/ });
  await expect(loadMore).toBeVisible();
  await loadMore.click();
  await expect
    .poll(() => page.locator('main [data-note-id]').count())
    .toBeGreaterThanOrEqual(minimumNotes);
}

async function firstFullyVisibleNoteIds(page: Page) {
  return page.locator('main [data-note-id] a[href]').evaluateAll((links) => {
    const main = links[0]?.closest('main');
    if (!(main instanceof HTMLElement)) return [];
    const mainRect = main.getBoundingClientRect();
    const top = mainRect.top + main.clientTop + 4;
    const bottom = mainRect.top + main.clientTop + main.clientHeight - 4;
    return links.flatMap((link) => {
      const rect = link.getBoundingClientRect();
      const id = link.closest<HTMLElement>('[data-note-id]')?.dataset.noteId;
      return id && rect.top >= top && rect.bottom <= bottom ? [id] : [];
    });
  });
}

for (const viewport of VIEWPORTS) {
  test(`browser Back focuses Home, Today, Inbox, and Settings headings at ${viewport.width}×${viewport.height}`, async ({
    owner,
    page,
  }) => {
    void owner;
    await page.setViewportSize(viewport);

    for (const item of BACK_CASES) {
      await page.goto(item.path);
      const targetHeading = pageHeading(page, item);
      await expect(targetHeading).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading ${item.label} at ${viewport.width}×${viewport.height}`,
        allowBodyFocus: true,
      });

      const nextLabel = item.nextPath === '/today' ? 'Today' : item.nextPath.slice(1);
      await navigateFromShell(page, nextLabel[0]!.toUpperCase() + nextLabel.slice(1));
      await expect(page).toHaveURL(new RegExp(`${item.nextPath.replace('/', '\\/')}$`));
      await expectUiInvariants(page, {
        step: `after navigating from ${item.label} to ${nextLabel}`,
      });

      // The current route's shared navigation link stays mounted; put focus on body to exercise
      // the history-return handoff when the browser Back action loses its active element.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await expect(page.locator('body')).toBeFocused();
      await page.goBack();
      await expect(page).toHaveURL(
        item.path === '/' ? /\/$/ : new RegExp(`${item.path.replace('/', '\\/')}$`)
      );
      await expect(targetHeading).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back to ${item.label} at ${viewport.width}×${viewport.height}`,
      });
    }
  });
}

test(
  'focuses Login and Register headings, then Home after signing in and registering',
  { tag: ['@BUG-144.18'] },
  async ({ owner, page }) => {
    await page.goto('/');
    const homeHeading = page.locator('main h1');
    await expect(homeHeading).toBeVisible();
    await expectUiInvariants(page, { step: 'initial Home page', allowBodyFocus: true });

    await signOutThroughUi(page);
    const loginHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    await expect(loginHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after signing out to Login' });

    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(owner.email);
    const loginPassword = page.getByRole('textbox', { name: 'Password', exact: true });
    await loginPassword.fill(owner.password);
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: loginPassword,
      step: 'after submitting Login',
    });
    await expectUiInvariants(page, { step: 'after signing in to Home' });

    await signOutThroughUi(page);
    await expect(loginHeading).toBeFocused();
    const createAccountLink = page.getByRole('link', { name: 'Create Account', exact: true });
    await createAccountLink.click();
    const registerHeading = page.getByRole('heading', { name: 'Create your account', exact: true });
    await expect(registerHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after opening Register' });

    const registrationPassword = owner.password;
    await page
      .getByRole('textbox', { name: 'Email Address', exact: true })
      .fill(nextEmail('page-focus-registration'));
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(registrationPassword);
    const confirmPassword = page.getByRole('textbox', { name: 'Confirm Password', exact: true });
    await confirmPassword.fill(registrationPassword);
    await page
      .getByRole('checkbox', { name: /I agree to the Terms of Service and Privacy Policy/ })
      .check();
    await expectUiInvariants(page, { step: 'after agreeing to Register terms' });
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: confirmPassword,
      step: 'after submitting Register',
    });
    await expectUiInvariants(page, { step: 'after registering to Home' });
  }
);

for (const viewport of TASK_RETURN_VIEWPORTS) {
  test(
    `Back to Tasks, browser Back, and Forward keep the Task target at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.16'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: `Task page focus ${viewport.width}` });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = page.getByRole('button', {
        name: `Open ${task.title} ${task.key}`,
        exact: true,
      });
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Task list at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await row.focus();
      await expectUiInvariants(page, {
        step: `after focusing the Task row at ${viewport.width}px`,
      });
      const overlay = viewport.width < 845;
      const panelTarget = overlay ? taskTitleReadButton(page, task.title) : row;
      await pressAndExpectFocus(page, 'Enter', panelTarget, {
        target: row,
        step: `after opening the Task panel at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(panelTarget).toBeFocused();
      await expectUiInvariants(page, {
        step: `after opening the Task panel at ${viewport.width}px`,
      });

      const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
      await openFullPage.focus();
      await expectUiInvariants(page, {
        step: `after focusing Open full page at ${viewport.width}px`,
      });
      const pageTitle = taskTitleReadButton(page, task.title);
      await pressAndExpectFocus(page, 'Enter', pageTitle, {
        target: openFullPage,
        step: `after opening the full Task page at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expectUiInvariants(page, {
        step: `after opening the full Task page at ${viewport.width}px`,
      });

      const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
      await back.focus();
      await expectUiInvariants(page, {
        step: `after focusing Back to Tasks at ${viewport.width}px`,
      });
      await pressAndExpectFocus(page, 'Enter', panelTarget, {
        target: back,
        step: `after Back to Tasks returns to the Task panel at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expectUiInvariants(page, {
        step: `after Back to Tasks returns to the Task panel at ${viewport.width}px`,
      });

      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expect(pageTitle).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Forward to the Task page at ${viewport.width}px`,
      });
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(panelTarget).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back to the Task panel at ${viewport.width}px`,
      });
    }
  );
}

test(
  'BUG-144.16 keeps the Task row focused when browser Back immediately returns from the full page',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Immediate full-page Task return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });

    await expect(row).toBeVisible();
    await row.focus();
    await pressAndExpectFocus(page, 'Enter', row, { target: row });
    await expect(page.getByRole('button', { name: 'Open full page', exact: true })).toBeVisible();

    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const taskPage = document.querySelector('[data-task-back]')?.parentElement;
        if (!taskPage?.querySelector('[data-task-field-read="title"]')) return;
        observer.disconnect();
        document.documentElement.dataset.immediateTaskBackTriggered = 'true';
        window.history.back();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });

    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await openFullPage.focus();
    await pressAndExpectFocus(page, 'Enter', row, {
      target: openFullPage,
      step: 'after the full-page Task title mounts and browser Back immediately returns',
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.immediateTaskBackTriggered === 'true')
      )
      .toBe(true);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    await expect(row).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after browser Back immediately returns from the full-page Task',
    });
  }
);

test(
  'returns to a scrolled Task row without losing the list position',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const tasks = [];
    for (let index = 0; index < 20; index += 1) {
      tasks.push(await api.createTask({ title: `Scrolled page focus ${index}` }));
    }
    const task = tasks[0];
    if (!task) throw new Error('The scroll focus test needs a Task.');

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });
    await expect(row).toBeVisible();
    await listPane.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await row.focus();
    await expectUiInvariants(page, { step: 'after focusing a scrolled Task row' });

    await pressAndExpectFocus(page, 'Enter', row, {
      target: row,
      step: 'after opening a Task from the scrolled list',
    });
    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await expect(openFullPage).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the Task panel in a scrolled list' });
    await expectTaskRowWithOutlineRoom(row);
    const originalScrollTop = await listPane.evaluate((element) => element.scrollTop);
    const originalScreenTop = await measureTaskRowScreenTop(row);
    expect(originalScrollTop).toBeGreaterThan(0);

    await openFullPage.focus();
    const pageTitle = taskTitleReadButton(page, task.title);
    await pressAndExpectFocus(page, 'Enter', pageTitle, {
      target: openFullPage,
      step: 'after opening a scrolled Task as a full page',
    });
    const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
    await back.focus();
    await pressAndExpectFocus(page, 'Enter', row, {
      target: back,
      step: 'after returning to a scrolled Task list',
    });

    await expect(row).toBeFocused();
    expectTaskRowScreenTop(
      await measureTaskRowScreenTop(row),
      originalScreenTop,
      'returning to the bottom Task row'
    );
    await expect
      .poll(() => listPane.evaluate((element) => element.scrollTop))
      .toBe(originalScrollTop);
    await expectTaskRowWithOutlineRoom(row);
    await expectUiInvariants(page, { step: 'after restoring the scrolled Task row' });
  }
);

test(
  'returns to a mid-list Task row at the same screen position with browser Back',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const tasks = [];
    for (let index = 0; index < 20; index += 1) {
      tasks.push(await api.createTask({ title: `Mid-list page focus ${index}` }));
    }
    const task = tasks[10];
    if (!task) throw new Error('The mid-list focus test needs a Task.');

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });
    await expect(row).toBeVisible();
    await listPane.evaluate((paneElement, taskId) => {
      const pane = paneElement as HTMLElement;
      const target = pane.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
      if (!target) throw new Error('The mid-list Task row is missing.');
      const paneTop = pane.getBoundingClientRect().top + pane.clientTop;
      pane.scrollTop += target.getBoundingClientRect().top - paneTop - pane.clientHeight / 2;
    }, task.id);
    await row.focus();
    await expectTaskRowWithOutlineRoom(row);
    await expectUiInvariants(page, { step: 'after focusing a mid-list Task row' });

    await pressAndExpectFocus(page, 'Enter', row, {
      target: row,
      step: 'after opening the mid-list Task panel',
    });
    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await expect(openFullPage).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the mid-list Task panel' });
    await expectTaskRowWithOutlineRoom(row);
    const originalScrollTop = await listPane.evaluate((element) => element.scrollTop);
    const originalScreenTop = await measureTaskRowScreenTop(row);

    await openFullPage.focus();
    await pressAndExpectFocus(page, 'Enter', taskTitleReadButton(page, task.title), {
      target: openFullPage,
      step: 'after opening the mid-list Task as a full page',
    });
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}`));
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expect(row).toBeFocused();
    expectTaskRowScreenTop(
      await measureTaskRowScreenTop(row),
      originalScreenTop,
      'returning to the mid-list Task row with browser Back'
    );
    await expect
      .poll(() => listPane.evaluate((element) => element.scrollTop))
      .toBe(originalScrollTop);
    await expectTaskRowWithOutlineRoom(row);
    await expectUiInvariants(page, { step: 'after browser Back to the mid-list Task panel' });
  }
);

test(
  'does not focus a Task page after a direct deep link',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Direct Task deep link focus' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    await expect(taskTitleReadButton(page, task.title)).toBeVisible();
    await expect(page.locator('body')).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after loading a direct Task deep link',
      allowBodyFocus: true,
    });
  }
);

test('does not focus a Task page after reload', { tag: ['@BUG-144.16'] }, async ({ api, page }) => {
  const task = await api.createTask({ title: 'Reloaded Task focus' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/tasks/${task.id}`);
  await expect(taskTitleReadButton(page, task.title)).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading a Task page before reload',
    allowBodyFocus: true,
  });
  await page.reload();
  await expect(taskTitleReadButton(page, task.title)).toBeVisible();
  await expect(page.locator('body')).toBeFocused();
  await expectUiInvariants(page, {
    step: 'after reloading a direct Task page',
    allowBodyFocus: true,
  });
});

test(
  'returns to All Tasks after archiving a Task that is hidden from the list',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Archived hidden page Task' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const archive = page.getByRole('button', { name: 'Archive task', exact: true });
    const restore = page.getByRole('button', { name: 'Restore task', exact: true });
    await expect(archive).toBeVisible();
    await archive.focus();
    await expectUiInvariants(page, { step: 'after focusing Archive task on the full page' });
    await pressAndExpectFocus(page, 'Enter', restore, {
      target: archive,
      step: 'after archiving the Task from its full page',
    });
    await expectUiInvariants(page, { step: 'after archiving the Task from its full page' });

    const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
    await back.focus();
    await expectUiInvariants(page, { step: 'after focusing Back to Tasks for the archived Task' });
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await pressAndExpectFocus(page, 'Enter', heading, {
      target: back,
      step: 'after returning from an archived full-page Task',
    });
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(heading).toBeFocused();
    await expectUiInvariants(page, { step: 'after returning from an archived full-page Task' });
  }
);

test(
  'deleting a Task from its full page returns focus to All Tasks',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Deleted full-page Task focus' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const deleteTask = page.getByRole('button', { name: 'Move to Trash', exact: true });
    await expect(deleteTask).toBeVisible();
    await deleteTask.focus();
    await expectUiInvariants(page, { step: 'after focusing Move to Trash on the Task page' });
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: deleteTask,
        step: 'after opening the Task trash confirmation',
      }
    );
    const confirm = page.getByRole('alertdialog').getByRole('button', {
      name: 'Move to Trash',
      exact: true,
    });
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await confirm.focus();
    await expectUiInvariants(page, { step: 'after focusing the Task trash confirmation' });
    await pressAndExpectFocus(page, 'Enter', heading, {
      target: confirm,
      step: 'after deleting the full-page Task',
    });
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(heading).toBeFocused();
    await expectUiInvariants(page, { step: 'after deleting the full-page Task' });
  }
);

test(
  'BUG-144.16 leaves focus on body for a deleted Task deep link and reload',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Unavailable Task direct page focus' });
    await api.deleteTask(task.id);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${task.id}`);

    await expect(page.getByText('This task is unavailable.', { exact: true })).toBeVisible();
    await expect(page.locator('body')).toBeFocused();

    await page.reload();
    await expect(page.getByText('This task is unavailable.', { exact: true })).toBeVisible();
    await expect(page.locator('body')).toBeFocused();
  }
);

test(
  'BUG-144.21 keeps body focus and the Task list position after a held checklist save',
  { tag: ['@BUG-144.21'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: `Held checklist focus ${randomUUID()}` });
    for (let index = 0; index < 30; index += 1) {
      await api.createTask({ title: `Checklist focus list row ${index} ${randomUUID()}` });
    }
    let releaseWrite!: () => void;
    let signalWriteHeld!: () => void;
    let finishWriteHandler!: () => void;
    let writeHandlerStarted = false;
    const writeHandlerFinished = new Promise<void>((resolve) => {
      finishWriteHandler = resolve;
    });
    const releaseGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const writeHeld = new Promise<void>((resolve) => {
      signalWriteHeld = resolve;
    });
    const checklistUrl = `**/api/v1/tasks/${task.id}/checklist-items`;
    const holdChecklistWrite = async (route: Route) => {
      if (route.request().method() !== 'POST') return route.continue();
      writeHandlerStarted = true;
      signalWriteHeld();
      try {
        await releaseGate;
        await route.continue();
      } finally {
        finishWriteHandler();
      }
    };
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route(checklistUrl, holdChecklistWrite);
    await page.goto(`/tasks?task=${task.id}`);
    const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
    const panelTaskKey = page.getByTestId('task-detail-pane').getByText(task.key, { exact: true });
    const taskRow = page.locator(`[data-task-row="${task.id}"]`);
    const listPane = page.getByTestId('task-list-pane');
    await expect(addItem).toBeVisible();
    await listPane.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(listPane).toHaveJSProperty('scrollTop', 0);

    try {
      await addItem.fill('Held item');
      await pressAndExpectFocus(page, 'Enter', addItem, {
        target: addItem,
        step: 'while the checklist write is held',
      });
      await writeHeld;
      await panelTaskKey.click();
      await expect(page.locator('body')).toBeFocused();
      await expect(listPane).toHaveJSProperty('scrollTop', 0);
      await expect
        .poll(() =>
          taskRow.evaluate((row) => {
            const pane = row.closest<HTMLElement>('[data-testid="task-list-pane"]');
            if (!pane) return false;
            const paneTop = pane.getBoundingClientRect().top + pane.clientTop;
            const paneBottom = paneTop + pane.clientHeight;
            const rowRect = row.getBoundingClientRect();
            return rowRect.bottom <= paneTop || rowRect.top >= paneBottom;
          })
        )
        .toBe(true);

      releaseWrite();
      await expect(page.getByText('Held item', { exact: true })).toBeVisible();
      await expect(page.locator('body')).toBeFocused();
      await expect(listPane).toHaveJSProperty('scrollTop', 0);
    } finally {
      releaseWrite();
      if (writeHandlerStarted) await writeHandlerFinished;
      await page.unroute(checklistUrl, holdChecklistWrite);
    }
  }
);

test(
  'BUG-144.21 focuses the Task title after Retry succeeds with its row visible',
  { tag: ['@BUG-144.21'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: `Retry title focus ${randomUUID()}` });
    let failDetail = true;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route(`**/api/v1/tasks/${task.id}`, async (route) => {
      if (route.request().method() === 'GET' && failDetail) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Task details unavailable' }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`/tasks?task=${task.id}`);
    const row = page.getByRole('button', { name: taskOpenerName(task) });
    await expect(row).toBeVisible();
    const retry = page.getByRole('button', { name: 'Retry task details', exact: true });
    await expect(retry).toBeVisible();
    await retry.focus();
    const title = taskTitleReadButton(page, task.title);
    failDetail = false;
    await pressAndExpectFocus(page, 'Enter', title, {
      target: retry,
      step: 'after a successful Task detail Retry with its row visible',
    });
    await expect(title).toBeVisible();
    await expect(row).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after a successful Task detail Retry with its row visible',
    });
  }
);

test(
  'BUG-144.65 keeps the focused Task row exposed and focused during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task row' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', { name: taskOpenerName(task) });
    await expect(row).toBeVisible();
    await row.focus();
    await expectUiInvariants(page, { step: 'before returning focus to a Task row' });

    await returnFromSecondPage(page);

    await expect(row).toBeFocused();
    await expectUiInvariants(page, { step: 'after the successful Task row return check' });
  }
);

for (const viewport of [
  { width: 390, height: 800 },
  { width: 768, height: 844 },
  { width: 800, height: 844 },
  { width: 1280, height: 900 },
  { width: 1280, height: 360 },
]) {
  test(
    `BUG-144.65 keeps Task typing usable through a held return check at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.65'] },
    async ({ owner, page }) => {
      void owner;
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const openCreate = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
      const title = page.getByRole('textbox', { name: 'Title', exact: true });
      await openCreate.focus();
      await pressAndExpectFocus(page, 'Enter', title, {
        target: openCreate,
        step: `opening Task creation at ${viewport.width}x${viewport.height}`,
      });
      await title.fill('Before ');
      await title.evaluate((element: HTMLInputElement) =>
        element.setSelectionRange(element.value.length, element.value.length)
      );

      await returnFromSecondPage(page, {
        whileHeld: async () => {
          await expect(title).toBeFocused();
          await page.keyboard.type('during return');
          await expect(title).toHaveValue('Before during return');
          await expectUiInvariants(page, {
            step: `typing in Task creation during the held return at ${viewport.width}x${viewport.height}`,
          });
        },
      });

      await expect(title).toBeFocused();
      await expect(title).toHaveValue('Before during return');
      await expectUiInvariants(page, {
        step: `after Task typing continued at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 768, height: 844 },
  { width: 800, height: 844 },
  { width: 1280, height: 900 },
  { width: 1280, height: 360 },
]) {
  test(
    `BUG-144.65 keeps Task details, Notes and the Note editor usable at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.65'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: 'Quiet return Task detail' });
      const note = await api.createNote({ title: 'Quiet return Note', content: noteDocument() });
      await page.setViewportSize(viewport);

      await page.goto(`/tasks/${task.id}`);
      const titleRead = taskTitleReadButton(page, task.title);
      const title = page.getByRole('textbox', { name: 'Title', exact: true });
      await titleRead.focus();
      await pressAndExpectFocus(page, 'Enter', title, {
        target: titleRead,
        step: `opening Task title at ${viewport.width}x${viewport.height}`,
      });
      await title.fill('Before ');
      await title.evaluate((element: HTMLTextAreaElement) =>
        element.setSelectionRange(element.value.length, element.value.length)
      );
      await returnFromSecondPage(page, {
        whileHeld: async () => {
          await expect(title).toBeFocused();
          expect(
            await title.evaluate((element: HTMLTextAreaElement) => [
              element.selectionStart,
              element.selectionEnd,
            ])
          ).toEqual([7, 7]);
          await page.keyboard.type('during return');
          await expect(title).toHaveValue('Before during return');
        },
      });
      await expect(title).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', titleRead, {
        target: page.getByRole('button', { name: 'Cancel', exact: true }),
        step: `canceling Task title edit at ${viewport.width}x${viewport.height}`,
      });

      await page.goto('/notes');
      const noteLink = page.getByRole('link', { name: note.title! });
      await expect(noteLink).toBeVisible();
      await noteLink.focus();
      await returnFromSecondPage(page, {
        whileHeld: async () => expect(noteLink).toBeFocused(),
      });
      await expect(noteLink).toBeFocused();

      await page.goto(`/notes/${note.id}`);
      const editor = page.getByLabel('Note content editor', { exact: true });
      await editor.focus();
      await returnFromSecondPage(page, {
        whileHeld: async () => expect(editor).toBeFocused(),
      });
      await expect(editor).toBeFocused();
    }
  );
}

test(
  'BUG-144.65 keeps an open Task dialog and its exact focus target during a held return check',
  { tag: ['@BUG-144.65'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Quiet return open Task dialog' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const moveToTrash = page.getByRole('button', { name: 'Move to Trash', exact: true });
    await moveToTrash.focus();
    const cancel = page.getByRole('alertdialog').getByRole('button', {
      name: 'Cancel',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', cancel, {
      target: moveToTrash,
      step: 'opening the Task dialog before the quiet return',
    });

    await returnFromSecondPage(page, {
      whileHeld: async () => {
        await expect(page.getByRole('alertdialog')).toBeVisible();
        await expect(cancel).toBeFocused();
      },
    });

    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(cancel).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after the successful return with the Task dialog open',
    });
  }
);

test(
  'BUG-144.65 keeps long Task and Note lists at their scroll positions during a held return check',
  { tag: ['@BUG-144.65'] },
  async ({ api, page }) => {
    const tasks = [];
    for (let index = 0; index < 40; index += 1) {
      tasks.push(await api.createTask({ title: `Long return Task ${index} ${randomUUID()}` }));
    }
    const notes = await seedNotes(api, 'Long return Note', 40);
    await page.setViewportSize({ width: 1280, height: 360 });
    await page.goto('/tasks');
    const taskPane = page.getByTestId('task-list-pane');
    await expect(
      taskPane.getByRole('button', { name: taskOpenerName(tasks[35]!), exact: true })
    ).toBeVisible();
    await taskPane.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const taskRow = taskPane.getByRole('button', {
      name: taskOpenerName(tasks[35]!),
      exact: true,
    });
    await taskRow.focus();
    const taskScrollTop = await taskPane.evaluate((element) => element.scrollTop);
    await returnFromSecondPage(page);
    await expect(taskRow).toBeFocused();
    expect(await taskPane.evaluate((element) => element.scrollTop)).toBe(taskScrollTop);

    await loadNotesListPage(page, 40);
    const main = page.locator('main');
    await main.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const noteLink = main.getByRole('link', { name: notes[35]!.title! });
    await noteLink.focus();
    const noteScrollTop = await main.evaluate((element) => element.scrollTop);
    await returnFromSecondPage(page);
    await expect(noteLink).toBeFocused();
    expect(await main.evaluate((element) => element.scrollTop)).toBe(noteScrollTop);
  }
);

test(
  'BUG-144.69 keeps a Task title draft when stale data refreshes while typing',
  { tag: ['@BUG-144.69'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Task stale return base' });
    await page.goto(`/tasks/${task.id}`);
    const titleRead = taskTitleReadButton(page, task.title);
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await titleRead.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: titleRead,
      step: 'opening the Task title before aging its cached detail',
    });

    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 300_001));
    await api.updateTask(task.id, { title: 'Remote Task title after stale time' });
    await titleInput.fill('Local Task title');

    const heldCheck = await holdRequest(page, '**/api/v1/users/me');
    const heldRefresh = await holdRequest(page, `**/api/v1/tasks/${task.id}`, 0, 'GET');
    const finishVisibilityTrace = await observePrivateContentVisibility(page);
    const userResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/users/me'
    );
    const taskRefreshResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/tasks/${task.id}` &&
        response.request().method() === 'GET'
    );
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await heldCheck.seen;
      heldCheck.released();
      expect((await userResponse).status()).toBe(200);
      await heldRefresh.seen;
      await page.keyboard.type(' while the refresh is held');
      await expect(titleInput).toHaveValue('Local Task title while the refresh is held');
      heldRefresh.released();
      expect((await taskRefreshResponse).status()).toBe(200);
      await (await taskRefreshResponse).finished();
      await page.clock.runFor(100);
      await expect(titleInput).toHaveValue('Local Task title while the refresh is held');
      await expect(titleInput).toBeFocused();
      expect(await finishVisibilityTrace()).toBe(false);
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      const refreshedTitle = page.locator('[data-task-field-read="title"]');
      await expect(refreshedTitle).toHaveText('Remote Task title after stale time');
      await expect(refreshedTitle).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after the stale Task detail refresh landed during title typing',
        clockControlled: true,
      });
    } finally {
      heldCheck.released();
      heldRefresh.released();
    }
  }
);

test(
  'BUG-144.69 applies a stale Task refresh while the Task description is being typed',
  { tag: ['@BUG-144.69'] },
  async ({ api, page }) => {
    const task = await api.createTask({
      title: 'Task description stale base',
      description: noteDocument('Original Task description'),
    });
    await page.goto(`/tasks/${task.id}`);
    const editDescription = page.getByRole('button', {
      name: 'Edit task description',
      exact: true,
    });
    const editor = page.getByLabel('Task description editor', { exact: true });
    await pressAndExpectFocus(page, 'Enter', editor, {
      target: editDescription,
      step: 'opening the Task description before aging its cached detail',
    });

    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 300_001));
    await api.updateTask(task.id, { title: 'Remote title after the Task detail went stale' });
    await editor.fill('Local description');

    const heldCheck = await holdRequest(page, '**/api/v1/users/me');
    const heldRefresh = await holdRequest(page, `**/api/v1/tasks/${task.id}`, 0, 'GET');
    const finishVisibilityTrace = await observePrivateContentVisibility(page);
    const userResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/users/me'
    );
    const taskRefreshResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/tasks/${task.id}` &&
        response.request().method() === 'GET'
    );
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await heldCheck.seen;
      heldCheck.released();
      expect((await userResponse).status()).toBe(200);
      await heldRefresh.seen;
      await page.keyboard.type(' while the refresh is held');
      await expect(editor).toContainText('Local description while the refresh is held');
      heldRefresh.released();
      expect((await taskRefreshResponse).status()).toBe(200);
      await (await taskRefreshResponse).finished();
      await page.clock.runFor(100);
      await expect(editor).toContainText('Local description while the refresh is held');
      await expect(editor).toBeFocused();
      await expect(
        page.getByRole('button', {
          name: 'Task title: Remote title after the Task detail went stale',
          exact: true,
        })
      ).toBeVisible();
      expect(await finishVisibilityTrace()).toBe(false);
      await expectUiInvariants(page, {
        step: 'after the stale Task refresh landed during description typing',
        clockControlled: true,
      });
    } finally {
      heldCheck.released();
      heldRefresh.released();
    }
  }
);

test(
  'BUG-144.69 keeps the Task title, caret and focus after one stale detail GET fails',
  { tag: ['@BUG-144.69'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Task failed stale refresh base' });
    await page.goto(`/tasks/${task.id}`);
    const titleRead = taskTitleReadButton(page, task.title);
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(titleRead).toBeVisible();
    await titleRead.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: titleRead,
      step: 'opening the Task title before its stale GET fails',
    });

    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 300_001));
    await titleInput.fill('Local title before failed refresh');
    await titleInput.evaluate((element: HTMLInputElement) => element.setSelectionRange(8, 8));

    let releaseFailedRefresh!: () => void;
    let markFailedRefreshStarted!: () => void;
    const failedRefreshGate = new Promise<void>((resolve) => {
      releaseFailedRefresh = resolve;
    });
    const failedRefreshStarted = new Promise<void>((resolve) => {
      markFailedRefreshStarted = resolve;
    });
    let failedRefreshCount = 0;
    await page.route(`**/api/v1/tasks/${task.id}`, async (route) => {
      if (route.request().method() !== 'GET' || failedRefreshCount > 0) {
        await route.fallback();
        return;
      }
      failedRefreshCount += 1;
      markFailedRefreshStarted();
      await failedRefreshGate;
      await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
    });
    const finishVisibilityTrace = await observePrivateContentVisibility(page);
    const userResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/users/me' &&
        response.request().method() === 'GET'
    );
    const taskRefreshResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/tasks/${task.id}` &&
        response.request().method() === 'GET'
    );
    try {
      await dispatchTabReturnEvent(page, 'hidden');
      await dispatchTabReturnEvent(page, 'visible');
      expect((await userResponse).status()).toBe(200);
      await failedRefreshStarted;
      await expect(titleInput).toHaveValue('Local title before failed refresh');
      await expect(titleInput).toBeFocused();
      releaseFailedRefresh();

      expect((await taskRefreshResponse).status()).toBe(503);
      await (await taskRefreshResponse).finished();
      await page.clock.runFor(100);
      await expect(titleInput).toBeVisible();
      await expect(titleInput).toHaveValue('Local title before failed refresh');
      await expect(titleInput).toBeFocused();
      expect(
        await titleInput.evaluate((element: HTMLInputElement) => [
          element.selectionStart,
          element.selectionEnd,
        ])
      ).toEqual([8, 8]);
      expect(failedRefreshCount).toBe(1);
      expect(await finishVisibilityTrace()).toBe(false);
      await expect(page.getByRole('button', { name: 'Retry task details' })).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after the stale Task detail GET failed once',
        clockControlled: true,
      });
    } finally {
      releaseFailedRefresh();
      await page.unroute(`**/api/v1/tasks/${task.id}`);
    }
  }
);

test(
  'BUG-144.65 keeps the Task title editor and caret during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task title' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const titleRead = taskTitleReadButton(page, task.title);
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(titleRead).toBeVisible();
    await titleRead.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: titleRead,
      step: 'after opening the Task title editor before tab return',
    });
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the Task title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Task title tab return' });
  }
);

test(
  'BUG-144.65 keeps the Task create Title field and draft during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const openCreate = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(openCreate).toBeVisible();
    await openCreate.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: openCreate,
      step: 'after opening Task creation before tab return',
    });
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the create Title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the create Title tab return' });
  }
);

test(
  'BUG-144.65 keeps Add checklist item and its draft during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return checklist item' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${task.id}`);
    const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
    await expect(addItem).toBeVisible();
    await addItem.focus();
    await page.keyboard.type('Before ');
    await expectUiInvariants(page, { step: 'after typing before the checklist tab return' });

    await returnFromSecondPage(page);

    await expect(addItem).toBeFocused();
    await expect(addItem).toHaveValue('Before ');
    expect(await addItem.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(7);
    await page.keyboard.type('After');
    await expect(addItem).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the checklist tab return' });
  }
);

test(
  'BUG-144.65 keeps the Note title and draft during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note title',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/notes/${note.id}`);
    const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(titleInput).toHaveValue('Tab return Note title');
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the Note title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Note title tab return' });
  }
);

test(
  'BUG-144.65 keeps the Note body caret and draft during a successful return check',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note body',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/notes/${note.id}`);
    const editor = page.getByLabel('Note content editor', { exact: true });
    await expect(editor).toBeVisible();
    await editor.focus();
    await page.keyboard.type('Before ');
    await expectUiInvariants(page, { step: 'after typing before the Note body tab return' });

    await returnFromSecondPage(page);

    await expect(editor).toBeFocused();
    await expect(editor).toContainText('Before ');
    await page.keyboard.type('After');
    await expect(editor).toContainText('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Note body tab return' });
  }
);

test(
  'BUG-144.65 keeps the Note card and sidebar link focused during successful return checks',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note card',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/notes');
    const card = page.locator(`[data-note-id="${note.id}"] a[href]`);
    await expect(card).toBeVisible();
    await card.focus();
    await returnFromSecondPage(page);
    await expect(card).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring a Note card after tab return' });

    const sidebarLink = page.getByRole('link', { name: 'Notes', exact: true }).first();
    await sidebarLink.focus();
    await returnFromSecondPage(page);
    await expect(sidebarLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after restoring the Notes sidebar link after tab return',
    });
  }
);

for (const restoreCase of [
  'Task row',
  'Task title caret',
  'Task create draft',
  'checklist item',
  'Note title',
  'Note body caret',
  'Note card',
  'drawer trigger',
] as const) {
  test(
    `BUG-144.19 restores the ${restoreCase} after a failed return check and Retry`,
    { tag: ['@BUG-144.19', '@BUG-144.66'] },
    async ({ api, page }) => {
      let retryTo: Locator;
      let afterRetry = async () => {};

      if (restoreCase === 'Task row') {
        const task = await api.createTask({ title: 'Failed return Task row' });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/tasks');
        retryTo = page.getByRole('button', { name: taskOpenerName(task) });
        await expect(retryTo).toBeVisible();
        await retryTo.focus();
      } else if (restoreCase === 'Task title caret') {
        const task = await api.createTask({ title: 'Failed return Task title' });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/tasks/${task.id}`);
        const titleRead = taskTitleReadButton(page, task.title);
        const title = page.getByRole('textbox', { name: 'Title', exact: true });
        await titleRead.focus();
        await pressAndExpectFocus(page, 'Enter', title, { target: titleRead });
        await title.fill('Before ');
        await title.evaluate((element: HTMLTextAreaElement) =>
          element.setSelectionRange(element.value.length, element.value.length)
        );
        retryTo = title;
        afterRetry = async () => {
          await expect(title).toHaveValue('Before ');
          expect(
            await title.evaluate((element: HTMLTextAreaElement) => element.selectionStart)
          ).toBe(7);
          await page.keyboard.type('After');
          await expect(title).toHaveValue('Before After');
        };
      } else if (restoreCase === 'Task create draft') {
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/tasks');
        const opener = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
        const title = page.getByRole('textbox', { name: 'Title', exact: true });
        await opener.focus();
        await pressAndExpectFocus(page, 'Enter', title, { target: opener });
        await title.fill('Before ');
        await title.evaluate((element: HTMLTextAreaElement) =>
          element.setSelectionRange(element.value.length, element.value.length)
        );
        retryTo = title;
        afterRetry = async () => {
          await expect(title).toHaveValue('Before ');
          expect(
            await title.evaluate((element: HTMLTextAreaElement) => element.selectionStart)
          ).toBe(7);
          await page.keyboard.type('After');
          await expect(title).toHaveValue('Before After');
        };
      } else if (restoreCase === 'checklist item') {
        const task = await api.createTask({ title: 'Failed return checklist item' });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/tasks?task=${task.id}`);
        const item = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
        await expect(item).toBeVisible();
        await item.focus();
        await page.keyboard.type('Before ');
        retryTo = item;
        afterRetry = async () => {
          await expect(item).toHaveValue('Before ');
          expect(await item.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
            7
          );
          await page.keyboard.type('After');
          await expect(item).toHaveValue('Before After');
        };
      } else if (restoreCase === 'Note title') {
        const note = await api.createNote({
          title: 'Failed return Note title',
          content: noteDocument(),
        });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/notes/${note.id}`);
        const title = page.getByRole('textbox', { name: 'Note title', exact: true });
        await title.fill('Before ');
        await title.evaluate((element: HTMLInputElement) =>
          element.setSelectionRange(element.value.length, element.value.length)
        );
        retryTo = title;
        afterRetry = async () => {
          await expect(title).toHaveValue('Before ');
          expect(await title.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
            7
          );
          await page.keyboard.type('After');
          await expect(title).toHaveValue('Before After');
        };
      } else if (restoreCase === 'Note body caret') {
        const note = await api.createNote({
          title: 'Failed return Note body',
          content: noteDocument(),
        });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/notes/${note.id}`);
        const editor = page.getByLabel('Note content editor', { exact: true });
        await editor.focus();
        await page.keyboard.type('Before ');
        retryTo = editor;
        afterRetry = async () => {
          await expect(editor).toContainText('Before ');
          await page.keyboard.type('After');
          await expect(editor).toContainText('Before After');
        };
      } else if (restoreCase === 'Note card') {
        const note = await api.createNote({
          title: 'Failed return Note card',
          content: noteDocument(),
        });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto('/notes');
        retryTo = page.locator(`[data-note-id="${note.id}"] a[href]`);
        await expect(retryTo).toBeVisible();
        await retryTo.focus();
      } else {
        await page.setViewportSize({ width: 390, height: 800 });
        await page.goto('/tasks');
        const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
        const close = page
          .getByRole('dialog', { name: 'Navigation', exact: true })
          .getByRole('button', { name: 'Close navigation', exact: true });
        await trigger.focus();
        await pressAndExpectFocus(page, 'Enter', close, { target: trigger });
        retryTo = trigger;
        afterRetry = async () => {
          await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toHaveCount(
            0
          );
        };
      }

      await expectUiInvariants(page, {
        step: `before failed return focus restore: ${restoreCase}`,
      });
      await returnFromSecondPage(page, { failCheckThenRetry: true, retryTo });
      await expect(retryTo).toBeFocused();
      await afterRetry();
      await expectUiInvariants(page, { step: `after failed return focus restore: ${restoreCase}` });
    }
  );
}

test(
  'BUG-144.19 restores a Task dialog target after a failed return check',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task dialog' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const trash = page.getByRole('button', { name: 'Move to Trash', exact: true });
    const cancel = page.getByRole('alertdialog').getByRole('button', {
      name: 'Cancel',
      exact: true,
    });
    await expect(trash).toBeVisible();
    await trash.focus();
    await pressAndExpectFocus(page, 'Enter', cancel, {
      target: trash,
      step: 'after opening the Task trash dialog before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the Task trash dialog' });

    await returnFromSecondPage(page, {
      failCheckThenRetry: true,
      retryTo: cancel,
      whileHidden: async () => expect(page.locator('[role="alertdialog"]')).toHaveCount(1),
    });

    await expect(cancel).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring focus inside the Task trash dialog' });
  }
);

test(
  'BUG-144.65 keeps the open navigation drawer and its focused Close control during return',
  { tag: ['@BUG-144.19', '@BUG-144.65'] },
  async ({ api, page }) => {
    await api.createTask({ title: 'Tab return navigation drawer' });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/tasks');
    const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    const close = drawer.getByRole('button', { name: 'Close navigation', exact: true });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await pressAndExpectFocus(page, 'Enter', close, {
      target: trigger,
      step: 'after opening the navigation drawer before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the navigation drawer' });

    await returnFromSecondPage(page);

    await expect(drawer).toBeVisible();
    await expect(close).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after keeping the drawer open on a successful return',
    });
  }
);

test(
  'BUG-144.19 hides the native Note leave guard during tab return and restores Stay',
  { tag: ['@BUG-144.19', '@BUG-144.66'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/notes/new');
    await page.getByRole('textbox', { name: 'Note title', exact: true }).fill('Unsaved note draft');
    const home = page.getByRole('link', { name: 'Home', exact: true }).first();
    const stay = page
      .getByRole('dialog', { name: 'Your note has unsaved changes' })
      .getByRole('button', {
        name: 'Stay',
        exact: true,
      });
    await home.focus();
    await pressAndExpectFocus(page, 'Enter', stay, {
      target: home,
      step: 'after opening the native Note leave guard before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the native Note leave guard' });

    await returnFromSecondPage(page, {
      failCheckThenRetry: true,
      retryTo: stay,
      whileHidden: async (currentPage) => {
        await expect(currentPage.locator('dialog[open]')).toHaveCount(0);
      },
    });

    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after restoring focus inside the native Note leave guard',
    });
  }
);

test(
  'BUG-144.19 returns an expired session to the Login heading after a real second page return',
  { tag: ['@BUG-144.19'] },
  async ({ api, owner, page, baseURL }) => {
    void owner;
    await api.createTask({ title: 'Task before expired tab return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', { name: /Open .+ TASK-\d+$/ }).first();
    await expect(row).toBeVisible();
    await row.focus();
    await expectUiInvariants(page, { step: 'before expiring the session in another page' });

    await returnFromSecondPage(page, {
      expectedOutcome: 'signed-out',
      whileAway: async () => expireSession(page.context(), baseURL!),
    });

    await expect(page).toHaveURL(/\/login$/);
    const loginHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    await expect(loginHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after the expired session returns to Login' });
  }
);

test(
  'BUG-144.19 restores a Task page button after the visibility transition settles',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Delayed Task button tab return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
    await expect(back).toBeVisible();
    await back.focus();
    const backHandle = await back.elementHandle();
    if (!backHandle) throw new Error('Back to Tasks must remain mounted during tab return.');

    await returnFromSecondPage(page, {
      failCheckThenRetry: true,
      retryTo: back,
      whileHidden: () => waitUntilTransitionedOutOfView(backHandle),
    });

    await expect(back).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring a Task page button after tab return' });
  }
);

test(
  'BUG-144.19 restores Create, Cancel, Bold, and Close after the transition settles',
  { tag: ['@BUG-144.19'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const opener = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    await opener.focus();
    const openerHandle = await opener.elementHandle();
    if (!openerHandle) throw new Error('The create opener must remain mounted during tab return.');
    await returnFromSecondPage(page, {
      failCheckThenRetry: true,
      retryTo: opener,
      whileHidden: () => waitUntilTransitionedOutOfView(openerHandle),
    });
    await expect(opener).toBeFocused();

    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await pressAndExpectFocus(page, 'Enter', title, {
      target: opener,
      step: 'after opening Task creation before the delayed tab-return checks',
    });

    const create = page.getByRole('button', { name: 'Create', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    const bold = page.getByRole('button', { name: 'Bold', exact: true });
    const close = page.getByRole('button', { name: 'Close create task', exact: true });
    for (const target of [create, cancel, bold, close]) {
      await target.focus();
      const targetHandle = await target.elementHandle();
      if (!targetHandle) throw new Error('A create control must remain mounted during tab return.');
      await returnFromSecondPage(page, {
        failCheckThenRetry: true,
        retryTo: target,
        whileHidden: () => waitUntilTransitionedOutOfView(targetHandle),
      });
      await expect(target).toBeFocused();
      await expectUiInvariants(page, {
        step: `after restoring ${(await target.getAttribute('aria-label')) ?? (await target.innerText())} in Task creation`,
      });
    }
  }
);

test(
  'BUG-144.19 restores both opacity-zero Task switches after the visibility transition settles',
  { tag: ['@BUG-144.19'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');

    for (const label of ['Completed history', 'Archived tasks']) {
      const target = page.getByRole('switch', { name: label, exact: true });
      await expect(target).toBeVisible();
      await target.focus();
      const targetHandle = await target.elementHandle();
      if (!targetHandle) throw new Error(`${label} must remain mounted during tab return.`);
      await returnFromSecondPage(page, {
        failCheckThenRetry: true,
        retryTo: target,
        whileHidden: () => waitUntilTransitionedOutOfView(targetHandle),
      });
      await expect(target).toBeFocused();
      await expectUiInvariants(page, { step: `after restoring the ${label} switch` });
    }
  }
);

test(
  'BUG-144.19 keeps the Tasks page resolver after opening and closing a side panel',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Task page resolver ownership' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', { name: taskOpenerName(task) });
    await expect(row).toBeVisible();
    await row.focus();
    await pressAndExpectFocus(page, 'Enter', row, { target: row });
    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await close.focus();
    await pressAndExpectFocus(page, 'Enter', row, { target: close });

    const target = page.getByRole('switch', { name: 'Completed history', exact: true });
    await target.focus();
    const targetHandle = await target.elementHandle();
    if (!targetHandle) throw new Error('The switch must remain mounted during tab return.');
    await returnFromSecondPage(page, {
      failCheckThenRetry: true,
      retryTo: target,
      whileHidden: () => waitUntilTransitionedOutOfView(targetHandle),
    });

    await expect(target).toBeFocused();
    await expectUiInvariants(page, { step: 'after tab return following a closed Task side panel' });
  }
);

for (const width of [390, 1280]) {
  test(
    `BUG-144.16 focuses Close task details for a deleted Task at ${width}px`,
    { tag: ['@BUG-144.16'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: `Unavailable Task page focus ${width}` });
      await api.deleteTask(task.id);
      await page.setViewportSize({ width, height: width === 390 ? 800 : 900 });
      await page.goto('/today');
      await expect(
        page.locator('main').getByRole('heading', { name: 'Today', exact: true })
      ).toBeVisible();
      await page.evaluate((path) => {
        const state = window.history.state;
        window.history.pushState(state, '', path);
        window.dispatchEvent(new PopStateEvent('popstate', { state }));
      }, `/tasks?task=${task.id}`);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));

      await expect(page.getByText('This task is unavailable.', { exact: true })).toBeVisible();
      await expect(page.locator(`[data-task-row="${task.id}"]`)).toHaveCount(0);
      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await expect(close).toBeFocused();
      await expectUiInvariants(page, {
        step: `after loading an unavailable selected Task at ${width}px`,
      });
    }
  );
}

async function expectStableNotesControlAfterTabReturn(page: Page, selector: string) {
  const target = page.locator(selector).first();
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const main = page.locator('main');
  const scrollTop = await main.evaluate((element) => element.scrollTop);
  const original = await target.elementHandle();
  if (!original) throw new Error(`Could not hold the original Notes control: ${selector}`);
  await target.focus();
  await returnFromSecondPage(page, {
    failCheckThenRetry: true,
    retryTo: page.locator(selector).first(),
    whileHidden: () => waitUntilDetached(original),
  });

  const restored = page.locator(selector).first();
  await expect(restored).toBeFocused();
  await expectFullyVisibleInMain(restored);
  await expect.poll(() => original.evaluate((element) => element.isConnected)).toBe(false);
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  await expectUiInvariants(page, { step: `after restoring Notes control ${selector}` });
}

test(
  'BUG-144.19 restores every rebuilt Notes control by stable key and preserves its visible position',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const notes = await seedNotes(api, 'Stable Notes action', 41);
    const note = notes.at(-1);
    if (!note) throw new Error('A Note is required for the stable More actions target.');
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadNotesListPage(page, 40);
    await expect(page.locator(`[data-note-id="${note.id}"]`)).toHaveCount(1);

    const selectors = [
      '[data-session-focus-key="notes-new"]',
      '[data-session-focus-key="notes-collection-active"]',
      '[data-session-focus-key="notes-collection-archived"]',
      '[data-session-focus-key="notes-sort"]',
      '[data-session-focus-key="notes-view-cards"]',
      '[data-session-focus-key="notes-view-list"]',
      '[data-session-focus-key="notes-load-more"]',
      `[data-note-id="${note.id}"] [data-session-focus-key="notes-more-actions"]`,
    ];
    for (const selector of selectors) {
      await expectStableNotesControlAfterTabReturn(page, selector);
    }
  }
);

test(
  'BUG-144.17 keeps the visible Note focused after archive and New note Back from a scrolled list',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    await seedNotes(api, 'Visible fallback after archive');
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadNotesListPage(page);
    const main = page.locator('main');
    await main.evaluate((element) => {
      element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
    });
    const visibleIds = await firstFullyVisibleNoteIds(page);
    const archivedId = visibleIds[0];
    const fallbackId = visibleIds[1];
    if (!archivedId || !fallbackId) {
      throw new Error('The scrolled Notes list needs two fully visible Note links.');
    }
    const originalScrollTop = await main.evaluate((element) => element.scrollTop);
    const archivedLink = page.locator(`[data-note-id="${archivedId}"] a[href]`);
    const fallbackLink = page.locator(`[data-note-id="${fallbackId}"] a[href]`);
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await archivedLink.focus();
    await pressAndExpectFocus(page, 'Enter', back, {
      target: archivedLink,
      step: 'after opening the first visible Note for archive',
    });

    const archive = page.getByRole('button', { name: 'Archive', exact: true });
    const restore = page.getByRole('button', { name: 'Restore from Archive', exact: true });
    await archive.focus();
    // PR 4 owns focus after in-place Archive; this test continues after the settled control returns.
    await archive.click();
    await expect(restore).toBeVisible();
    await back.focus();
    await pressAndExpectFocus(page, 'Enter', fallbackLink, {
      target: back,
      step: 'after returning from an archived Note to a scrolled list',
    });
    await expect(fallbackLink).toBeFocused();
    await expectFullyVisibleInMain(fallbackLink);
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(originalScrollTop);

    const newNote = page.locator('[data-session-focus-key="notes-new"]');
    await newNote.evaluate((element) => (element as HTMLAnchorElement).click());
    await expect(page).toHaveURL(/\/notes\/new$/);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(fallbackLink).toBeFocused();
    await expectFullyVisibleInMain(fallbackLink);
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(originalScrollTop);
    await expectUiInvariants(page, {
      step: 'after browser Back from New note restores a visible Note link',
    });
  }
);

test(
  'BUG-144.17 focuses the first visible Note and keeps the list position after editor Trash',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const notes = await seedNotes(api, 'Trash from long Notes list');
    await page.setViewportSize({ width: 1280, height: 900 });
    await loadNotesListPage(page);
    const main = page.locator('main');
    await main.evaluate((element) => {
      element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
    });
    const visibleIds = await firstFullyVisibleNoteIds(page);
    const noteId = visibleIds[0];
    const fallbackId = visibleIds[1];
    if (!noteId || !fallbackId) {
      throw new Error('The middle of the Notes list needs two fully visible Note links.');
    }
    const note = notes.find((candidate) => String(candidate.id) === noteId);
    if (!note) throw new Error('The selected middle Note must exist in the fixture.');
    const noteLink = page.locator(`[data-note-id="${noteId}"] a[href]`);
    const fallbackLink = page.locator(`[data-note-id="${fallbackId}"] a[href]`);
    const originalScrollTop = await main.evaluate((element) => element.scrollTop);
    const remainingScrollRange = await main.evaluate(
      (element) => element.scrollHeight - element.clientHeight - element.scrollTop
    );
    const noteHeight = await page
      .locator(`[data-note-id="${noteId}"]`)
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(remainingScrollRange).toBeGreaterThan(noteHeight);
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await noteLink.focus();
    await pressAndExpectFocus(page, 'Enter', back, {
      target: noteLink,
      step: 'after opening a scrolled Note before editor Trash',
    });

    const moreActions = page.getByRole('button', {
      name: `More actions for ${note.title?.trim() || 'Untitled note'}`,
      exact: true,
    });
    const moveToTrash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await moreActions.focus();
    await pressAndExpectFocus(page, 'Enter', moveToTrash, { target: moreActions });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await pressAndExpectFocus(page, 'Enter', cancel, { target: moveToTrash });
    const confirm = page.getByRole('button', { name: /^(Move to Trash|Moving…)$/ });
    await pressAndExpectFocus(page, 'Tab', confirm, { target: cancel });
    await pressAndExpectFocus(page, 'Enter', fallbackLink, { target: confirm });

    await expect(page).toHaveURL(/\/notes\/?$/);
    expect(await mostVisibleNoteId(page)).toBe(fallbackId);
    await expect(fallbackLink).toBeFocused();
    await expectFullyVisibleInMain(fallbackLink);
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(originalScrollTop);
    await expectUiInvariants(page, {
      step: 'after editor Trash focuses the first visible Note without moving the list',
    });
  }
);

test(
  'BUG-144.17 focuses the most visible tall Note after editor Trash without moving the list',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const notes = await seedTallCardNotes(api, 'Tall card Trash');
    await page.setViewportSize({ width: 768, height: 360 });
    await loadTallCardNotesPage(page, notes.length);
    const { actionId, fallbackId, originalScrollTop } = await positionTallCardsAndChooseNote(page);
    expect(actionId).not.toBe(fallbackId);

    const actionNote = notes.find((note) => String(note.id) === actionId);
    if (!actionNote) throw new Error('The selected tall Note must exist in the fixture.');
    const actionLink = page.locator(`[data-note-id="${actionId}"] a[href]`);
    const fallbackLink = page.locator(`[data-note-id="${fallbackId}"] a[href]`);
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await actionLink.focus();
    await pressAndExpectFocus(page, 'Enter', back, { target: actionLink });

    const moreActions = page.getByRole('button', {
      name: `More actions for ${actionNote.title?.trim() || 'Untitled note'}`,
      exact: true,
    });
    const moveToTrash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await moreActions.focus();
    await pressAndExpectFocus(page, 'Enter', moveToTrash, { target: moreActions });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await pressAndExpectFocus(page, 'Enter', cancel, { target: moveToTrash });
    const confirm = page.getByRole('button', { name: /^(Move to Trash|Moving…)$/ });
    await pressAndExpectFocus(page, 'Tab', confirm, { target: cancel });
    await pressAndExpectFocus(page, 'Enter', fallbackLink, { target: confirm });

    await expect(page).toHaveURL(/\/notes\/?$/);
    expect(await mostVisibleNoteId(page)).toBe(fallbackId);
    await expect(fallbackLink).toBeFocused();
    await expect
      .poll(() => page.locator('main').evaluate((element) => element.scrollTop))
      .toBe(originalScrollTop);
  }
);

test(
  'BUG-144.17 focuses the most visible tall Note after Archive and Back without moving the list',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const notes = await seedTallCardNotes(api, 'Tall card Archive');
    await page.setViewportSize({ width: 768, height: 360 });
    await loadTallCardNotesPage(page, notes.length);
    const { actionId, fallbackId, originalScrollTop } = await positionTallCardsAndChooseNote(page);
    expect(actionId).not.toBe(fallbackId);

    const actionLink = page.locator(`[data-note-id="${actionId}"] a[href]`);
    const fallbackLink = page.locator(`[data-note-id="${fallbackId}"] a[href]`);
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await actionLink.focus();
    await pressAndExpectFocus(page, 'Enter', back, { target: actionLink });

    const archive = page.getByRole('button', { name: 'Archive', exact: true });
    const restore = page.getByRole('button', { name: 'Restore from Archive', exact: true });
    await archive.focus();
    await archive.click();
    await expect(restore).toBeVisible();
    await back.focus();
    await pressAndExpectFocus(page, 'Enter', fallbackLink, { target: back });

    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(fallbackLink).toBeFocused();
    await expect
      .poll(() => page.locator('main').evaluate((element) => element.scrollTop))
      .toBe(originalScrollTop);
  }
);

test(
  'BUG-144.22 keeps the Task row focused after rapid Back steps reach the same-path list route',
  { tag: ['@BUG-144.22'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Rapid same-path Task return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });
    await expect(row).toBeVisible();
    await row.focus();
    await pressAndExpectFocus(page, 'Enter', row, { target: row });

    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await expect(openFullPage).toBeVisible();
    await openFullPage.focus();
    const pageTitle = taskTitleReadButton(page, task.title);
    await pressAndExpectFocus(page, 'Enter', pageTitle, { target: openFullPage });
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));

    await navigateFromShell(page, 'Notes');
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(
      page.locator('main').getByRole('heading', { name: 'Notes', exact: true })
    ).toBeVisible();

    await page.evaluate(() => {
      let remaining = 3;
      const goBackAgain = () => {
        remaining -= 1;
        if (remaining === 0) {
          window.removeEventListener('popstate', goBackAgain);
          document.documentElement.dataset.rapidTaskBackFinished = 'true';
          return;
        }
        window.history.back();
      };
      window.addEventListener('popstate', goBackAgain);
      window.history.back();
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.rapidTaskBackFinished === 'true')
      )
      .toBe(true);
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(row).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after three rapid browser Back steps return from Notes through the Task page and panel',
    });
  }
);
