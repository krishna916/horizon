import { request as playwrightRequest } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { PNG_IMAGE } from '../support/files';
import { createApi } from '../support/api';
import { expect, test, type Owner } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest, settleRequests } from '../support/network';
import { expireSession, waitForSignOut } from '../support/session';
import { uniqueTagName } from '../support/tag-test-helpers';
import { loginUser, registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';

const NOTE_DIALOG_VIEWPORTS = [
  [390, 360],
  [768, 360],
  [1280, 360],
  [390, 600],
  [768, 600],
  [1280, 600],
  [390, 900],
  [768, 900],
  [1280, 900],
] as const;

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

async function dispatchTabReturnEvent(
  page: import('@playwright/test').Page,
  visibilityState: 'hidden' | 'visible'
): Promise<void> {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    if (state === 'hidden') {
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      return;
    }
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  }, visibilityState);
}

async function stageUnfinishedImage(
  page: import('@playwright/test').Page,
  noteId: number
): Promise<void> {
  const preparePath = `**/api/v1/notes/${noteId}/images/prepare`;
  let releasePrepare!: () => void;
  let markPrepareSeen!: () => void;
  const prepareGate = new Promise<void>((resolve) => {
    releasePrepare = resolve;
  });
  const prepareSeen = new Promise<void>((resolve) => {
    markPrepareSeen = resolve;
  });
  const prepareHandler = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    markPrepareSeen();
    await prepareGate;
    await route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      body: JSON.stringify({ title: 'Injected image prepare failure', status: 503 }),
    });
  };
  await page.route(preparePath, prepareHandler);
  try {
    const prepareResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/notes/${noteId}/images/prepare` &&
        response.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Insert image', exact: true }).click();
    await page.getByLabel('Choose inline images').setInputFiles({
      name: PNG_IMAGE.name,
      mimeType: PNG_IMAGE.mimeType,
      buffer: PNG_IMAGE.buffer,
    });
    await prepareSeen;
    releasePrepare();
    expect((await prepareResponse).status()).toBe(503);
    await expect(page.getByText(PNG_IMAGE.name, { exact: true })).toBeVisible();
  } finally {
    releasePrepare();
    await page.unroute(preparePath, prepareHandler);
  }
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

async function expectDialogCenteredAndInside(
  dialog: Locator,
  width: number,
  height: number,
  step: string
): Promise<void> {
  const box = await dialog.boundingBox();
  if (!box) throw new Error(`${step}: the dialog has no bounding box`);

  expect(box.x, `${step}: dialog left edge must be inside the viewport`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${step}: dialog top edge must be inside the viewport`).toBeGreaterThanOrEqual(0);
  expect(
    box.x + box.width,
    `${step}: dialog right edge must be inside the viewport`
  ).toBeLessThanOrEqual(width);
  expect(
    box.y + box.height,
    `${step}: dialog bottom edge must be inside the viewport`
  ).toBeLessThanOrEqual(height);
  expect(
    Math.abs(box.x + box.width / 2 - width / 2),
    `${step}: dialog horizontal centre must be within 2px`
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(box.y + box.height / 2 - height / 2),
    `${step}: dialog vertical centre must be within 2px`
  ).toBeLessThanOrEqual(2);
}

async function openMobileSignOutButton(
  page: import('@playwright/test').Page,
  step: string
): Promise<Locator> {
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
  await expect(drawer).toBeVisible();
  await expectUiInvariants(page, { step, clockControlled: true });

  const signOut = drawer.getByRole('button', { name: 'Sign out', exact: true });
  await expect(signOut).toBeVisible();
  return signOut;
}

