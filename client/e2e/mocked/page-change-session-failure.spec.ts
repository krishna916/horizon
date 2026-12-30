import { expect, test } from '@playwright/test';
import type { Locator, Page, Request, Route } from '@playwright/test';
import { MockSession } from '../support/mock-session';
import { installNotesFake } from '../support/notes-fake-api';
import { observePrivateHeadingNeverExposed } from '../support/session';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

type SessionFailure = { readonly status: 500 | 503 } | { readonly abort: true };
const PRIVATE_NOTE_TITLE = 'Session failure destination note';

interface FailedNotesNavigation {
  readonly retry: Locator;
  readonly releaseFailure: () => Promise<void>;
}

async function keepSessionChecksFailing(page: Page, failure: SessionFailure) {
  let active = true;
  const handler = async (route: Route) => {
    if ('abort' in failure) {
      await route.abort('failed');
      return;
    }
    await route.fulfill({
      status: failure.status,
      contentType: 'application/problem+json',
      body: '{}',
    });
  };
  await page.route('**/api/v1/users/me', handler);

  return async () => {
    if (!active) return;
    active = false;
    await page.unroute('**/api/v1/users/me', handler);
  };
}

function collectPrivateApiRequests(page: Page): { requests: string[]; stop: () => void } {
  const requests: string[] = [];
  const listener = (request: Request) => {
    const url = new URL(request.url());
    if (/^\/api\/v1\/(tasks|notes|tags)(\/|$)/.test(url.pathname)) {
      requests.push(`${request.method()} ${url.pathname}`);
    }
  };
  page.on('request', listener);
  return { requests, stop: () => page.off('request', listener) };
}

async function prepareTasksPage(page: Page): Promise<void> {
  const session = new MockSession();
  await session.install(page);
  await installNotesFake(page, [{ title: PRIVATE_NOTE_TITLE }]);
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Open Account A private task TASK-41', exact: true })
  ).toBeVisible();
}

async function navigateToFailedNotesPage(
  page: Page,
  failureMode: SessionFailure
): Promise<FailedNotesNavigation> {
  await prepareTasksPage(page);
  const finishHeadingTrace = await observePrivateHeadingNeverExposed(
    page,
    'Notes',
    PRIVATE_NOTE_TITLE
  );
  const privateApi = collectPrivateApiRequests(page);
  const releaseFailure = await keepSessionChecksFailing(page, failureMode);
  try {
    await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
    const retry = page.getByRole('button', {
      name: 'Retry session verification',
      exact: true,
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('alert')).toContainText(
      "We couldn't verify your session. Your private content is hidden."
    );
    await expect(retry).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0);
    await expectUiInvariants(page, { step: 'failed session check during navigation to Notes' });
    await finishHeadingTrace();
    expect(privateApi.requests).toEqual([]);
    privateApi.stop();
    return { retry, releaseFailure };
  } catch (error) {
    privateApi.stop();
    await releaseFailure();
    throw error;
  }
}

for (const scenario of [
  { name: '500', failure: { status: 500 } },
  { name: '503', failure: { status: 503 } },
  { name: 'no response', failure: { abort: true } },
] as const) {
  test(
    `page change session ${scenario.name} hides the Notes heading and focuses Retry`,
    { tag: ['@BUG-163.1'] },
    async ({ page }) => {
      const failedPage = await navigateToFailedNotesPage(page, scenario.failure);
      await failedPage.releaseFailure();
    }
  );
}

test(
  'BUG-163.1 Today to Tasks keeps private queries paused until Retry',
  { tag: ['@BUG-163.1'] },
  async ({ page }) => {
    const session = new MockSession();
    await session.install(page);
    await installNotesFake(page, [{ title: PRIVATE_NOTE_TITLE }]);
    await page.goto('/today');
    await expect(
      page.locator('main').getByRole('heading', { name: 'Today', exact: true })
    ).toBeVisible();

    const privateApi = collectPrivateApiRequests(page);
    const releaseFailure = await keepSessionChecksFailing(page, { status: 503 });
    try {
      await page.getByRole('link', { name: 'Tasks', exact: true }).first().click();
      const retry = page.getByRole('button', {
        name: 'Retry session verification',
        exact: true,
      });
      const tasksHeading = page
        .locator('main')
        .getByRole('heading', { name: 'All Tasks', exact: true });
      await expect(page).toHaveURL(/\/tasks\/?$/);
      await expect(retry).toBeFocused();
      expect(privateApi.requests).toEqual([]);

      await releaseFailure();
      await pressAndExpectFocus(page, 'Enter', tasksHeading, {
        target: retry,
        step: 'Retry after Today to Tasks session failure',
      });
      await expect(
        page.getByRole('button', { name: 'Open Account A private task TASK-41', exact: true })
      ).toBeVisible();
      expect(privateApi.requests).toContain('GET /api/v1/tasks');
    } finally {
      privateApi.stop();
      await releaseFailure();
    }
  }
);

