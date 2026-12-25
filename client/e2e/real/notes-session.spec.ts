import { request as playwrightRequest } from '@playwright/test';
import { createApi } from '../support/api';
import { expect, test, type Owner } from '../support/fixtures';
import { settleRequests } from '../support/network';
import { expireSession } from '../support/session';
import { loginUser, registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';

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
  owner: Owner,
  options: { clockControlled?: boolean } = {}
): Promise<void> {
  await page.getByLabel('Email address').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password' }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  // A changed URL can precede the rendered shell; wait for in-app navigation to be usable.
  await expect(page.getByRole('link', { name: 'Notes', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeFocused();
  await expectUiInvariants(page, {
    step: 'after signing in through the UI',
    clockControlled: options.clockControlled,
  });
}

async function navigateToNotesWorkspace(
  page: import('@playwright/test').Page,
  options: { clockControlled?: boolean } = {}
): Promise<void> {
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(page).toHaveURL(/\/notes\/?$/);
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
  ).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after opening Notes workspace',
    clockControlled: options.clockControlled,
  });
}

async function installAndPauseClock(page: import('@playwright/test').Page): Promise<void> {
  await page.clock.install();
  const pauseAt = await page.evaluate(() => Date.now() + 1_000);
  await page.clock.pauseAt(pauseAt);
}

async function resumeRecoveredDraft(
  page: import('@playwright/test').Page,
  options: { clockControlled?: boolean } = {}
): Promise<void> {
  await navigateToNotesWorkspace(page, options);
  await expect(page.getByText('You have an unsaved note draft.')).toBeVisible();
  await page.getByRole('link', { name: 'Resume unsaved note' }).click();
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
    await expectUiInvariants(page, {
      step: 'after opening saved Note before sign out',
      allowBodyFocus: true,
    });
    const counts = watchWrites(page, seeded.id);

    await page.clock.install();
    await title.fill('Unsaved title edit');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sign out with an unsaved note');
    await expect(page).not.toHaveURL(/\/login$/);
    await expectUiInvariants(page, {
      step: 'after opening unsaved Note sign-out guard',
      clockControlled: true,
    });
    await page.clock.fastForward(1_100);
    await settleRequests(page);
    expect(counts.patches).toBe(0);
    expect(counts.logouts).toBe(0);
  }
);

test(
  'discards an unsent saved-Note edit before signing out',
  { tag: ['@BUG-87.3'] },
  async ({ page, api, owner, baseURL }) => {
    const seeded = await api.createNote({ title: 'Original saved title' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Original saved title');
    await expectUiInvariants(page, {
      step: 'after opening saved Note before discarding sign out',
      allowBodyFocus: true,
    });
    const counts = watchWrites(page, seeded.id);

    await page.clock.install();
    await title.fill('Discard this unsent title');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Sign out with an unsaved note');
    await page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click();

    await expect(page).toHaveURL(/\/login$/);
    await expect.poll(() => counts.logouts).toBe(1);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after signing out with unsaved Note changes',
      clockControlled: true,
    });
    expect(counts.patches).toBe(0);
    await signInThroughUi(page, owner, { clockControlled: true });
    await page.goto(`/notes/${seeded.id}`);
    const reloadedTitle = page.getByRole('textbox', { name: 'Note title' });
    await expect(reloadedTitle).toHaveValue('Original saved title');
    await expectUiInvariants(page, {
      step: 'after reloading Note after sign in',
      allowBodyFocus: true,
      clockControlled: true,
    });

    const persisted = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
    expect(persisted.status).toBe(200);
    expect(persisted.note?.title).toBe('Original saved title');
    expect(counts.patches).toBe(0);
  }
);

test('Stay resumes the pending Note autosave', { tag: ['@BUG-87.4'] }, async ({ page, api }) => {
  const seeded = await api.createNote({ title: 'Before staying' });
  await page.goto(`/notes/${seeded.id}`);
  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toHaveValue('Before staying');
  await expectUiInvariants(page, {
    step: 'after opening saved Note before Stay',
    allowBodyFocus: true,
  });
  const counts = watchWrites(page, seeded.id);

  await page.clock.install();
  await title.fill('Saved after Stay');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('unsent changes');
  await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expectUiInvariants(page, { step: 'after staying in Note editor', clockControlled: true });

  const saveResponse = page.waitForResponse((response) => isNotePatch(response, seeded.id));
  await page.clock.fastForward(1_100);
  expect((await saveResponse).status()).toBe(200);
  expect(counts.patches).toBe(1);
  expect((await api.getNote(seeded.id)).note?.title).toBe('Saved after Stay');
  expect(counts.logouts).toBe(0);
});

