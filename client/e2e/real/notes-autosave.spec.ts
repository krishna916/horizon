import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest, settleRequests } from '../support/network';
import { observePrivateContentVisibility } from '../support/session';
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

async function expectDialogCenteredAndInside(
  dialog: import('@playwright/test').Locator,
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

test(
  'AC-71.10 keeps a trailing title space visible through a new Note save and promotion',
  { tag: ['@AC-71.10'] },
  async ({ page, api }) => {
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening a new Note for title whitespace typing',
      allowBodyFocus: true,
    });
    await title.focus();

    const createResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
      );
    });
    await page.keyboard.type('First');
    await expect(title).toBeFocused();
    await pressAndExpectFocus(page, 'Space', title, { target: title });
    expect((await createResponse).status()).toBe(201);
    await expect(page).toHaveURL(/\/notes\/[1-9]\d*$/);
    await expect(title).toHaveValue('First ');
    await expect(title).toBeFocused();
    expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(6);
    await expectUiInvariants(page, { step: 'after the first save with a trailing title space' });

    const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
    const updateResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${noteId}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.keyboard.type('words');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('First words');
    expect((await updateResponse).status()).toBe(200);
    await expect(title).toHaveValue('First words');
    await expect(title).toBeFocused();

    const saved = await api.getNote(noteId);
    expect(saved.status).toBe(200);
    expect(saved.note?.title).toBe('First words');
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
      'First words'
    );
    await expectUiInvariants(page, {
      step: 'after reloading the Note with the completed title',
      allowBodyFocus: true,
    });
  }
);

test(
  'AC-71.10 keeps a trailing title space visible through an existing Note save',
  { tag: ['@AC-71.10'] },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Existing title' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Existing title');
    await expectUiInvariants(page, {
      step: 'after opening an existing Note for title whitespace typing',
      allowBodyFocus: true,
    });
    await title.focus();
    await pressAndExpectFocus(page, 'Control+A', title, { target: title });

    const firstUpdate = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.keyboard.type('First');
    await expect(title).toBeFocused();
    await pressAndExpectFocus(page, 'Space', title, { target: title });
    expect((await firstUpdate).status()).toBe(200);
    await expect(title).toHaveValue('First ');
    await expect(title).toBeFocused();
    expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(6);

    const secondUpdate = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.keyboard.type('words');
    await expect(title).toBeFocused();
    expect((await secondUpdate).status()).toBe(200);
    await expect(title).toHaveValue('First words');
    await expect(title).toBeFocused();

    const saved = await api.getNote(seeded.id);
    expect(saved.status).toBe(200);
    expect(saved.note?.title).toBe('First words');
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
      'First words'
    );
    await expectUiInvariants(page, {
      step: 'after reloading the edited Note with the completed title',
      allowBodyFocus: true,
    });
  }
);

test(
  'AC-71.10 keeps a whitespace-only new title visible without creating a Note',
  { tag: ['@AC-71.10'] },
  async ({ page, api }) => {
    let createRequests = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/notes') {
        createRequests += 1;
      }
    });

    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await page.clock.install();
    await title.focus();
    await page.keyboard.type('   ');
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('   ');
    await page.clock.fastForward(1_100);

    expect(createRequests).toBe(0);
    expect((await api.listNotes()).items).toHaveLength(0);
    await expect(title).toHaveValue('   ');
    await expectUiInvariants(page, {
      step: 'after waiting through the whitespace-only new title debounce',
      clockControlled: true,
    });
  }
);

test(
  'opening an untouched new Note creates nothing',
  { tag: ['@AC-71.1'] },
  async ({ page, owner }) => {
    const currentUser = await page.request.get('/api/v1/users/me');
    expect((await currentUser.json()).email).toBe(owner.email);
    let createRequests = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/notes') {
        createRequests += 1;
      }
    });

    await page.goto('/notes/new');
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening an untouched new Note',
      allowBodyFocus: true,
    });
    await page.goto('/notes');
    await page.reload();

    await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the empty Notes list',
      allowBodyFocus: true,
    });
    expect(createRequests).toBe(0);
    const listResponse = await page.request.get('/api/v1/notes');
    expect(listResponse.status()).toBe(200);
    expect((await listResponse.json()).items).toHaveLength(0);
  }
);

