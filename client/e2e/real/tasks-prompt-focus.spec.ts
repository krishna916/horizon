import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import type { CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { openTaskCreateForm } from '../support/task-create';
import { expectUiInvariants } from '../support/ui-invariants';

const titlePromptCases = [
  { label: 'Close', trigger: 'close', width: 1280, height: 900 },
  { label: 'Close', trigger: 'close', width: 1280, height: 600 },
  { label: 'Close', trigger: 'close', width: 1280, height: 360 },
  { label: 'Close', trigger: 'close', width: 800, height: 844 },
  { label: 'Close', trigger: 'close', width: 390, height: 800 },
  { label: 'Trash', trigger: 'trash', width: 1280, height: 900 },
  { label: 'Trash', trigger: 'trash', width: 800, height: 844 },
  { label: 'Trash', trigger: 'trash', width: 390, height: 800 },
  { label: 'browser Back', trigger: 'back', width: 1280, height: 900 },
  { label: 'browser Back', trigger: 'back', width: 800, height: 844 },
  { label: 'browser Back', trigger: 'back', width: 390, height: 800 },
  { label: 'another row', trigger: 'other-row', width: 1280, height: 900 },
  { label: 'Back to Tasks on the full page', trigger: 'full-page', width: 1280, height: 900 },
] as const;

type TitlePromptTrigger = Exclude<(typeof titlePromptCases)[number]['trigger'], 'back'>;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function longUniqueTitle(label: string): string {
  const prefix = `${label} ${randomUUID()} `;
  return `${prefix}${'x'.repeat(200 - prefix.length)}`;
}

function insertAt(value: string, offset: number, character: string): string {
  return `${value.slice(0, offset)}${character}${value.slice(offset)}`;
}

function taskRowOpener(page: Page, task: CreatedTask): Locator {
  return page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
}

function taskTitleRead(page: Page, title: string): Locator {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

async function openTaskByKeyboard(
  page: Page,
  task: CreatedTask,
  viewport: { width: number; height: number }
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto('/tasks');
  const opener = taskRowOpener(page, task);
  await expect(opener).toBeVisible();
  await expectUiInvariants(page, {
    step: `before opening ${task.title} at ${viewport.width}x${viewport.height}`,
    allowBodyFocus: true,
  });
  const read = taskTitleRead(page, task.title);
  await pressAndExpectFocus(page, 'Enter', viewport.width < 845 ? read : opener, {
    target: opener,
    step: `open ${task.title} at ${viewport.width}x${viewport.height}`,
  });
  await expect(read).toBeVisible();
  await expectUiInvariants(page, {
    step: `after opening ${task.title} at ${viewport.width}x${viewport.height}`,
  });
}

async function openTitleEditor(page: Page, title: string): Promise<Locator> {
  const read = taskTitleRead(page, title);
  const input = page.getByRole('textbox', { name: 'Title', exact: true });
  await pressAndExpectFocus(page, 'Enter', input, { target: read, step: 'open Task title editor' });
  await expectUiInvariants(page, { step: 'after opening Task title editor' });
  return input;
}

async function openDraftPromptByKeyboard(
  page: Page,
  trigger: Locator
): Promise<{
  prompt: Locator;
  keepEditing: Locator;
}> {
  const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
  const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
  await pressAndExpectFocus(page, 'Enter', keepEditing, {
    target: trigger,
    step: 'open the Task draft prompt from its destination control',
  });
  await expect(prompt).toBeVisible();
  await expectUiInvariants(page, { step: 'after opening the Task draft prompt' });
  return { prompt, keepEditing };
}

async function openTitlePromptWithBrowserBack(page: Page): Promise<{
  prompt: Locator;
  keepEditing: Locator;
}> {
  await page.goBack();
  const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
  const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
  await expect(prompt).toBeVisible();
  await expect(keepEditing).toBeFocused();
  await expectUiInvariants(page, { step: 'after opening Task draft prompt with browser Back' });
  return { prompt, keepEditing };
}

async function putCaretAtMiddle(input: Locator, value: string): Promise<number> {
  const caret = Math.floor(value.length / 2);
  await input.evaluate((element, offset) => {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      throw new Error('Task title must be a text control');
    }
    element.focus();
    element.setSelectionRange(offset, offset);
  }, caret);
  await expect(input).toBeFocused();
  return caret;
}

async function typeAtCaret(
  page: Page,
  input: Locator,
  value: string,
  character: string,
  caret: number
) {
  await pressAndExpectFocus(page, character, input, {
    target: input,
    step: 'type at restored caret',
  });
  const expected = insertAt(value, caret, character);
  await expect(input).toHaveValue(expected);
  await expectUiInvariants(page, { step: 'after typing at the restored Task title caret' });
  return expected;
}

async function setEditorCaretAtMiddle(editor: Locator, value: string): Promise<number> {
  const offset = Math.floor(value.length / 2);
  await editor.evaluate((element, caret) => {
    const textNode = element.firstChild?.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
      throw new Error('Rich text editor text node is missing');
    }
    const range = document.createRange();
    const selection = window.getSelection();
    range.setStart(textNode, caret);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, offset);
  await expect(editor).toBeFocused();
  return offset;
}

async function typeIntoEditorAtCaret(
  page: Page,
  editor: Locator,
  value: string,
  offset: number
): Promise<void> {
  await pressAndExpectFocus(page, 'x', editor, {
    target: editor,
    step: 'type after returning to the description caret',
  });
  await expect(editor).toContainText(`${value.slice(0, offset)}x${value.slice(offset)}`);
  await expectUiInvariants(page, { step: 'after typing at the restored description caret' });
}

async function activateTitlePromptTrigger(
  page: Page,
  trigger: TitlePromptTrigger,
  otherTask?: CreatedTask
): Promise<Locator> {
  if (trigger === 'other-row') {
    if (!otherTask) throw new Error('The other-row prompt case needs a second Task');
    return taskRowOpener(page, otherTask);
  }

  if (trigger === 'full-page') {
    return page.getByRole('button', { name: 'Back to Tasks', exact: true });
  }

  return page.getByRole('button', {
    name: trigger === 'close' ? 'Close task details' : 'Move to Trash',
    exact: true,
  });
}

for (const scenario of titlePromptCases) {
  test(
    `BUG-144.61 title caret returns after Keep editing and Escape from ${scenario.label} at ${scenario.width}x${scenario.height}`,
    { tag: ['@BUG-144.61'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Title prompt focus') });
      const otherTask =
        scenario.trigger === 'other-row'
          ? await api.createTask({ title: uniqueTitle('Other prompt destination') })
          : undefined;
      await openTaskByKeyboard(page, task, scenario);
      if (scenario.trigger === 'full-page') {
        const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
        await pressAndExpectFocus(page, 'Enter', taskTitleRead(page, task.title), {
          target: openFullPage,
          step: 'open the full Task page before editing its title',
        });
        await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
        await expectUiInvariants(page, { step: 'after opening the full Task page' });
      }
      const titleInput = await openTitleEditor(page, task.title);
      let draft = `${task.title} draft text`;
      await titleInput.fill(draft);
      const firstCaret = await putCaretAtMiddle(titleInput, draft);
      await expectUiInvariants(page, {
        step: 'after entering a Task title draft before its prompt',
      });

      const firstPrompt =
        scenario.trigger === 'back'
          ? await openTitlePromptWithBrowserBack(page)
          : await openDraftPromptByKeyboard(
              page,
              await activateTitlePromptTrigger(page, scenario.trigger, otherTask)
            );
      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: firstPrompt.keepEditing,
        step: 'Keep editing returns to the Task title field',
      });
      await expect(firstPrompt.prompt).toHaveCount(0);
      await expect(titleInput).toHaveValue(draft);
      await expectUiInvariants(page, { step: 'after Keep editing returns to Task title' });
      draft = await typeAtCaret(page, titleInput, draft, 'x', firstCaret);

      const escapeCaret = await putCaretAtMiddle(titleInput, draft);
      let secondPrompt: { prompt: Locator; keepEditing: Locator };
      if (scenario.trigger === 'back') {
        secondPrompt = await openTitlePromptWithBrowserBack(page);
      } else {
        secondPrompt = await openDraftPromptByKeyboard(
          page,
          await activateTitlePromptTrigger(page, scenario.trigger, otherTask)
        );
      }
      await pressAndExpectFocus(page, 'Escape', titleInput, {
        target: secondPrompt.keepEditing,
        step: 'Escape returns to the Task title field',
      });
      await expect(titleInput).toHaveValue(draft);
      await expectUiInvariants(page, { step: 'after Escape returns to Task title' });
      await typeAtCaret(page, titleInput, draft, 'y', escapeCaret);
    }
  );
}

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 800, height: 844 },
  { width: 390, height: 800 },
] as const) {
  test(
    `BUG-144.61 description caret returns after Keep editing and Escape at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.61'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Description prompt focus') });
      await openTaskByKeyboard(page, task, viewport);
      const addDescription = page.getByRole('button', {
        name: 'Add description…',
        exact: true,
      });
      const editor = page.getByRole('textbox', { name: 'Task description editor', exact: true });
      await pressAndExpectFocus(page, 'Enter', editor, {
        target: addDescription,
        step: 'open Task description editor for a prompt',
      });
      await editor.fill('Keep editing description');
      await expect(editor).toContainText('Keep editing description');
      await expectUiInvariants(page, { step: 'after entering description draft text' });
      const firstCaret = await setEditorCaretAtMiddle(editor, 'Keep editing description');

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      const first = await openDraftPromptByKeyboard(page, close);
      await pressAndExpectFocus(page, 'Enter', editor, {
        target: first.keepEditing,
        step: 'Keep editing returns to the Task description editor',
      });
      await expect(first.prompt).toHaveCount(0);
      await expect(editor).toContainText('Keep editing description');
      await expectUiInvariants(page, { step: 'after keeping the Task description draft' });
      await typeIntoEditorAtCaret(page, editor, 'Keep editing description', firstCaret);
      await expect(editor).toContainText('Keep editingx description');

      const escapedDescription = 'Keep editingx description';
      const escapeCaret = await setEditorCaretAtMiddle(editor, escapedDescription);
      const second = await openDraftPromptByKeyboard(page, close);
      await pressAndExpectFocus(page, 'Escape', editor, {
        target: second.keepEditing,
        step: 'Escape returns to the Task description editor',
      });
      await expect(second.prompt).toHaveCount(0);
      await expect(editor).toContainText('Keep editingx description');
      await expectUiInvariants(page, { step: 'after Escape keeps the Task description draft' });
      await typeIntoEditorAtCaret(page, editor, escapedDescription, escapeCaret);
      await expect(editor).toContainText(insertAt(escapedDescription, escapeCaret, 'x'));
    }
  );
}

for (const field of ['priority', 'due date', 'tags', 'checklist title'] as const) {
  for (const dismissal of ['Keep editing', 'Escape'] as const) {
    test(
      `BUG-144.61 ${field} returns to its draft control after ${dismissal}`,
      { tag: ['@BUG-144.61'] },
      async ({ api, page }) => {
        const itemTitle = uniqueTitle('Checklist prompt item');
        const tagName = uniqueTitle('prompt-tag').replaceAll(' ', '-').toLowerCase();
        const task = await api.createTask({
          title: uniqueTitle(`${field} prompt target`),
          priority: 'HIGH',
          checklist: field === 'checklist title' ? [{ title: itemTitle }] : undefined,
          tags: field === 'tags' ? [{ name: tagName }] : undefined,
        });
        await openTaskByKeyboard(page, task, { width: 1280, height: 900 });
        const close = page.getByRole('button', { name: 'Close task details', exact: true });
        let target: Locator;
        let caret: number | null = null;

        if (field === 'priority') {
          const read = page.getByRole('button', { name: 'Priority: High', exact: true });
          const priority = page.getByRole('combobox', { name: 'Priority', exact: true });
          await read.dblclick();
          await expect(priority).toBeFocused();
          await pressAndExpectFocus(page, 'ArrowDown', priority, {
            target: priority,
            step: 'change the Task priority draft',
          });
          await expect(priority).not.toHaveValue('HIGH');
          target = priority;
        } else if (field === 'due date') {
          const read = page.getByRole('button', { name: 'Due date: Not set', exact: true });
          const date = page.getByLabel('Due date', { exact: true });
          await read.dblclick();
          await expect(date).toBeFocused();
          await date.fill('2027-01-15');
          await expect(date).toHaveValue('2027-01-15');
          target = date;
        } else if (field === 'tags') {
          const edit = page.getByRole('button', { name: 'Edit tags', exact: true });
          const tags = page.getByRole('combobox', { name: 'Add tags', exact: true });
          await pressAndExpectFocus(page, 'Enter', tags, { target: edit });
          const remove = page.getByRole('button', { name: `Remove tag ${tagName}`, exact: true });
          await pressAndExpectFocus(page, 'Enter', tags, { target: remove });
          await tags.fill('caret');
          const tagCaret = 2;
          await tags.evaluate((element, caret) => {
            if (!(element instanceof HTMLInputElement)) throw new Error('Tag input is missing');
            element.setSelectionRange(caret, caret);
          }, tagCaret);
          target = tags;
        } else {
          const edit = page.getByRole('button', {
            name: `Edit checklist item ${itemTitle}`,
            exact: true,
          });
          const titleInput = page.getByRole('textbox', {
            name: 'Checklist item title',
            exact: true,
          });
          await pressAndExpectFocus(page, 'Enter', titleInput, { target: edit });
          const draft = `${itemTitle} draft words`;
          await titleInput.fill(draft);
          caret = await putCaretAtMiddle(titleInput, draft);
          target = titleInput;
        }
        await expectUiInvariants(page, { step: `after changing ${field} before its prompt` });

        const prompt = await openDraftPromptByKeyboard(page, close);
        await pressAndExpectFocus(page, dismissal === 'Escape' ? 'Escape' : 'Enter', target, {
          target: prompt.keepEditing,
          step: `${dismissal} returns to the ${field} draft control`,
        });
        await expect(prompt.prompt).toHaveCount(0);
        await expect(target).toBeFocused();
        if (field === 'tags') {
          await pressAndExpectFocus(page, 'x', target, {
            target,
            step: 'type at the restored tag combobox caret',
          });
          await expect(target).toHaveValue('caxret');
        } else if (field === 'checklist title') {
          if (caret === null) throw new Error('The checklist title caret was not recorded');
          await typeAtCaret(page, target, `${itemTitle} draft words`, 'x', caret);
        }
        await expectUiInvariants(page, { step: `after returning to ${field} from its prompt` });
      }
    );
  }
}

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 800, height: 844 },
  { width: 390, height: 800 },
] as const) {
  for (const field of ['title', 'description'] as const) {
    test(
      `BUG-144.61 Create ${field} draft returns after Keep editing and Escape at ${viewport.width}x${viewport.height}`,
      { tag: ['@BUG-144.61'] },
      async ({ owner, page }) => {
        void owner;
        await page.setViewportSize(viewport);
        const form = await openTaskCreateForm(page);
        await expect(form).toBeVisible();
        const title = form.getByRole('textbox', { name: 'Title', exact: true });
        const description = form.getByLabel('Description (optional) editor', { exact: true });
        let target: Locator;
        let firstCaret: number;
        if (field === 'title') {
          const draft = uniqueTitle('Create prompt title');
          await title.fill(draft);
          firstCaret = await putCaretAtMiddle(title, draft);
          target = title;
        } else {
          const draft = 'Create description draft';
          await description.click();
          await expect(description).toBeFocused();
          await description.fill(draft);
          firstCaret = await setEditorCaretAtMiddle(description, draft);
          target = description;
        }
        await expectUiInvariants(page, { step: `after editing Create ${field}` });
        const close = page.getByRole('button', { name: 'Close create task', exact: true });
        const first = await openDraftPromptByKeyboard(page, close);
        await pressAndExpectFocus(page, 'Enter', target, {
          target: first.keepEditing,
          step: `Keep editing returns to Create ${field}`,
        });
        await expect(first.prompt).toHaveCount(0);
        await expect(target).toBeFocused();
        let currentValue: string;
        if (field === 'title') {
          currentValue = await typeAtCaret(page, target, await title.inputValue(), 'x', firstCaret);
        } else {
          await typeIntoEditorAtCaret(page, target, 'Create description draft', firstCaret);
          currentValue = insertAt(
            'Create description draft',
            Math.floor('Create description draft'.length / 2),
            'x'
          );
        }

        const secondCaret =
          field === 'title'
            ? await putCaretAtMiddle(title, currentValue)
            : await setEditorCaretAtMiddle(description, currentValue);
        const second = await openDraftPromptByKeyboard(page, close);
        await pressAndExpectFocus(page, 'Escape', target, {
          target: second.keepEditing,
          step: `Escape returns to Create ${field}`,
        });
        await expect(second.prompt).toHaveCount(0);
        await expect(target).toBeFocused();
        if (field === 'title') await typeAtCaret(page, target, currentValue, 'y', secondCaret);
        else await typeIntoEditorAtCaret(page, target, currentValue, secondCaret);
        await expectUiInvariants(page, { step: `after Escape returns to Create ${field}` });
      }
    );
  }
}

test(
  'BUG-144.61 Keep editing returns a dirty checklist reorder to the last usable Move control',
  { tag: ['@BUG-144.61'] },
  async ({ api, page }) => {
    const task = await api.createTask({
      title: uniqueTitle('Long reorder draft'),
      description: {
        type: 'doc',
        content: Array.from({ length: 40 }, (_, index) => ({
          type: 'paragraph',
          content: [{ type: 'text', text: `Long checklist context paragraph ${index + 1}` }],
        })),
      },
      checklist: [
        { title: 'First reorder item' },
        { title: 'Second reorder item' },
        { title: 'Third reorder item' },
      ],
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${task.id}`);
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening long Task detail for checklist reorder prompt',
      allowBodyFocus: true,
    });

    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const firstMoveDown = page.getByRole('button', {
      name: 'Move First reorder item down',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', firstMoveDown, {
      target: reorder,
      step: 'enter checklist reorder mode',
    });
    const lastUsedMove = page.getByRole('button', {
      name: 'Move Third reorder item up',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', lastUsedMove, {
      target: lastUsedMove,
      step: 'move the third checklist item up once',
    });
    await expectUiInvariants(page, { step: 'after making the checklist reorder draft dirty' });

    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    const prompt = await openDraftPromptByKeyboard(page, close);
    await pressAndExpectFocus(page, 'Enter', lastUsedMove, {
      target: prompt.keepEditing,
      step: 'Keep editing returns to the last used checklist Move control',
    });
    await expect(prompt.prompt).toHaveCount(0);
    await expect(lastUsedMove).toBeFocused();
    await expectUiInvariants(page, { step: 'after returning to checklist Move from prompt' });
  }
);

