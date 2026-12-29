import { expect, request } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { SESSION_MARKER_KEY } from '../../src/user/session/sessionMarker';

export async function observePrivateContentVisibility(page: Page): Promise<() => Promise<boolean>> {
  const traceKey = '__sessionCheckVisibilityTrace';
  await page.evaluate((key) => {
    const trace = { hidden: false };
    if (!document.querySelector('[data-testid="private-content"]'))
      throw new Error('The private content shell is missing.');
    const inspect = () => {
      const privateContent = document.querySelector('[data-testid="private-content"]');
      if (
        privateContent?.matches('[inert], [aria-hidden="true"]') ||
        (privateContent && getComputedStyle(privateContent).visibility === 'hidden') ||
        document.body.textContent?.includes('Verifying session…')
      ) {
        trace.hidden = true;
      }
    };
    const observer = new MutationObserver(inspect);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['aria-hidden', 'inert'],
      characterData: true,
      childList: true,
      subtree: true,
    });
    inspect();
    Reflect.set(window, key, { observer, trace });
  }, traceKey);

  return async () =>
    page.evaluate((key) => {
      const current = Reflect.get(window, key) as
        { observer: MutationObserver; trace: { hidden: boolean } } | undefined;
      if (!current) throw new Error('The session check visibility trace was not started.');
      const privateContent = document.querySelector('[data-testid="private-content"]');
      if (
        privateContent?.matches('[inert], [aria-hidden="true"]') ||
        (privateContent && getComputedStyle(privateContent).visibility === 'hidden') ||
        document.body.textContent?.includes('Verifying session…')
      ) {
        current.trace.hidden = true;
      }
      current.observer.disconnect();
      return current.trace.hidden;
    }, traceKey);
}

export async function observePrivateContentOverlap(
  page: Page,
  firstMarker: string,
  secondMarker: string
): Promise<() => Promise<boolean>> {
  const traceKey = '__sessionCheckContentOverlapTrace';
  await page.evaluate(
    ({ key, first, second }) => {
      const trace = { overlapped: false, first, second };
      const inspect = () => {
        const privateContent = document.querySelector<HTMLElement>(
          '[data-testid="private-content"]'
        );
        if (!privateContent || privateContent.getAttribute('aria-hidden') === 'true') return;
        const visibleText = privateContent.innerText;
        if (visibleText.includes(first) && visibleText.includes(second)) trace.overlapped = true;
      };
      const observer = new MutationObserver(inspect);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['aria-hidden', 'class', 'style'],
        characterData: true,
        childList: true,
        subtree: true,
      });
      inspect();
      Reflect.set(window, key, { observer, trace });
    },
    { key: traceKey, first: firstMarker, second: secondMarker }
  );

  return async () =>
    page.evaluate((key) => {
      const current = Reflect.get(window, key) as
        | {
            observer: MutationObserver;
            trace: { overlapped: boolean; first: string; second: string };
          }
        | undefined;
      if (!current) throw new Error('The private content overlap trace was not started.');
      const privateContent = document.querySelector<HTMLElement>('[data-testid="private-content"]');
      if (
        privateContent &&
        privateContent.getAttribute('aria-hidden') !== 'true' &&
        privateContent.innerText.includes(current.trace.first) &&
        privateContent.innerText.includes(current.trace.second)
      ) {
        current.trace.overlapped = true;
      }
      current.observer.disconnect();
      return current.trace.overlapped;
    }, traceKey);
}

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