async function expectDialogButtonsInsideOnOneLine(dialog: Locator, step: string): Promise<void> {
  const dialogBox = await dialog.boundingBox();
  if (!dialogBox) throw new Error(`${step}: the dialog has no bounding box`);

  const buttons = dialog.getByRole('button');
  const buttonCount = await buttons.count();
  for (let index = 0; index < buttonCount; index += 1) {
    const button = buttons.nth(index);
    await expect(button, `${step}: dialog button ${index + 1} is visible`).toBeVisible();
    const label = (await button.innerText()).replace(/\s+/g, ' ').trim() || `button ${index + 1}`;
    const buttonBox = await button.boundingBox();
    if (!buttonBox) throw new Error(`${step}: ${label} has no bounding box`);
    const isInside =
      buttonBox.x >= dialogBox.x &&
      buttonBox.y >= dialogBox.y &&
      buttonBox.x + buttonBox.width <= dialogBox.x + dialogBox.width &&
      buttonBox.y + buttonBox.height <= dialogBox.y + dialogBox.height;
    expect(isInside, `${step}: ${label} button box must stay inside the dialog`).toBe(true);

    const textLineCount = await button.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lineTops: number[] = [];
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!lineTops.some((top) => Math.abs(top - rect.top) < 1)) lineTops.push(rect.top);
      }
      return lineTops.length;
    });
    expect(textLineCount, `${step}: ${label} must render on one text line`).toBe(1);
  }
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
    await waitForSignOut(page, () =>
      page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click()
    );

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
      const signOutCompletion = waitForSignOut(page, () =>
        dialog.getByRole('button', { name: 'Wait for save and sign out' }).click()
      );
      await patchSeen;
      expect(counts.patches).toBe(1);
      expect(counts.logouts).toBe(0);
      await expect(page).not.toHaveURL(/\/login$/);

      releasePatch();
      expect((await saveResponse).status()).toBe(200);
      await signOutCompletion;
      await expect.poll(() => counts.logouts).toBe(1);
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
    await waitForSignOut(page, () =>
      page.getByRole('button', { name: 'Discard unsent changes and sign out' }).click()
    );
    await expect(page).toHaveURL(/\/login$/);
    await expect.poll(() => counts.logouts).toBe(1);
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
    await waitForSignOut(page, () =>
      dialog.getByRole('button', { name: 'Discard unsent changes and sign out' }).click()
    );
    await expect(page).toHaveURL(/\/login$/);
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

for (const destination of ['same owner', 'different owner'] as const) {
  test(
    `a quiet-check 401 keeps Note text and tags private to the ${destination}`,
    { tag: ['@BUG-144.70'] },
    async ({ page, api, owner, request, baseURL }) => {
      if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
      const persistedTag = uniqueTagName();
      const stagedTag = uniqueTagName();
      const seeded = await api.createNote({
        title: 'Quiet check recovery baseline',
        content: textDocument('Saved body'),
        tags: [{ name: persistedTag }],
      });
      await page.goto(`/notes/${seeded.id}`);
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      const editor = page.getByLabel('Note content editor', { exact: true });
      await expect(title).toHaveValue('Quiet check recovery baseline');
      await expect(page.getByRole('button', { name: `Remove tag ${persistedTag}` })).toBeVisible();

      await installAndPauseClock(page);
      await title.fill('Recovered quiet-check title');
      await editor.fill('Recovered quiet-check body');
      const tagInput = page.getByRole('combobox', { name: 'Add tags', exact: true });
      const tagsResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.startsWith('/api/v1/tags') &&
          response.request().method() === 'GET'
      );
      await tagInput.fill(stagedTag);
      await (await tagsResponse).finished();
      await page.clock.runFor(100);
      await page.getByRole('option', { name: `Add tag “${stagedTag}”`, exact: true }).click();
      await expect(page.getByRole('button', { name: `Remove tag ${stagedTag}` })).toBeVisible();
      if (destination === 'different owner') await stageUnfinishedImage(page, seeded.id);
      let heldCheck: Awaited<ReturnType<typeof holdRequest>> | undefined;

      try {
        heldCheck = await holdRequest(page, '**/api/v1/users/me', 0, 'GET');
        const checkResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/v1/users/me' &&
            response.request().method() === 'GET'
        );
        await dispatchTabReturnEvent(page, 'hidden');
        await dispatchTabReturnEvent(page, 'visible');
        await heldCheck.seen;
        await expireSession(page.context(), baseURL);
        heldCheck.released();
        expect((await checkResponse).status()).toBe(401);
        await expect(page).toHaveURL(/\/login$/);
        await page.clock.resume();

        const nextOwner =
          destination === 'same owner'
            ? owner
            : await registerUser(request, { label: 'quiet-check-recovery-other-owner' });
        await signInThroughUi(page, nextOwner, { clockControlled: true });
        await navigateToNotesWorkspace(page, { clockControlled: true });

        if (destination === 'same owner') {
          await expect(page.getByText('You have an unsaved note draft.')).toBeVisible();
          await page.getByRole('link', { name: 'Resume unsaved note' }).click();
          await expect(title).toHaveValue('Recovered quiet-check title');
          await expect(editor).toContainText('Recovered quiet-check body');
          await expect(page.getByRole('button', { name: `Remove tag ${stagedTag}` })).toBeVisible();
        } else {
          await expect(page.getByText('You have an unsaved note draft.')).toHaveCount(0);
          await expect(page.getByText('Recovered quiet-check title')).toHaveCount(0);
          await expect(page.getByText(stagedTag, { exact: true })).toHaveCount(0);
          await expect(page.getByText(PNG_IMAGE.name, { exact: true })).toHaveCount(0);
          await expect(page.getByText('No active notes yet')).toBeVisible();
          const notesResponse = await page.request.get('/api/v1/notes');
          expect(notesResponse.status()).toBe(200);
          expect((await notesResponse.json()).items).toHaveLength(0);
        }
      } finally {
        heldCheck?.released();
      }
    }
  );
}

