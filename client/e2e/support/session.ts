import { expect, request } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { SESSION_MARKER_KEY } from '../../src/user/session/sessionMarker';

export async function waitForSignOut(page: Page, action: () => Promise<unknown>): Promise<void> {
  const logoutResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/auth/logout' &&
      response.request().method() === 'POST'
  );
  await action();

  const response = await logoutResponse;
  expect(response.status()).toBe(204);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), SESSION_MARKER_KEY))
    .toMatch(/^logout:/);
  await expect(page).toHaveURL(/\/login\/?$/);
  // Explicit logout remounts Login; wait for its marker before checking focus.
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
}

export async function signOutThroughUi(page: Page): Promise<void> {
  const navigationTrigger = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await navigationTrigger.isVisible().catch(() => false)) {
    await navigationTrigger.click();
    const signOutButton = page
      .getByRole('dialog', { name: 'Navigation', exact: true })
      .getByRole('button', { name: 'Sign out', exact: true });
    await waitForSignOut(page, () => signOutButton.click());
  } else {
    const signOutButton = page.getByRole('button', { name: 'Sign out', exact: true });
    await waitForSignOut(page, () => signOutButton.click());
  }
}

/** Invalidates the page's current SESSION on the server while retaining its browser cookie. */
export async function expireSession(context: BrowserContext, baseURL: string): Promise<void> {
  const sessionCookie = (await context.cookies(baseURL)).find(
    (cookie) => cookie.name === 'SESSION'
  );
  if (!sessionCookie) throw new Error('The page context does not have a SESSION cookie');

  const logoutRequest = await request.newContext({
    baseURL,
    extraHTTPHeaders: { cookie: `SESSION=${sessionCookie.value}` },
  });
  try {
    const response = await logoutRequest.post('/api/v1/auth/logout');
    expect(response.status()).toBe(204);
  } finally {
    await logoutRequest.dispose();
  }
}
