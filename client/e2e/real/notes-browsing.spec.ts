import { randomUUID } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { holdRequest } from '../support/network';
import { loginUser, registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';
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
  await expectUiInvariants(page, {
    step: 'after signing out from the Notes sidebar',
    allowBodyFocus: true,
  });
  expect((await logoutResponse).ok()).toBe(true);
  expect((await page.request.get('/api/v1/users/me')).status()).toBe(401);
}

async function signInOnSameContext(page: Page, user: LoginCredentials): Promise<CurrentUser> {
  const sessionCookie = await loginUser(page.request, user.email, user.password);
  await page.context().addCookies([sessionCookie]);
  const currentUser = await readCurrentUser(page, user.email);
  await expectUiInvariants(page, {
    step: 'after verifying the replacement Notes session',
    allowBodyFocus: true,
  });
  return currentUser;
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
    await expectUiInvariants(page, {
      step: 'after opening an owned Note directly',
      allowBodyFocus: true,
    });

    await page.reload();
    await expectNoteVisible(page, title, body);
    await expectUiInvariants(page, {
      step: 'after reloading the owned Note',
      allowBodyFocus: true,
    });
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
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the Notes cards list',
      allowBodyFocus: true,
    });

    await cardLink.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    await expectNoteVisible(page, title, body);
    // known defect #144: the activated Note link unmounts after route change.
    await expectUiInvariants(page, {
      step: 'after opening the owned Note from its card',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(
      page.getByRole('list', { name: 'Notes cards' }).getByRole('link', { name: title })
    ).toBeVisible();
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the owned Note card list',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, {
      step: 'after opening the private Note as its owner',
      allowBodyFocus: true,
    });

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
      await expectUiInvariants(page, {
        step: 'while the other owner Note request is held',
        allowBodyFocus: true,
      });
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
    await expectUiInvariants(page, {
      step: 'after the other owner Note request returns 404',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
    await expect(page.getByText('Your notes will appear here.')).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(body, { exact: true })).toHaveCount(0);
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the empty Notes list',
      allowBodyFocus: true,
    });
  }
);

// Known defect #144: opening a Note from its card can leave focus on body after the route changes.
test.fail('moves focus off body after opening a Note from its card', async ({ api, page }) => {
  const title = uniqueTitle('Note link focus');
  const body = 'The Note opened from a card.';
  const created = await api.createNote({ title, content: textDocument(body) });

  await page.goto('/notes');
  const cardLink = page
    .getByRole('list', { name: 'Notes cards' })
    .getByRole('link', { name: title });
  await expect(cardLink).toBeVisible();
  await cardLink.click();
  await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
  await expectNoteVisible(page, title, body);
  expect(
    await page.evaluate(
      () => document.activeElement === document.body || document.activeElement === null
    )
  ).toBe(false);
});

test(
  'keeps the Notes view preference per user across reload, navigation, and account switch',
  { tag: ['@AC-70.7'] },
  async ({ api, browser, baseURL, page }) => {
    const title = uniqueTitle('View preference Note');
    await api.createNote({ title });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    const listButton = page.getByRole('button', { name: 'List', exact: true });
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening the Cards Notes view',
      allowBodyFocus: true,
    });

    await listButton.click();
    await expect(listButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Notes list' }).getByRole('link', { name: title })
    ).toBeVisible();
    await expectUiInvariants(page, { step: 'after selecting the List Notes view' });
    await page.reload();
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the List Notes view',
      allowBodyFocus: true,
    });

    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expectUiInvariants(page, { step: 'after opening Tasks from Notes' });
    await page.getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expectUiInvariants(page, { step: 'after returning to the List Notes view' });

    const other = await registerOtherUser(browser, baseURL, 'notes-view-preference-owner-b');
    await signOutFromSidebar(page);
    await signInOnSameContext(page, other);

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
    await expectUiInvariants(page, {
      step: 'after opening Notes as the replacement owner',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, {
      step: 'after opening Notes with blocked localStorage',
      allowBodyFocus: true,
    });

    await listButton.click();
    await expect(listButton).toHaveAttribute('aria-pressed', 'true');
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Notes list' }).getByRole('link', { name: title })
    ).toBeVisible();
    await expectUiInvariants(page, { step: 'after selecting List with blocked localStorage' });
    expect(pageErrors).toEqual([]);
  }
);