test(
  'BUG-144.70 keeps an unfinished image after a plain autosave 401 for the same owner',
  { tag: ['@BUG-144.70'] },
  async ({ page, api, owner, baseURL }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
    const seeded = await api.createNote({
      title: 'Ordinary 401 image recovery baseline',
      content: textDocument('Saved body'),
    });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    const editor = page.getByLabel('Note content editor', { exact: true });
    await expect(title).toHaveValue('Ordinary 401 image recovery baseline');

    await installAndPauseClock(page);
    await stageUnfinishedImage(page, seeded.id);
    const rejectedPatch = page.waitForResponse((response) => isNotePatch(response, seeded.id));
    await title.fill('Recovered after ordinary 401');
    await expireSession(page.context(), baseURL);
    await page.clock.fastForward(1_100);
    expect((await rejectedPatch).status()).toBe(401);
    await expect(page).toHaveURL(/\/login$/);
    await page.clock.resume();

    await signInThroughUi(page, owner, { clockControlled: true });
    await resumeRecoveredDraft(page, { clockControlled: true });
    await expect(title).toHaveValue('Recovered after ordinary 401');
    await expect(editor).toContainText('Saved body');
    await expect(page.getByText('Select image file', { exact: true })).toBeVisible();
    await expect(page.getByLabel(`Select ${PNG_IMAGE.name} again`)).toHaveCount(1);
  }
);