async function openPairPanel(
  page: Page,
  selected: CreatedTask,
  viewport: { width: number; height: number } = { width: 1280, height: 900 }
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto('/tasks');
  const opener = taskRowOpener(page, selected);
  await expect(opener).toBeVisible();
  await pressAndExpectFocus(
    page,
    'Enter',
    viewport.width < 845 ? taskTitleRead(page, selected.title) : opener,
    {
      target: opener,
      step: 'open selected Task panel from the list',
    }
  );
  await expect(taskTitleRead(page, selected.title)).toBeVisible();
  await expectUiInvariants(page, { step: 'after opening selected Task panel' });
}

async function startTitleDraft(page: Page, task: CreatedTask): Promise<Locator> {
  const input = await openTitleEditor(page, task.title);
  await input.fill(`${task.title} saved draft`);
  await expect(input).toHaveValue(`${task.title} saved draft`);
  await expectUiInvariants(page, { step: 'after changing selected Task title' });
  return input;
}

for (const destination of ['close', 'browser Back', 'another row'] as const) {
  for (const viewport of [
    { width: 1280, height: 900 },
    ...(destination === 'another row' ? [] : [{ width: 390, height: 800 }]),
  ] as const) {
    test(
      `Save and continue from ${destination} focuses the plain-step Task row at ${viewport.width}x${viewport.height}`,
      { tag: ['@BUG-144.62'] },
      async ({ api, page }) => {
        const neighbor = await api.createTask({
          title:
            destination === 'another row'
              ? longUniqueTitle('Save destination neighbor')
              : uniqueTitle('Save destination neighbor'),
        });
        const selected = await api.createTask({ title: uniqueTitle('Save destination selected') });
        await openPairPanel(page, selected, viewport);
        await startTitleDraft(page, selected);
        const neighborOpener = taskRowOpener(page, neighbor);
        const selectedOpener = taskRowOpener(page, selected);
        const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
        const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });

        if (destination === 'close') {
          await pressAndExpectFocus(page, 'Enter', keepEditing, {
            target: page.getByRole('button', { name: 'Close task details', exact: true }),
            step: 'request Close with a dirty Task title',
          });
        } else if (destination === 'browser Back') {
          await page.goBack();
          await expect(prompt).toBeVisible();
          await expect(keepEditing).toBeFocused();
        } else {
          await pressAndExpectFocus(page, 'Enter', keepEditing, {
            target: neighborOpener,
            step: 'request another Task while the title is dirty',
          });
        }
        await expect(prompt).toBeVisible();
        await expectUiInvariants(page, {
          step: `after opening Save and continue prompt for ${destination}`,
        });
        const saveAndContinue = prompt.getByRole('button', {
          name: 'Save and continue',
          exact: true,
        });
        const landing = destination === 'another row' ? neighborOpener : selectedOpener;
        await pressAndExpectFocus(page, 'Enter', landing, {
          target: saveAndContinue,
          step: `Save and continue from ${destination}`,
        });
        await expect(prompt).toHaveCount(0);
        await expect(landing).toBeFocused();
        if (destination === 'another row') {
          await expect(taskTitleRead(page, neighbor.title)).toBeVisible();
        } else {
          await expect(page).toHaveURL(/\/tasks\/?$/);
        }
        await expect
          .poll(async () => (await api.getTask(selected.id)).task?.title)
          .toBe(`${selected.title} saved draft`);
        await expectUiInvariants(page, { step: `after Save and continue from ${destination}` });
      }
    );
  }
}

