import { expect, test } from '@playwright/test';

test.describe('AC-100 responsive shell logout recovery', () => {
  test(
    'announces one effective logout failure and keeps retry available across layout and drawer changes',
    { tag: ['@AC-100.6'] },
    async ({ page }) => {
      let logoutRequests = 0;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.route('**/api/v1/**', async (route) => {
        const url = new URL(route.request().url());
        const method = route.request().method();
        if (url.pathname === '/api/v1/users/me' && method === 'GET') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ id: 100, email: 'responsive-shell@example.test' }),
          });
          return;
        }
        if (url.pathname === '/api/v1/auth/logout' && method === 'POST') {
          logoutRequests += 1;
          await route.fulfill({
            status: logoutRequests === 1 ? 503 : 204,
            ...(logoutRequests === 1
              ? {
                  contentType: 'application/problem+json',
                  body: JSON.stringify({ title: 'Unavailable' }),
                }
              : {}),
          });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      });

      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', level: 2 })
      ).toBeVisible();
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      const failedLogout = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/auth/logout'
      );
      await drawer.getByRole('button', { name: 'Sign out', exact: true }).click();
      expect((await failedLogout).status()).toBe(503);
      await expect(page).toHaveURL(/\/today\/?$/);
      const failureMessage = 'Sign out failed. Please try again.';
      await expect(page.getByRole('alert')).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveText(failureMessage);

      await page.setViewportSize({ width: 1440, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '256px'
      );
      await expect(page.getByRole('banner').getByRole('alert')).toHaveCount(1);
      await expect(page.getByRole('banner').getByRole('alert')).toHaveText(failureMessage);

      await page.setViewportSize({ width: 1024, height: 844 });
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCSS(
        'width',
        '64px'
      );
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await expect(drawer).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveText(failureMessage);
      await expect
        .poll(() =>
          page
            .locator('header')
            .evaluate((header) => Boolean(header.closest('[aria-hidden="true"]')))
        )
        .toBe(true);

      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(1);
      await expect(page.getByRole('banner').getByRole('alert')).toHaveText(failureMessage);

      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await expect(drawer).toBeVisible();
      expect(logoutRequests).toBe(1);
      const successfulLogout = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/auth/logout'
      );
      await drawer.getByRole('button', { name: 'Sign out', exact: true }).click();
      expect((await successfulLogout).status()).toBe(204);
      expect(logoutRequests).toBe(2);
      await expect(page).toHaveURL(/\/login\/?$/);
    }
  );
});
