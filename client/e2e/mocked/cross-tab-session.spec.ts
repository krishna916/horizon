import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createMockTask, markerKey, MockSession } from '../support/mock-session';

async function openPair(context: BrowserContext, session: MockSession) {
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([session.install(first), session.install(second)]);
  return { first, second };
}

async function loginAsB(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email address').fill('account-b@example.com');
  await page.getByRole('textbox', { name: 'Password' }).fill('Password123!');
  await page.getByRole('button', { name: 'Sign In' }).click();
}

test(
  'switches the receiving tab from A to B without showing A task data or its draft',
  { tag: ['@AC-43.6'] },
  async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const session = new MockSession();
    const { first, second } = await openPair(context, session);
    await first.goto('/tasks?task=41');
    await expect(first.getByText('Account A private task').first()).toBeVisible();
    await expect(first.getByText('Account A saved note')).toBeVisible();
    await expect(first.getByText('account-a@example.com')).toBeVisible();
    await first.getByRole('button', { name: 'Edit task description' }).click();
    const editor = first.getByLabel('Task description editor');
    await editor.fill('A unsaved private draft');
    await expect(editor).toContainText('A unsaved private draft');

    const paused = session.pauseNextMe();
    session.queueMeResponse(first, 'deferred');
    await loginAsB(second);
    await paused.started;

    const privateShell = first.getByTestId('private-content');
    await expect(privateShell).toHaveAttribute('aria-hidden', 'true');
    await expect(first.getByRole('status').filter({ visible: true }).last()).toContainText(
      'Verifying session'
    );
    await expect(first.getByText('Account A private task').first()).toBeHidden();
    await expect(first.getByText('Account A saved note')).toBeHidden();
    await expect(first.getByText('account-a@example.com')).toBeHidden();
    await expect(first.getByLabel('Task description editor')).toBeHidden();

    session.releaseDeferredMe();
    await expect(first).toHaveURL(/\/tasks$/);
    await expect(first.getByText('Account B task')).toBeVisible();
    await expect(first.getByText('account-b@example.com')).toBeVisible();
    await expect(first.getByText('A unsaved private draft')).toHaveCount(0);
    await expect(second.getByText('account-b@example.com')).toBeVisible();
    await context.close();
  }
);

test('receiving tab hides A and routes to Login after logout in the other tab', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL });
  const session = new MockSession();
  const { first, second } = await openPair(context, session);
  await first.goto('/tasks');
  await second.goto('/tasks');
  await expect(first.getByText('account-a@example.com')).toBeVisible();
  await expect(second.getByText('account-a@example.com')).toBeVisible();

  await second.getByRole('button', { name: 'Sign out' }).click();

  await expect(first).toHaveURL(/\/login$/);
  await expect(second).toHaveURL(/\/login$/);
  await expect(first.getByText('account-a@example.com')).toHaveCount(0);
  await context.close();
});

test(
  'confirmed cross-tab logout discards a dirty task draft and reaches Login',
  { tag: ['@AC-43.6'] },
  async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const session = new MockSession();
    const { first, second } = await openPair(context, session);
    await first.goto('/tasks?task=41');
    await second.goto('/tasks');
    await expect(first.getByText('Account A private task').first()).toBeVisible();
    await expect(first.getByText('Account A saved note')).toBeVisible();
    await first.getByRole('button', { name: 'Edit task description' }).click();
    const editor = first.getByLabel('Task description editor');
    await editor.fill('A dirty draft before cross-tab logout');
    await expect(editor).toContainText('A dirty draft before cross-tab logout');

    const paused = session.pauseNextMe();
    session.queueMeResponse(first, 'deferred');
    await second.getByRole('button', { name: 'Sign out' }).click();
    await paused.started;

    await expect(first.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
    await expect(first.getByText('Account A private task').first()).toBeHidden();
    await expect(first.getByText('account-a@example.com')).toBeHidden();
    await expect(editor).toBeHidden();

    session.releaseDeferredMe();
    await expect(first).toHaveURL(/\/login$/);
    await expect(first.getByRole('alertdialog')).toHaveCount(0);
    await expect(first.getByText('Account A private task')).toHaveCount(0);
    await expect(first.getByText('account-a@example.com')).toHaveCount(0);
    await expect(first.getByText('A dirty draft before cross-tab logout')).toHaveCount(0);
    await context.close();
  }
);

test(
  'recovers a marker missed while the tab was suspended when focus returns',
  { tag: ['@AC-43.3'] },
  async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const session = new MockSession();
    const { first, second } = await openPair(context, session);
    await first.goto('/tasks');
    await second.goto('/tasks');
    await expect(first.getByText('account-a@example.com')).toBeVisible();

    session.userId = 2;
    await first.evaluate((key) => localStorage.setItem(key, 'missed-while-suspended'), markerKey);
    await second.bringToFront();
    await first.bringToFront();
    await first.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(first.getByText('account-b@example.com')).toBeVisible();
    await expect(first.getByText('Account B task')).toBeVisible();
    await context.close();
  }
);

test(
  'keeps a selected route through /me 503 and retry when the new owner can access it',
  { tag: ['@AC-43.8'] },
  async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const session = new MockSession();
    session.tasksByUser.set(2, [createMockTask(41, 'Shared task for B', 'Shared note')]);
    const { first, second } = await openPair(context, session);
    await first.goto('/tasks?task=41');
    await second.goto('/tasks');
    await expect(first.getByText('Account A saved note')).toBeVisible();

    session.userId = 2;
    session.queueMeResponse(first, 'unavailable');
    await second.evaluate((key) => localStorage.setItem(key, 'retry-session'), markerKey);
    await expect(first.getByRole('alert')).toContainText("couldn't verify your session");
    await expect(first).toHaveURL(/\/tasks\?task=41$/);
    await expect(first.getByText('Account A private task').first()).toBeHidden();

    await first.getByRole('button', { name: 'Retry session verification' }).click();
    await expect(first.getByText('Shared note')).toBeVisible();
    await expect(first).toHaveURL(/\/tasks\?task=41$/);
    await expect(first.getByText('account-b@example.com')).toBeVisible();
    await context.close();
  }
);
