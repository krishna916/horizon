import { test, expect } from '../support/fixtures';
import type { Page } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import { nextEmail } from '../support/users';

const BACK_CASES = [
  { path: '/', nextPath: '/today', label: 'Home', kind: 'home' },
  { path: '/today', nextPath: '/inbox', label: 'Today', kind: 'named' },
  { path: '/inbox', nextPath: '/settings', label: 'Inbox', kind: 'named' },
  { path: '/settings', nextPath: '/today', label: 'Settings', kind: 'named' },
] as const;

const VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 900 },
] as const;

function pageHeading(page: Page, item: (typeof BACK_CASES)[number]) {
  return item.kind === 'home'
    ? page.locator('main h1')
    : page.locator('main').getByRole('heading', { name: item.label, exact: true });
}

async function navigateFromShell(page: Page, label: string) {
  const link = page.getByRole('link', { name: label, exact: true }).first();
  if (await link.isVisible().catch(() => false)) {
    await link.click();
  } else {
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: label, exact: true }).click();
  }
}

async function signOut(page: Page) {
  const navigationTrigger = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await navigationTrigger.isVisible().catch(() => false)) {
    await navigationTrigger.click();
    await page
      .getByRole('dialog', { name: 'Navigation', exact: true })
      .getByRole('button', { name: 'Sign out', exact: true })
      .click();
  } else {
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/login$/);
}

for (const viewport of VIEWPORTS) {
  test(`browser Back focuses Home, Today, Inbox, and Settings headings at ${viewport.width}×${viewport.height}`, async ({
    owner,
    page,
  }) => {
    void owner;
    await page.setViewportSize(viewport);

    for (const item of BACK_CASES) {
      await page.goto(item.path);
      const targetHeading = pageHeading(page, item);
      await expect(targetHeading).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading ${item.label} at ${viewport.width}×${viewport.height}`,
        allowBodyFocus: true,
      });

      const nextLabel = item.nextPath === '/today' ? 'Today' : item.nextPath.slice(1);
      await navigateFromShell(page, nextLabel[0]!.toUpperCase() + nextLabel.slice(1));
      await expect(page).toHaveURL(new RegExp(`${item.nextPath.replace('/', '\\/')}$`));
      await expectUiInvariants(page, {
        step: `after navigating from ${item.label} to ${nextLabel}`,
      });

      // The current route's shared navigation link stays mounted; put focus on body to exercise
      // the history-return handoff when the browser Back action loses its active element.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await expect(page.locator('body')).toBeFocused();
      await page.goBack();
      await expect(page).toHaveURL(
        item.path === '/' ? /\/$/ : new RegExp(`${item.path.replace('/', '\\/')}$`)
      );
      await expect(targetHeading).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back to ${item.label} at ${viewport.width}×${viewport.height}`,
      });
    }
  });
}

test(
  'focuses Login and Register headings, then Home after signing in and registering',
  { tag: ['@BUG-144.18'] },
  async ({ owner, page }) => {
    await page.goto('/');
    const homeHeading = page.locator('main h1');
    await expect(homeHeading).toBeVisible();
    await expectUiInvariants(page, { step: 'initial Home page', allowBodyFocus: true });

    await signOut(page);
    const loginHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    await expect(loginHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after signing out to Login' });

    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(owner.email);
    const loginPassword = page.getByRole('textbox', { name: 'Password', exact: true });
    await loginPassword.fill(owner.password);
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: loginPassword,
      step: 'after submitting Login',
    });
    await expectUiInvariants(page, { step: 'after signing in to Home' });

    await signOut(page);
    await expect(loginHeading).toBeFocused();
    const createAccountLink = page.getByRole('link', { name: 'Create Account', exact: true });
    await createAccountLink.click();
    const registerHeading = page.getByRole('heading', { name: 'Create your account', exact: true });
    await expect(registerHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after opening Register' });

    const registrationPassword = owner.password;
    await page
      .getByRole('textbox', { name: 'Email Address', exact: true })
      .fill(nextEmail('page-focus-registration'));
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(registrationPassword);
    const confirmPassword = page.getByRole('textbox', { name: 'Confirm Password', exact: true });
    await confirmPassword.fill(registrationPassword);
    await page
      .getByRole('checkbox', { name: /I agree to the Terms of Service and Privacy Policy/ })
      .check();
    await expectUiInvariants(page, { step: 'after agreeing to Register terms' });
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: confirmPassword,
      step: 'after submitting Register',
    });
    await expectUiInvariants(page, { step: 'after registering to Home' });
  }
);
