import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { PNG_IMAGE } from '../support/files';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { expectUiInvariants } from '../support/ui-invariants';

type NotesApi = ReturnType<typeof createApi>;

const EXISTING_HREF = 'https://example.com/original';
const PLAIN_TEXT = 'Plain text stays unchanged';
const LINK_TEXT = 'Existing link text';
const FOCUS_TEXT = 'Text for the focus target';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function linkPopupContent(): Record<string, unknown> {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: PLAIN_TEXT }] },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph one.' }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph two.' }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph three.' }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph four.' }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph five.' }],
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Note text before the existing link, paragraph six.' }],
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: LINK_TEXT,
            marks: [
              {
                type: 'link',
                attrs: {
                  href: EXISTING_HREF,
                  target: '_blank',
                  rel: 'noopener noreferrer nofollow',
                  class: null,
                },
              },
            ],
          },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: FOCUS_TEXT }] },
    ],
  };
}

async function createNote(api: NotesApi, label: string) {
  const title = uniqueTitle(label);
  return { ...(await api.createNote({ title, content: linkPopupContent() })), title };
}

async function openNoteEditor(page: Page, note: { id: number; title: string }): Promise<Locator> {
  await page.goto(`/notes/${note.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
    note.title
  );
  const editor = page.locator('[contenteditable="true"][aria-label="Note content editor"]');
  await expect(editor).toBeVisible();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after opening the Note link popup fixture',
    allowBodyFocus: true,
  });
  return editor;
}

async function selectText(
  editor: Locator,
  text: string,
  start = 0,
  end = text.length
): Promise<void> {
  await editor.evaluate(
    (root, selection) => {
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && node.textContent !== selection.text) node = walker.nextNode();
      if (!node) throw new Error(`Missing editor text: ${selection.text}`);
      const range = document.createRange();
      range.setStart(node, selection.start);
      range.setEnd(node, selection.end);
      const currentSelection = window.getSelection();
      if (!currentSelection) throw new Error('The editor selection is unavailable');
      currentSelection.removeAllRanges();
      currentSelection.addRange(range);
    },
    { text, start, end }
  );
  await expect(editor).toBeFocused();
}

async function openLinkPopup(
  page: Page,
  editor: Locator,
  text: string,
  start = 0,
  end = text.length
): Promise<{ popup: Locator; input: Locator }> {
  await selectText(editor, text, start, end);
  await expectUiInvariants(page, { step: `after selecting ${text} in the Note editor` });
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  const popup = page.locator('dialog[open][aria-label="Edit link"]');
  const input = popup.getByRole('textbox', { name: 'Link URL', exact: true });
  await expect(popup).toBeVisible();
  await expect(input).toBeFocused();
  await expectUiInvariants(page, { step: 'after opening the Note link popup' });
  return { popup, input };
}

function observeNotePatches(page: Page, noteId: number): string[] {
  const patches: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'PATCH' && url.pathname === `/api/v1/notes/${noteId}`) {
      patches.push(url.pathname);
    }
  });
  return patches;
}

async function selectionSnapshot(editor: Locator): Promise<unknown> {
  return editor.evaluate((root) => {
    const selection = window.getSelection();
    const anchorNode = selection?.anchorNode;
    const focusNode = selection?.focusNode;
    return {
      anchorText: anchorNode?.textContent ?? null,
      anchorOffset: selection?.anchorOffset ?? null,
      focusText: focusNode?.textContent ?? null,
      focusOffset: selection?.focusOffset ?? null,
      collapsed: selection?.isCollapsed ?? null,
      insideEditor: Boolean(anchorNode && root.contains(anchorNode)),
    };
  });
}

test(
  'BUG-142.1 Escape cancels a new Note link without changing the document or save state',
  { tag: ['@BUG-142.1'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Link popup Escape');
    const editor = await openNoteEditor(page, note);
    const patches = observeNotePatches(page, note.id);
    const { input, popup } = await openLinkPopup(page, editor, PLAIN_TEXT);

    await input.fill('https://example.com/cancelled');
    await expectUiInvariants(page, { step: 'after typing a new Note link URL' });
    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'cancel the new Note link with Escape',
    });
    await expect(popup).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect
      .poll(() => editor.evaluate(() => window.getSelection()?.toString() ?? ''))
      .toBe(PLAIN_TEXT);
    await expect(editor.locator('a')).toHaveCount(1);
    await expect(editor.getByRole('link', { name: LINK_TEXT })).toHaveAttribute(
      'href',
      EXISTING_HREF
    );
    expect(patches).toHaveLength(0);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after cancelling the new Note link' });
  }
);

test(
  'BUG-142.1 Escape keeps the existing Note link href',
  { tag: ['@BUG-142.1'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Existing link Escape');
    const editor = await openNoteEditor(page, note);
    const { input, popup } = await openLinkPopup(page, editor, LINK_TEXT, 4, 4);
    await expect(input).toHaveValue(EXISTING_HREF);

    await input.fill('https://example.com/changed');
    await expectUiInvariants(page, { step: 'after changing the existing Note link URL' });
    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'cancel the existing Note link change with Escape',
    });

    await expect(popup).toHaveCount(0);
    await expect(editor.getByRole('link', { name: LINK_TEXT })).toHaveAttribute(
      'href',
      EXISTING_HREF
    );
    await expect
      .poll(() => selectionSnapshot(editor))
      .toEqual({
        anchorText: LINK_TEXT,
        anchorOffset: 4,
        focusText: LINK_TEXT,
        focusOffset: 4,
        collapsed: true,
        insideEditor: true,
      });
    await expectUiInvariants(page, { step: 'after keeping the original Note link href' });
  }
);

test(
  'BUG-142.3 keyboard Cancel link returns focus to the Note editor',
  { tag: ['@BUG-142.3'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Keyboard Cancel link');
    const editor = await openNoteEditor(page, note);
    const patches = observeNotePatches(page, note.id);
    const { input, popup } = await openLinkPopup(page, editor, PLAIN_TEXT);
    await input.fill('https://example.com/keyboard-cancelled');
    await expectUiInvariants(page, { step: 'after typing a URL before keyboard Cancel link' });

    const apply = popup.getByRole('button', { name: 'Apply link', exact: true });
    const cancel = popup.getByRole('button', { name: 'Cancel link', exact: true });
    await pressAndExpectFocus(page, 'Tab', apply, {
      target: input,
      step: 'tab from the Note link URL to Apply link',
    });
    await expectUiInvariants(page, { step: 'after tabbing to Apply link' });
    await pressAndExpectFocus(page, 'Tab', cancel, {
      target: apply,
      step: 'tab from Apply link to Cancel link',
    });
    await expectUiInvariants(page, { step: 'after tabbing to Cancel link' });
    await pressAndExpectFocus(page, 'Enter', editor, {
      target: cancel,
      step: 'activate Cancel link from the keyboard',
    });

    await expect(popup).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor.locator('a')).toHaveCount(1);
    await expect(editor.getByRole('link', { name: LINK_TEXT })).toHaveAttribute(
      'href',
      EXISTING_HREF
    );
    await expect
      .poll(() => editor.evaluate(() => window.getSelection()?.toString() ?? ''))
      .toBe(PLAIN_TEXT);
    expect(patches).toHaveLength(0);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after keyboard Cancel link' });
  }
);

test(
  'BUG-142.1 Escape closes the Note link popup after a validation error',
  { tag: ['@BUG-142.1'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Invalid link Escape');
    const editor = await openNoteEditor(page, note);
    const { input, popup } = await openLinkPopup(page, editor, LINK_TEXT, 4, 4);
    await input.fill('javascript:alert(1)');
    await expectUiInvariants(page, { step: 'after entering an invalid Note link URL' });
    await popup.getByRole('button', { name: 'Apply link', exact: true }).click();
    await expect(
      popup.getByRole('alert').getByText('Enter an absolute http, https, or mailto URL.')
    ).toBeVisible();
    await expectUiInvariants(page, { step: 'after the Note link validation error appears' });

    await input.focus();
    await expect(input).toBeFocused();
    await expectUiInvariants(page, { step: 'after returning focus to the Note link URL' });
    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'close the invalid Note link popup with Escape',
    });
    await expect(popup).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after closing the invalid Note link popup' });

    const reopened = await openLinkPopup(page, editor, LINK_TEXT, 4, 4);
    await expect(reopened.input).toHaveValue(EXISTING_HREF);
    await expect(reopened.popup.getByRole('alert')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after reopening the original Note link' });
  }
);

test(
  'BUG-142.4 Escape closes the Note link popup without moving focus or caret in the editor',
  { tag: ['@BUG-142.4'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Editor focus Escape');
    const editor = await openNoteEditor(page, note);
    const { popup } = await openLinkPopup(page, editor, PLAIN_TEXT);
    const focusText = editor.getByText(FOCUS_TEXT, { exact: true });
    await focusText.click();
    await expect(popup).toBeVisible();
    await expect(editor).toBeFocused();
    const selectionBefore = await selectionSnapshot(editor);
    await expectUiInvariants(page, {
      step: 'after clicking back into Note text with the popup open',
    });

    await pressAndExpectFocus(page, 'Escape', editor, {
      target: editor,
      step: 'close the Note link popup after focus returns to the editor',
    });
    await expect(popup).toHaveCount(0);
    expect(await selectionSnapshot(editor)).toEqual(selectionBefore);
    await expectUiInvariants(page, { step: 'after Escape with Note editor focus' });
  }
);

test(
  'BUG-142.4 Escape stays in the Note link popup while an image change is locked',
  { tag: ['@BUG-142.4'] },
  async ({ api, page }) => {
    const note = await createNote(api, 'Locked image link Escape');
    const editor = await openNoteEditor(page, note);
    const { input, popup } = await openLinkPopup(page, editor, PLAIN_TEXT);
    const finalize = await holdRequest(
      page,
      `**/api/v1/notes/${note.id}/images/*/finalize`,
      0,
      'POST'
    );
    const finalizeResponse = page.waitForResponse((response) => {
      const pathname = new URL(response.url()).pathname;
      return (
        response.request().method() === 'POST' &&
        pathname.startsWith(`/api/v1/notes/${note.id}/images/`) &&
        pathname.endsWith('/finalize')
      );
    });

    try {
      await page.getByRole('button', { name: 'Insert image', exact: true }).click();
      await expectUiInvariants(page, {
        step: 'after choosing Insert image with the link popup open',
      });
      await page.getByLabel('Choose inline images').setInputFiles({
        name: PNG_IMAGE.name,
        mimeType: PNG_IMAGE.mimeType,
        buffer: PNG_IMAGE.buffer,
      });
      await expectUiInvariants(page, {
        step: 'after selecting an inline image while the link popup is open',
        allowBodyFocus: true,
      });
      await finalize.seen;
      await expect(input).toHaveJSProperty('readOnly', true);
      await input.focus();
      await expect(input).toBeFocused();
      await expectUiInvariants(page, { step: 'while the Note image change is held' });

      await pressAndExpectFocus(page, 'Escape', input, {
        target: input,
        step: 'ignore Escape while the Note image change is locked',
      });
      await expect(popup).toBeVisible();
      await expectUiInvariants(page, { step: 'after Escape while the Note image change is held' });
    } finally {
      finalize.released();
    }

    expect((await finalizeResponse).status()).toBe(200);
    await expect(editor.locator('[data-note-image] img')).toBeVisible();
    await expect(input).toHaveJSProperty('readOnly', false);
    await expectUiInvariants(page, { step: 'after the Note image change finishes' });
    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'close the Note link popup after the image change finishes',
    });
    await expect(popup).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after closing the unlocked Note link popup' });
  }
);
