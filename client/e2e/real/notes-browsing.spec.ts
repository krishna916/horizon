import { randomUUID } from 'node:crypto';
import type { Browser, Locator, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { holdRequest } from '../support/network';
import { loginUser, registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';
import { pressAndExpectFocus } from '../support/keyboard';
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
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
  await expectUiInvariants(page, {
    step: 'after signing out from the Notes sidebar',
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

async function expectFullyVisibleInMain(target: Locator) {
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const main = element.closest('main');
        if (!(main instanceof HTMLElement)) return false;
        const mainRect = main.getBoundingClientRect();
        const targetRect = element.getBoundingClientRect();
        return (
          targetRect.top >= mainRect.top + main.clientTop + 4 &&
          targetRect.bottom <= mainRect.top + main.clientTop + main.clientHeight - 4
        );
      })
    )
    .toBe(true);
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

    const cardLink = page
      .getByRole('list', { name: 'Notes cards' })
      .getByRole('link', { name: title });
    const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await backToNotes.focus();
    await pressAndExpectFocus(page, 'Enter', cardLink, {
      target: backToNotes,
      step: 'after returning to the Notes cards list',
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(cardLink).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after returning to the Notes cards list',
    });

    await pressAndExpectFocus(page, 'Enter', backToNotes, {
      target: cardLink,
      step: 'after opening the owned Note from its card',
    });
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    await expectNoteVisible(page, title, body);
    await expectUiInvariants(page, {
      step: 'after opening the owned Note from its card',
    });
    await pressAndExpectFocus(page, 'Enter', cardLink, {
      target: backToNotes,
      step: 'after returning to the owned Note card list',
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(
      page.getByRole('list', { name: 'Notes cards' }).getByRole('link', { name: title })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after returning to the owned Note card list',
    });
  }
);

test(
  'deep-linking to an owned Note leaves focus alone',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const created = await api.createNote({ title: uniqueTitle('Deep-linked Note') });
    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
    await expect(page.locator('body')).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after direct deep link to an owned Note',
      allowBodyFocus: true,
    });
  }
);

test(
  'reloading an owned Note leaves focus alone',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const created = await api.createNote({ title: uniqueTitle('Reloaded Note') });
    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
    await expect(page.locator('body')).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reloading an owned Note',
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

    const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
    const notesHeading = page.getByRole('heading', { name: 'Notes', level: 1 });
    await backToNotes.focus();
    await pressAndExpectFocus(page, 'Enter', notesHeading, {
      target: backToNotes,
      step: 'after returning to the empty Notes list',
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
    await expect(page.getByText('Your notes will appear here.')).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(body, { exact: true })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after returning to the empty Notes list',
    });
  }
);

test('opening a Note from its card focuses Back to Notes', async ({ api, page }) => {
  const title = uniqueTitle('Note link focus');
  const body = 'The Note opened from a card.';
  const created = await api.createNote({ title, content: textDocument(body) });

  await page.goto('/notes');
  const cardLink = page
    .getByRole('list', { name: 'Notes cards' })
    .getByRole('link', { name: title });
  await expect(cardLink).toBeVisible();
  const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
  await cardLink.focus();
  await pressAndExpectFocus(page, 'Enter', backToNotes, {
    target: cardLink,
    step: 'after opening a Note from its card',
  });
  await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
  await expectNoteVisible(page, title, body);
  await expectUiInvariants(page, { step: 'after opening a Note from its card' });
  await expect(backToNotes).toBeFocused();
});

