import { expect, test } from '../support/fixtures';
import { expireSession } from '../support/session';

test(
  'registration authenticates the new account; duplicate or invalid sign-up keeps the current identity',
  { tag: ['@AC-43.1'] },
  async ({ page, owner }) => {
    const me = await page.request.get('/api/v1/users/me');
    expect(me.status()).toBe(200);
    expect((await me.json()).email).toBe(owner.email);

    const duplicate = await page.request.post('/api/v1/auth/register', {
      data: { email: owner.email, password: 'Another-pass-1' },
    });
    expect(duplicate.status()).toBe(409);

    const invalid = await page.request.post('/api/v1/auth/register', {
      data: { email: 'not-an-email', password: 'x' },
    });
    expect(invalid.status()).toBe(400);

    const stillMe = await page.request.get('/api/v1/users/me');
    expect((await stillMe.json()).email).toBe(owner.email);

    await page.goto('/tasks');
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole('heading', { name: 'Active' })).toBeVisible();
  }
);

test('expireSession invalidates the page session on the server', async ({
  page,
  owner,
  baseURL,
}) => {
  void owner;
  await expireSession(page.context(), baseURL!);
  expect((await page.request.get('/api/v1/users/me')).status()).toBe(401);
});