test(
  'Discard and continue from another row focuses that row without saving the draft',
  { tag: ['@BUG-144.62'] },
  async ({ api, page }) => {
    const neighbor = await api.createTask({ title: uniqueTitle('Discard destination neighbor') });
    const selected = await api.createTask({ title: uniqueTitle('Discard destination selected') });
    await openPairPanel(page, selected);
    await startTitleDraft(page, selected);
    const neighborOpener = taskRowOpener(page, neighbor);
    const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
    const keepEditing = prompt.getByRole('button', { name: 'Keep editing', exact: true });
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: neighborOpener,
      step: 'request another Task with a dirty title before Discard',
    });
    await expectUiInvariants(page, { step: 'after opening Discard and continue prompt' });
    await pressAndExpectFocus(page, 'Enter', neighborOpener, {
      target: prompt.getByRole('button', { name: 'Discard and continue', exact: true }),
    });
    await expect(prompt).toHaveCount(0);
    await expect(neighborOpener).toBeFocused();
    await expect(taskTitleRead(page, neighbor.title)).toBeVisible();
    await expect
      .poll(async () => (await api.getTask(selected.id)).task?.title)
      .toBe(selected.title);
    await expectUiInvariants(page, { step: 'after Discard and continue opens the other Task' });
  }
);