test(
  'BUG-144.70 recovers an existing Note draft after its update gets 401 during a quiet check',
  { tag: ['@BUG-144.70'] },
  async ({ page, api, owner, baseURL }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
    const seeded = await api.createNote({
      title: 'Request 401 recovery baseline',
      content: textDocument('Saved body'),
    });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    const editor = page.getByLabel('Note content editor', { exact: true });
    await expect(title).toHaveValue('Request 401 recovery baseline');
    await installAndPauseClock(page);

    let releasePatch = () => {};
    let markPatchStarted = () => {};
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    const patchStarted = new Promise<void>((resolve) => {
      markPatchStarted = resolve;
    });
    const patchPath = `**/api/v1/notes/${seeded.id}`;
    const patchHandler = async (route: import('@playwright/test').Route) => {
      if (route.request().method() !== 'PATCH') {
        await route.fallback();
        return;
      }
      markPatchStarted();
      await patchGate;
      await route.continue();
    };
    await page.route(patchPath, patchHandler);
    let heldCheck: Awaited<ReturnType<typeof holdRequest>> | undefined;

    try {
      heldCheck = await holdRequest(page, '**/api/v1/users/me');
      const userResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/users/me' &&
          response.request().method() === 'GET'
      );
      await dispatchTabReturnEvent(page, 'hidden');
      await dispatchTabReturnEvent(page, 'visible');
      await heldCheck.seen;

      await expireSession(page.context(), baseURL);
      const patchResponse = page.waitForResponse((response) => isNotePatch(response, seeded.id));
      await title.fill('Recovered after request 401');
      await editor.fill('Request 401 body draft');
      await page.clock.fastForward(1_100);
      await patchStarted;
      releasePatch();
      expect((await patchResponse).status()).toBe(401);
      await expect(page).toHaveURL(/\/login$/);

      heldCheck.released();
      expect((await userResponse).status()).toBe(401);
      await page.clock.resume();
      await signInThroughUi(page, owner);
      await resumeRecoveredDraft(page);
      await expect(title).toHaveValue('Recovered after request 401');
      await expect(editor).toContainText('Request 401 body draft');
    } finally {
      releasePatch();
      heldCheck?.released();
      await page.unroute(patchPath, patchHandler);
    }
  }
);

// BUG-145.1 covers Note sign-out guard placement at every approved viewport size.
test.describe('BUG-145.1 Note sign-out guard placement', { tag: ['@BUG-145.1'] }, () => {
  test('centres and contains the Note sign-out guard at every approved size', async ({
    api,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const seeded = await api.createNote({ title: 'Note guard centring' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Note guard centring');

    await installAndPauseClock(page);
    await title.fill('Unsaved title for centred guard');
    await expectUiInvariants(page, {
      step: 'after editing the Note before opening the sign-out guard',
      clockControlled: true,
    });
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    await signOut.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sign out with an unsaved note');
    const stay = dialog.getByRole('button', { name: 'Stay', exact: true });
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the Note sign-out guard at 1280×600',
      clockControlled: true,
    });

    const observed: Array<{
      readonly width: number;
      readonly height: number;
      readonly box: Awaited<ReturnType<Locator['boundingBox']>>;
      readonly passes: boolean;
    }> = [];
    for (const [width, height] of NOTE_DIALOG_VIEWPORTS) {
      await page.setViewportSize({ width, height });
      const box = await dialog.boundingBox();
      if (height === 360) {
        await expectDialogCenteredAndInside(
          dialog,
          width,
          height,
          `Note sign-out guard at ${width}×${height}`
        );
        await expectUiInvariants(page, {
          step: `Note sign-out guard at ${width}×${height}`,
          allowBodyFocus: true,
          clockControlled: true,
        });
        await page.setViewportSize({ width, height: 600 });
        await expectUiInvariants(page, {
          step: `after restoring the Note sign-out guard to ${width}×600`,
          allowBodyFocus: true,
          clockControlled: true,
        });
      } else {
        await expectUiInvariants(page, {
          step: `Note sign-out guard at ${width}×${height}`,
          allowBodyFocus: true,
          clockControlled: true,
        });
      }
      await expect(stay).toBeFocused();

      const passes =
        box !== null &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= width &&
        box.y + box.height <= height &&
        Math.abs(box.x + box.width / 2 - width / 2) <= 2 &&
        Math.abs(box.y + box.height / 2 - height / 2) <= 2;
      observed.push({ width, height, box, passes });
    }

    expect(
      observed.every((result) => result.passes),
      JSON.stringify(observed)
    ).toBe(true);
  });
});

test(
  'restores desktop Sign out focus after Stay and Escape without resizing across the sidebar breakpoint',
  { tag: ['@BUG-145.5'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const seeded = await api.createNote({ title: 'Desktop sign-out focus baseline' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Desktop sign-out focus baseline');
    await installAndPauseClock(page);
    await title.fill('Unsaved title for desktop sign-out focus');
    await expectUiInvariants(page, {
      step: 'after editing the Note for desktop sign-out focus',
      clockControlled: true,
    });

    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    const dialog = page.getByRole('dialog');
    const stay = dialog.getByRole('button', { name: 'Stay', exact: true });
    await signOut.click();
    await expect(dialog).toContainText('Sign out with an unsaved note');
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the desktop Note sign-out guard',
      clockControlled: true,
    });

    await stay.click();
    await expect(dialog).toHaveCount(0);
    await expect(signOut).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Stay restores desktop Sign out focus',
      clockControlled: true,
    });

    await signOut.click();
    await expect(dialog).toBeVisible();
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reopening the desktop Note sign-out guard for Escape',
      clockControlled: true,
    });
    await pressAndExpectFocus(page, 'Escape', signOut, {
      step: 'close the desktop Note sign-out guard with Escape',
    });
    await expect(dialog).toHaveCount(0);
    await expect(signOut).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Escape restores desktop Sign out focus',
      clockControlled: true,
    });
  }
);

