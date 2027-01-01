import { expect, test } from '@playwright/test';
import { expectUiInvariants } from '../support/ui-invariants';

const RAW_RENDER_ERROR = 'note.title?.trim is not a function';
const ERROR_DESCRIPTION =
  "Something went wrong. Changes on this page that weren't saved yet may be lost.";

test(
  'BUG-171.3 catches a Notes list render crash, logs it, and does not show its raw message',
  { tag: ['@BUG-171.3'] },
  async ({ page }) => {
    const consoleErrors: string[] = [];
    let notesResponseStatus: number | undefined;
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await page.route('**/api/v1/users/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 171, email: 'route-error@example.test' }),
      })
    );
    await page.route(/\/api\/v1\/notes(?:\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      notesResponseStatus = 200;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              id: 171,
              title: { invalid: true },
              preview: null,
              tags: [],
              attachmentCount: 0,
              imageCount: 0,
              version: 1,
              inbox: false,
              archivedAt: null,
              createdAt: '2027-01-01T00:00:00Z',
              updatedAt: '2027-01-01T00:00:00Z',
            },
          ],
          page: 0,
          size: 20,
          hasNext: false,
          counts: { active: 1, archived: 0 },
        }),
      });
    });

    await page.goto('/notes');
    const heading = page.getByRole('main').getByRole('heading', {
      name: "This page couldn't load",
      level: 1,
      exact: true,
    });
    await expect(heading).toBeFocused();
    await expect(page.getByText(ERROR_DESCRIPTION, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload page', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go to Home', exact: true })).toBeVisible();
    await expect(page.getByText('Something went wrong!', { exact: true })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(RAW_RENDER_ERROR);
    await expect(page.locator('pre')).toHaveCount(0);
    expect(notesResponseStatus).toBe(200);
    await expect.poll(() => consoleErrors.join('\n')).toContain('trim');
    await expectUiInvariants(page, {
      step: 'Notes list response triggers a render error boundary',
    });
  }
);
