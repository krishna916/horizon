import { randomUUID } from 'node:crypto';
import type { Locator, Page, Request } from '@playwright/test';
import type { createApi, CreatedNote } from '../support/api';
import { CSV_FILE, PNG_IMAGE, SECOND_PNG_IMAGE, TEXT_FILE } from '../support/files';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { imageFileIds, requireNote, textDocument } from '../support/note-file-helpers';
import { expectUiInvariants } from '../support/ui-invariants';
import {
  activateAndExpectFocus,
  chooseMenuItemAndExpectFocus,
  expectCaretAtEndOfText,
  expectFocusedAndVisible,
  expectImageAfterText,
  expectNotesUiInvariants,
  expectVisibleInViewport,
} from '../support/notes-focus';

type NotesApi = ReturnType<typeof createApi>;
type View = 'Cards' | 'List';

function unique(label: string): string {
  return `${label} ${randomUUID()}`;
}

/** Creates the Notes one after another, so the list shows the last one first. */
async function seedNotes(api: NotesApi, labels: readonly string[]) {
  const notes: Array<CreatedNote & { title: string }> = [];
  for (const label of labels) {
    const title = unique(label);
    notes.push({ ...(await api.createNote({ title })), title });
  }
  return notes;
}

function noteLink(page: Page, view: View, title: string): Locator {
  const listName = view === 'Cards' ? 'Notes cards' : 'Notes list';
  return page.getByRole('list', { name: listName }).getByRole('link', { name: title });
}

function button(page: Page, name: string): Locator {
  return page.getByRole('button', { name, exact: true });
}

async function openNotes(page: Page, view: View): Promise<void> {
  await page.goto('/notes');
  const viewButton = button(page, view);
  await expect(viewButton).toBeVisible();
  await viewButton.focus();
  await pressAndExpectFocus(page, 'Enter', viewButton, {
    target: viewButton,
    step: `selecting the ${view} view`,
  });
  await expect(viewButton).toHaveAttribute('aria-pressed', 'true');
  await expectNotesUiInvariants(page, `after selecting the ${view} view`);
}