test(
  'centres the Note leave guard at every approved size',
  { tag: ['@BUG-145.2', '@BUG-145.5'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const seeded = await api.createNote({ title: 'Note leave guard centring' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Note leave guard centring');
    await installAndPauseClock(page);
    await title.fill('Unsaved title before sidebar navigation');
    await expectUiInvariants(page, {
      step: 'after editing the Note before sidebar navigation',
      clockControlled: true,
    });

    const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true });
    await tasksLink.click();
    let dialog = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
    await expect(dialog).toBeVisible();
    const stay = dialog.getByRole('button', { name: 'Stay', exact: true });
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the Note leave guard from the sidebar',
      clockControlled: true,
    });

    await stay.click();
    await expect(dialog).toHaveCount(0);
    await expect(tasksLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after staying in the Note editor from the sidebar leave guard',
      clockControlled: true,
    });

    await tasksLink.click();
    dialog = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    for (const [width, height] of NOTE_DIALOG_VIEWPORTS) {
      await page.setViewportSize({ width, height });
      if (height === 360) {
        await expectDialogCenteredAndInside(
          dialog,
          width,
          height,
          `Note leave guard at ${width}×${height}`
        );
        await expectUiInvariants(page, {
          step: `Note leave guard at ${width}×${height}`,
          allowBodyFocus: true,
          clockControlled: true,
        });
        await page.setViewportSize({ width, height: 600 });
        await expectUiInvariants(page, {
          step: `after restoring the Note leave guard to ${width}×600`,
          allowBodyFocus: true,
          clockControlled: true,
        });
      } else {
        await expectUiInvariants(page, {
          step: `Note leave guard at ${width}×${height}`,
          allowBodyFocus: true,
          clockControlled: true,
        });
      }
      await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    }
  }
);