test(
  'waits for a real Note save response before signing out',
  { tag: ['@BUG-87.4'] },
  async ({ page, api, owner, baseURL }) => {
    const seeded = await api.createNote({ title: 'Before waiting' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Before waiting');
    await expectUiInvariants(page, {
      step: 'after opening saved Note before waiting to sign out',
      allowBodyFocus: true,
    });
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
      await expectUiInvariants(page, {
        step: 'after opening save-before-sign-out guard',
        clockControlled: true,
      });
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
      await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after saved Note sign out completed',
        clockControlled: true,
      });
    } finally {
      releasePatch();
    }

    await signInThroughUi(page, owner, { clockControlled: true });
    await page.goto(`/notes/${seeded.id}`);
    const reloadedTitle = page.getByRole('textbox', { name: 'Note title' });
    await expect(reloadedTitle).toHaveValue('Saved before sign out');
    await expectUiInvariants(page, {
      step: 'after verifying saved Note after sign in',
      allowBodyFocus: true,
      clockControlled: true,
    });
    const persisted = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
    expect(persisted.status).toBe(200);
    expect(persisted.note?.title).toBe('Saved before sign out');
  }
);

test(
  'discards an unsent rich-text body on sign out and keeps the new-Note sign-out prompt',
  {
    tag: ['@BUG-87.6'],
  },
  async ({ page, api, owner, baseURL }) => {
    const seeded = await api.createNote({
      title: 'Saved body note',
      content: textDocument('Original body'),
    });
    await page.goto(`/notes/${seeded.id}`);
    const editor = page.getByLabel('Note content editor');
    await expect(editor).toContainText('Original body');
    await expectUiInvariants(page, {
      step: 'after opening Note body before sign out',
      allowBodyFocus: true,
    });
    const counts = watchWrites(page, seeded.id);

    await page.clock.install();
    await editor.click();
    await page.keyboard.type(' unsent body change');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Sign out with an unsaved note');
    await expectUiInvariants(page, {
      step: 'after opening body-edit sign-out guard',
      clockControlled: true,
    });
    await page.clock.fastForward(1_100);
    await settleRequests(page);
    expect(counts.patches).toBe(0);
    expect(counts.logouts).toBe(0);
    await page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect.poll(() => counts.logouts).toBe(1);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after discarding Note body changes on sign out',
      clockControlled: true,
    });

    await signInThroughUi(page, owner, { clockControlled: true });
    await page.goto(`/notes/${seeded.id}`);
    const reloadedEditor = page.getByLabel('Note content editor');
    await expect(reloadedEditor).toContainText('Original body');
    await expectUiInvariants(page, {
      step: 'after reloading Note body after sign in',
      allowBodyFocus: true,
      clockControlled: true,
    });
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
    await expectUiInvariants(page, {
      step: 'after opening new Note sign-out guard',
      clockControlled: true,
    });
    await newNoteDialog.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(newTitle).toHaveValue('Unsaved new Note');
    await expectUiInvariants(page, {
      step: 'after staying in new Note editor',
      clockControlled: true,
    });
  }
);

// #71 keeps unsaved drafts in memory only, so these tests must not reload after a draft exists.
test(
  'restores and saves a saved-Note draft after session expiry for the same owner',
  {
    tag: ['@AC-71.8'],
  },
  async ({ page, api, owner, baseURL }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
    const seeded = await api.createNote({ title: 'Original title' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Original title');
    await expectUiInvariants(page, {
      step: 'after opening Note before same-owner session expiry',
      allowBodyFocus: true,
    });

    await installAndPauseClock(page);
    const rejectedPatch = page.waitForResponse((response) => isNotePatch(response, seeded.id));
    await title.fill('Recovered title');
    await expireSession(page.context(), baseURL);
    await page.clock.fastForward(1_100);
    expect((await rejectedPatch).status()).toBe(401);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after same-owner session expired',
      clockControlled: true,
    });
    await page.clock.resume();

    await signInThroughUi(page, owner, { clockControlled: true });
    const savedPatch = page.waitForResponse((response) => isNotePatch(response, seeded.id));
    await resumeRecoveredDraft(page, { clockControlled: true });
    await expect(title).toHaveValue('Recovered title');
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after resuming saved Note draft',
      clockControlled: true,
    });
    expect((await savedPatch).status()).toBe(200);
    const pageApi = createApi(page.request);
    await expect
      .poll(async () => (await pageApi.getNote(seeded.id)).note?.title)
      .toBe('Recovered title');
  }
);

