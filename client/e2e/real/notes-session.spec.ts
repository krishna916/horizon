import { request as playwrightRequest } from '@playwright/test';
import { createApi } from '../support/api';
import { expect, test, type Owner } from '../support/fixtures';
import { loginUser } from '../support/users';

function watchWrites(page: import('@playwright/test').Page, noteId: number) {
  const counts = { patches: 0, logouts: 0 };
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PATCH' && path === `/api/v1/notes/${noteId}`) {
      counts.patches += 1;
    }
    if (request.method() === 'POST' && path === '/api/v1/auth/logout') {
      counts.logouts += 1;
    }
  });
  return counts;
}

function isNotePatch(response: import('@playwright/test').Response, noteId: number) {
  return (
    new URL(response.url()).pathname === `/api/v1/notes/${noteId}` &&
    response.request().method() === 'PATCH'
  );
}

async function signInThroughUi(
  page: import('@playwright/test').Page,
  owner: Owner
): Promise<void> {
  await page.getByLabel('Email address').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function readNoteWithFreshOwnerSession(
  noteId: number,
  owner: Owner,
  baseURL: string | undefined
) {
  if (!baseURL) throw new Error('The real e2e baseURL is required to create a fresh owner session');
  const context = await playwrightRequest.newContext({ baseURL });
  try {
    await loginUser(context, owner.email, owner.password);
    return await createApi(context).getNote(noteId);
  } finally {
    await context.dispose();
  }
}

function noteText(content: unknown): string {
  if (typeof content !== 'object' || content === null) return '';
  const node = content as { text?: unknown; content?: unknown };
  const ownText = typeof node.text === 'string' ? node.text : '';
  const children = Array.isArray(node.content) ? node.content.map(noteText).join('') : '';
  return ownText + children;
}

function textDocument(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

test(
  'keeps an unsent saved-Note edit open during sign out without sending writes',
  { tag: ['@BUG-87.1', '@BUG-87.2'] },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Saved before sign out' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Saved before sign out');
    const counts = watchWrites(page, seeded.id);

    await page.clock.install();
    await title.fill('Unsaved title edit');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sign out with an unsaved note');
    await expect(page).not.toHaveURL(/\/login$/);
    await page.clock.fastForward(1_100);
    expect(counts.patches).toBe(0);
    expect(counts.logouts).toBe(0);
  }
);

test('discards an unsent saved-Note edit before signing out', { tag: ['@BUG-87.3'] }, async ({
  page,
  api,
  owner,
  baseURL,
}) => {
  const seeded = await api.createNote({ title: 'Original saved title' });
  await page.goto(`/notes/${seeded.id}`);
  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toHaveValue('Original saved title');
  const counts = watchWrites(page, seeded.id);

  await page.clock.install();
  await title.fill('Discard this unsent title');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Sign out with an unsaved note');
  await page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(() => counts.logouts).toBe(1);
  expect(counts.patches).toBe(0);
  await signInThroughUi(page, owner);
  await page.goto(`/notes/${seeded.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Original saved title'
  );

  const persisted = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
  expect(persisted.status).toBe(200);
  expect(persisted.note?.title).toBe('Original saved title');
  expect(counts.patches).toBe(0);
});

test('Stay resumes the pending Note autosave', { tag: ['@BUG-87.4'] }, async ({ page, api }) => {
  const seeded = await api.createNote({ title: 'Before staying' });
  await page.goto(`/notes/${seeded.id}`);
  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toHaveValue('Before staying');
  const counts = watchWrites(page, seeded.id);

  await page.clock.install();
  await title.fill('Saved after Stay');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('unsent changes');
  await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(dialog).toBeHidden();

  const saveResponse = page.waitForResponse((response) => isNotePatch(response, seeded.id));
  await page.clock.fastForward(1_100);
  expect((await saveResponse).status()).toBe(200);
  expect(counts.patches).toBe(1);
  expect((await api.getNote(seeded.id)).note?.title).toBe('Saved after Stay');
  expect(counts.logouts).toBe(0);
});

test('waits for a real Note save response before signing out', { tag: ['@BUG-87.4'] }, async ({
  page,
  api,
  owner,
  baseURL,
}) => {
  const seeded = await api.createNote({ title: 'Before waiting' });
  await page.goto(`/notes/${seeded.id}`);
  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toHaveValue('Before waiting');
  const counts = watchWrites(page, seeded.id);

  await page.clock.install();
  const patchPattern = new RegExp(`/api/v1/notes/${seeded.id}(?:\\?.*)?$`);
  let releasePatch!: () => void;
  let resolvePatchSeen!: () => void;
  let patchWasHeld = false;
  const patchGate = new Promise<void>((resolve) => {
    releasePatch = resolve;
  });
  const patchSeen = new Promise<void>((resolve) => {
    resolvePatchSeen = resolve;
  });
  await page.route(patchPattern, async (route) => {
    if (route.request().method() !== 'PATCH' || patchWasHeld) {
      await route.continue();
      return;
    }
    patchWasHeld = true;
    resolvePatchSeen();
    await patchGate;
    await route.continue();
  });
  try {
    await title.fill('Saved before sign out');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('unsent changes');
    const saveResponse = page.waitForResponse((response) => isNotePatch(response, seeded.id));
    await dialog.getByRole('button', { name: 'Wait for save and sign out' }).click();
    await patchSeen;
    expect(counts.patches).toBe(1);
    expect(counts.logouts).toBe(0);
    await expect(page).not.toHaveURL(/\/login$/);

    releasePatch();
    expect((await saveResponse).status()).toBe(200);
    await page.waitForURL(/\/login$/);
    await expect.poll(() => counts.logouts).toBe(1);
  } finally {
    releasePatch();
  }

  await signInThroughUi(page, owner);
  await page.goto(`/notes/${seeded.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Saved before sign out'
  );
  const persisted = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
  expect(persisted.status).toBe(200);
  expect(persisted.note?.title).toBe('Saved before sign out');
});

test('discards an unsent rich-text body on sign out and keeps the new-Note sign-out prompt', {
  tag: ['@BUG-87.6'],
}, async ({ page, api, owner, baseURL }) => {
  const seeded = await api.createNote({
    title: 'Saved body note',
    content: textDocument('Original body'),
  });
  await page.goto(`/notes/${seeded.id}`);
  const editor = page.getByLabel('Note content editor');
  await expect(editor).toContainText('Original body');
  const counts = watchWrites(page, seeded.id);

  await page.clock.install();
  await editor.click();
  await page.keyboard.type(' unsent body change');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Sign out with an unsaved note');
  await page.clock.fastForward(1_100);
  expect(counts.patches).toBe(0);
  expect(counts.logouts).toBe(0);
  await page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(() => counts.logouts).toBe(1);

  await signInThroughUi(page, owner);
  await page.goto(`/notes/${seeded.id}`);
  await expect(page.getByLabel('Note content editor')).toContainText('Original body');
  const persisted = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
  expect(persisted.status).toBe(200);
  expect(noteText(persisted.note?.content)).toBe('Original body');
  expect(counts.patches).toBe(0);

  await page.goto('/notes/new');
  const newTitle = page.getByRole('textbox', { name: 'Note title' });
  await newTitle.fill('Unsaved new Note');
  await page.getByRole('button', { name: 'Sign out' }).click();
  const newNoteDialog = page.getByRole('dialog');
  await expect(newNoteDialog).toContainText('Sign out with an unsaved note');
  await expect(
    newNoteDialog.getByRole('button', { name: 'Discard unsent changes and sign out' })
  ).toBeVisible();
  await newNoteDialog.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(newTitle).toHaveValue('Unsaved new Note');
});
