import { randomUUID } from 'node:crypto';
import type { APIResponse, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { createApi } from '../support/api';
import type { NoteDetail } from '../support/api';
import { createOtherOwnerContext, uniqueTagName } from '../support/tag-test-helpers';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

// A positive id that no test user can own, so the lookup reaches the ownership check.
const MISSING_NOTE_ID = Number.MAX_SAFE_INTEGER;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function noteLinkInList(page: Page, listName: 'Notes cards' | 'Notes list', title: string) {
  return page.getByRole('list', { name: listName }).getByRole('link', { name: title });
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function requireNote(api: ReturnType<typeof createApi>, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

async function expectNoteEventually(
  api: ReturnType<typeof createApi>,
  id: number,
  expected: Partial<NoteDetail>
): Promise<NoteDetail> {
  let latest: NoteDetail | undefined;
  await expect
    .poll(async () => {
      const result = await api.getNote(id);
      latest = result.note;
      return result;
    })
    .toMatchObject({ status: 200, note: expected });
  if (!latest) throw new Error(`Note ${id} was not returned after its lifecycle update`);
  return latest;
}

async function expectNoteDeletedEventually(
  api: ReturnType<typeof createApi>,
  id: number
): Promise<void> {
  await expect.poll(async () => (await api.getNote(id)).status).toBe(404);
}

async function selectCollection(
  page: Page,
  collection: 'Active' | 'Archived',
  count: number,
  options: { allowBodyFocus?: boolean } = {}
): Promise<void> {
  const button = page.getByRole('button', { name: `${collection} ${count}`, exact: true });
  await expect(button).toBeVisible();
  if (options.allowBodyFocus) {
    await expectUiInvariants(page, {
      step: `after reload before selecting ${collection}`,
      allowBodyFocus: true,
    });
  }
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expectUiInvariants(page, { step: `after selecting ${collection} Notes` });
}

async function openCardActions(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: `More actions for ${title}` }).click();
}

async function confirmMoveToTrash(page: Page, title: string): Promise<void> {
  await openCardActions(page, title);
  await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expectUiInvariants(page, { step: `after opening Note trash guard for ${title}` });
  await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
}

async function expectNoNoteInCardAndListCollections(page: Page, title: string): Promise<void> {
  await page.reload();
  const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
  await cardsButton.click();
  await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
  await expectUiInvariants(page, { step: 'after selecting Cards while verifying removed Note' });

  await selectCollection(page, 'Active', 0);
  await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
  await expect(noteLinkInList(page, 'Notes cards', title)).toHaveCount(0);
  await selectCollection(page, 'Archived', 0);
  await expect(page.getByRole('heading', { name: 'No archived notes' })).toBeVisible();
  await expect(noteLinkInList(page, 'Notes cards', title)).toHaveCount(0);

  const listButton = page.getByRole('button', { name: 'List', exact: true });
  await listButton.click();
  await expect(listButton).toHaveAttribute('aria-pressed', 'true');
  await expectUiInvariants(page, { step: 'after selecting List while verifying removed Note' });
  await selectCollection(page, 'Active', 0);
  await expect(page.getByRole('heading', { name: 'No active notes yet' })).toBeVisible();
  await expect(noteLinkInList(page, 'Notes list', title)).toHaveCount(0);
  await selectCollection(page, 'Archived', 0);
  await expect(page.getByRole('heading', { name: 'No archived notes' })).toBeVisible();
  await expect(noteLinkInList(page, 'Notes list', title)).toHaveCount(0);
}

test(
  'archives a Card, restores it from Archived, and confirms Trash after Cancel leaves it unchanged',
  { tag: ['@AC-73.1', '@AC-73.3'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Lifecycle Card Note');
    const created = await api.createNote({ title, content: textDocument('Card lifecycle body') });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    await cardsButton.click();
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expect(noteLinkInList(page, 'Notes cards', title)).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening lifecycle Note Card list' });
    await openCardActions(page, title);
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await expect
      .poll(async () => {
        const result = await api.getNote(created.id);
        return result.status === 200 ? result.note?.archivedAt : null;
      })
      .toEqual(expect.any(String));
    await expect(page.getByRole('button', { name: 'Active 0', exact: true })).toBeVisible();
    // known defect #144: Archive can remove the activated control and leave focus on body.
    await expectUiInvariants(page, {
      step: 'after archiving Note from Cards',
      allowBodyFocus: true,
    });

    await page.reload();
    await selectCollection(page, 'Archived', 1, { allowBodyFocus: true });
    await expect(noteLinkInList(page, 'Notes cards', title)).toBeVisible();
    await openCardActions(page, title);
    await page.getByRole('menuitem', { name: 'Restore', exact: true }).click();
    await expectNoteEventually(api, created.id, { archivedAt: null });
    await page.reload();
    await selectCollection(page, 'Active', 1, { allowBodyFocus: true });
    await expect(page.getByRole('button', { name: 'Archived 0', exact: true })).toBeVisible();
    await expect(noteLinkInList(page, 'Notes cards', title)).toBeVisible();

    await openCardActions(page, title);
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(noteLinkInList(page, 'Notes cards', title)).toBeVisible();
    await expectUiInvariants(page, { step: 'after cancelling Note trash confirmation' });
    await expectNoteEventually(api, created.id, { title, archivedAt: null });

    await confirmMoveToTrash(page, title);
    await expectNoteDeletedEventually(api, created.id);
    await expect(page.getByRole('button', { name: 'Active 0', exact: true })).toBeFocused();
    await expectUiInvariants(page, { step: 'after confirming Note trash removal' });
    await expectNoNoteInCardAndListCollections(page, title);

    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('heading', { name: 'Note unavailable' })).toBeVisible();
    await expect(page.getByText('This note is unavailable.', { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening unavailable lifecycle Note',
      allowBodyFocus: true,
    });
  }
);

test(
  'archives a Note from the full-page editor and keeps the lifecycle state after reload',
  { tag: ['@AC-73.1'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Lifecycle editor Note');
    const body = 'The editor initiated this archive.';
    const created = await api.createNote({ title, content: textDocument(body) });

    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expectUiInvariants(page, {
      step: 'after opening lifecycle editor Note',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect
      .poll(async () => {
        const result = await api.getNote(created.id);
        return result.status === 200 ? result.note?.archivedAt : null;
      })
      .toEqual(expect.any(String));
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    // known defect #144: Archive can remove the activated control and leave focus on body.
    await expectUiInvariants(page, {
      step: 'after archiving Note from editor',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading archived editor Note',
      allowBodyFocus: true,
    });
    await expectNoteEventually(api, created.id, { title });
  }
);

test(
  'edits an archived Note in the editor without restoring it or changing collection counts',
  { tag: ['@AC-73.2'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Archived editor Note');
    const body = 'Original archived body.';
    const updatedTitle = `${title} edited`;
    const updatedBody = 'Updated while the Note remains archived.';
    const created = await api.createNote({ title, content: textDocument(body) });
    const beforeArchive = await requireNote(api, created.id);
    const archiveResponse = await api.archiveNote(created.id, beforeArchive.version);
    expect(archiveResponse.status()).toBe(200);
    const archivedNote = (await archiveResponse.json()) as NoteDetail;
    expect(archivedNote.archivedAt).toEqual(expect.any(String));
    const archivedAt = archivedNote.archivedAt;
    const initialCounts = (await api.listNotes()).counts;

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    await cardsButton.click();
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expectUiInvariants(page, { step: 'after opening Cards for archived Note edit' });
    await selectCollection(page, 'Archived', initialCounts.archived);
    const cardLink = noteLinkInList(page, 'Notes cards', title);
    await expect(cardLink).toBeVisible();
    await cardLink.click();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByLabel('Note details')).toContainText('Archived');
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after opening archived Note editor',
    });

    const titleInput = page.getByRole('textbox', { name: 'Note title' });
    const contentEditor = page.getByLabel('Note content editor');
    await titleInput.fill(updatedTitle);
    await contentEditor.click();
    await pressAndExpectFocus(
      page,
      'ControlOrMeta+A',
      page.locator('[contenteditable="true"][aria-label="Note content editor"]')
    );
    await page.keyboard.type(updatedBody);
    await expect(titleInput).toHaveValue(updatedTitle);
    await expect(contentEditor).toContainText(updatedBody);
    await expectUiInvariants(page, { step: 'after editing archived Note title and content' });
    await expectNoteEventually(api, created.id, {
      title: updatedTitle,
      content: textDocument(updatedBody),
      archivedAt,
    });

    await page.reload();
    await expect(titleInput).toHaveValue(updatedTitle);
    await expect(contentEditor).toContainText(updatedBody);
    await expect(page.getByLabel('Note details')).toContainText('Archived');
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading edited archived Note',
      allowBodyFocus: true,
    });
    await expect.poll(() => api.listNotes()).toMatchObject({ counts: initialCounts });

    await page.goto('/notes');
    const cardViewButton = page.getByRole('button', { name: 'Cards', exact: true });
    await cardViewButton.click();
    await expect(cardViewButton).toHaveAttribute('aria-pressed', 'true');
    await expectUiInvariants(page, { step: 'after returning to Cards for archived Note' });
    await selectCollection(page, 'Active', initialCounts.active);
    await expect(noteLinkInList(page, 'Notes cards', updatedTitle)).toHaveCount(0);
    await selectCollection(page, 'Archived', initialCounts.archived);
    await expect(noteLinkInList(page, 'Notes cards', updatedTitle)).toBeVisible();
    await expectNoteEventually(api, created.id, {
      title: updatedTitle,
      content: textDocument(updatedBody),
      archivedAt,
    });
  }
);

test(
  'returns the same 404 for another owner and missing Notes, including lifecycle mutations',
  { tag: ['@AC-73.3'] },
  async ({ api, browser, baseURL }) => {
    const title = uniqueTitle('Private lifecycle Note');
    const created = await api.createNote({ title, content: textDocument('Owner A body') });
    const before = await requireNote(api, created.id);
    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const cases: Array<{
        name: string;
        request: (id: number) => Promise<APIResponse>;
      }> = [
        { name: 'GET', request: (id) => otherApi.getNoteRaw(id) },
        {
          name: 'PATCH',
          request: (id) =>
            otherApi.updateNoteRaw(id, {
              title: 'Forbidden edit',
              expectedVersion: before.version,
            }),
        },
        { name: 'archive', request: (id) => otherApi.archiveNote(id, before.version) },
        { name: 'restore', request: (id) => otherApi.restoreArchivedNote(id, before.version) },
        { name: 'DELETE', request: (id) => otherApi.deleteNote(id, before.version) },
        {
          name: 'restore-deleted',
          request: (id) => otherApi.restoreDeletedNote(id, before.version),
        },
      ];

      for (const { name, request } of cases) {
        const foreignResponse = await request(created.id);
        const missingResponse = await request(MISSING_NOTE_ID);
        expect(foreignResponse.status(), `${name} foreign Note status`).toBe(404);
        expect(missingResponse.status(), `${name} missing Note status`).toBe(404);
        expect(await foreignResponse.json(), `${name} foreign and missing problem details`).toEqual(
          await missingResponse.json()
        );
      }

      await expect.poll(() => api.getNote(created.id)).toEqual({ status: 200, note: before });

      const deletedTitle = uniqueTitle('Deleted lifecycle Note');
      const deleted = await api.createNote({ title: deletedTitle });
      const deletedDetail = await requireNote(api, deleted.id);
      const deleteResponse = await api.deleteNote(deleted.id, deletedDetail.version);
      expect(deleteResponse.status()).toBe(200);
      for (const response of [
        await api.getNoteRaw(deleted.id),
        await api.updateNoteRaw(deleted.id, {
          title: 'Forbidden after deletion',
          expectedVersion: deletedDetail.version,
        }),
        await api.archiveNote(deleted.id, deletedDetail.version),
      ]) {
        expect(response.status()).toBe(404);
      }
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'Undo restores archived and active Notes, while restore-deleted preserves archived data',
  { tag: ['@AC-73.4'] },
  async ({ api, page }) => {
    const archivedTitle = uniqueTitle('Undo archived Note');
    const activeTitle = uniqueTitle('Undo active Note');
    const archivedCreated = await api.createNote({ title: archivedTitle });
    const activeCreated = await api.createNote({ title: activeTitle });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    await cardsButton.click();
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await expectUiInvariants(page, { step: 'after opening Cards for Note Undo coverage' });
    await openCardActions(page, archivedTitle);
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await expect
      .poll(async () => {
        const result = await api.getNote(archivedCreated.id);
        return result.status === 200 ? result.note?.archivedAt : null;
      })
      .toEqual(expect.any(String));
    // known defect #144: Archive can remove the activated control and leave focus on body.
    await expectUiInvariants(page, {
      step: 'after archiving Note before Undo coverage',
      allowBodyFocus: true,
    });
    const archivedBeforeTrash = await requireNote(api, archivedCreated.id);
    const originalArchivedAt = archivedBeforeTrash.archivedAt;

    await selectCollection(page, 'Archived', 1);
    await confirmMoveToTrash(page, archivedTitle);
    await expectNoteDeletedEventually(api, archivedCreated.id);
    const archivedUndo = page.getByRole('button', {
      name: `Undo Note ${archivedCreated.id} delete`,
    });
    await expect(archivedUndo).toBeVisible();
    await archivedUndo.click();
    await expectNoteEventually(api, archivedCreated.id, { archivedAt: originalArchivedAt });
    // known defect #144: toast Undo can leave focus on body after the toast unmounts.
    await expectUiInvariants(page, {
      step: 'after restoring archived Note with Undo',
      allowBodyFocus: true,
    });
    await page.reload();
    await selectCollection(page, 'Archived', 1, { allowBodyFocus: true });
    await expect(noteLinkInList(page, 'Notes cards', archivedTitle)).toBeVisible();

    await selectCollection(page, 'Active', 1);
    await confirmMoveToTrash(page, activeTitle);
    await expectNoteDeletedEventually(api, activeCreated.id);
    const activeUndo = page.getByRole('button', {
      name: `Undo Note ${activeCreated.id} delete`,
    });
    await expect(activeUndo).toBeVisible();
    await activeUndo.click();
    await expectNoteEventually(api, activeCreated.id, { archivedAt: null });
    // known defect #144: toast Undo can leave focus on body after the toast unmounts.
    await expectUiInvariants(page, {
      step: 'after restoring active Note with Undo',
      allowBodyFocus: true,
    });
    await page.reload();
    await selectCollection(page, 'Active', 1, { allowBodyFocus: true });
    await expect(noteLinkInList(page, 'Notes cards', activeTitle)).toBeVisible();
    await expect(noteLinkInList(page, 'Notes cards', archivedTitle)).toHaveCount(0);

    const preservedTitle = uniqueTitle('API restore-deleted Note');
    const tagNames = [uniqueTagName(), uniqueTagName()];
    const preservedCreated = await api.createNote({
      title: preservedTitle,
      content: textDocument('Preserved body'),
      tags: tagNames.map((name) => ({ name })),
    });
    const beforeArchive = await requireNote(api, preservedCreated.id);
    const archiveResponse = await api.archiveNote(preservedCreated.id, beforeArchive.version);
    expect(archiveResponse.status()).toBe(200);
    const archived = (await archiveResponse.json()) as NoteDetail;
    const deleteResponse = await api.deleteNote(preservedCreated.id, archived.version);
    expect(deleteResponse.status()).toBe(200);
    const receipt = (await deleteResponse.json()) as { id: number; version: number };
    expect(receipt.id).toBe(preservedCreated.id);

    const restoreResponse = await api.restoreDeletedNote(preservedCreated.id, receipt.version);
    expect(restoreResponse.status()).toBe(200);
    const restored = (await restoreResponse.json()) as NoteDetail;
    expect(restored).toMatchObject({
      title: preservedTitle,
      content: textDocument('Preserved body'),
      archivedAt: archived.archivedAt,
      tags: archived.tags,
    });
    await expectNoteEventually(api, preservedCreated.id, {
      title: preservedTitle,
      content: textDocument('Preserved body'),
      archivedAt: archived.archivedAt,
      tags: archived.tags,
    });
  }
);

// Known defect #144 (GitHub issue #144): toast Undo can leave focus on body.
test.fail(
  'moves focus off body after using the Note deletion toast Undo',
  async ({ api, page }) => {
    const title = uniqueTitle('Note Undo focus');
    const created = await api.createNote({ title });

    await page.goto('/notes');
    const cardsButton = page.getByRole('button', { name: 'Cards', exact: true });
    await cardsButton.click();
    await expect(cardsButton).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: `More actions for ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    const undo = page.getByRole('button', { name: `Undo Note ${created.id} delete` });
    await expect(undo).toBeVisible();
    await undo.click();
    await expectNoteEventually(api, created.id, { archivedAt: null });
    expect(
      await page.evaluate(
        () => document.activeElement === document.body || document.activeElement === null
      )
    ).toBe(false);
  }
);
