import { expect, request } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';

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