test(
  'Save and continue opens one Trash dialog, Cancel returns to Move to Trash, and confirming focuses the neighbour',
  { tag: ['@BUG-144.62'] },
  async ({ api, page }) => {
    const neighbor = await api.createTask({ title: uniqueTitle('Trash prompt neighbor') });
    const selected = await api.createTask({ title: uniqueTitle('Trash prompt selected') });
    await openPairPanel(page, selected);
    await startTitleDraft(page, selected);
    const moveToTrash = page.getByRole('button', { name: 'Move to Trash', exact: true });
    const prompt = await openDraftPromptByKeyboard(page, moveToTrash);
    const saveAndContinue = prompt.prompt.getByRole('button', {
      name: 'Save and continue',
      exact: true,
    });
    const trashDialog = page.getByRole('alertdialog', {
      name: new RegExp(`Move ${selected.key} to Trash\\?`),
    });
    const cancelTrash = trashDialog.getByRole('button', { name: 'Cancel', exact: true });
    await pressAndExpectFocus(page, 'Enter', cancelTrash, {
      target: saveAndContinue,
      step: 'Save and continue to the Trash dialog',
    });
    await expect(trashDialog).toHaveCount(1);
    await expect(trashDialog).toContainText(`Move ${selected.key} to Trash?`);
    await expect(cancelTrash).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Save and continue opens exactly one Trash dialog',
    });

    await pressAndExpectFocus(page, 'Enter', moveToTrash, {
      target: cancelTrash,
      step: 'cancel the single Trash dialog opened from the draft prompt',
    });
    await expect(trashDialog).toHaveCount(0);
    await expect(moveToTrash).toBeFocused();
    await expectUiInvariants(page, { step: 'after cancelling the Trash confirmation' });

    await pressAndExpectFocus(page, 'Enter', cancelTrash, {
      target: moveToTrash,
      step: 'reopen Trash confirmation after cancellation',
    });
    await expect(page.getByRole('alertdialog')).toHaveCount(1);
    const confirm = page.getByRole('alertdialog').getByRole('button', {
      name: 'Move to Trash',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Tab', confirm, { target: cancelTrash });
    const neighborOpener = taskRowOpener(page, neighbor);
    await pressAndExpectFocus(page, 'Enter', neighborOpener, {
      target: confirm,
      step: 'confirm Trash and focus the neighbouring Task row',
    });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(neighborOpener).toBeFocused();
    await expect.poll(async () => (await api.getTask(selected.id)).status).toBe(404);
    await expectUiInvariants(page, { step: 'after confirming Trash from a saved draft' });
  }
);

