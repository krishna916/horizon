import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockSession } from '../support/mock-session';

function signingOutHeading(page: Page) {
  return page.getByRole('heading', { name: 'Signing out…', exact: true });
}

/** While signing out the form stays laid out but a person can neither see nor reach it. */
async function expectNoUsableLoginForm(page: Page): Promise<void> {
  await expect(page.getByText('Sign in to continue.')).toBeHidden();
  await expect(page.getByLabel('Email address')).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Create Account', exact: true })).toBeHidden();
  const heading = signingOutHeading(page);
  await heading.focus();
  await expect(heading).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Privacy', exact: true })).toBeFocused();
  await heading.focus();
}

async function openSignedInPage(page: Page, session: MockSession): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await session.install(page);
  await page.goto('/tasks');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
}

test(
  'a failed sign-out shows Signing out, never the form, then returns with the error',
  { tag: ['@BUG-162.2'] },
  async ({ page }) => {
    const session = new MockSession();
    await openSignedInPage(page, session);
    let logoutRequests = 0;
    let paused!: ReturnType<MockSession['pauseNextMe']>;
    await page.route('**/api/v1/auth/logout', async (route) => {
      logoutRequests += 1;
      // The next session check is the one on the way back to the previous page; hold it.
      paused = session.pauseNextMe();
      session.queueMeResponse(page, 'deferred');
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Unavailable' }),
      });
    });

    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect.poll(() => logoutRequests).toBe(1);
    await paused.started;
    await expect(signingOutHeading(page)).toBeVisible();
    await expectNoUsableLoginForm(page);

    session.releaseDeferredMe();
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(page.getByRole('alert')).toHaveText('Sign out failed. Please try again.');
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await expect(signingOutHeading(page)).toHaveCount(0);
    await expect(page.locator('body')).not.toBeFocused();
    expect(logoutRequests).toBe(1);
  }
);

test(
  'a sign-out started offline shows Signing out and completes when the connection returns',
  { tag: ['@BUG-162.4'] },
  async ({ page }) => {
    const session = new MockSession();
    await openSignedInPage(page, session);
    let logoutRequests = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/v1/auth/logout'
      ) {
        logoutRequests += 1;
      }
    });

    // Real offline emulation cannot be used: Login's lazy code chunk would fail to load and the
    // browser would show its error page. The app pauses requests on the browser's offline event.
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/login\/?$/);
    await expect(signingOutHeading(page)).toBeFocused();
    await expectNoUsableLoginForm(page);
    // Still waiting: nothing was sent while the connection is down.
    expect(logoutRequests).toBe(0);

    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expect(page.getByLabel('Email address')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
    await expect(signingOutHeading(page)).toHaveCount(0);
    expect(logoutRequests).toBe(1);
    expect(session.userId).toBeNull();
  }
);