test(
  'restores sidebar link focus after Stay and Escape without resizing across the sidebar breakpoint',
  { tag: ['@BUG-145.5'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const seeded = await api.createNote({ title: 'Desktop leave focus baseline' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Desktop leave focus baseline');
    await installAndPauseClock(page);
    await title.fill('Unsaved title for desktop leave focus');
    await expectUiInvariants(page, {
      step: 'after editing the Note for desktop leave focus',
      clockControlled: true,
    });

    const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true });
    const dialog = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
    await tasksLink.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the desktop Note leave guard for Stay',
      clockControlled: true,
    });

    await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tasksLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Stay restores the desktop sidebar link focus',
      clockControlled: true,
    });

    await tasksLink.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reopening the desktop Note leave guard for Escape',
      clockControlled: true,
    });
    await pressAndExpectFocus(page, 'Escape', tasksLink, {
      step: 'close the desktop Note leave guard with Escape',
    });
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/notes/${seeded.id}/?$`));
    await expect(tasksLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Escape restores the desktop sidebar link focus',
      clockControlled: true,
    });
  }
);

// BUG-174.1: an open prompt must not make the Note page overflow the document at 360px tall.
for (const width of [768, 1280] as const) {
  test(
    `keeps the Note page inside the window at ${width}×360 with the leave prompt open`,
    { tag: ['@BUG-174.1'] },
    async ({ api, page }) => {
      await page.setViewportSize({ width, height: 600 });
      const seeded = await api.createNote({ title: `Note leave overflow at ${width}px` });
      await page.goto(`/notes/${seeded.id}`);
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(title).toHaveValue(`Note leave overflow at ${width}px`);
      await expectUiInvariants(page, {
        step: `after opening the Note for the #174 leave check at ${width}×600`,
        allowBodyFocus: true,
      });

      await installAndPauseClock(page);
      await title.fill(`Unsaved #174 leave draft at ${width}px`);
      await expectUiInvariants(page, {
        step: `after editing the Note for the #174 leave check at ${width}×600`,
        clockControlled: true,
      });
      const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true });
      await tasksLink.click();
      const dialog = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
      await expectUiInvariants(page, {
        step: `after opening the #174 leave guard at ${width}×600`,
        clockControlled: true,
      });

      await page.setViewportSize({ width, height: 360 });
      await expectUiInvariants(page, {
        step: `final #174 document overflow check for the leave guard at ${width}×360`,
        allowBodyFocus: true,
        clockControlled: true,
      });
    }
  );
}

// BUG-174.1: an open prompt must not make the Note page overflow the document at 360px tall.
for (const width of [768, 1280] as const) {
  test(
    `keeps the Note page inside the window at ${width}×360 with the sign-out prompt open`,
    { tag: ['@BUG-174.1'] },
    async ({ api, page }) => {
      await page.setViewportSize({ width, height: 600 });
      const seeded = await api.createNote({ title: `Note sign-out overflow at ${width}px` });
      await page.goto(`/notes/${seeded.id}`);
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(title).toHaveValue(`Note sign-out overflow at ${width}px`);
      await expectUiInvariants(page, {
        step: `after opening the Note for the #174 sign-out check at ${width}×600`,
        allowBodyFocus: true,
      });

      await installAndPauseClock(page);
      await title.fill(`Unsaved #174 sign-out draft at ${width}px`);
      await expectUiInvariants(page, {
        step: `after editing the Note for the #174 sign-out check at ${width}×600`,
        clockControlled: true,
      });
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Sign out with an unsaved note');
      await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
      await expectUiInvariants(page, {
        step: `after opening the #174 sign-out guard at ${width}×600`,
        clockControlled: true,
      });

      await page.setViewportSize({ width, height: 360 });
      await expectUiInvariants(page, {
        step: `final #174 document overflow check for the sign-out guard at ${width}×360`,
        allowBodyFocus: true,
        clockControlled: true,
      });
    }
  );
}

for (const pageKind of ['existing', 'new'] as const) {
  for (const [width, height] of NOTE_DIALOG_VIEWPORTS) {
    test(
      `keeps the ${pageKind} Note page inside the window at ${width}×${height} with no prompt`,
      { tag: ['@BUG-174.1'] },
      async ({ api, page }) => {
        if (pageKind === 'existing') {
          const seeded = await api.createNote({ title: `Note geometry at ${width}×${height}` });
          await page.goto(`/notes/${seeded.id}`);
        } else {
          await page.goto('/notes/new');
        }
        await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();
        await page.setViewportSize({ width, height });
        await expectUiInvariants(page, {
          step: `after opening the ${pageKind} Note page at ${width}×${height} with no prompt`,
          allowBodyFocus: true,
        });
      }
    );
  }
}