test('the private exposure observer ignores the header and detects main heading and Note text', async ({
  page,
}) => {
  await page.setContent(
    '<div data-testid="private-content"><header><h2>Notes</h2></header><main></main></div>'
  );
  const finishHeaderTrace = await observePrivateHeadingNeverExposed(
    page,
    'Notes',
    PRIVATE_NOTE_TITLE
  );
  await finishHeaderTrace();

  await page.locator('main').evaluate((main) => {
    main.innerHTML = '<h1>Notes</h1>';
  });
  const finishHeadingTrace = await observePrivateHeadingNeverExposed(
    page,
    'Notes',
    PRIVATE_NOTE_TITLE
  );
  await expect(finishHeadingTrace()).rejects.toThrow(
    /private heading "Notes" was exposed before Retry/
  );

  await page.locator('main').evaluate((main, title) => {
    main.innerHTML = `<p>${title}</p>`;
  }, PRIVATE_NOTE_TITLE);
  const finishPrivateTextTrace = await observePrivateHeadingNeverExposed(
    page,
    'Notes',
    PRIVATE_NOTE_TITLE
  );
  await expect(finishPrivateTextTrace()).rejects.toThrow(
    /private text "Session failure destination note" was exposed before Retry/
  );
});

test(
  'repeated failed page change Retry keeps the failed screen and Retry focused',
  { tag: ['@BUG-163.6'] },
  async ({ page }) => {
    const failedPage = await navigateToFailedNotesPage(page, { status: 503 });
    const notesHeading = page.getByRole('heading', { name: 'Notes', level: 1, exact: true });
    try {
      for (const attempt of [1, 2]) {
        await pressAndExpectFocus(page, 'Enter', failedPage.retry, {
          target: failedPage.retry,
          step: `failed session Retry attempt ${attempt}`,
        });
        await expect(failedPage.retry).toBeVisible();
        await expect(failedPage.retry).toBeFocused();
        await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0);
      }

      await failedPage.releaseFailure();
      await pressAndExpectFocus(page, 'Enter', notesHeading, {
        target: failedPage.retry,
        step: 'successful Retry opens Notes after two failed retries',
      });
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expectUiInvariants(page, { step: 'after successful Notes session Retry' });
    } finally {
      await failedPage.releaseFailure();
    }
  }
);

test('Escape on the failed session screen leaves an underlying Task overlay open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 844 });
  const session = new MockSession();
  await session.install(page);
  await installNotesFake(page, [{ title: PRIVATE_NOTE_TITLE }]);
  await page.goto('/tasks?task=41');
  const taskDialog = page.locator('[role="dialog"][aria-label="Task details"]');
  await expect(taskDialog).toBeVisible();
  const releaseFailure = await keepSessionChecksFailing(page, { status: 503 });
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const retry = page.getByRole('button', {
      name: 'Retry session verification',
      exact: true,
    });
    await expect(retry).toBeFocused();
    await expect(taskDialog).toHaveCount(1);
    await pressAndExpectFocus(page, 'Escape', retry, {
      target: retry,
      step: 'Escape while session verification is failed over a Task overlay',
    });
    await expect(taskDialog).toHaveCount(1);
    await expect(page).toHaveURL(/\/tasks\?task=41$/);

    await releaseFailure();
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
    await expect(taskDialog).toBeVisible();
    await expect(page).toHaveURL(/\/tasks\?task=41$/);
    await expectUiInvariants(page, { step: 'after restoring the Task overlay after Retry' });
  } finally {
    await releaseFailure();
  }
});

test('window focus retries a failed page change without pressing Retry', async ({ page }) => {
  const failedPage = await navigateToFailedNotesPage(page, { status: 503 });
  await failedPage.releaseFailure();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(failedPage.retry).toHaveCount(0);
  await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
  await expect(page.getByRole('heading', { name: 'Notes', level: 1, exact: true })).toBeFocused();
  await expectUiInvariants(page, { step: 'after window focus retries the failed page check' });
});

test('Retry waits for the delayed Notes route module and then focuses its heading', async ({
  page,
}) => {
  await prepareTasksPage(page);
  const finishHeadingTrace = await observePrivateHeadingNeverExposed(
    page,
    'Notes',
    PRIVATE_NOTE_TITLE
  );
  const releaseFailure = await keepSessionChecksFailing(page, { status: 503 });
  let markModuleStarted!: () => void;
  let releaseModule!: () => void;
  const moduleStarted = new Promise<void>((resolve) => {
    markModuleStarted = resolve;
  });
  const moduleGate = new Promise<void>((resolve) => {
    releaseModule = resolve;
  });
  await page.route('**/src/routes/_authenticated/notes.index.tsx*', async (route) => {
    markModuleStarted();
    await moduleGate;
    await route.continue();
  });

  try {
    await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
    const retry = page.getByRole('button', {
      name: 'Retry session verification',
      exact: true,
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(retry).toBeFocused();
    await finishHeadingTrace();
    await releaseFailure();

    const notesHeading = page
      .locator('main')
      .getByRole('heading', { name: 'Notes', level: 1, exact: true });
    await pressAndExpectFocus(page, 'Enter', page.locator('body'), {
      target: retry,
      step: 'Retry while the Notes route module response is held',
    });
    await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
    await expect(notesHeading).toHaveCount(0);
    await moduleStarted;
    releaseModule();
    await expect(notesHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after delayed Notes module Retry' });
  } finally {
    releaseModule();
    await releaseFailure();
  }
});

test('an aborted session check succeeds after the connection is restored and Retry is used', async ({
  page,
}) => {
  const failedPage = await navigateToFailedNotesPage(page, { abort: true });
  const notesHeading = page.getByRole('heading', { name: 'Notes', level: 1, exact: true });
  try {
    await failedPage.releaseFailure();
    await pressAndExpectFocus(page, 'Enter', notesHeading, {
      target: failedPage.retry,
      step: 'Retry after the aborted session check is back online',
    });
    await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
    await expectUiInvariants(page, { step: 'after retrying an aborted session check' });
  } finally {
    await failedPage.releaseFailure();
  }
});