for (const destination of ['sidebar', 'full page'] as const) {
  test(
    `Save and continue from the ${destination} focuses its plain-step destination`,
    { tag: ['@BUG-144.62'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle(`Save destination ${destination}`) });
      await openPairPanel(page, task);
      if (destination === 'full page') {
        const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
        await pressAndExpectFocus(page, 'Enter', taskTitleRead(page, task.title), {
          target: openFullPage,
          step: 'open full Task page for Save and continue',
        });
        await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      }
      await startTitleDraft(page, task);
      const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      const keep = prompt.getByRole('button', { name: 'Keep editing', exact: true });
      const destinationTarget =
        destination === 'sidebar'
          ? page.getByRole('link', { name: 'Notes', exact: true })
          : page.getByRole('button', { name: 'Back to Tasks', exact: true });
      await expect(destinationTarget).toBeVisible();
      await pressAndExpectFocus(page, 'Enter', keep, {
        target: destinationTarget,
        step: `request the ${destination} destination with a dirty title`,
      });
      await expect(prompt).toBeVisible();
      await expectUiInvariants(page, { step: `after opening the ${destination} draft prompt` });
      const saveAndContinue = prompt.getByRole('button', {
        name: 'Save and continue',
        exact: true,
      });
      const expected =
        destination === 'sidebar'
          ? page.getByRole('link', { name: 'Notes', exact: true })
          : taskRowOpener(page, task);
      await pressAndExpectFocus(page, 'Enter', expected, { target: saveAndContinue });
      await expect(prompt).toHaveCount(0);
      await expect(expected).toBeFocused();
      await expectUiInvariants(page, { step: `after Save and continue via ${destination}` });
    }
  );
}

