import type { Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { installNotesFake } from '../support/notes-fake-api';
import { holdRequest } from '../support/network';
import { observePrivateContentVisibility } from '../support/session';
import {
  activateAndExpectFocus,
  chooseMenuItemAndExpectFocus,
  expectCaretAtEndOfText,
  expectFocusedAndVisible,
  expectImageAfterText,
  expectVisibleInViewport,
  openMoreActions,
} from '../support/notes-focus';

function button(page: Page, name: string): Locator {
  return page.getByRole('button', { name, exact: true });
}

function cardLink(page: Page, title: string): Locator {
  return page.getByRole('list', { name: 'Notes cards' }).getByRole('link', { name: title });
}

async function openCards(page: Page): Promise<void> {
  await page.goto('/notes');
  const cards = button(page, 'Cards');
  await expect(cards).toBeVisible();
  await cards.focus();
  await pressAndExpectFocus(page, 'Enter', cards, { target: cards, step: 'selecting Cards' });
  await expect(cards).toHaveAttribute('aria-pressed', 'true');
}

async function openEditor(page: Page, id: number, title: string): Promise<void> {
  await page.goto(`/notes/${id}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
}

async function dispatchTabReturn(page: Page): Promise<void> {
  // Headless Chromium does not switch page visibility when another tab is brought forward.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
}

async function beginHeldTitleSaveAndOpenTrash(
  page: Page,
  fake: Awaited<ReturnType<typeof installNotesFake>>
) {
  const save = fake.rule('PATCH', /\/notes\/1$/, { hold: true, times: 1 });
  const title = page.getByRole('textbox', { name: 'Note title', exact: true });
  await title.fill('N1 edited while opening More actions');
  const more = await openMoreActions(page, 'N1');
  await save.seen;

  const menuItem = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
  const dialog = page.getByRole('alertdialog');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await menuItem.focus();
  await pressAndExpectFocus(page, 'Enter', cancel, {
    target: menuItem,
    step: 'opening Move to Trash while the title save is held',
  });
  return {
    save,
    more,
    dialog,
    cancel,
    confirm: dialog.getByRole('button', { name: 'Move to Trash', exact: true }),
  };
}

// ---------------------------------------------------------------------------------------------
// 1. Editor lifecycle failures
// ---------------------------------------------------------------------------------------------

test(
  'a failed editor Archive keeps focus on Archive, and Retry hands focus to More actions and back',
  { tag: ['@BUG-144.34'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Editor note' }]);
    await openEditor(page, 1, 'Editor note');
    const archive = button(page, 'Archive');
    const more = page.getByRole('button', { name: /^More actions/ });
    const retry = button(page, 'Retry');

    fake.rule('POST', /\/archive$/, { status: 500, times: 1 });
    await activateAndExpectFocus(page, archive, archive, 'Archive that fails');
    await expect(retry).toBeVisible();
    await expectFocusedAndVisible(archive, 'after the Archive request failed');

    // Retry fails again: focus goes to More actions while it runs and returns to Retry.
    const held = fake.rule('POST', /\/archive$/, { status: 500, times: 1, hold: true });
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', more, { target: retry, step: 'Retry fails again' });
    await held.seen;
    await expectFocusedAndVisible(more, 'while Retry runs');
    held.release();
    await expectFocusedAndVisible(retry, 'after Retry fails again');

    // The next Retry succeeds: focus ends on More actions.
    await activateAndExpectFocus(page, retry, more, 'Retry succeeds');
    await expect(button(page, 'Restore from Archive')).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expectVisibleInViewport(more, 'after Retry succeeds');
  }
);

for (const target of ['Archive', 'More actions'] as const) {
  for (const outcome of ['succeeds', 'fails with 500', 'conflicts with 409'] as const) {
    test(
      `focus stays on ${target} while autosave runs and when it ${outcome}`,
      { tag: ['@BUG-144.36'] },
      async ({ page }) => {
        const fake = await installNotesFake(page, [{ title: 'Autosave focus' }]);
        await openEditor(page, 1, 'Autosave focus');
        const status =
          outcome === 'fails with 500' ? 500 : outcome === 'conflicts with 409' ? 409 : undefined;
        const save = fake.rule('PATCH', /\/notes\/1$/, {
          hold: true,
          ...(status ? { status } : {}),
          times: 1,
        });
        await page.getByRole('textbox', { name: 'Note title' }).fill('Autosave focus edited');
        await save.seen;

        const control =
          target === 'Archive'
            ? button(page, 'Archive')
            : page.getByRole('button', { name: /^More actions/ });
        await control.focus();
        await expect(control).toHaveAttribute('aria-disabled', 'true');
        await expect(control).toHaveJSProperty('disabled', false);
        // The press is ignored while the save runs, and focus stays.
        await pressAndExpectFocus(page, 'Enter', control, {
          target: control,
          step: `pressing ${target} during autosave`,
        });
        await expect(page.getByRole('menuitem')).toHaveCount(0);
        expect(fake.countRequests('POST', /\/archive$/)).toBe(0);

        save.release();
        if (status === undefined) {
          await expect(control).not.toHaveAttribute('aria-disabled', 'true');
        } else if (status === 409) {
          await expect(page.getByRole('region', { name: 'Version conflict' })).toBeVisible();
          await expect(control).toHaveAttribute('aria-disabled', 'true');
        } else {
          await expect(button(page, 'Retry')).toBeVisible();
          await expect(control).toHaveAttribute('aria-disabled', 'true');
        }
        await expectFocusedAndVisible(control, `after autosave ${outcome}`);
      }
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Card lifecycle failures
// ---------------------------------------------------------------------------------------------

test(
  'a failed card Archive keeps focus on More actions, and Retry returns there or moves to the next Note',
  { tag: ['@BUG-144.38'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }, { title: 'N3' }]);
    await openCards(page);
    const trigger = page.getByRole('button', { name: 'More actions for N2' });
    fake.rule('POST', /\/archive$/, { status: 500, times: 1 });

    await chooseMenuItemAndExpectFocus(page, 'N2', 'Archive', trigger, 'Archive that fails');
    const retry = button(page, 'Retry');
    await expect(retry).toBeVisible();
    await expectFocusedAndVisible(trigger, 'after the card Archive failed');

    const held = fake.rule('POST', /\/archive$/, { status: 500, times: 1, hold: true });
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', trigger, {
      target: retry,
      step: 'card Retry fails again',
    });
    await held.seen;
    await expectFocusedAndVisible(trigger, 'while the card Retry runs');
    held.release();
    await expectFocusedAndVisible(retry, 'after the card Retry fails again');

    await activateAndExpectFocus(page, retry, cardLink(page, 'N1'), 'card Retry succeeds');
  }
);

test(
  'a failed Move to Trash from a card keeps focus on Move to Trash in the open dialog',
  { tag: ['@BUG-144.38'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }]);
    await openCards(page);
    fake.rule('DELETE', /\/notes\/2$/, { status: 500, times: 1 });
    await openMoreActions(page, 'N2');
    const item = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await item.focus();
    const dialog = page.getByRole('alertdialog');
    await pressAndExpectFocus(
      page,
      'Enter',
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: item,
        step: 'opening the Trash dialog',
      }
    );
    const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
    await confirm.focus();
    await pressAndExpectFocus(page, 'Enter', confirm, {
      target: confirm,
      step: 'Move to Trash that fails',
    });
    await expect(dialog).toBeVisible();
    await expectFocusedAndVisible(confirm, 'after the card Trash failed');
  }
);

test(
  'BUG-144.55 opens the Trash dialog during a held title save and Cancel returns to More actions',
  { tag: ['@BUG-144.55'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }]);
    await openEditor(page, 1, 'N1');
    const { save, more, dialog, cancel, confirm } = await beginHeldTitleSaveAndOpenTrash(
      page,
      fake
    );

    try {
      await expect(confirm).toHaveAttribute('aria-disabled', 'true');
      await expect(confirm).toHaveJSProperty('disabled', false);
      await expect(confirm).toHaveText('Move to Trash');
      await confirm.focus();
      await pressAndExpectFocus(page, 'Enter', confirm, {
        target: confirm,
        step: 'attempting Move to Trash during autosave',
      });
      expect(fake.countRequests('DELETE', /\/notes\/1$/)).toBe(0);

      await pressAndExpectFocus(page, 'Shift+Tab', cancel, {
        target: confirm,
        step: 'moving to Cancel while the save is held',
      });
      await pressAndExpectFocus(page, 'Enter', more, {
        target: cancel,
        step: 'cancelling Move to Trash during autosave',
      });
      await expect(dialog).toHaveCount(0);
      await expectFocusedAndVisible(more, 'after cancelling the pending Trash dialog');
    } finally {
      save.release();
    }
  }
);

test(
  'BUG-144.55 confirms Trash once with the version returned by the held title save',
  { tag: ['@BUG-144.55'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }]);
    await openEditor(page, 1, 'N1');
    const { save, dialog, confirm } = await beginHeldTitleSaveAndOpenTrash(page, fake);

    try {
      await expect(confirm).toHaveAttribute('aria-disabled', 'true');
      const saveResponsePromise = page.waitForResponse((response) => {
        const request = response.request();
        return (
          request.method() === 'PATCH' && new URL(response.url()).pathname === '/api/v1/notes/1'
        );
      });
      save.release();
      const saveResponse = await saveResponsePromise;
      expect(saveResponse.status()).toBe(200);
      const savedVersion = ((await saveResponse.json()) as { version: number }).version;
      await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');

      const deleteRequestPromise = page.waitForRequest((request) => {
        return (
          request.method() === 'DELETE' && new URL(request.url()).pathname === '/api/v1/notes/1'
        );
      });
      await activateAndExpectFocus(
        page,
        confirm,
        page.locator('[data-note-collection-controls] button').first(),
        'confirming Trash with the saved version'
      );
      const deleteRequest = await deleteRequestPromise;
      expect((await deleteRequest.allHeaders())['x-expected-version']).toBe(String(savedVersion));
      expect(fake.countRequests('DELETE', /\/notes\/1$/)).toBe(1);
      await expect(dialog).toHaveCount(0);
    } finally {
      save.release();
    }
  }
);

for (const mover of ['Cards', 'Sort notes'] as const) {
  test(
    `focus moved to ${mover} while a card Archive runs is not taken back`,
    { tag: ['@BUG-144.40'] },
    async ({ page }) => {
      const fake = await installNotesFake(page, [
        { title: 'N1' },
        { title: 'N2' },
        { title: 'N3' },
      ]);
      await openCards(page);
      const held = fake.rule('POST', /\/archive$/, { hold: true, times: 1 });
      const trigger = page.getByRole('button', { name: 'More actions for N2' });
      await chooseMenuItemAndExpectFocus(page, 'N2', 'Archive', trigger, 'Archive that is held');
      await held.seen;

      const other = mover === 'Cards' ? button(page, 'Cards') : page.getByLabel('Sort notes');
      await other.focus();
      await expect(other).toBeFocused();
      held.release();
      await expect(cardLink(page, 'N2')).toHaveCount(0);
      await expectFocusedAndVisible(other, `after the held Archive, focus stays on ${mover}`);
    }
  );
}

// ---------------------------------------------------------------------------------------------
// 3. Notices and Trash
// ---------------------------------------------------------------------------------------------

test(
  'a failed Undo and a failed Retry undo keep focus on the pressed button',
  { tag: ['@BUG-144.42'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }, { title: 'N3' }]);
    await openCards(page);
    await chooseMenuItemAndExpectFocus(
      page,
      'N2',
      'Archive',
      cardLink(page, 'N1'),
      'Archive before Undo'
    );
    const undo = button(page, 'Undo Note 2 archive');
    await expect(undo).toBeVisible();

    const failing = fake.rule('POST', /\/restore$/, { status: 500 });
    await activateAndExpectFocus(page, undo, undo, 'Undo that fails');
    const retryUndo = button(page, 'Retry undo for Note 2');
    await expect(retryUndo).toBeVisible();
    await expectFocusedAndVisible(undo, 'after Undo failed');

    await activateAndExpectFocus(page, retryUndo, retryUndo, 'Retry undo that fails');
    await expect.poll(() => failing.count()).toBeGreaterThan(1);
    await expectFocusedAndVisible(retryUndo, 'after Retry undo failed');

    failing.stop();
    await activateAndExpectFocus(page, retryUndo, cardLink(page, 'N2'), 'Retry undo that succeeds');
  }
);

/** Makes Trash for note 2 end without an answer, so the app cannot tell whether it happened. */
async function trashWithoutAnswer(page: Page, fake: Awaited<ReturnType<typeof installNotesFake>>) {
  const removal = fake.rule('DELETE', /\/notes\/2$/, { abort: true });
  const check = fake.rule('GET', /\/notes\/2$/, { abort: true });
  await openMoreActions(page, 'N2');
  const item = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
  await item.focus();
  const dialog = page.getByRole('alertdialog');
  await pressAndExpectFocus(
    page,
    'Enter',
    dialog.getByRole('button', { name: 'Cancel', exact: true }),
    {
      target: item,
      step: 'opening the Trash dialog',
    }
  );
  const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
  await confirm.focus();
  await pressAndExpectFocus(page, 'Enter', confirm, {
    target: confirm,
    step: 'Move to Trash without an answer',
  });
  await expect(dialog).toBeVisible();
  await expectFocusedAndVisible(confirm, 'after Trash from the list went unconfirmed');
  return { removal, check, dialog };
}

test(
  'Retry delete after an unconfirmed Trash focuses that Note Undo',
  { tag: ['@BUG-144.42'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }]);
    await openCards(page);
    const { removal, check } = await trashWithoutAnswer(page, fake);
    await pressAndExpectFocus(
      page,
      'Escape',
      page.getByRole('button', { name: 'More actions for N2' }),
      {
        step: 'closing the Trash dialog',
      }
    );
    removal.stop();
    check.stop();
    const retry = button(page, 'Retry delete for Note 2');
    await expect(retry).toBeVisible();
    await activateAndExpectFocus(
      page,
      retry,
      button(page, 'Undo Note 2 delete'),
      'Retry delete succeeds'
    );
  }
);

test(
  'Retry delete that ends with a definite error removes the notice and focuses the page target',
  { tag: ['@BUG-144.42'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }]);
    await openCards(page);
    const { removal, check } = await trashWithoutAnswer(page, fake);
    await pressAndExpectFocus(
      page,
      'Escape',
      page.getByRole('button', { name: 'More actions for N2' }),
      {
        step: 'closing the Trash dialog',
      }
    );
    removal.stop();
    check.stop();
    fake.rule('DELETE', /\/notes\/2$/, { status: 403 });
    const retry = button(page, 'Retry delete for Note 2');
    await expect(retry).toBeVisible();
    await activateAndExpectFocus(
      page,
      retry,
      page.locator('#notes-heading'),
      'Retry delete fails for good'
    );
    await expect(page.getByRole('region', { name: 'Note updates' })).toHaveCount(0);
  }
);

test(
  'a failed Trash from the editor closes the dialog and focuses More actions',
  { tag: ['@BUG-144.42'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }]);
    await openEditor(page, 1, 'N1');
    fake.rule('DELETE', /\/notes\/1$/, { status: 500, times: 1 });
    await openMoreActions(page, 'N1');
    const item = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await item.focus();
    const dialog = page.getByRole('alertdialog');
    await pressAndExpectFocus(
      page,
      'Enter',
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: item,
        step: 'opening the Trash dialog',
      }
    );
    const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
    await confirm.focus();
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', { name: 'More actions for N1' }),
      {
        target: confirm,
        step: 'Move to Trash that fails in the editor',
      }
    );
    await expect(dialog).toHaveCount(0);
    await expectVisibleInViewport(
      page.getByRole('button', { name: 'More actions for N1' }),
      'after the editor Trash failed'
    );
  }
);

// ---------------------------------------------------------------------------------------------
// 4. Loading the list
// ---------------------------------------------------------------------------------------------

test(
  'a failed Load more keeps focus on its button, and a successful retry focuses the first new Note',
  { tag: ['@BUG-144.45'] },
  async ({ page }) => {
    const seed = Array.from({ length: 45 }, (_, index) => ({
      title: `LM${String(index).padStart(2, '0')}`,
    }));
    const fake = await installNotesFake(page, seed);
    await openCards(page);
    const failing = fake.rule('GET', /\/api\/v1\/notes$/, { status: 500 });
    const loadMore = button(page, 'Load more notes');
    await loadMore.focus();
    await pressAndExpectFocus(page, 'Enter', button(page, 'Loading more…'), {
      target: loadMore,
      step: 'Load more that fails',
    });
    const retry = button(page, 'Retry loading more notes');
    await expect(retry).toBeVisible();
    await expectFocusedAndVisible(retry, 'after Load more failed');

    failing.stop();
    // The list shows the newest first: position 20 is LM24.
    await activateAndExpectFocus(page, retry, cardLink(page, 'LM24'), 'Load more retry succeeds');
  }
);

test(
  'a failed Notes list Retry keeps focus on Retry, and a successful one focuses the page target',
  { tag: ['@BUG-144.45'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }]);
    const failing = fake.rule('GET', /\/api\/v1\/notes$/, { status: 500 });
    await page.goto('/notes');
    const retry = button(page, 'Retry');
    await expect(retry).toBeVisible();
    const attemptsBefore = failing.count();
    await activateAndExpectFocus(page, retry, retry, 'Notes list Retry that fails');
    await expect.poll(() => failing.count()).toBeGreaterThan(attemptsBefore);
    await expectFocusedAndVisible(retry, 'after the Notes list Retry failed');

    failing.stop();
    await activateAndExpectFocus(
      page,
      retry,
      page.locator('#notes-heading'),
      'Notes list Retry succeeds'
    );
  }
);

// ---------------------------------------------------------------------------------------------
// 5. Files
// ---------------------------------------------------------------------------------------------

test(
  'a failed file removal keeps focus on Remove file, and a failed Download stays on Download',
  { tag: ['@BUG-144.47'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Files', files: ['a.pdf', 'b.pdf'] }]);
    await openEditor(page, 1, 'Files');
    fake.rule('DELETE', /\/files\/[^/]+$/, { status: 500 });
    fake.rule('GET', /\/download$/, { status: 500 });

    const removeButton = button(page, 'Remove a.pdf');
    const dialog = page.getByRole('alertdialog');
    await removeButton.focus();
    await pressAndExpectFocus(
      page,
      'Enter',
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: removeButton,
        step: 'opening the removal dialog',
      }
    );
    const confirm = dialog.getByRole('button', { name: 'Remove file', exact: true });
    await confirm.focus();
    await pressAndExpectFocus(page, 'Enter', confirm, {
      target: confirm,
      step: 'Remove file that fails',
    });
    await expect(page.getByRole('alert').filter({ hasText: 'couldn’t remove' })).toBeVisible();
    await expectFocusedAndVisible(confirm, 'after the removal failed');
    await pressAndExpectFocus(page, 'Escape', removeButton, {
      step: 'cancelling the removal dialog',
    });

    const download = button(page, 'Download b.pdf');
    await activateAndExpectFocus(page, download, download, 'Download that fails');
    await expect(page.getByRole('alert').filter({ hasText: 'couldn’t download' })).toBeVisible();
    await expectFocusedAndVisible(download, 'after the Download failed');
  }
);

test(
  'a failed upload keeps focus on Attach files after Retry and after Discard',
  { tag: ['@BUG-144.47'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Uploads' }]);
    await openEditor(page, 1, 'Uploads');
    fake.rule('POST', /\/files\/prepare$/, { status: 500 });
    await page.getByLabel('Choose note files').setInputFiles({
      name: 'z.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n'),
    });
    const retry = button(page, 'Retry upload z.pdf');
    await expect(retry).toBeVisible();
    const attach = button(page, 'Attach files');

    await activateAndExpectFocus(page, retry, attach, 'Retry upload that fails again');
    await expect(retry).toBeVisible();
    await expectFocusedAndVisible(attach, 'after the upload Retry failed');

    const dismiss = button(page, 'Dismiss upload z.pdf');
    const dialog = page.getByRole('alertdialog');
    await dismiss.focus();
    await pressAndExpectFocus(page, 'Enter', dialog.getByRole('button').first(), {
      target: dismiss,
      step: 'opening the discard dialog',
    });
    const discard = dialog.getByRole('button').last();
    await discard.focus();
    await pressAndExpectFocus(page, 'Enter', attach, {
      target: discard,
      step: 'Discard the upload',
    });
    await expect(dismiss).toHaveCount(0);
    await expectVisibleInViewport(attach, 'after Discard');
  }
);

for (const name of ['Retry loading files', 'Retry attachment rules'] as const) {
  test(
    `${name} keeps focus on itself when it fails and moves to Attach files when it succeeds`,
    { tag: ['@BUG-144.47'] },
    async ({ page }) => {
      const fake = await installNotesFake(page, [{ title: 'Load retries' }]);
      const failing =
        name === 'Retry loading files'
          ? fake.rule('GET', /\/notes\/1\/files$/, { status: 500 })
          : fake.rule('GET', /\/files\/policy$/, { status: 500 });
      await openEditor(page, 1, 'Load retries');
      const retry = button(page, name);
      await expect(retry).toBeVisible();
      await activateAndExpectFocus(page, retry, retry, `${name} that fails`);
      await expectFocusedAndVisible(retry, `after ${name} failed`);

      failing.stop();
      await activateAndExpectFocus(
        page,
        retry,
        button(page, 'Attach files'),
        `${name} that succeeds`
      );
    }
  );
}

test(
  'BUG-144.58 Shift+Tab to Cancel during held file removal still hands focus to the next Preview',
  { tag: ['@BUG-144.58'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [
      { title: 'Files', files: ['first.pdf', 'second.pdf'] },
    ]);
    await openEditor(page, 1, 'Files');
    const held = fake.rule('DELETE', /\/files\/[^/]+$/, { hold: true, times: 1 });
    const remove = button(page, 'Remove first.pdf');
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    try {
      await remove.focus();
      await pressAndExpectFocus(page, 'Enter', cancel, {
        target: remove,
        step: 'opening Remove file for the first attachment',
      });
      const confirm = dialog.getByRole('button', { name: 'Remove file', exact: true });
      const removing = dialog.getByRole('button', { name: 'Removing…', exact: true });
      await pressAndExpectFocus(page, 'Tab', confirm, {
        target: cancel,
        step: 'moving to Remove file in the dialog',
      });
      await pressAndExpectFocus(page, 'Enter', removing, {
        target: confirm,
        step: 'starting the held file removal',
      });
      await held.seen;
      await expect(removing).toHaveAttribute('aria-disabled', 'true');
      await pressAndExpectFocus(page, 'Shift+Tab', cancel, {
        target: removing,
        step: 'moving back to Cancel during file removal',
      });

      held.release();
      const nextPreview = button(page, 'Preview second.pdf');
      await expectFocusedAndVisible(nextPreview, 'after removing the first attachment');
      await expect(dialog).toHaveCount(0);
    } finally {
      held.release();
    }
  }
);

test(
  'BUG-144.59 successful Retry loading files focuses Retry attachment rules while its policy still fails',
  { tag: ['@BUG-144.59'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Load retries' }]);
    fake.rule('GET', /\/notes\/1\/files$/, { status: 500, times: 1 });
    fake.rule('GET', /\/files\/policy$/, { status: 500 });
    await openEditor(page, 1, 'Load retries');

    const retryFiles = button(page, 'Retry loading files');
    const retryPolicy = button(page, 'Retry attachment rules');
    await expect(retryFiles).toBeVisible();
    await expect(retryPolicy).toBeVisible();
    await activateAndExpectFocus(
      page,
      retryFiles,
      retryPolicy,
      'Retry loading files while policy remains unavailable'
    );
    await expectFocusedAndVisible(retryPolicy, 'after Retry loading files succeeds');
  }
);

// ---------------------------------------------------------------------------------------------
// 6. Saving and conflicts
// ---------------------------------------------------------------------------------------------

test(
  'save Retry focuses the Note title whether it fails again or succeeds',
  { tag: ['@BUG-144.49'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Saving' }]);
    await openEditor(page, 1, 'Saving');
    const failing = fake.rule('PATCH', /\/notes\/1$/, { status: 500 });
    const title = page.getByRole('textbox', { name: 'Note title' });
    await title.fill('Saving edited');
    const retry = button(page, 'Retry');
    await expect(retry).toBeVisible();

    await activateAndExpectFocus(page, retry, title, 'save Retry that fails again');
    await expect(retry).toBeVisible();
    failing.stop();
    await activateAndExpectFocus(page, retry, title, 'save Retry that succeeds');
    await expect(retry).toHaveCount(0);
  }
);

test(
  'a conflict choice whose save fails focuses the Note title',
  { tag: ['@BUG-144.49'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Conflicts' }]);
    await openEditor(page, 1, 'Conflicts');
    const title = page.getByRole('textbox', { name: 'Note title' });
    const dialog = page.getByRole('dialog');

    fake.rule('PATCH', /\/notes\/1$/, { status: 409, times: 1 });
    await title.fill('Conflicts local');
    const keep = button(page, 'Keep my version');
    await expect(keep).toBeVisible();
    fake.rule('PATCH', /\/notes\/1$/, { status: 500, times: 1 });
    await keep.focus();
    await pressAndExpectFocus(
      page,
      'Enter',
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: keep,
        step: 'opening Keep my version',
      }
    );
    const confirmKeep = dialog.getByRole('button', { name: 'Confirm', exact: true });
    await activateAndExpectFocus(
      page,
      confirmKeep,
      title,
      'confirming Keep my version that fails to save'
    );
    await expect(button(page, 'Retry')).toBeVisible();
  }
);

test(
  'Load latest version failure closes the dialog, returns to its opener and clears its alert on reopen',
  { tag: ['@BUG-144.49'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Conflicts' }]);
    await openEditor(page, 1, 'Conflicts');
    const title = page.getByRole('textbox', { name: 'Note title' });
    const dialog = page.getByRole('dialog');
    fake.rule('PATCH', /\/notes\/1$/, { status: 409, times: 1 });
    await title.fill('Conflicts local');
    const latest = button(page, 'Load latest version');
    await expect(latest).toBeVisible();
    fake.rule('GET', /\/notes\/1$/, { status: 500 });
    await latest.focus();
    await pressAndExpectFocus(
      page,
      'Enter',
      dialog.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: latest,
        step: 'opening Load latest version',
      }
    );
    const confirm = dialog.getByRole('button', { name: 'Confirm', exact: true });
    await activateAndExpectFocus(
      page,
      confirm,
      latest,
      'confirming Load latest version that fails'
    );
    await expect(dialog).toHaveCount(0);
    const error = page.getByRole('alert').filter({
      hasText: "Couldn't load the latest version. Try again.",
    });
    await expect(error).toBeVisible();
    await expectFocusedAndVisible(latest, 'after Load latest version failed');

    await pressAndExpectFocus(page, 'Enter', dialog.getByRole('button', { name: 'Cancel' }), {
      target: latest,
      step: 'reopening Load latest version after the failed check',
    });
    await expect(error).toHaveCount(0);
  }
);

test(
  'BUG-144.57 an interrupted Retry delete stays usable through a quiet return and later Retry focuses Undo',
  { tag: ['@BUG-144.57', '@BUG-144.65'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'N1' }, { title: 'N2' }]);
    await openCards(page);
    const { removal, check } = await trashWithoutAnswer(page, fake);
    await pressAndExpectFocus(
      page,
      'Escape',
      page.getByRole('button', { name: 'More actions for N2' }),
      { step: 'closing the unconfirmed Trash dialog' }
    );
    removal.stop();
    check.stop();

    const retry = button(page, 'Retry delete for Note 2');
    const dismiss = button(page, 'Dismiss Note 2 notice');
    const heldRetry = fake.rule('DELETE', /\/notes\/2$/, {
      status: 500,
      hold: true,
      times: 1,
    });
    const sessionCheck = await holdRequest(page, '**/api/v1/users/me', 0, 'GET', {
      fallbackToNextRoute: true,
    });
    try {
      await retry.focus();
      await pressAndExpectFocus(page, 'Enter', retry, {
        target: retry,
        step: 'starting Retry delete before tab return',
      });
      await heldRetry.seen;
      const finishVisibilityTrace = await observePrivateContentVisibility(page);
      const responseSeen = page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/v1/users/me'
      );
      await dispatchTabReturn(page);
      await sessionCheck.seen;
      await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
      sessionCheck.released();
      expect((await responseSeen).status()).toBe(200);
      expect(await finishVisibilityTrace()).toBe(false);
      heldRetry.release();

      await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
      await expect(dismiss).not.toHaveAttribute('aria-disabled', 'true');
      await activateAndExpectFocus(
        page,
        retry,
        button(page, 'Undo Note 2 delete'),
        'retrying the preserved delete notice'
      );
      await expect(
        page.getByRole('region', { name: 'Note updates' }).getByRole('button', {
          name: 'Undo Note 2 delete',
        })
      ).toHaveCount(1);
    } finally {
      sessionCheck.released();
      heldRetry.release();
    }
  }
);

test(
  'BUG-144.60 small Restore is not aria-disabled during a held plain autosave',
  { tag: ['@BUG-144.60'] },
  async ({ page }) => {
    const fake = await installNotesFake(page, [{ title: 'Archived note', archived: true }]);
    await openEditor(page, 1, 'Archived note');
    const save = fake.rule('PATCH', /\/notes\/1$/, { hold: true, times: 1 });
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    const smallRestore = button(page, 'Restore');
    await title.fill('Archived note edited');
    await smallRestore.focus();
    await save.seen;

    try {
      await expect(smallRestore).not.toHaveAttribute('aria-disabled');
      await expect(smallRestore).toHaveJSProperty('disabled', false);
      await expectFocusedAndVisible(smallRestore, 'while a plain autosave is held');
    } finally {
      save.release();
    }
    await expect.poll(() => fake.notes.get(1)?.title).toBe('Archived note edited');
  }
);

// ---------------------------------------------------------------------------------------------
// 7. Typing while an image commits
// ---------------------------------------------------------------------------------------------

for (const where of ['title', 'body'] as const) {
  test(
    `with the image commit held, keys typed in the ${where} after it ends are kept in order at the caret`,
    { tag: ['@BUG-144.51'] },
    async ({ page }) => {
      const fake = await installNotesFake(page, [{ title: 'Img note' }]);
      const note = fake.notes.get(1);
      if (note)
        note.content = {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
        };
      await openEditor(page, 1, 'Img note');
      const titleBox = page.getByRole('textbox', { name: 'Note title' });
      const bodyBox = page.getByRole('textbox', { name: 'Note content' });
      await expect(bodyBox).toContainText('hello');

      const finalize = fake.rule('POST', /\/images\/[^/]+\/finalize$/, { hold: true, times: 1 });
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
        name: 'p.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64'
        ),
      });
      await finalize.seen;
      await expect(titleBox).toHaveAttribute('aria-disabled', 'true');
      if (where === 'title') {
        await titleBox.focus();
        await titleBox.evaluate((element) => (element as HTMLInputElement).setSelectionRange(3, 3));
      }
      // Keys pressed during the lock may be dropped (D1).
      await page.keyboard.type('123');
      finalize.release();
      await expect(titleBox).not.toHaveAttribute('aria-disabled');

      const target = where === 'title' ? titleBox : bodyBox;
      await expectFocusedAndVisible(target, 'after the held image commit ends', { partial: true });
      await page.keyboard.type('abcdefghij');
      if (where === 'title') await expect(titleBox).toHaveValue(/^Img(1?2?3?)abcdefghij note$/);
      else await expect(bodyBox).toContainText(/hello(1?2?3?)abcdefghij/);
      await expect(target).toBeFocused();
      if (where === 'body') await expectImageAfterText(bodyBox, 'hello');
    }
  );
}