test(
  'a title-only edit creates one Note and survives reload',
  { tag: ['@AC-71.2'] },
  async ({ page, api }) => {
    await page.goto('/notes/new');
    const createResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
      );
    });
    await page.getByRole('textbox', { name: 'Note title' }).fill('Title-only note');
    expect((await createResponse).status()).toBe(201);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expectUiInvariants(page, { step: 'after saving a title-only Note' });

    const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue('Title-only note');
    await expectUiInvariants(page, {
      step: 'after reloading a title-only Note',
      allowBodyFocus: true,
    });

    const savedNote = await api.getNote(noteId);
    expect(savedNote.status).toBe(200);
    expect(savedNote.note?.title).toBe('Title-only note');
    await page.goto('/notes');
    const listResponse = await page.request.get('/api/v1/notes');
    expect((await listResponse.json()).items).toHaveLength(1);
    await expect(page.getByRole('link', { name: /Title-only note/ })).toHaveCount(1, {
      timeout: 15_000,
    });
    await expectUiInvariants(page, {
      step: 'after returning to the saved title-only Note list',
      allowBodyFocus: true,
    });
  }
);

test(
  'a body-only edit creates one Note without a synthetic title',
  { tag: ['@AC-71.2'] },
  async ({ page, api }) => {
    await page.goto('/notes/new');
    const createResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
      );
    });
    await page.getByLabel('Note content editor').fill('Body-only note content');
    expect((await createResponse).status()).toBe(201);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expectUiInvariants(page, { step: 'after saving a body-only Note' });

    const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
    await page.reload();
    await expect(page.getByLabel('Note content editor')).toContainText('Body-only note content');
    await expectUiInvariants(page, {
      step: 'after reloading a body-only Note',
      allowBodyFocus: true,
    });

    const savedNote = await api.getNote(noteId);
    expect(savedNote.status).toBe(200);
    expect(savedNote.note?.title).toBeNull();
    await page.goto('/notes');
    const listResponse = await page.request.get('/api/v1/notes');
    expect((await listResponse.json()).items).toHaveLength(1);
    await expect(page.getByRole('link', { name: /Untitled note/ })).toHaveCount(1, {
      timeout: 15_000,
    });
    await expectUiInvariants(page, {
      step: 'after returning to the saved body-only Note list',
      allowBodyFocus: true,
    });
  }
);

test(
  'full-page edits return to the originating List view',
  { tag: ['@AC-71.6'] },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Seeded list note' });
    await page.goto('/notes');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expectUiInvariants(page, { step: 'after selecting the List view' });
    await page.getByRole('link', { name: /Seeded list note/ }).click();
    await expect(page).toHaveURL(new RegExp(`/notes/${seeded.id}$`));
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the seeded List Note',
    });

    const updateResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.getByRole('textbox', { name: 'Note title' }).fill('Edited list note');
    expect((await updateResponse).status()).toBe(200);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after saving the List Note title' });
    await page.getByRole('button', { name: 'Back to Notes' }).click();

    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('link', { name: /Edited list note/ })).toBeVisible();
    await expect(page.locator(`[data-note-id="${seeded.id}"] a[href]`)).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after returning to the edited List Note',
    });
    await page.reload();
    await expect(page.getByRole('link', { name: /Edited list note/ })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the edited List view',
      allowBodyFocus: true,
    });
  }
);

