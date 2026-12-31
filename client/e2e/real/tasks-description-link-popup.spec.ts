import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { waitForTaskDetailOverlay } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

const DRAFT_TEXT = 'Unsaved Task description draft';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function openDescriptionEditor(
  api: TaskApi,
  page: Page,
  width: 768 | 1280
): Promise<{ editor: Locator; taskDialog: Locator }> {
  const title = uniqueTitle(`Link popup Task ${width}`);
  const task = await api.createTask({
    title,
    description: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Saved Task description.' }] },
      ],
    },
  });
  await page.setViewportSize({ width, height: 844 });
  await expectUiInvariants(page, {
    step: `after setting the Task link popup viewport to ${width}px`,
    allowBodyFocus: true,
  });
  await page.goto(`/tasks?task=${task.id}`);
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await waitForTaskDetailOverlay(page);
  const taskDialog = page.getByRole('dialog', { name: 'Task details', exact: true });
  if (width < 845) await expect(taskDialog).toBeVisible();
  else await expect(taskDialog).toHaveCount(0);
  await expectUiInvariants(page, {
    step: `after opening the Task description at ${width}px`,
    allowBodyFocus: true,
  });

  const editor = page.getByRole('textbox', { name: 'Task description editor', exact: true });
  const editButton = page.getByRole('button', { name: 'Edit task description', exact: true });
  await pressAndExpectFocus(page, 'Enter', editor, {
    target: editButton,
    step: `open the Task description editor at ${width}px`,
  });
  await expectUiInvariants(page, {
    step: `after opening the Task description editor at ${width}px`,
  });
  await editor.fill(DRAFT_TEXT);
  await expect(editor).toHaveText(DRAFT_TEXT);
  await expectUiInvariants(page, { step: `after entering a dirty Task description at ${width}px` });
  return { editor, taskDialog };
}

async function selectText(
  editor: Locator,
  text: string,
  start: number,
  end: number
): Promise<void> {
  await editor.evaluate(
    (root, selection) => {
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && node.textContent !== selection.text) node = walker.nextNode();
      if (!node) throw new Error(`Missing Task description text: ${selection.text}`);
      const range = document.createRange();
      range.setStart(node, selection.start);
      range.setEnd(node, selection.end);
      const currentSelection = window.getSelection();
      if (!currentSelection) throw new Error('The Task description selection is unavailable');
      currentSelection.removeAllRanges();
      currentSelection.addRange(range);
    },
    { text, start, end }
  );
  await expect(editor).toBeFocused();
}

async function openLinkPopup(
  page: Page,
  editor: Locator
): Promise<{ popup: Locator; input: Locator }> {
  await selectText(editor, DRAFT_TEXT, 0, DRAFT_TEXT.length);
  await expectUiInvariants(page, { step: 'after selecting the dirty Task description text' });
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  const popup = page.locator('dialog[open][aria-label="Edit link"]');
  const input = popup.getByRole('textbox', { name: 'Link URL', exact: true });
  await expect(popup).toBeVisible();
  await expect(input).toBeFocused();
  await expectUiInvariants(page, { step: 'after opening the Task description link popup' });
  return { popup, input };
}

test(
  'BUG-142.2 Escape closes only the link popup in the 768px Task overlay',
  { tag: ['@BUG-142.2'] },
  async ({ api, page }) => {
    const { editor, taskDialog } = await openDescriptionEditor(api, page, 768);
    const { input, popup } = await openLinkPopup(page, editor);
    await input.fill('https://example.com/task-cancelled');
    await expectUiInvariants(page, { step: 'after typing a URL in the Task link popup' });

    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'close the Task description link popup with Escape',
    });
    await expect(popup).toHaveCount(0);
    await expect(taskDialog).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText(DRAFT_TEXT);
    await expect(editor.locator('a')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after Escape closes only the Task link popup' });

    const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
    const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
    await pressAndExpectFocus(page, 'Escape', keepEditing, {
      target: editor,
      step: 'preserve the dirty Task draft with its second Escape',
    });
    await expect(prompt).toBeVisible();
    // The modal draft guard hides the Task dialog from the accessibility tree; it stays mounted.
    await expect(
      page.getByRole('dialog', { name: 'Task details', exact: true, includeHidden: true })
    ).toBeAttached();
    await expect(
      page.getByRole('textbox', {
        name: 'Task description editor',
        exact: true,
        includeHidden: true,
      })
    ).toHaveText(DRAFT_TEXT);
    await expectUiInvariants(page, { step: 'after the second Escape opens the Task draft guard' });
  }
);

test(
  'BUG-142.2 Escape closes only the popup when focus returns to Task description text',
  { tag: ['@BUG-142.2'] },
  async ({ api, page }) => {
    const { editor, taskDialog } = await openDescriptionEditor(api, page, 768);
    const { input, popup } = await openLinkPopup(page, editor);
    await input.fill('https://example.com/task-text-focus');
    await expectUiInvariants(page, {
      step: 'after typing before returning to Task description text',
    });
    await selectText(editor, DRAFT_TEXT, 5, 5);
    await expectUiInvariants(page, { step: 'after returning focus to Task description text' });

    await pressAndExpectFocus(page, 'Escape', editor, {
      target: editor,
      step: 'close the Task link popup while Task description text has focus',
    });

    await expect(popup).toHaveCount(0);
    await expect(taskDialog).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(editor).toHaveText(DRAFT_TEXT);
    await expectUiInvariants(page, { step: 'after Escape from Task description text' });
  }
);

test(
  'BUG-142.2 Escape closes the inline Task link popup and a second Escape leaves focus in the editor',
  { tag: ['@BUG-142.2'] },
  async ({ api, page }) => {
    const { editor, taskDialog } = await openDescriptionEditor(api, page, 1280);
    const { input, popup } = await openLinkPopup(page, editor);
    await input.fill('https://example.com/inline-cancelled');
    await expectUiInvariants(page, { step: 'after typing a URL in the inline Task link popup' });

    await pressAndExpectFocus(page, 'Escape', editor, {
      target: input,
      step: 'close the inline Task link popup with Escape',
    });
    await expect(popup).toHaveCount(0);
    await expect(taskDialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Link popup Task 1280/ })).toBeVisible();
    await expect(editor).toHaveText(DRAFT_TEXT);
    await expectUiInvariants(page, { step: 'after Escape closes the inline Task link popup' });

    await pressAndExpectFocus(page, 'Escape', editor, {
      target: editor,
      step: 'press Escape again in the inline Task editor',
    });
    await expect(popup).toHaveCount(0);
    await expect(taskDialog).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Link popup Task 1280/ })).toBeVisible();
    await expect(editor).toHaveText(DRAFT_TEXT);
    await expectUiInvariants(page, { step: 'after the second inline Task Escape' });
  }
);