test(
  'BUG-144.17 opens Notes targets and returns to the exact card across sizes and views',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    for (const viewport of [
      { width: 390, height: 800 },
      { width: 1280, height: 900 },
    ]) {
      for (const view of ['Cards', 'List'] as const) {
        const title = uniqueTitle(`Page focus ${viewport.width} ${view}`);
        const created = await api.createNote({ title, content: textDocument('Focus test body.') });
        await page.setViewportSize(viewport);
        await page.goto('/notes');
        await expectUiInvariants(page, {
          step: `after direct navigation to Notes at ${viewport.width}x${viewport.height}`,
          allowBodyFocus: true,
        });

        const viewButton = page.getByRole('button', { name: view, exact: true });
        await viewButton.focus();
        await pressAndExpectFocus(page, 'Enter', viewButton, {
          target: viewButton,
          step: `after selecting ${view} at ${viewport.width}x${viewport.height}`,
        });
        const list = page.getByRole('list', {
          name: view === 'Cards' ? 'Notes cards' : 'Notes list',
        });
        const noteLink = list.locator(`[data-note-id="${created.id}"] a[href]`);
        const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });

        await expect(noteLink).toBeVisible();
        await noteLink.focus();
        await pressAndExpectFocus(page, 'Enter', backToNotes, {
          target: noteLink,
          step: `after opening a ${view} Note at ${viewport.width}x${viewport.height}`,
        });
        await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
        await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
        await expectUiInvariants(page, {
          step: `after opening the Note from ${view} at ${viewport.width}x${viewport.height}`,
        });

        await pressAndExpectFocus(page, 'Enter', noteLink, {
          target: backToNotes,
          step: `after returning to the ${view} Note at ${viewport.width}x${viewport.height}`,
        });
        await expect(noteLink).toBeVisible();
        await expectUiInvariants(page, {
          step: `after returning to the ${view} Note at ${viewport.width}x${viewport.height}`,
        });

        await pressAndExpectFocus(page, 'Enter', backToNotes, {
          target: noteLink,
          step: `after reopening the ${view} Note before browser history at ${viewport.width}x${viewport.height}`,
        });
        await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
        await page.goBack();
        await expect(page).toHaveURL(/\/notes\/?$/);
        await expect(noteLink).toBeFocused();
        await expectUiInvariants(page, {
          step: `after browser Back to the ${view} Note at ${viewport.width}x${viewport.height}`,
        });
        await page.goForward();
        await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
        await expect(backToNotes).toBeFocused();
        await page.goBack();
        await expect(noteLink).toBeFocused();
      }
    }
  }
);