test(
  'full-page edits return to the originating Cards view',
  { tag: ['@AC-71.6'] },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Seeded card note' });
    await page.goto('/notes');
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cards', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expectUiInvariants(page, { step: 'after selecting the Cards view' });
    await page.getByRole('link', { name: /Seeded card note/ }).click();
    await expect(page).toHaveURL(new RegExp(`/notes/${seeded.id}$`));
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening the seeded Cards Note',
    });

    const updateResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.getByRole('textbox', { name: 'Note title' }).fill('Edited card note');
    expect((await updateResponse).status()).toBe(200);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after saving the Cards Note title' });
    await page.getByRole('button', { name: 'Back to Notes' }).click();

    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByRole('button', { name: 'Cards', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('link', { name: /Edited card note/ })).toBeVisible();
    await expect(page.locator(`[data-note-id="${seeded.id}"] a[href]`)).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after returning to the edited Cards Note',
    });
    await page.reload();
    await expect(page.getByRole('link', { name: /Edited card note/ })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the edited Cards view',
      allowBodyFocus: true,
    });
  }
);

test(
  'staying on a new Note keeps the unsaved title',
  { tag: ['@AC-71.6'] },
  async ({ page, owner }) => {
    const currentUser = await page.request.get('/api/v1/users/me');
    expect((await currentUser.json()).email).toBe(owner.email);
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening a new Note for the stay guard',
      allowBodyFocus: true,
    });
    await page.clock.install();
    await title.fill('Unsaved note title');
    await page.getByRole('link', { name: 'Notes', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(/unsaved changes/i);
    await expectUiInvariants(page, {
      step: 'after requesting Notes navigation with an unsaved title',
      clockControlled: true,
    });
    await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/new$/);
    await expect(title).toHaveValue('Unsaved note title');
    await expectUiInvariants(page, {
      step: 'after staying on the new Note',
      clockControlled: true,
    });
  }
);

test(
  'keeps a local edit paused at a real version conflict until Keep my version is chosen',
  {
    tag: ['@AC-71.4'],
  },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Base' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Base', { timeout: 15_000 });
    await expectUiInvariants(page, {
      step: 'after opening the seeded Note for conflict resolution',
      allowBodyFocus: true,
    });

    const remoteUpdate = await api.updateNote(seeded.id, {
      title: 'Remote',
      expectedVersion: seeded.version,
    });
    expect(remoteUpdate.status).toBe(200);

    let patchCount = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'PATCH' &&
        new URL(request.url()).pathname === `/api/v1/notes/${seeded.id}`
      ) {
        patchCount += 1;
      }
    });
    const conflictResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await title.fill('Local draft');
    expect((await conflictResponse).status()).toBe(409);
    await expect(page.getByRole('button', { name: 'Keep my version' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load latest version' })).toBeVisible();
    await expect(title).toHaveValue('Local draft');
    await expectUiInvariants(page, { step: 'after the Note save reports a version conflict' });

    await page.clock.install();
    await title.fill('Local draft after conflict');
    await page.clock.fastForward(2_000);
    await settleRequests(page);
    expect(patchCount).toBe(1);
    await expectUiInvariants(page, {
      step: 'after settling the second local draft edit',
      clockControlled: true,
    });

    const keepLocalResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await page.getByRole('button', { name: 'Keep my version' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    expect((await keepLocalResponse).status()).toBe(200);
    const saved = await api.getNote(seeded.id);
    expect(saved.note?.title).toBe('Local draft after conflict');
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after confirming the local Note version',
      clockControlled: true,
    });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
      'Local draft after conflict'
    );
    await expectUiInvariants(page, {
      step: 'after reloading the confirmed local Note version',
      allowBodyFocus: true,
      clockControlled: true,
    });
  }
);

test(
  'loads the latest server version when resolving a real Note conflict',
  {
    tag: ['@AC-71.4'],
  },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Base' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title' });
    await expect(title).toHaveValue('Base');
    await expectUiInvariants(page, {
      step: 'after opening the seeded Note for latest-version resolution',
      allowBodyFocus: true,
    });

    const remoteUpdate = await api.updateNote(seeded.id, {
      title: 'Remote',
      expectedVersion: seeded.version,
    });
    expect(remoteUpdate.status).toBe(200);

    const conflictResponse = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
        response.request().method() === 'PATCH'
      );
    });
    await title.fill('Local draft');
    expect((await conflictResponse).status()).toBe(409);
    await expect(page.getByRole('button', { name: 'Load latest version' })).toBeVisible();
    await expectUiInvariants(page, { step: 'after the Note save reports a version conflict' });

    await page.getByRole('button', { name: 'Load latest version' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(title).toHaveValue('Remote');
    await expect(page.getByRole('textbox', { name: 'Note title' })).toBeFocused();
    await expectUiInvariants(page, { step: 'after loading the latest Note version' });
    const saved = await api.getNote(seeded.id);
    expect(saved.note?.title).toBe('Remote');
  }
);