async function openEditor(page: Page, note: { id: number; title: string }): Promise<void> {
  await page.goto(`/notes/${note.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(note.title);
}

async function expectPendingButNotDisabled(control: Locator): Promise<void> {
  await expect(control).toHaveAttribute('aria-disabled', 'true');
  await expect(control).toHaveJSProperty('disabled', false);
}

async function confirmTrash(page: Page, expected: Locator, step: string): Promise<void> {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
  await confirm.focus();
  await expect(confirm).toBeFocused();
  await pressAndExpectFocus(page, 'Enter', expected, { target: confirm, step });
  await expectVisibleInViewport(expected, step);
}

// ---------------------------------------------------------------------------------------------
// 1. Editor lifecycle
// ---------------------------------------------------------------------------------------------

const editorSizes = [
  { width: 1280, height: 900 },
  { width: 390, height: 800 },
  { width: 1280, height: 360 },
] as const;

for (const size of editorSizes) {
  test(
    `editor Archive, Restore from Archive and small Restore keep their focus targets at ${size.width}x${size.height}`,
    { tag: ['@BUG-144.33'] },
    async ({ api, page }) => {
      const [note] = await seedNotes(api, ['Editor lifecycle']);
      if (!note) throw new Error('The Note was not created');
      await page.setViewportSize(size);
      await openEditor(page, note);

      const archive = button(page, 'Archive');
      const restoreFromArchive = button(page, 'Restore from Archive');
      const archiveRequest = await holdRequest(page, '**/api/v1/notes/*/archive', 0, 'POST');
      await archive.focus();
      await pressAndExpectFocus(page, 'Enter', archive, {
        target: archive,
        step: 'pressing Archive in the editor',
      });
      await archiveRequest.seen;
      await expectPendingButNotDisabled(archive);
      await expectFocusedAndVisible(archive, 'while Archive runs');
      await expectNotesUiInvariants(page, 'while the editor Archive request is held');
      archiveRequest.released();
      await expectFocusedAndVisible(restoreFromArchive, 'after the editor Archive succeeds');
      await expectNotesUiInvariants(page, 'after the editor Archive succeeds');

      const restoreRequest = await holdRequest(page, '**/api/v1/notes/*/restore', 0, 'POST');
      await pressAndExpectFocus(page, 'Enter', restoreFromArchive, {
        target: restoreFromArchive,
        step: 'pressing Restore from Archive in the editor',
      });
      await restoreRequest.seen;
      await expectPendingButNotDisabled(restoreFromArchive);
      await expectFocusedAndVisible(restoreFromArchive, 'while Restore from Archive runs');
      restoreRequest.released();
      await expectFocusedAndVisible(archive, 'after Restore from Archive succeeds');
      await expectNotesUiInvariants(page, 'after Restore from Archive succeeds');

      await pressAndExpectFocus(page, 'Enter', restoreFromArchive, {
        target: archive,
        step: 'archiving again to reach the small Restore',
      });
      const smallRestore = button(page, 'Restore');
      await expect(smallRestore).toBeVisible();
      await smallRestore.focus();
      await expect(smallRestore).toBeFocused();
      await pressAndExpectFocus(
        page,
        'Enter',
        page.getByRole('button', { name: /^More actions/ }),
        {
          target: smallRestore,
          step: 'pressing the small Restore',
        }
      );
      await expect(smallRestore).toHaveCount(0);
      await expectVisibleInViewport(
        page.getByRole('button', { name: /^More actions/ }),
        'after the small Restore'
      );
      await expectNotesUiInvariants(page, 'after the small Restore');
    }
  );
}

test(
  'a stale version gives a real 409 and Archive keeps focus in the editor',
  { tag: ['@BUG-144.35'] },
  async ({ api, page }) => {
    const [note] = await seedNotes(api, ['Editor archive conflict']);
    if (!note) throw new Error('The Note was not created');
    await openEditor(page, note);
    expect(
      (
        await api.updateNote(note.id, {
          title: unique('Changed elsewhere'),
          expectedVersion: note.version,
        })
      ).status
    ).toBe(200);

    const archive = button(page, 'Archive');
    await activateAndExpectFocus(page, archive, archive, 'pressing Archive on a stale version');
    await expect(page.getByText('This note changed elsewhere.')).toBeVisible();
    await expectFocusedAndVisible(archive, 'after the real 409 on Archive');
    await expectNotesUiInvariants(page, 'after the real 409 on editor Archive');
  }
);

// ---------------------------------------------------------------------------------------------
// 2. Card lifecycle
// ---------------------------------------------------------------------------------------------

for (const view of ['Cards', 'List'] as const) {
  test(
    `${view}: Archive on a middle, the last and the only Note hands focus to the next target`,
    { tag: ['@BUG-144.37'] },
    async ({ api, page }) => {
      // The list shows the newest first: n3, n2, n1.
      const [n1, n2, n3] = await seedNotes(api, ['N1', 'N2', 'N3']);
      if (!n1 || !n2 || !n3) throw new Error('The Notes were not created');
      await openNotes(page, view);
      await expect(
        page
          .getByRole('list', { name: view === 'Cards' ? 'Notes cards' : 'Notes list' })
          .getByRole('link')
      ).toHaveText([
        new RegExp(`^${n3.title}`),
        new RegExp(`^${n2.title}`),
        new RegExp(`^${n1.title}`),
      ]);

      const archiveRequest = await holdRequest(page, '**/api/v1/notes/*/archive', 0, 'POST');
      const trigger = page.getByRole('button', { name: `More actions for ${n2.title}` });
      await trigger.focus();
      const menuItemFocus = page.getByRole('menuitem').first();
      await pressAndExpectFocus(page, 'Enter', menuItemFocus, {
        target: trigger,
        step: 'opening the menu',
      });
      const archiveItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await archiveItem.focus();
      await pressAndExpectFocus(page, 'Enter', trigger, {
        target: archiveItem,
        step: 'Archive on a middle Note while the request runs',
      });
      await archiveRequest.seen;
      await expectFocusedAndVisible(trigger, 'while the card Archive runs');
      archiveRequest.released();
      await expectFocusedAndVisible(
        noteLink(page, view, n1.title),
        'after archiving the middle Note'
      );
      await expectNotesUiInvariants(page, 'after archiving the middle Note');

      await chooseMenuItemAndExpectFocus(
        page,
        n1.title,
        'Archive',
        noteLink(page, view, n3.title),
        'Archive on the last Note'
      );
      await expectVisibleInViewport(
        noteLink(page, view, n3.title),
        'after archiving the last Note'
      );
      await expectNotesUiInvariants(page, 'after archiving the last Note');

      await chooseMenuItemAndExpectFocus(
        page,
        n3.title,
        'Archive',
        button(page, 'Active 0'),
        'Archive on the only Note'
      );
      await expectVisibleInViewport(button(page, 'Active 0'), 'after archiving the only Note');
      await expectNotesUiInvariants(page, 'after archiving the only Note');
    }
  );

  test(
    `${view}: Move to Trash on a Note and Restore on an archived Note hand focus to the next target`,
    { tag: ['@BUG-144.37'] },
    async ({ api, page }) => {
      const [n1, n2, n3] = await seedNotes(api, ['N1', 'N2', 'N3']);
      if (!n1 || !n2 || !n3) throw new Error('The Notes were not created');
      await openNotes(page, view);
      await expect(noteLink(page, view, n2.title)).toBeVisible();

      await openTrashDialog(page, n2.title);
      const trashRequest = await holdRequest(page, '**/api/v1/notes/*', 0, 'DELETE');
      const trashConfirm = page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Move to Trash', exact: true });
      await trashConfirm.focus();
      await pressAndExpectFocus(page, 'Enter', button(page, 'Moving…'), {
        target: trashConfirm,
        step: 'confirming Move to Trash while the request runs',
      });
      await trashRequest.seen;
      await expectFocusedAndVisible(button(page, 'Moving…'), 'while the card Trash runs');
      trashRequest.released();
      await expectFocusedAndVisible(noteLink(page, view, n1.title), 'after the card Trash');
      await expectNotesUiInvariants(page, 'after the card Move to Trash');

      // Archive the two remaining Notes through the API, then restore from Archived.
      const fresh = await api.listNotes();
      for (const item of fresh.items) {
        expect((await api.archiveNote(item.id, item.version)).status()).toBe(200);
      }
      await page.reload();
      const archivedButton = page.getByRole('button', { name: /^Archived/ });
      await archivedButton.focus();
      await pressAndExpectFocus(page, 'Enter', archivedButton, {
        target: archivedButton,
        step: 'selecting Archived',
      });
      await expect(archivedButton).toHaveAttribute('aria-pressed', 'true');
      await expect(noteLink(page, view, n3.title)).toBeVisible();
      const restoreRequest = await holdRequest(page, '**/api/v1/notes/*/restore', 0, 'POST');
      const restoreTrigger = page.getByRole('button', { name: `More actions for ${n3.title}` });
      await chooseMenuItemAndExpectFocus(
        page,
        n3.title,
        'Restore',
        restoreTrigger,
        'Restore on an archived Note while the request runs'
      );
      await restoreRequest.seen;
      await expectFocusedAndVisible(restoreTrigger, 'while the card Restore runs');
      restoreRequest.released();
      await expectFocusedAndVisible(noteLink(page, view, n1.title), 'after the card Restore');
      await expectNotesUiInvariants(page, 'after the archived card Restore');
    }
  );
}

/** Opens a Note's menu and chooses Move to Trash, which opens the confirmation on Cancel. */
async function openTrashDialog(page: Page, title: string): Promise<void> {
  const trigger = page.getByRole('button', { name: `More actions for ${title}` });
  await trigger.focus();
  await pressAndExpectFocus(page, 'Enter', page.getByRole('menuitem').first(), {
    target: trigger,
    step: `opening More actions for ${title}`,
  });
  const menuItem = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
  await menuItem.focus();
  await expect(menuItem).toBeFocused();
  await pressAndExpectFocus(
    page,
    'Enter',
    page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }),
    { target: menuItem, step: 'choosing Move to Trash' }
  );
}

test(
  'a stale version gives a real 409 on card Archive and focus stays on More actions',
  { tag: ['@BUG-144.39'] },
  async ({ api, page }) => {
    const [n1, n2] = await seedNotes(api, ['N1', 'N2']);
    if (!n1 || !n2) throw new Error('The Notes were not created');
    await openNotes(page, 'Cards');
    await expect(noteLink(page, 'Cards', n2.title)).toBeVisible();
    expect(
      (
        await api.updateNote(n2.id, {
          title: unique('Changed elsewhere'),
          expectedVersion: n2.version,
        })
      ).status
    ).toBe(200);

    const trigger = page.getByRole('button', { name: `More actions for ${n2.title}` });
    await chooseMenuItemAndExpectFocus(
      page,
      n2.title,
      'Archive',
      trigger,
      'Archive on a stale card'
    );
    await expect(page.getByRole('alert').filter({ hasText: 'changed elsewhere' })).toBeVisible();
    await expectFocusedAndVisible(trigger, 'after the real 409 on card Archive');
    await expectNotesUiInvariants(page, 'after the real 409 on card Archive');
  }
);

// ---------------------------------------------------------------------------------------------
// 3. Notices
// ---------------------------------------------------------------------------------------------

for (const view of ['Cards', 'List'] as const) {
  test(
    `${view}: Undo archive and Undo delete focus the restored Note`,
    { tag: ['@BUG-144.41'] },
    async ({ api, page }) => {
      const [n1, n2, n3] = await seedNotes(api, ['N1', 'N2', 'N3']);
      if (!n1 || !n2 || !n3) throw new Error('The Notes were not created');
      await openNotes(page, view);

      await chooseMenuItemAndExpectFocus(
        page,
        n2.title,
        'Archive',
        noteLink(page, view, n1.title),
        'Archive before Undo'
      );
      const undoArchive = button(page, `Undo Note ${n2.id} archive`);
      await expect(undoArchive).toBeVisible();
      await activateAndExpectFocus(
        page,
        undoArchive,
        noteLink(page, view, n2.title),
        'Undo archive'
      );
      await expectNotesUiInvariants(page, 'after Undo archive');

      await openTrashDialog(page, n1.title);
      await confirmTrash(page, noteLink(page, view, n3.title), 'trashing a Note before Undo');
      const undoDelete = button(page, `Undo Note ${n1.id} delete`);
      await expect(undoDelete).toBeVisible();
      await activateAndExpectFocus(page, undoDelete, noteLink(page, view, n1.title), 'Undo delete');
      await expectNotesUiInvariants(page, 'after Undo delete');
    }
  );
}

test(
  'Dismiss moves to the next notice, then the previous one, then the page target',
  { tag: ['@BUG-144.41'] },
  async ({ api, page }) => {
    const notes = await seedNotes(api, ['N1', 'N2', 'N3', 'N4']);
    await openNotes(page, 'Cards');
    const [n1, n2, n3, n4] = notes;
    if (!n1 || !n2 || !n3 || !n4) throw new Error('The Notes were not created');
    // The list shows n4, n3, n2, n1.
    await chooseMenuItemAndExpectFocus(
      page,
      n3.title,
      'Archive',
      noteLink(page, 'Cards', n2.title),
      'first archive'
    );
    await chooseMenuItemAndExpectFocus(
      page,
      n2.title,
      'Archive',
      noteLink(page, 'Cards', n1.title),
      'second archive'
    );
    await chooseMenuItemAndExpectFocus(
      page,
      n1.title,
      'Archive',
      noteLink(page, 'Cards', n4.title),
      'third archive'
    );

    const dismissals = page.getByRole('region', { name: 'Note updates' }).getByRole('button', {
      name: /^Dismiss Note \d+ notice$/,
    });
    await expect(dismissals).toHaveCount(3);
    const names = await dismissals.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('aria-label') ?? '')
    );
    const [first, middle, last] = names.map((name) => button(page, name));
    if (!first || !middle || !last) throw new Error('Expected three notices');

    await activateAndExpectFocus(page, middle, last, 'Dismiss the middle notice');
    await activateAndExpectFocus(page, last, first, 'Dismiss the last notice');
    await activateAndExpectFocus(
      page,
      first,
      page.locator('#notes-heading'),
      'Dismiss the final notice'
    );
    await expectNotesUiInvariants(page, 'after dismissing every notice');
  }
);

test(
  'in the editor, Undo and Dismiss focus Back to Notes',
  { tag: ['@BUG-144.41'] },
  async ({ api, page }) => {
    const [note] = await seedNotes(api, ['Editor notice']);
    if (!note) throw new Error('The Note was not created');
    await openEditor(page, note);
    const back = button(page, 'Back to Notes');

    await activateAndExpectFocus(
      page,
      button(page, 'Archive'),
      button(page, 'Restore from Archive'),
      'archiving in the editor'
    );
    await activateAndExpectFocus(
      page,
      button(page, `Undo Note ${note.id} archive`),
      back,
      'Undo in the editor'
    );
    await expect(button(page, 'Archive')).toBeVisible();
    await activateAndExpectFocus(
      page,
      button(page, 'Archive'),
      button(page, 'Restore from Archive'),
      'archiving again in the editor'
    );
    await activateAndExpectFocus(
      page,
      button(page, `Dismiss Note ${note.id} notice`),
      back,
      'Dismiss the only notice in the editor'
    );
    await expectNotesUiInvariants(page, 'after dismissing the editor notice');
  }
);

test(
  'a real 409 on Undo removes Undo and focuses that notice Dismiss',
  { tag: ['@BUG-144.43'] },
  async ({ api, page }) => {
    const [n1, n2] = await seedNotes(api, ['N1', 'N2']);
    if (!n1 || !n2) throw new Error('The Notes were not created');
    await openNotes(page, 'Cards');
    await chooseMenuItemAndExpectFocus(
      page,
      n2.title,
      'Archive',
      noteLink(page, 'Cards', n1.title),
      'archiving before the stale Undo'
    );
    const archived = (await api.getNote(n2.id)).note;
    if (!archived) throw new Error('The archived Note was not returned');
    expect(
      (
        await api.updateNote(n2.id, {
          title: unique('Changed elsewhere'),
          expectedVersion: archived.version,
        })
      ).status
    ).toBe(200);

    const undo = button(page, `Undo Note ${n2.id} archive`);
    const dismiss = button(page, `Dismiss Note ${n2.id} notice`);
    await activateAndExpectFocus(page, undo, dismiss, 'Undo on a stale version');
    await expect(undo).toHaveCount(0);
    await expectNotesUiInvariants(page, 'after the real 409 on Undo');
  }
);

// ---------------------------------------------------------------------------------------------
// 4. Load more
// ---------------------------------------------------------------------------------------------

test(
  'Load more stays on its button while loading and then focuses the first new Note',
  { tag: ['@BUG-144.44'] },
  async ({ api, page }) => {
    const labels = Array.from({ length: 45 }, (_, index) => `LM${String(index).padStart(2, '0')}`);
    const notes = await seedNotes(api, labels);
    // Newest first: position p shows creation index 44 - p.
    const at = (position: number) => {
      const note = notes[44 - position];
      if (!note) throw new Error(`No Note at position ${position}`);
      return note;
    };
    await openNotes(page, 'Cards');
    await expect(page.getByRole('list', { name: 'Notes cards' }).getByRole('link')).toHaveCount(20);

    const loadMore = button(page, 'Load more notes');
    const request = await holdRequest(page, '**/api/v1/notes?**', 0, 'GET');
    await loadMore.focus();
    await expect(loadMore).toBeFocused();
    await pressAndExpectFocus(page, 'Enter', button(page, 'Loading more…'), {
      target: loadMore,
      step: 'pressing Load more',
    });
    await request.seen;
    await expectFocusedAndVisible(button(page, 'Loading more…'), 'while Load more runs');
    request.released();
    await expect(page.getByRole('list', { name: 'Notes cards' }).getByRole('link')).toHaveCount(40);
    await expectFocusedAndVisible(
      noteLink(page, 'Cards', at(20).title),
      'after Load more with pages left'
    );
    await expectNotesUiInvariants(page, 'after Load more with pages left');

    await activateAndExpectFocus(
      page,
      loadMore,
      noteLink(page, 'Cards', at(40).title),
      'Load more on the final page'
    );
    await expect(page.getByRole('list', { name: 'Notes cards' }).getByRole('link')).toHaveCount(45);
    await expect(loadMore).toHaveCount(0);
    await expectNotesUiInvariants(page, 'after Load more on the final page');
  }
);

// ---------------------------------------------------------------------------------------------
// 5. Files
// ---------------------------------------------------------------------------------------------

const THIRD_FILE = { ...TEXT_FILE, name: 'notes-e2e-third.txt' };

async function seedNoteWithFiles(api: NotesApi, files: readonly (typeof TEXT_FILE)[]) {
  const created = await api.createNote({ title: unique('File focus') });
  let version = created.version;
  for (const file of files) {
    version = (await api.uploadAttachment(created.id, file, version)).note.version;
  }
  return { id: created.id, title: created.title ?? '' };
}

test(
  'Download from a row and from the preview keeps focus on the Download button',
  { tag: ['@BUG-144.46'] },
  async ({ api, page }) => {
    const note = await seedNoteWithFiles(api, [TEXT_FILE]);
    await openEditor(page, note);

    const rowDownload = button(page, `Download ${TEXT_FILE.name}`);
    await rowDownload.focus();
    const rowDownloaded = page.waitForEvent('download');
    await pressAndExpectFocus(page, 'Enter', rowDownload, {
      target: rowDownload,
      step: 'row Download',
    });
    await rowDownloaded;
    await expectFocusedAndVisible(rowDownload, 'after the row Download');
    await expectNotesUiInvariants(page, 'after the row Download');

    const preview = button(page, `Preview ${TEXT_FILE.name}`);
    await preview.focus();
    const dialog = page.getByRole('dialog');
    await pressAndExpectFocus(page, 'Enter', dialog.getByRole('button').first(), {
      target: preview,
      step: 'opening the preview',
    });
    const dialogDownload = dialog.getByRole('button', { name: /Download/ });
    await dialogDownload.focus();
    const dialogDownloaded = page.waitForEvent('download');
    await pressAndExpectFocus(page, 'Enter', dialogDownload, {
      target: dialogDownload,
      step: 'preview Download',
    });
    await dialogDownloaded;
    await expectFocusedAndVisible(dialogDownload, 'after the preview Download');
    await expectNotesUiInvariants(page, 'after the preview Download');
  }
);

test(
  'removing a middle, the last and the only file hands focus to the next Preview, the previous Preview and Attach files',
  { tag: ['@BUG-144.46'] },
  async ({ api, page }) => {
    const note = await seedNoteWithFiles(api, [TEXT_FILE, CSV_FILE, THIRD_FILE]);
    await openEditor(page, note);
    const attached = page.getByRole('list', { name: 'Attached files' });
    await expect(attached.getByRole('listitem')).toHaveText([
      new RegExp(`^\\s*${TEXT_FILE.name}`),
      new RegExp(`^\\s*${CSV_FILE.name}`),
      new RegExp(`^\\s*${THIRD_FILE.name}`),
    ]);

    const remove = async (file: { name: string }, expected: Locator, step: string) => {
      const removeButton = button(page, `Remove ${file.name}`);
      const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
      await removeButton.focus();
      await pressAndExpectFocus(
        page,
        'Enter',
        dialog.getByRole('button', { name: 'Cancel', exact: true }),
        {
          target: removeButton,
          step: `opening the removal dialog for ${file.name}`,
        }
      );
      const confirm = dialog.getByRole('button', { name: 'Remove file', exact: true });
      await confirm.focus();
      await pressAndExpectFocus(page, 'Enter', expected, { target: confirm, step });
      await expectVisibleInViewport(expected, step);
      await expectNotesUiInvariants(page, step);
    };

    await remove(CSV_FILE, button(page, `Preview ${THIRD_FILE.name}`), 'removing the middle file');
    await remove(THIRD_FILE, button(page, `Preview ${TEXT_FILE.name}`), 'removing the last file');
    await remove(TEXT_FILE, button(page, 'Attach files'), 'removing the only file');
  }
);

// ---------------------------------------------------------------------------------------------
// 6. Conflict choices
// ---------------------------------------------------------------------------------------------

for (const choice of ['Keep my version', 'Load latest version'] as const) {
  test(
    `confirming "${choice}" after a real 409 focuses the Note title`,
    { tag: ['@BUG-144.48'] },
    async ({ api, page }) => {
      const [note] = await seedNotes(api, ['Conflict']);
      if (!note) throw new Error('The Note was not created');
      await openEditor(page, note);
      expect(
        (await api.updateNote(note.id, { title: unique('Remote'), expectedVersion: note.version }))
          .status
      ).toBe(200);
      const title = page.getByRole('textbox', { name: 'Note title' });
      await title.fill(unique('Local'));

      const choose = button(page, choice);
      await expect(choose).toBeVisible();
      const dialog = page.getByRole('dialog');
      await choose.focus();
      await pressAndExpectFocus(
        page,
        'Enter',
        dialog.getByRole('button', { name: 'Cancel', exact: true }),
        {
          target: choose,
          step: `opening ${choice}`,
        }
      );
      await pressAndExpectFocus(page, 'Escape', choose, { step: `cancelling ${choice}` });
      await expectVisibleInViewport(choose, `after cancelling ${choice}`);

      await pressAndExpectFocus(
        page,
        'Enter',
        dialog.getByRole('button', { name: 'Cancel', exact: true }),
        {
          target: choose,
          step: `reopening ${choice}`,
        }
      );
      const confirm = dialog.getByRole('button', { name: 'Confirm', exact: true });
      await confirm.focus();
      await pressAndExpectFocus(page, 'Enter', title, {
        target: confirm,
        step: `confirming ${choice}`,
      });
      await expectVisibleInViewport(title, `after confirming ${choice}`);
      await expectNotesUiInvariants(page, `after confirming ${choice}`);
    }
  );
}

// ---------------------------------------------------------------------------------------------
// 7. Typing after an image is inserted
// ---------------------------------------------------------------------------------------------

for (const where of ['title', 'body'] as const) {
  test(
    `after an image is inserted, every key typed in the ${where} once the lock ends is kept in order at the caret`,
    { tag: ['@BUG-144.50'] },
    async ({ api, page }) => {
      const created = await api.createNote({ title: 'Img note', content: textDocument('hello') });
      await openEditor(page, { id: created.id, title: 'Img note' });
      const titleBox = page.getByRole('textbox', { name: 'Note title' });
      const bodyBox = page.getByRole('textbox', { name: 'Note content' });
      await expect(bodyBox).toContainText('hello');

      const finalize = await holdRequest(page, '**/api/v1/notes/*/images/*/finalize', 0, 'POST');
      const insert = button(page, 'Insert image');
      await insert.focus();
      const chooserPromise = page.waitForEvent('filechooser');
      await pressAndExpectFocus(page, 'Enter', insert, { target: insert, step: 'Insert image' });
      const chooser = await chooserPromise;

      if (where === 'body') {
        await bodyBox.click();
        await pressAndExpectFocus(page, 'Control+End', bodyBox, {
          step: 'caret to the end of the body',
        });
        await expectCaretAtEndOfText(page, bodyBox, 'hello');
      }
      await chooser.setFiles({
        name: PNG_IMAGE.name,
        mimeType: PNG_IMAGE.mimeType,
        buffer: PNG_IMAGE.buffer,
      });
      await finalize.seen;
      await expect(titleBox).toHaveAttribute('aria-disabled', 'true');

      if (where === 'title') {
        await titleBox.focus();
        await titleBox.evaluate((element) => (element as HTMLInputElement).setSelectionRange(3, 3));
      }
      // Keys pressed during the lock may be dropped (D1).
      await page.keyboard.type('123');
      finalize.released();
      await expect(titleBox).not.toHaveAttribute('aria-disabled');

      const target = where === 'title' ? titleBox : bodyBox;
      await expectFocusedAndVisible(target, 'after the image lock ends', { partial: true });
      await page.keyboard.type('abcdefghij');
      if (where === 'title') {
        await expect(titleBox).toHaveValue(/^Img(1?2?3?)abcdefghij note$/);
      } else {
        await expect(bodyBox).toContainText(/hello(1?2?3?)abcdefghij/);
      }
      await expect(target).toBeFocused();
      if (where === 'body') await expectImageAfterText(bodyBox, 'hello');
      await expect(bodyBox.locator('img')).toHaveCount(1);
      await expectNotesUiInvariants(page, `after typing in the ${where} after the image lock`);
    }
  );
}

test(
  'BUG-144.54 keeps a second inline image picked during the first finalize and persists both in order',
  { tag: ['@BUG-144.54'] },
  async ({ api, page }) => {
    const title = unique('Queued inline images');
    const created = await api.createNote({
      title,
      content: textDocument('Both selected images must be saved in order.'),
    });
    await openEditor(page, { id: created.id, title });
    const editor = page.getByRole('textbox', { name: 'Note content' });
    const input = page.getByLabel('Choose inline images');
    const finalize = await holdRequest(
      page,
      `**/api/v1/notes/${created.id}/images/*/finalize`,
      0,
      'POST'
    );
    const isFinalizeForNote = (request: Request) => {
      const path = new URL(request.url()).pathname;
      return (
        request.method() === 'POST' &&
        path.startsWith(`/api/v1/notes/${created.id}/images/`) &&
        path.endsWith('/finalize')
      );
    };
    const observedFinalizes: Request[] = [];
    const recordFinalize = (request: Request) => {
      if (isFinalizeForNote(request)) observedFinalizes.push(request);
    };
    page.on('request', recordFinalize);
    try {
      const firstFinalizeRequestPromise = page.waitForRequest(isFinalizeForNote);
      await editor.click();
      await expect(editor).toBeFocused();
      await input.setInputFiles({
        name: PNG_IMAGE.name,
        mimeType: PNG_IMAGE.mimeType,
        buffer: PNG_IMAGE.buffer,
      });
      const firstFinalizeRequest = await firstFinalizeRequestPromise;
      await finalize.seen;
      const firstImageIds = imageFileIds(
        (firstFinalizeRequest.postDataJSON() as { content: unknown }).content
      );
      expect(firstImageIds).toHaveLength(1);
      const firstImageId = firstImageIds[0];
      if (!firstImageId) throw new Error('The first image finalize contained no image ID');

      const isSecondFinalize = (request: Request) =>
        isFinalizeForNote(request) && request !== firstFinalizeRequest;
      const secondFinalizeRequestPromise = page.waitForRequest(isSecondFinalize);
      const secondFinalizeResponsePromise = page.waitForResponse((response) =>
        isSecondFinalize(response.request())
      );
      const secondUploadResponsePromise = page.waitForResponse((response) => {
        const request = response.request();
        const path = new URL(response.url()).pathname;
        const contentPath = new RegExp(`^/api/v1/notes/${created.id}/images/([^/]+)/content$`).exec(
          path
        );
        return (
          request.method() === 'PUT' &&
          contentPath?.[1] !== undefined &&
          contentPath[1] !== firstImageId
        );
      });
      await input.setInputFiles({
        name: SECOND_PNG_IMAGE.name,
        mimeType: SECOND_PNG_IMAGE.mimeType,
        buffer: SECOND_PNG_IMAGE.buffer,
      });
      // Releasing also removes request interception, so finish this content PUT first.
      const secondUploadResponse = await secondUploadResponsePromise;
      expect(secondUploadResponse.ok()).toBe(true);
      expect(observedFinalizes.filter((request) => request !== firstFinalizeRequest)).toHaveLength(
        0
      );
      finalize.released();
      const secondFinalizeRequest = await secondFinalizeRequestPromise;
      const secondFinalizeResponse = await secondFinalizeResponsePromise;
      expect(secondFinalizeResponse.status()).toBe(200);
      const orderedImageIds = imageFileIds(
        (secondFinalizeRequest.postDataJSON() as { content: unknown }).content
      );
      expect(orderedImageIds).toHaveLength(2);
      const firstSavedImageId = orderedImageIds[0];
      const secondSavedImageId = orderedImageIds[1];
      if (!firstSavedImageId || !secondSavedImageId) {
        throw new Error('The second image finalize did not contain two image IDs');
      }
      expect(firstSavedImageId).toBe(firstImageId);

      await expect(editor.locator('[data-note-image]')).toHaveCount(2);
      await expectFocusedAndVisible(editor, 'after both selected images finalize', {
        partial: true,
      });
      const saved = await requireNote(api, created.id);
      expect(saved.imageCount).toBe(2);
      expect(imageFileIds(saved.content)).toEqual(orderedImageIds);

      const firstImage = await api.getImageContentRaw(created.id, firstSavedImageId);
      expect(firstImage.status()).toBe(200);
      expect(await firstImage.body()).toEqual(PNG_IMAGE.buffer);
      const secondImage = await api.getImageContentRaw(created.id, secondSavedImageId);
      expect(secondImage.status()).toBe(200);
      expect(await secondImage.body()).toEqual(SECOND_PNG_IMAGE.buffer);

      await expectNotesUiInvariants(page, 'after both inline images finalize');
      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      const reloadedEditor = page.getByRole('textbox', { name: 'Note content' });
      await expect(reloadedEditor.locator('[data-note-image]')).toHaveCount(2);
      const reloaded = await requireNote(api, created.id);
      expect(reloaded.imageCount).toBe(2);
      expect(imageFileIds(reloaded.content)).toEqual(orderedImageIds);
      await expectUiInvariants(page, {
        step: 'after reloading the Note with both inline images',
        allowBodyFocus: true,
      });
    } finally {
      page.off('request', recordFinalize);
      finalize.released();
    }
  }
);

// ---------------------------------------------------------------------------------------------
// UI scenario mapping: sizes and a long list
// ---------------------------------------------------------------------------------------------

const cardSizes = [
  { width: 390, height: 360 },
  { width: 768, height: 600 },
  { width: 1280, height: 900 },
] as const;

for (const size of cardSizes) {
  test(
    `card Archive and Undo keep their targets visible at ${size.width}x${size.height}`,
    { tag: ['@BUG-144.53'] },
    async ({ api, page }) => {
      const [n1, n2, n3] = await seedNotes(api, ['N1', 'N2', 'N3']);
      if (!n1 || !n2 || !n3) throw new Error('The Notes were not created');
      await page.setViewportSize(size);
      await openNotes(page, 'Cards');
      await expect(noteLink(page, 'Cards', n2.title)).toBeVisible();

      await chooseMenuItemAndExpectFocus(
        page,
        n2.title,
        'Archive',
        noteLink(page, 'Cards', n1.title),
        'Archive at this size'
      );
      await expectVisibleInViewport(
        noteLink(page, 'Cards', n1.title),
        'after Archive at this size'
      );
      await expectNotesUiInvariants(page, `after card Archive at ${size.width}x${size.height}`);

      await activateAndExpectFocus(
        page,
        button(page, `Undo Note ${n2.id} archive`),
        noteLink(page, 'Cards', n2.title),
        'Undo at this size'
      );
      await expectNotesUiInvariants(page, `after Undo at ${size.width}x${size.height}`);
    }
  );
}

test(
  'with 40 long-title Notes at 1280x360, Archive focuses a visible neighbour and the list does not jump',
  { tag: ['@BUG-144.52'] },
  async ({ api, page }) => {
    // Titles carry no random text, so every card wraps to the same height (several lines).
    const longTitle = 'A very long Note title that wraps across several lines in a card '.repeat(2);
    const notes: Array<CreatedNote & { title: string }> = [];
    for (let index = 0; index < 40; index += 1) {
      const title = `${String(index).padStart(2, '0')} ${longTitle}`;
      notes.push({ ...(await api.createNote({ title })), title });
    }
    await page.setViewportSize({ width: 1280, height: 360 });
    await openNotes(page, 'Cards');
    const links = page.getByRole('list', { name: 'Notes cards' }).getByRole('link');
    await expect(links).toHaveCount(20);

    const main = page.locator('main');
    const box = await main.boundingBox();
    if (!box) throw new Error('The Notes area has no box.');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 900);
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);

    // The wheel scrolls smoothly: wait until the list has stopped moving.
    await expect
      .poll(async () => {
        const before = await main.evaluate((element) => element.scrollTop);
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
        );
        return before === (await main.evaluate((element) => element.scrollTop));
      })
      .toBe(true);

    // The list shows the last created first. Pick the card whose centre is nearest the middle of
    // the visible Notes area.
    const middleIndex = await links.evaluateAll((elements) => {
      const area = document.querySelector('main')?.getBoundingClientRect();
      if (!area) throw new Error('The Notes area is missing.');
      const middle = (area.top + area.bottom) / 2;
      let best = 0;
      let distance = Infinity;
      elements.forEach((element, index) => {
        const rect = element.getBoundingClientRect();
        const away = Math.abs(rect.top + rect.height / 2 - middle);
        if (away < distance) {
          distance = away;
          best = index;
        }
      });
      return best;
    });
    const chosen = notes[39 - middleIndex];
    const next = notes[39 - middleIndex - 1];
    if (!chosen || !next) throw new Error('The chosen Note has no neighbour');
    const chosenLink = noteLink(page, 'Cards', chosen.title);
    const nextLink = noteLink(page, 'Cards', next.title);
    await expect(chosenLink).toBeVisible();

    const rectOf = (link: Locator) =>
      link.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height };
      });
    const area = await main.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    const nextRect = await rectOf(nextLink);

    const archiveRequest = await holdRequest(page, '**/api/v1/notes/*/archive', 0, 'POST');
    const chosenTrigger = page.getByRole('button', { name: `More actions for ${chosen.title}` });
    await chooseMenuItemAndExpectFocus(
      page,
      chosen.title,
      'Archive',
      chosenTrigger,
      'Archive in a long list while the request runs'
    );
    await archiveRequest.seen;
    await expectFocusedAndVisible(chosenTrigger, 'while the long-list Archive runs');
    archiveRequest.released();
    await expectFocusedAndVisible(nextLink, 'after Archive in a long list');
    await expectVisibleInViewport(nextLink, 'after Archive in a long list');

    // The neighbour takes the archived card's place on the same row. The Note updates notice
    // also appears above the list, so the move is measured on screen, not as a scroll offset:
    // the card may move only as far as needed to show it in the area (plus the 8px margin the
    // app keeps on each side).
    const needed = Math.max(0, nextRect.bottom - area.bottom, area.top - nextRect.top);
    const moved = Math.abs((await rectOf(nextLink)).top - nextRect.top);
    expect(moved, 'the neighbour moves only as far as needed to be shown').toBeLessThanOrEqual(
      needed + 16
    );
    await expectNotesUiInvariants(page, 'after Archive in the long list at 1280x360');
  }
);