for (const field of ['title', 'description'] as const) {
  test(
    `held ${field} Save keeps Save focused and then focuses the read control`,
    { tag: ['@BUG-144.64'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Held ${field} Save`),
        description:
          field === 'description'
            ? {
                type: 'doc',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] },
                ],
              }
            : undefined,
      });
      await openTaskByKeyboard(page, task, { width: 1280, height: 900 });
      let fieldControl: Locator;
      let readControl: Locator;
      if (field === 'title') {
        fieldControl = await openTitleEditor(page, task.title);
        await fieldControl.fill(`${task.title} updated`);
        readControl = taskTitleRead(page, `${task.title} updated`);
      } else {
        const edit = page.getByRole('button', { name: 'Edit task description', exact: true });
        const editor = page.getByLabel('Task description editor', { exact: true });
        await pressAndExpectFocus(page, 'Enter', editor, {
          target: edit,
          step: 'open Task description editor before held Save',
        });
        await editor.fill('Updated body text');
        fieldControl = editor;
        readControl = page.getByRole('button', { name: 'Edit task description', exact: true });
      }
      await expectUiInvariants(page, { step: `after editing ${field} before held Save` });
      const heldSave = await holdRequest(page, `**/api/v1/tasks/${task.id}`, 0, 'PATCH');
      try {
        const saving = page.getByRole('button', { name: /^(Save|Saving…)$/ });
        await pressAndExpectFocus(page, 'Tab', saving, {
          target: fieldControl,
          step: `reach ${field} Save before holding PATCH`,
        });
        await pressAndExpectFocus(page, 'Enter', saving, {
          target: saving,
          step: `start held ${field} Save`,
        });
        await heldSave.seen;
        await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeFocused();
        await expectUiInvariants(page, { step: `while the ${field} PATCH is held` });
      } finally {
        heldSave.released();
      }
      await expect(readControl).toBeFocused();
      await expectUiInvariants(page, { step: `after held ${field} Save succeeds` });
    }
  );
}