test(
  'keeps the Notes list inside the window in Cards and List views at all viewport sizes',
  { tag: ['@BUG-174.3'] },
  async ({ api, page }) => {
    await api.createNote({ title: 'T6 first Note' });
    await api.createNote({ title: 'T6 second Note' });
    await api.createNote({ title: 'T6 third Note' });
    await page.goto('/notes');
    await expect(
      page.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening the Notes list with three seeded Notes',
      allowBodyFocus: true,
    });

    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    const listButton = page.getByRole('button', { name: 'List', exact: true });
    for (const [width, height] of NOTE_DIALOG_VIEWPORTS) {
      await page.setViewportSize({ width, height });
      await expectUiInvariants(page, {
        step: `Notes list after setting the viewport to ${width}×${height}`,
        allowBodyFocus: true,
      });

      await cardsButton.click();
      await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('list', { name: 'Notes cards' }).getByRole('link')).toHaveCount(
        3
      );
      await expectUiInvariants(page, {
        step: `Notes Cards view at ${width}×${height}`,
      });

      await listButton.click();
      await expect(listButton).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('list', { name: 'Notes list' }).getByRole('link')).toHaveCount(3);
      await expectUiInvariants(page, {
        step: `Notes List view at ${width}×${height}`,
      });
    }
  }
);

