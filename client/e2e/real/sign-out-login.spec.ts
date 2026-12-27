import { request as playwrightRequest } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectNoAxeViolations } from '../support/axe';
import type { AxeExclusion } from '../support/axe';
import { expect, test } from '../support/fixtures';
import type { Owner } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { expireSession } from '../support/session';
import { expectUiInvariants } from '../support/ui-invariants';

// Known Login page contrast problems (issue 147); the same exclusions as AUTH_PAGE_EXCLUSIONS in a11y-axe.spec.ts.
const AUTH_PAGE_EXCLUSIONS: readonly AxeExclusion[] = [
  ...['privacy', 'terms', 'help'].map((name) => ({
    selector: `div:has(> a[href="/help"]) > a[href="/${name}"]`,
    rules: ['color-contrast'],
    issue: 147,
  })),
  { selector: 'span[class~="text-zinc-500"]', rules: ['color-contrast'], issue: 147 },
  { selector: 'ul > li > span:last-child', rules: ['color-contrast'], issue: 147 },
  {
    selector: 'div[class~="mt-auto"] > span[class~="text-muted-foreground/60"]',
    rules: ['color-contrast'],
    issue: 147,
  },
];

const LOGOUT_PATTERN = '**/api/v1/auth/logout';

function signingOutHeading(page: Page) {
  return page.getByRole('heading', { name: 'Signing out…', exact: true });
}

function welcomeHeading(page: Page) {
  return page.getByRole('heading', { name: 'Welcome back', exact: true });
}

const SIGN_OUT_VIEWPORTS = [
  { width: 1280, height: 900 },
  { width: 390, height: 800 },
  { width: 1280, height: 360 },
  { width: 390, height: 360 },
] as const;

/** While signing out the form stays laid out but a person can neither see nor reach it. */
async function expectLoginFormUnreachable(page: Page, step: string): Promise<void> {
  await expect(page.getByText('Sign in to continue.'), step).toBeHidden();
  await expect(page.getByLabel('Email address'), step).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Password' }), step).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true }), step).toBeHidden();
  await expect(page.getByRole('link', { name: 'Create Account', exact: true }), step).toBeHidden();
  const heading = signingOutHeading(page);
  await heading.focus();
  await expect(heading, step).toBeFocused();
  await pressAndExpectFocus(page, 'Tab', page.getByRole('link', { name: 'Privacy', exact: true }), {
    step: `${step}: Tab skips the hidden form`,
  });
  await heading.focus();
  await expect(heading, step).toBeFocused();
}

async function headingTop(page: Page): Promise<number> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  return page.getByRole('heading', { level: 1 }).evaluate((el) => el.getBoundingClientRect().top);
}

async function expectLoginForm(page: Page): Promise<void> {
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create Account', exact: true })).toBeVisible();
}

async function sessionStatus(baseURL: string, sessionValue: string): Promise<number> {
  const context = await playwrightRequest.newContext({
    baseURL,
    extraHTTPHeaders: { cookie: `SESSION=${sessionValue}` },
  });
  try {
    return (await context.get('/api/v1/users/me')).status();
  } finally {
    await context.dispose();
  }
}

async function currentSessionValue(page: Page, baseURL: string): Promise<string> {
  const cookie = (await page.context().cookies(baseURL)).find((item) => item.name === 'SESSION');
  if (!cookie) throw new Error('The page context does not have a SESSION cookie');
  return cookie.value;
}

/** Signs in through the form, lands on `/`, and confirms the session survives a reload. */
async function signInAndSettle(page: Page, owner: Owner): Promise<void> {
  await page.getByLabel('Email address').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect((await page.request.get('/api/v1/users/me')).status()).toBe(200);
}

function watchLogoutRequests(page: Page): string[] {
  const logoutRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/auth/logout') {
      logoutRequests.push(request.method());
    }
  });
  return logoutRequests;
}