for (const [index, [width, height]] of NOTE_DIALOG_VIEWPORTS.entries()) {
  const choice = index % 2 === 0 ? 'Keep my version' : 'Load latest version';
  test(
    `centres the real Note conflict confirmation at ${width}×${height} after ${choice}`,
    { tag: ['@BUG-145.3', '@BUG-145.5', '@AC-152.2'] },
    async ({ page, api }) => {
      const setupHeight = height === 360 ? 600 : height;
      await page.setViewportSize({ width, height: setupHeight });
      const seeded = await api.createNote({ title: 'Conflict dialog placement base' });
      await page.goto(`/notes/${seeded.id}`);
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(title).toHaveValue('Conflict dialog placement base');
      await expectUiInvariants(page, {
        step: `after opening the Note for ${choice} at ${width}×${setupHeight}`,
        allowBodyFocus: true,
      });

      const remoteUpdate = await api.updateNote(seeded.id, {
        title: `Remote conflict version ${index}`,
        expectedVersion: seeded.version,
      });
      expect(remoteUpdate.status).toBe(200);
      const conflictResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
          response.request().method() === 'PATCH'
      );
      await title.fill(`Local conflict draft ${index}`);
      expect((await conflictResponse).status()).toBe(409);
      const choiceButton = page.getByRole('button', { name: choice, exact: true });
      await expect(choiceButton).toBeVisible();
      await expectUiInvariants(page, {
        step: `after the real Note conflict at ${width}×${setupHeight}`,
      });

      await choiceButton.click();
      const confirmation = page.getByRole('dialog');
      await expect(confirmation).toContainText(
        choice === 'Keep my version' ? 'Keep your version?' : 'Load the latest version?'
      );
      const cancel = confirmation.getByRole('button', { name: 'Cancel', exact: true });
      const confirm = confirmation.getByRole('button', { name: 'Confirm', exact: true });
      await expect(cancel).toBeFocused();
      await expectUiInvariants(page, {
        step: `after opening the ${choice} confirmation at ${width}×${setupHeight}`,
      });

      if (height === 360) {
        await page.setViewportSize({ width, height });
        await expectDialogCenteredAndInside(
          confirmation,
          width,
          height,
          `${choice} confirmation at ${width}×${height}`
        );
        await expectUiInvariants(page, {
          step: `while the ${choice} confirmation is open at ${width}×${height}`,
          allowBodyFocus: true,
        });
        await page.setViewportSize({ width, height: setupHeight });
        await expectUiInvariants(page, {
          step: `after restoring the ${choice} confirmation to ${width}×${setupHeight}`,
          allowBodyFocus: true,
        });
      }

      await pressAndExpectFocus(page, 'Shift+Tab', confirm, {
        target: cancel,
        step: `shift-tab from Cancel to Confirm for ${choice}`,
      });
      await expectUiInvariants(page, {
        step: `after shift-tabbing to Confirm for ${choice}`,
      });
      await pressAndExpectFocus(page, 'Tab', cancel, {
        target: confirm,
        step: `tab from Confirm to Cancel for ${choice}`,
      });
      await expectUiInvariants(page, {
        step: `after tabbing to Cancel for ${choice}`,
      });

      await pressAndExpectFocus(page, 'Escape', choiceButton, {
        step: `close the ${choice} confirmation with Escape`,
      });
      await expect(confirmation).toHaveCount(0);
      await expect(choiceButton).toBeFocused();
      await expectUiInvariants(page, {
        step: `after closing the ${choice} confirmation with Escape`,
      });

      await choiceButton.click();
      await expect(confirmation).toBeVisible();
      await expect(cancel).toBeFocused();
      await expectUiInvariants(page, {
        step: `after reopening the ${choice} confirmation`,
      });
      await cancel.click();
      await expect(confirmation).toHaveCount(0);
      await expect(choiceButton).toBeFocused();
      await expectUiInvariants(page, {
        step: `after canceling the reopened ${choice} confirmation`,
      });

      await choiceButton.click();
      await expect(confirmation).toBeVisible();
      await expect(cancel).toBeFocused();
      await expectUiInvariants(page, {
        step: `after reopening the ${choice} confirmation for Confirm`,
      });
      const saveResponse =
        choice === 'Keep my version'
          ? page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
                response.request().method() === 'PATCH'
            )
          : null;
      await confirm.click();
      if (saveResponse) expect((await saveResponse).status()).toBe(200);
      await expect(title).toHaveValue(
        choice === 'Keep my version'
          ? `Local conflict draft ${index}`
          : `Remote conflict version ${index}`
      );
      await expect(title).toBeFocused();
      await expectUiInvariants(page, {
        step: `after confirming ${choice} at ${width}×${setupHeight}`,
      });
    }
  );
}