test(
  'does not expose an expired owner draft or Note to a different owner',
  {
    tag: ['@AC-71.8'],
  },
  async ({ page, api, owner, request, baseURL }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
    const seeded = await api.createNote({ title: 'Original title' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Original title');
    await expectUiInvariants(page, {
      step: 'after opening Note before other-owner session expiry',
      allowBodyFocus: true,
    });

    await installAndPauseClock(page);
    const rejectedPatch = page.waitForResponse((response) => isNotePatch(response, seeded.id));
    await title.fill('Recovered title');
    await expireSession(page.context(), baseURL);
    await page.clock.fastForward(1_100);
    expect((await rejectedPatch).status()).toBe(401);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after other-owner session expired',
      clockControlled: true,
    });
    await page.clock.resume();

    const otherOwner = await registerUser(request, { label: 'session-recovery-other-owner' });
    await signInThroughUi(page, otherOwner, { clockControlled: true });
    await navigateToNotesWorkspace(page, { clockControlled: true });
    await expect(page.getByText('You have an unsaved note draft.')).toHaveCount(0);
    await expect(page.getByText('Recovered title')).toHaveCount(0);
    await expect(page.getByText('No active notes yet')).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after verifying other owner sees no private draft',
      clockControlled: true,
    });

    const listResponse = await page.request.get('/api/v1/notes');
    expect(listResponse.status()).toBe(200);
    expect((await listResponse.json()).items).toHaveLength(0);
    const unchanged = await readNoteWithFreshOwnerSession(seeded.id, owner, baseURL);
    expect(unchanged.status).toBe(200);
    expect(unchanged.note?.title).toBe('Original title');

    await page.goto(`/notes/${seeded.id}`);
    await expect(page.getByRole('heading', { name: 'Note unavailable' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening unavailable Note for other owner',
      allowBodyFocus: true,
      clockControlled: true,
    });
  }
);

test(
  'discards an expired draft after explicit logout',
  { tag: ['@AC-71.8'] },
  async ({ page, api, owner }) => {
    const seeded = await api.createNote({ title: 'Original title' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Original title');
    await expectUiInvariants(page, {
      step: 'after opening Note before explicit logout',
      allowBodyFocus: true,
    });

    await installAndPauseClock(page);
    await title.fill('Discarded draft');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sign out with an unsaved note');
    await expectUiInvariants(page, {
      step: 'after opening explicit logout guard',
      clockControlled: true,
    });
    await dialog.getByRole('button', { name: 'Discard unsent changes and sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after explicit logout discarded the draft',
      clockControlled: true,
    });
    await page.clock.resume();

    await signInThroughUi(page, owner, { clockControlled: true });
    await navigateToNotesWorkspace(page, { clockControlled: true });
    await expect(page.getByText('You have an unsaved note draft.')).toHaveCount(0);
    const originalNoteLink = page.getByRole('link', { name: /Original title/ });
    await originalNoteLink.click();
    const restoredTitle = page.getByRole('textbox', { name: 'Note title' });
    await expect(restoredTitle).toHaveValue('Original title');
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reopening original Note after explicit logout',
      clockControlled: true,
    });
  }
);

test(
  'restores an expired new-Note draft and creates exactly one Note',
  {
    tag: ['@AC-71.8'],
  },
  async ({ page, owner, baseURL }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title' });

    await installAndPauseClock(page);
    const rejectedCreate = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
    );
    await title.fill('Recovered new Note');
    await expireSession(page.context(), baseURL);
    await page.clock.fastForward(1_100);
    expect((await rejectedCreate).status()).toBe(401);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after session expired while creating new Note',
      clockControlled: true,
    });
    await page.clock.resume();

    await signInThroughUi(page, owner, { clockControlled: true });
    await navigateToNotesWorkspace(page, { clockControlled: true });
    await expect(page.getByText('You have an unsaved note draft.')).toBeVisible();
    const beforeResume = await page.request.get('/api/v1/notes');
    expect(beforeResume.status()).toBe(200);
    expect((await beforeResume.json()).items).toHaveLength(0);
    const createdNote = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
    );
    await page.getByRole('link', { name: 'Resume unsaved note' }).click();
    await expect(page).toHaveURL(/\/notes\/new$/);
    await expect(title).toHaveValue('Recovered new Note');
    await expect(title).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after resuming expired new Note draft',
      clockControlled: true,
    });

    expect((await createdNote).status()).toBe(201);
    const afterSave = await page.request.get('/api/v1/notes');
    expect(afterSave.status()).toBe(200);
    const notes = (await afterSave.json()).items;
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('Recovered new Note');
  }
);

// Known defect #145 (GitHub issue #145): the native Note sign-out guard is not viewport centered.
test.fail('centres the Note sign-out guard in the viewport', async ({ api, page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const seeded = await api.createNote({ title: 'Note guard centring' });
  await page.goto(`/notes/${seeded.id}`);
  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toHaveValue('Note guard centring');

  await page.clock.install();
  await title.fill('Unsaved title for centred guard');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Sign out with an unsaved note');

  const bounds = await dialog.boundingBox();
  const centered =
    bounds !== null &&
    Math.abs(bounds.x + bounds.width / 2 - 640) <= 2 &&
    Math.abs(bounds.y + bounds.height / 2 - 360) <= 2;
  expect(centered).toBe(true);
});
