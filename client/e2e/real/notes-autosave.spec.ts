import { expect, test } from '../support/fixtures';
import { settleRequests } from '../support/network';
import { expectUiInvariants } from '../support/ui-invariants';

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
    // known defect #144: the activated Note link unmounts after route change.
    await expectUiInvariants(page, {
      step: 'after opening the seeded List Note',
      allowBodyFocus: true,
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
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the edited List Note',
      allowBodyFocus: true,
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
    // known defect #144: the activated Note link unmounts after route change.
    await expectUiInvariants(page, {
      step: 'after opening the seeded Cards Note',
      allowBodyFocus: true,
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
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the edited Cards Note',
      allowBodyFocus: true,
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
    });
    await dialog.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/new$/);
    await expect(title).toHaveValue('Unsaved note title');
    await expectUiInvariants(page, { step: 'after staying on the new Note' });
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
    await expectUiInvariants(page, { step: 'after settling the second local draft edit' });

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
    // known defect #144: confirming a conflict can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after confirming the local Note version',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
      'Local draft after conflict'
    );
    await expectUiInvariants(page, {
      step: 'after reloading the confirmed local Note version',
      allowBodyFocus: true,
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
    // known defect #144: confirming a conflict can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after loading the latest Note version',
      allowBodyFocus: true,
    });
    const saved = await api.getNote(seeded.id);
    expect(saved.note?.title).toBe('Remote');
  }
);