test.describe('BUG-162 Login while a sign-out is still finishing', () => {
  test(
    'shows Signing out until the request settles, then the form, and signing in stays signed in',
    { tag: ['@BUG-162.1'] },
    async ({ page, owner, baseURL }) => {
      if (!baseURL) throw new Error('The real e2e baseURL is required');
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/');
      const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
      await expect(signOut).toBeVisible();
      const oldSession = await currentSessionValue(page, baseURL);
      expect(await sessionStatus(baseURL, oldSession)).toBe(200);

      const heldTops = new Map<string, number>();
      const hold = await holdRequest(page, LOGOUT_PATTERN, 0, 'POST');
      try {
        await signOut.click();
        await hold.seen;
        await expect(page).toHaveURL(/\/login\/?$/);
        await expect(signingOutHeading(page)).toBeFocused();
        await expectLoginFormUnreachable(page, 'while the logout request is held at 1280x900');
        await expectUiInvariants(page, { step: 'while signing out at 1280x900' });
        heldTops.set('1280x900', await headingTop(page));

        await expectNoAxeViolations(page, {
          step: 'Signing out in the light colour scheme',
          exclusions: AUTH_PAGE_EXCLUSIONS,
        });
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(signingOutHeading(page)).toBeFocused();
        await expectNoAxeViolations(page, {
          step: 'Signing out in the dark colour scheme',
          exclusions: AUTH_PAGE_EXCLUSIONS,
        });
        await page.emulateMedia({ colorScheme: 'light' });

        for (const size of SIGN_OUT_VIEWPORTS.slice(1)) {
          await page.setViewportSize(size);
          const label = `${size.width}x${size.height}`;
          await expect(signingOutHeading(page)).toBeFocused();
          await expectLoginFormUnreachable(page, `while the logout request is held at ${label}`);
          await expectUiInvariants(page, { step: `while signing out at ${label}` });
          heldTops.set(label, await headingTop(page));
        }
        await page.setViewportSize({ width: 1280, height: 900 });

        const logoutResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/auth/logout' &&
            response.request().method() === 'POST'
        );
        hold.released();
        expect((await logoutResponse).status()).toBe(204);
      } finally {
        hold.released();
      }

      await expect(welcomeHeading(page)).toBeFocused();
      await expect(signingOutHeading(page)).toHaveCount(0);
      await expectLoginForm(page);
      await expectUiInvariants(page, { step: 'after sign-out finished on Login' });
      expect(await sessionStatus(baseURL, oldSession)).toBe(401);
      // The heading must not move when the form becomes usable.
      for (const size of [SIGN_OUT_VIEWPORTS[0], SIGN_OUT_VIEWPORTS[3]]) {
        await page.setViewportSize(size);
        const label = `${size.width}x${size.height}`;
        const before = heldTops.get(label);
        if (before === undefined) throw new Error(`No heading position recorded at ${label}`);
        expect(
          Math.abs((await headingTop(page)) - before),
          `heading top at ${label} while signing out vs after`
        ).toBeLessThanOrEqual(1);
      }
      await page.setViewportSize({ width: 1280, height: 900 });

      await page.getByLabel('Email address').fill(owner.email);
      await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
      await page.getByRole('button', { name: 'Sign In', exact: true }).click();
      await expect(page).toHaveURL(
        new RegExp(`^${baseURL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`)
      );
      await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
      expect((await page.request.get('/api/v1/users/me')).status()).toBe(200);
      await expectUiInvariants(page, {
        step: 'after signing in again and reloading',
        allowBodyFocus: true,
      });
    }
  );

  test(
    'a reload while the logout request is held shows the form and it is usable',
    { tag: ['@BUG-162.1'] },
    async ({ page, owner }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/');
      const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
      await expect(signOut).toBeVisible();

      const hold = await holdRequest(page, LOGOUT_PATTERN, 0, 'POST');
      try {
        await signOut.click();
        await hold.seen;
        await expect(signingOutHeading(page)).toBeFocused();
        await page.reload();
        await expect(page).toHaveURL(/\/login\/?$/);
        await expect(welcomeHeading(page)).toBeVisible();
        await expectLoginForm(page);
        await expect(signingOutHeading(page)).toHaveCount(0);

        await page.getByLabel('Email address').fill(owner.email);
        await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
        await expect(page.getByLabel('Email address')).toHaveValue(owner.email);
        await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeEnabled();
        await expectUiInvariants(page, {
          step: 'after reloading Login during a held sign-out',
          allowBodyFocus: true,
        });
      } finally {
        hold.released();
      }
    }
  );

  test(
    'reaching Login another way after staying at the unsaved-note prompt shows the form',
    { tag: ['@BUG-162.3'] },
    async ({ page, owner, baseURL }) => {
      void owner; // the fixture attaches the session cookie
      if (!baseURL) throw new Error('The real e2e baseURL is required');
      await page.setViewportSize({ width: 1280, height: 900 });
      const logoutRequests = watchLogoutRequests(page);
      // An ordinary user has earlier pages in history; the cancelled sign-out must not use them.
      await page.goto('/notes');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();
      await page.goto('/notes/new');
      const title = page.getByRole('textbox', { name: 'Note title' });
      await title.fill('Unsaved note kept at the prompt');
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Sign out with an unsaved note');
      await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(title).toHaveValue('Unsaved note kept at the prompt');
      expect(logoutRequests).toEqual([]);

      await expireSession(page.context(), baseURL);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page).toHaveURL(/\/login\/?$/);
      await expect(welcomeHeading(page)).toBeVisible();
      await expectLoginForm(page);
      await expect(signingOutHeading(page)).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after reaching Login by an expired session following Stay',
        allowBodyFocus: true,
      });
      await signInAndSettle(page, owner);
      expect(logoutRequests).toEqual([]);
    }
  );

  for (const dismissal of ['Stay', 'Escape'] as const) {
    test(
      `${dismissal} on the unsaved-note prompt cancels the sign-out; it is not sent later`,
      { tag: ['@BUG-162.5'] },
      async ({ page, owner, baseURL }) => {
        if (!baseURL) throw new Error('The real e2e baseURL is required');
        await page.setViewportSize({ width: 1280, height: 900 });
        const logoutRequests = watchLogoutRequests(page);
        // The first page of the tab, so the history has nothing before it.
        await page.goto('/notes/new');
        const title = page.getByRole('textbox', { name: 'Note title' });
        await title.fill('Unsaved note whose sign-out is cancelled');
        const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
        await signOut.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('Sign out with an unsaved note');
        if (dismissal === 'Stay') {
          await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
          await expect(dialog).toHaveCount(0);
        } else {
          await pressAndExpectFocus(page, 'Escape', signOut, {
            step: 'after Escape closes the unsaved-note sign-out prompt',
          });
          await expect(dialog).toHaveCount(0);
        }
        await expect(title).toHaveValue('Unsaved note whose sign-out is cancelled');

        await expireSession(page.context(), baseURL);
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(page).toHaveURL(/\/login\/?$/);
        await expect(welcomeHeading(page)).toBeVisible();
        await expectLoginForm(page);
        await expect(signingOutHeading(page)).toHaveCount(0);

        // Signing in and reloading settles the page; only then is "nothing was sent" meaningful.
        await signInAndSettle(page, owner);
        expect(logoutRequests).toEqual([]);
      }
    );
  }
  test(
    'signing in after a sign-out that failed on an expired session never shows Signing out or the old error',
    { tag: ['@BUG-162.6'] },
    async ({ page, owner, baseURL }) => {
      if (!baseURL) throw new Error('The real e2e baseURL is required');
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/notes');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
      ).toBeVisible();
      await page.goto('/tasks');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'All Tasks', exact: true })
      ).toBeVisible();

      await expireSession(page.context(), baseURL);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page).toHaveURL(/\/login\/?$/);
      await expect(welcomeHeading(page)).toBeVisible();
      await expectLoginForm(page);
      await expect(signingOutHeading(page)).toHaveCount(0);

      // The session check that follows the login is held, so the page between sign-in and Home is visible.
      const hold = await holdRequest(page, '**/api/v1/users/me', 0, 'GET');
      try {
        await page.getByLabel('Email address').fill(owner.email);
        await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
        await page.getByRole('button', { name: 'Sign In', exact: true }).click();
        await hold.seen;
        await expect(signingOutHeading(page)).toHaveCount(0);
        await expect(welcomeHeading(page)).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
      } finally {
        hold.released();
      }
      await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(signingOutHeading(page)).toHaveCount(0);
    }
  );
});
