import { randomUUID } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { holdRequest } from '../support/network';
import { loginUser, registerUser } from '../support/users';
import type { Owner } from '../support/fixtures';

type LoginCredentials = Pick<Owner, 'email' | 'password'>;

interface CurrentUser {
  id: number;
  email: string;
}

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function registerOtherUser(
  browser: Browser,
  baseURL: string | undefined,
  label: string
): Promise<LoginCredentials> {
  if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');
  const context = await browser.newContext({ baseURL });
  try {
    const { email, password } = await registerUser(context.request, { label });
    return { email, password };
  } finally {
    await context.close();
  }
}

async function readCurrentUser(page: Page, expectedEmail: string): Promise<CurrentUser> {
  const response = await page.request.get('/api/v1/users/me');
  expect(response.status()).toBe(200);
  const currentUser = (await response.json()) as CurrentUser;
  expect(currentUser.email).toBe(expectedEmail);
  expect(Number.isSafeInteger(currentUser.id)).toBe(true);
  expect(currentUser.id).toBeGreaterThan(0);
  return currentUser;
}

async function signOutFromSidebar(page: Page): Promise<void> {
  const logoutResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/auth/logout' &&
      response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\/?$/);
  expect((await logoutResponse).ok()).toBe(true);
  expect((await page.request.get('/api/v1/users/me')).status()).toBe(401);
}

async function signInOnSameContext(page: Page, user: LoginCredentials): Promise<CurrentUser> {
  const sessionCookie = await loginUser(page.request, user.email, user.password);
  await page.context().addCookies([sessionCookie]);
  return readCurrentUser(page, user.email);
}

function viewPreferenceKey(userId: number): string {
  // This matches viewPreference.storageKey in client/src/note/viewPreference.ts:3-5.
  return `horizon:notes:view:${userId}`;
}

async function expectNoteVisible(page: Page, title: string, body: string): Promise<void> {
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
  await expect(page.getByText(body, { exact: true })).toBeVisible();
}

test(
  'opens an owned Note directly and from the browser, preserving it across reload and back navigation',
  { tag: ['@AC-70.2'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Directly opened Note');
    const body = 'A persisted Note body shown in the full-page editor.';
    const created = await api.createNote({ title, content: textDocument(body) });

    await page.goto(`/notes/${created.id}`);
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    await expectNoteVisible(page, title, body);

    await page.reload();
    await expectNoteVisible(page, title, body);
    const persisted = await api.getNote(created.id);
    expect(persisted.status).toBe(200);
    expect(persisted.note?.title).toBe(title);
    expect(persisted.note?.content).toEqual(textDocument(body));

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    const cardLink = page
      .getByRole('list', { name: 'Notes cards' })
      .getByRole('link', { name: title });
    await expect(cardLink).toBeVisible();

    await cardLink.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    await expectNoteVisible(page, title, body);
    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(
      page.getByRole('list', { name: 'Notes cards' }).getByRole('link', { name: title })
    ).toBeVisible();
  }
);

test(
  'hides a previous owner’s Note while its real request is held and after the 404',
  { tag: ['@AC-70.3'] },
  async ({ api, browser, baseURL, page }) => {
    const title = uniqueTitle('Private owner A Note');
    const body = 'Private body that owner B must never see.';
    const note = await api.createNote({ title, content: textDocument(body) });
    await page.goto(`/notes/${note.id}`);
    await expectNoteVisible(page, title, body);

    const other = await registerOtherUser(browser, baseURL, 'notes-browsing-owner-b');
    await signOutFromSidebar(page);
    await signInOnSameContext(page, other);

    const detailPath = `/api/v1/notes/${note.id}`;
    const hold = await holdRequest(page, new RegExp(`${detailPath}(?:\\?.*)?$`));
    const detailResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === detailPath && response.request().method() === 'GET'
    );
    try {
      await page.goto(`/notes/${note.id}`);
      await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
      await hold.seen;
      await expect(page.getByText('Loading note…')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveCount(0);
      await expect(page.getByText(title, { exact: true })).toHaveCount(0);
      await expect(page.getByText(body, { exact: true })).toHaveCount(0);

      hold.released();
      expect((await detailResponse).status()).toBe(404);
    } finally {
      hold.released();
    }

    await expect(page.getByRole('heading', { name: 'Note unavailable' })).toBeVisible();
    await expect(page.getByText('This note is unavailable.', { exact: true })).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(body, { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
    await expect(page.getByText('Your notes will appear here.')).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(body, { exact: true })).toHaveCount(0);
  }
);

test(
  'keeps the Notes view preference per user across reload, navigation, and account switch',
  { tag: ['@AC-70.7'] },
  async ({ api, browser, baseURL, owner, page }) => {
    const title = uniqueTitle('View preference Note');
    await api.createNote({ title });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    const listButton = page.getByRole('button', { name: 'List', exact: true });
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();

    const ownerIdentity = await readCurrentUser(page, owner.email);
    const ownerPreferenceKey = viewPreferenceKey(ownerIdentity.id);
    expect(await page.evaluate((key) => localStorage.getItem(key), ownerPreferenceKey)).toBeNull();
    await listButton.click();
    await expect(listButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Notes list' }).getByRole('link', { name: title })
    ).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), ownerPreferenceKey)).toBe(
      'list'
    );

    await page.reload();
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();

    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await page.getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    const other = await registerOtherUser(browser, baseURL, 'notes-view-preference-owner-b');
    await signOutFromSidebar(page);
    const otherIdentity = await signInOnSameContext(page, other);
    const otherPreferenceKey = viewPreferenceKey(otherIdentity.id);
    expect(await page.evaluate((key) => localStorage.getItem(key), ownerPreferenceKey)).toBe(
      'list'
    );
    expect(await page.evaluate((key) => localStorage.getItem(key), otherPreferenceKey)).toBeNull();

    await page.goto('/notes');
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('button', { name: 'Cards', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  }
);

test(
  'uses the Cards and List controls when localStorage access throws',
  { tag: ['@AC-70.7'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Blocked storage Note');
    await api.createNote({ title });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.addInitScript(() => {
      const blocked = () => {
        throw new DOMException('localStorage is blocked', 'SecurityError');
      };
      const originalGetItem = Storage.prototype.getItem;
      const originalSetItem = Storage.prototype.setItem;
      Object.defineProperty(Storage.prototype, 'getItem', {
        configurable: true,
        value: function (this: Storage, key: string) {
          if (this === window.localStorage) blocked();
          return originalGetItem.call(this, key);
        },
      });
      Object.defineProperty(Storage.prototype, 'setItem', {
        configurable: true,
        value: function (this: Storage, key: string, value: string) {
          if (this === window.localStorage) blocked();
          originalSetItem.call(this, key, value);
        },
      });
    });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    const listButton = page.getByRole('button', { name: 'List', exact: true });
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();

    await listButton.click();
    await expect(listButton).toHaveAttribute('aria-pressed', 'true');
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Notes list' }).getByRole('link', { name: title })
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  }
);