// BUG-174.2: the conflict message must not make the Note page overflow the document at 360px tall.
for (const width of [390, 768, 1280] as const) {
  test(
    `keeps the Note page inside the window at ${width}×360 with the conflict message`,
    { tag: ['@BUG-174.2'] },
    async ({ page, api }) => {
      await page.setViewportSize({ width, height: 600 });
      const seeded = await api.createNote({ title: `Conflict overflow at ${width}px` });
      await page.goto(`/notes/${seeded.id}`);
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(title).toHaveValue(`Conflict overflow at ${width}px`);
      await expectUiInvariants(page, {
        step: `after opening the Note for the #174 conflict check at ${width}×600`,
        allowBodyFocus: true,
      });

      const remoteUpdate = await api.updateNote(seeded.id, {
        title: `Remote #174 conflict at ${width}px`,
        expectedVersion: seeded.version,
      });
      expect(remoteUpdate.status).toBe(200);
      const conflictResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/notes/${seeded.id}` &&
          response.request().method() === 'PATCH'
      );
      await title.fill(`Local #174 conflict at ${width}px`);
      expect((await conflictResponse).status()).toBe(409);
      const keepMyVersion = page.getByRole('button', { name: 'Keep my version', exact: true });
      await expect(keepMyVersion).toBeVisible();
      await expectUiInvariants(page, {
        step: `after the real Note conflict for #174 at ${width}×600`,
      });

      await page.setViewportSize({ width, height: 360 });
      await expectUiInvariants(page, {
        step: `final #174 document overflow check with the conflict message at ${width}×360`,
        allowBodyFocus: true,
      });
    }
  );
}

test(
  'BUG-144.69 refreshes a stale Note after return and keeps local text in the resulting conflict',
  { tag: ['@BUG-144.69'] },
  async ({ page, api }) => {
    const seeded = await api.createNote({ title: 'Stale return base' });
    await page.goto(`/notes/${seeded.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toHaveValue('Stale return base');

    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 300_001));
    const remoteUpdate = await api.updateNote(seeded.id, {
      title: 'Remote after the cache went stale',
      expectedVersion: seeded.version,
    });
    expect(remoteUpdate.status).toBe(200);
    await title.fill('Local draft after quiet return');

    const heldCheck = await holdRequest(page, '**/api/v1/users/me');
    const finishVisibilityTrace = await observePrivateContentVisibility(page);
    const userResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/users/me'
    );
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await heldCheck.seen;
      await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
      await expect(title).toHaveValue('Local draft after quiet return');
      heldCheck.released();
      expect((await userResponse).status()).toBe(200);

      await expect(
        page.getByRole('button', { name: 'Keep my version', exact: true })
      ).toBeVisible();
      await expect(title).toHaveValue('Local draft after quiet return');
      await expect(title).toBeFocused();
      expect(await finishVisibilityTrace()).toBe(false);
      await expectUiInvariants(page, {
        step: 'after a stale return fetch found a newer Note version',
        clockControlled: true,
      });
    } finally {
      heldCheck.released();
    }
  }
);
