import { registerUser } from '../support/users';
import { expect, test } from '../support/fixtures';

test(
  'created task survives reload',
  { tag: ['@J-SMOKE-TASK-PERSIST'] },
  async ({ page, owner }) => {
    expect(owner.email).toContain('@horizon.test');
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'Add a task to Active…' }).click();
    await page.getByRole('textbox', { name: 'Title' }).fill('Real backend smoke task');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Real backend smoke task' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Real backend smoke task' })).toBeVisible();
  }
);

test(
  'another user cannot see the task',
  { tag: ['@J-SMOKE-OWNERSHIP'] },
  async ({ api, browser }) => {
    const task = await api.createTask({ title: 'Private to owner A' });
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const b = await registerUser(ctx.request);
      await ctx.addCookies([b.sessionCookie]);
      const pageB = await ctx.newPage();
      await pageB.goto('/tasks');
      await expect(pageB.getByText('Private to owner A')).toHaveCount(0);
      expect((await ctx.request.get(`/api/v1/tasks/${task.id}`)).status()).toBe(404);
    } finally {
      await ctx.close();
    }
  }
);

test('each test gets a distinct generated user', async ({ owner }) => {
  expect(owner.email).toMatch(/^e2e-[\w]+-\d+-\d+@horizon\.test$/);
  // TEMPORARY (#176): deliberate failure to prove the playwright-real gate; reverted next commit.
  expect(1).toBe(2);
});