test(
  'keeps default Note sign-out buttons inside the guard on one line at each width',
  { tag: ['@BUG-145.4'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const seeded = await api.createNote({ title: 'Default sign-out button layout' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Default sign-out button layout');
    await installAndPauseClock(page);
    await title.fill('Unsaved title for default sign-out buttons');
    const signOut = await openMobileSignOutButton(
      page,
      'after opening the Navigation drawer for default sign-out buttons'
    );
    await signOut.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sign out with an unsaved note');
    await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    for (const width of [390, 768, 1280] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expectUiInvariants(page, {
        step: `default Note sign-out buttons at ${width}px`,
        allowBodyFocus: true,
        clockControlled: true,
      });
      await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Wait for save and sign out', exact: true })
      ).toBeVisible();
      await expect(
        dialog.getByRole('button', {
          name: 'Discard unsent changes and sign out',
          exact: true,
        })
      ).toBeVisible();
      await expectDialogButtonsInsideOnOneLine(
        dialog,
        `default Note sign-out buttons at ${width}px`
      );
    }
  }
);

test(
  'keeps failed-save Note sign-out buttons inside the guard on one line at each width',
  { tag: ['@BUG-145.4'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const seeded = await api.createNote({ title: 'Failed-save sign-out button layout' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Failed-save sign-out button layout');
    await installAndPauseClock(page);
    await page.context().setOffline(true);
    await title.fill('Failed-save Note draft');
    await page.clock.fastForward(1_100);
    await expect(page.getByText('Save failed', { exact: true })).toBeVisible();
    await page.context().setOffline(false);
    const signOut = await openMobileSignOutButton(
      page,
      'after opening the Navigation drawer for failed-save sign-out buttons'
    );
    await signOut.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
    const retry = dialog.getByRole('button', { name: 'Retry save and sign out', exact: true });
    await expect(retry).toBeVisible();
    for (const width of [390, 768, 1280] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expectUiInvariants(page, {
        step: `failed-save Note sign-out buttons at ${width}px`,
        allowBodyFocus: true,
        clockControlled: true,
      });
      await expectDialogButtonsInsideOnOneLine(
        dialog,
        `failed-save Note sign-out buttons at ${width}px`
      );
    }
  }
);

test(
  'keeps uncertain-write Note sign-out buttons inside the guard on one line at each width',
  { tag: ['@BUG-145.4'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const seeded = await api.createNote({ title: 'Uncertain-write button layout' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Uncertain-write button layout');
    await installAndPauseClock(page);
    const heldPatch = await holdRequest(page, `**/api/v1/notes/${seeded.id}`, 0, 'PATCH');

    try {
      await title.fill('Held Note write for sign-out');
      await page.clock.fastForward(1_100);
      await heldPatch.seen;
      const signOut = await openMobileSignOutButton(
        page,
        'after opening the Navigation drawer for uncertain-write sign-out buttons'
      );
      await signOut.click();

      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: 'Stay', exact: true })).toBeFocused();
      const withoutWaiting = dialog.getByRole('button', {
        name: 'Sign out without waiting',
        exact: true,
      });
      await expect(withoutWaiting).toBeVisible();
      for (const width of [390, 768, 1280] as const) {
        await page.setViewportSize({ width, height: 800 });
        await expectUiInvariants(page, {
          step: `uncertain-write Note sign-out buttons at ${width}px`,
          allowBodyFocus: true,
          clockControlled: true,
        });
        await expect(
          dialog.getByRole('button', { name: 'Wait for save and sign out', exact: true })
        ).toBeVisible();
        await expectDialogButtonsInsideOnOneLine(
          dialog,
          `uncertain-write Note sign-out buttons at ${width}px`
        );
      }

      await withoutWaiting.click();
      const signOutAnyway = dialog.getByRole('button', { name: 'Sign out anyway', exact: true });
      await expect(signOutAnyway).toBeVisible();
      for (const width of [390, 768, 1280] as const) {
        await page.setViewportSize({ width, height: 800 });
        await expectUiInvariants(page, {
          step: `uncertain-write confirmation buttons at ${width}px`,
          allowBodyFocus: true,
          clockControlled: true,
        });
        await expect(
          dialog.getByRole('button', { name: 'Wait for save and sign out', exact: true })
        ).toBeVisible();
        await expectDialogButtonsInsideOnOneLine(
          dialog,
          `uncertain-write confirmation buttons at ${width}px`
        );
      }
    } finally {
      heldPatch.released();
    }
  }
);

test(
  'closes the Note sign-out guard from the phone drawer and restores Open navigation focus',
  { tag: ['@BUG-145.5'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const seeded = await api.createNote({ title: 'Sign-out focus baseline' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Sign-out focus baseline');
    await installAndPauseClock(page);
    await title.fill('Unsaved title for sign-out focus');
    const signOut = await openMobileSignOutButton(
      page,
      'after opening the Navigation drawer for sign-out focus checks'
    );
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    const navigationTrigger = page.getByRole('button', {
      name: 'Open navigation',
      exact: true,
    });
    await signOut.click();

    const dialog = page.getByRole('dialog');
    const stay = dialog.getByRole('button', { name: 'Stay', exact: true });
    const lastButton = dialog.getByRole('button').last();
    await expect(drawer).toHaveCount(0);
    await expect(lastButton).toHaveAccessibleName('Discard unsent changes and sign out');
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the Note sign-out guard for focus checks',
      clockControlled: true,
    });
    await pressAndExpectFocus(page, 'Shift+Tab', lastButton, {
      target: stay,
      step: 'shift-tab from Stay to the last button in the Note sign-out guard',
    });
    await expectUiInvariants(page, {
      step: 'after shift-tabbing to the last button in the Note sign-out guard',
      clockControlled: true,
    });
    await pressAndExpectFocus(page, 'Tab', stay, {
      target: lastButton,
      step: 'tab from the last button to Stay in the Note sign-out guard',
    });
    await expectUiInvariants(page, {
      step: 'after tabbing to Stay in the Note sign-out guard',
      clockControlled: true,
    });
    await stay.click();
    await expect(dialog).toHaveCount(0);
    await expect(drawer).toHaveCount(0);
    await expect(navigationTrigger).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Stay restores Open navigation focus from the Note sign-out guard',
      clockControlled: true,
    });

    const signOutAgain = await openMobileSignOutButton(
      page,
      'after reopening the Navigation drawer for Escape focus checks'
    );
    await signOutAgain.click();
    await expect(dialog).toBeVisible();
    await expect(drawer).toHaveCount(0);
    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reopening the Note sign-out guard for Escape',
      clockControlled: true,
    });
    await pressAndExpectFocus(page, 'Escape', navigationTrigger, {
      step: 'close the Note sign-out guard with Escape',
    });
    await expect(dialog).toHaveCount(0);
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/notes/${seeded.id}/?$`));
    await expect(navigationTrigger).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Escape restores Open navigation focus from the Note sign-out guard',
      clockControlled: true,
    });
  }
);