test(
  'BUG-144.17 and AC-71.10 keep focus and typed spaces in the New note title across first-save promotion',
  { tag: ['@BUG-144.17', '@AC-71.10'] },
  async ({ api, page }) => {
    for (const viewport of [
      { width: 390, height: 800 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/notes');
      await expectUiInvariants(page, {
        step: `before creating a Note at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      const newNote = page.getByRole('link', { name: 'New note', exact: true });
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await newNote.focus();
      await pressAndExpectFocus(page, 'Enter', title, {
        target: newNote,
        step: `after opening New note at ${viewport.width}x${viewport.height}`,
      });
      await page.keyboard.type('First ');
      await expect(page).toHaveURL(/\/notes\/[1-9]\d*$/);
      await expect(title).toBeFocused();
      await expect(title).toHaveValue('First ');
      await page.keyboard.type('words');
      await expect(title).toHaveValue('First words');
      const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
      expect(Number.isSafeInteger(noteId)).toBe(true);
      await expect.poll(async () => (await api.getNote(noteId)).note?.title).toBe('First words');
      await expectUiInvariants(page, {
        step: `after typing through Note promotion at ${viewport.width}x${viewport.height}`,
      });
    }
  }
);

test(
  'BUG-144.17 restores focus to a Note card with its outline visible after a scrolled return',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const seeded = await Promise.all(
      Array.from({ length: 18 }, (_, index) =>
        api.createNote({ title: uniqueTitle(`Scrolled Note ${index}`) })
      )
    );
    const lastNote = seeded.at(-1);
    if (!lastNote) throw new Error('The final seeded Note is required');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/notes');
    const list = page.getByRole('list', { name: 'Notes cards' });
    const noteLink = list.locator(`[data-note-id="${lastNote.id}"] a[href]`);
    await expect(noteLink).toBeVisible();
    await noteLink.scrollIntoViewIfNeeded();
    const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await noteLink.focus();
    await pressAndExpectFocus(page, 'Enter', backToNotes, { target: noteLink });
    await pressAndExpectFocus(page, 'Enter', noteLink, { target: backToNotes });
    await expect(noteLink).toBeInViewport({ ratio: 1 });
    await expect(noteLink).toBeFocused();
    await expectFullyVisibleInMain(noteLink);
    await expectUiInvariants(page, { step: 'after returning to a scrolled Note card' });
  }
);

test(
  'BUG-144.17 keeps focus on the Note card when browser Back immediately returns from the editor',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Immediate Note return');
    const note = await api.createNote({ title });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/notes');
    const noteLink = page.locator(`[data-note-id="${note.id}"] a[href]`);
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('input[aria-label="Note title"]')) return;
        observer.disconnect();
        document.documentElement.dataset.immediateNoteBackTriggered = 'true';
        window.history.back();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });

    await noteLink.focus();
    await pressAndExpectFocus(page, 'Enter', noteLink, {
      target: noteLink,
      step: 'after the Note title mounts and browser Back immediately returns to the list',
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.immediateNoteBackTriggered === 'true')
      )
      .toBe(true);
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(noteLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after browser Back immediately returns from the Note editor',
    });
  }
);

test(
  'BUG-144.17 returns to the Notes heading when the open Note leaves the active collection',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const archivedTitle = uniqueTitle('Archived while open');
    await api.createNote({ title: uniqueTitle('Remaining active Note') });
    const created = await api.createNote({ title: archivedTitle });
    await page.goto('/notes');
    const card = page.locator(`[data-note-id="${created.id}"]`);
    const cardLink = card.locator('a[href]');
    const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await cardLink.focus();
    await pressAndExpectFocus(page, 'Enter', backToNotes, { target: cardLink });

    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    await expect
      .poll(async () => (await api.getNote(created.id)).note?.archivedAt)
      .toEqual(expect.any(String));

    const notesHeading = page.getByRole('heading', { name: 'Notes', level: 1 });
    await backToNotes.focus();
    await pressAndExpectFocus(page, 'Enter', notesHeading, {
      target: backToNotes,
      step: 'after returning from a Note that left the Active collection',
    });
    await expect(cardLink).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after returning from a Note that left the Active collection',
    });
  }
);

test(
  'BUG-144.17 returns from editor Trash to the first collection control by keyboard',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    for (const viewport of [
      { width: 390, height: 800 },
      { width: 1280, height: 900 },
    ]) {
      const trashTitle = uniqueTitle(`Trash from editor ${viewport.width}`);
      const created = await api.createNote({ title: trashTitle });
      await api.createNote({ title: uniqueTitle(`Keep after Trash ${viewport.width}`) });
      await page.setViewportSize(viewport);
      await page.goto('/notes');
      const cardLink = page.locator(`[data-note-id="${created.id}"] a[href]`);
      const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
      await cardLink.focus();
      await pressAndExpectFocus(page, 'Enter', backToNotes, {
        target: cardLink,
        step: `after opening a Note for Trash at ${viewport.width}x${viewport.height}`,
      });

      const moreActions = page.getByRole('button', {
        name: `More actions for ${trashTitle}`,
        exact: true,
      });
      const moveToTrashMenuItem = page.getByRole('menuitem', {
        name: 'Move to Trash',
        exact: true,
      });
      await moreActions.focus();
      await pressAndExpectFocus(page, 'Enter', moveToTrashMenuItem, {
        target: moreActions,
        step: `after opening Note actions at ${viewport.width}x${viewport.height}`,
      });
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      await pressAndExpectFocus(page, 'Enter', cancel, {
        target: moveToTrashMenuItem,
        step: `after opening the Note Trash dialog at ${viewport.width}x${viewport.height}`,
      });
      const confirmButton = page.getByRole('button', { name: /^(Move to Trash|Moving…)$/ });
      await pressAndExpectFocus(page, 'Tab', confirmButton, {
        target: cancel,
        step: `after tabbing to confirm Note Trash at ${viewport.width}x${viewport.height}`,
      });
      const firstCollectionButton = page.locator('[data-note-collection-controls] button').first();
      await pressAndExpectFocus(page, 'Enter', firstCollectionButton, {
        target: confirmButton,
        step: `after moving a Note to Trash at ${viewport.width}x${viewport.height}`,
      });
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(firstCollectionButton).toBeVisible();
      await expectUiInvariants(page, {
        step: `after returning from editor Trash at ${viewport.width}x${viewport.height}`,
      });
    }
  }
);

test(
  'BUG-144.17 returns from editor Trash to the first collection control when the collection is empty',
  { tag: ['@BUG-144.17'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Final Note moved to Trash');
    const created = await api.createNote({ title });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/notes');
    const noteLink = page.locator(`[data-note-id="${created.id}"] a[href]`);
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await noteLink.focus();
    await pressAndExpectFocus(page, 'Enter', back, { target: noteLink });

    const moreActions = page.getByRole('button', {
      name: `More actions for ${title}`,
      exact: true,
    });
    const moveToTrash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await moreActions.focus();
    await pressAndExpectFocus(page, 'Enter', moveToTrash, { target: moreActions });

    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    const confirm = page.getByRole('button', { name: /^(Move to Trash|Moving…)$/ });
    const firstCollectionButton = page.locator('[data-note-collection-controls] button').first();
    await pressAndExpectFocus(page, 'Enter', cancel, { target: moveToTrash });
    await pressAndExpectFocus(page, 'Tab', confirm, { target: cancel });
    await pressAndExpectFocus(page, 'Enter', firstCollectionButton, { target: confirm });
    await expect(noteLink).toHaveCount(0);
    await expect(firstCollectionButton).toBeVisible();
    await expectUiInvariants(page, { step: 'after moving the final Note to Trash' });
  }
);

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
