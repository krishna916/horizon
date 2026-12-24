import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { createApi, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

const checklistViewports = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 600 },
  { width: 1280, height: 900 },
] as const;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

function checklistRows(page: Page) {
  return page.getByRole('list', { name: 'Checklist items' }).getByRole('listitem');
}

async function press(
  page: Page,
  key: string,
  expected: Locator,
  target: Locator,
  step: string
): Promise<void> {
  await pressAndExpectFocus(page, key, expected, { target, step });
  await expectUiInvariants(page, { step });
}

test(
  'adds checklist items in a row without leaving the field',
  { tag: ['@BUG-144.1'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First focus item');
    const secondTitle = uniqueTitle('Second focus item');
    const task = await api.createTask({ title: uniqueTitle('Checklist focus add') });

    await page.goto(`/tasks?task=${task.id}`);
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the checklist focus add Task',
      allowBodyFocus: true,
    });

    const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
    await addItem.fill(firstTitle);
    await expectUiInvariants(page, { step: 'after entering the first checklist title' });
    await press(page, 'Enter', addItem, addItem, 'after adding the first checklist item');
    await expect(addItem).toHaveValue('');
    await expect(checklistRows(page).getByText(firstTitle, { exact: true })).toBeVisible();

    await addItem.fill(secondTitle);
    await expectUiInvariants(page, { step: 'after entering the second checklist title' });
    await press(page, 'Enter', addItem, addItem, 'after adding the second checklist item');
    await expect(addItem).toHaveValue('');
    await expect(checklistRows(page).nth(0)).toContainText(firstTitle);
    await expect(checklistRows(page).nth(1)).toContainText(secondTitle);

    expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toEqual([
      firstTitle,
      secondTitle,
    ]);
  }
);

test.describe('keeps focus while editing checklist items', { tag: ['@BUG-144.2'] }, () => {
  for (const viewport of checklistViewports) {
    test(`${viewport.width}x${viewport.height}`, async ({ api, page }) => {
      await page.setViewportSize(viewport);

      const longTitle = `${'L'.repeat(219)}${randomUUID()}`;
      expect(longTitle).toHaveLength(255);
      const itemTitles = Array.from({ length: 30 }, (_, index) =>
        index === 0 ? longTitle : uniqueTitle(`Checklist item ${index + 1}`)
      );
      const task = await api.createTask({
        title: uniqueTitle(`Checklist focus ${viewport.width}x${viewport.height}`),
        checklist: itemTitles.map((title) => ({ title })),
      });

      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the checklist at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      await expect(checklistRows(page)).toHaveCount(30);

      const complete = page.getByRole('checkbox', {
        name: `Complete checklist item ${longTitle}`,
        exact: true,
      });
      const reopen = page.getByRole('checkbox', {
        name: `Reopen checklist item ${longTitle}`,
        exact: true,
      });
      await press(page, 'Space', reopen, complete, 'after completing the first checklist item');
      await expect(reopen).toBeChecked();
      await press(page, 'Space', complete, reopen, 'after reopening the first checklist item');
      await expect(complete).not.toBeChecked();

      const dueTrigger = page.getByRole('button', {
        name: `Set due date for ${longTitle}`,
        exact: true,
      });
      const dueInput = page.getByRole('textbox', {
        name: `Due date for ${longTitle}`,
        exact: true,
      });
      await press(page, 'Enter', dueInput, dueTrigger, 'after opening the due-date popover');
      await press(page, 'Escape', dueTrigger, dueInput, 'after closing the due-date popover');
      await expectUiInvariants(page, {
        step: 'after Escape closes only the stacked due-date popover',
      });

      await press(page, 'Enter', dueInput, dueTrigger, 'after reopening the due-date popover');
      await dueInput.fill('2027-02-04');
      await expect(dueTrigger).toContainText('2027-02-04');
      await expectUiInvariants(page, { step: 'after setting the checklist item due date' });
      expect((await requireTask(api, task.id)).checklist[0]?.dueDate).toBe('2027-02-04');

      await press(
        page,
        'Enter',
        dueInput,
        dueTrigger,
        'after opening the due-date popover to clear'
      );
      const clearDueDate = page.getByRole('button', {
        name: `Clear due date for ${longTitle}`,
        exact: true,
      });
      let clearDateReached = false;
      for (let tabStop = 0; tabStop < 6 && !clearDateReached; tabStop += 1) {
        // g4-exempt: reachability scan
        await page.keyboard.press('Tab');
        clearDateReached = await clearDueDate.evaluate(
          (element) => element === document.activeElement
        );
        await expectUiInvariants(page, { step: `after due-date Tab ${tabStop + 1}` });
        if (!clearDateReached) await expect(dueInput).toBeFocused();
      }
      expect(clearDateReached).toBe(true);
      await expect(clearDueDate).toBeFocused();
      await press(
        page,
        'Enter',
        dueTrigger,
        clearDueDate,
        'after clearing the checklist item due date'
      );
      await expect(dueTrigger).toContainText('Add date');
      await expectUiInvariants(page, { step: 'after clearing the checklist item due date' });
      expect((await requireTask(api, task.id)).checklist[0]?.dueDate).toBeNull();

      const originalEdit = page.getByRole('button', {
        name: `Edit checklist item ${longTitle}`,
        exact: true,
      });
      const titleInput = page.getByRole('textbox', { name: 'Checklist item title', exact: true });
      const renamedTitle = uniqueTitle('Renamed focus item');
      const renamedEdit = page.getByRole('button', {
        name: `Edit checklist item ${renamedTitle}`,
        exact: true,
      });
      await press(page, 'Enter', titleInput, originalEdit, 'after opening the title editor');
      await titleInput.fill(renamedTitle);
      await expectUiInvariants(page, { step: 'after entering a renamed checklist title' });
      await press(page, 'Enter', renamedEdit, titleInput, 'after saving the checklist title');
      await expect(renamedEdit).toBeVisible();

      await press(
        page,
        'Enter',
        titleInput,
        renamedEdit,
        'after reopening the title editor for Escape'
      );
      await titleInput.fill('Discard this Escape draft');
      await expectUiInvariants(page, { step: 'after entering the Escape title draft' });
      await press(
        page,
        'Escape',
        renamedEdit,
        titleInput,
        'after cancelling the title with Escape'
      );
      await expect(renamedEdit).toBeVisible();

      await press(
        page,
        'Enter',
        titleInput,
        renamedEdit,
        'after opening the unchanged title editor'
      );
      await expect(titleInput).toHaveValue(renamedTitle);
      await expectUiInvariants(page, { step: 'while the unchanged title draft is open' });
      await press(
        page,
        'Escape',
        renamedEdit,
        titleInput,
        'after cancelling the unchanged title draft with Escape'
      );
      await expect(renamedEdit).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      await press(
        page,
        'Enter',
        titleInput,
        renamedEdit,
        'after reopening the title editor for Cancel'
      );
      await titleInput.fill('Discard this Cancel draft');
      await expectUiInvariants(page, { step: 'after entering the Cancel title draft' });
      const saveTitle = page.getByRole('button', {
        name: 'Save checklist item title',
        exact: true,
      });
      const cancelTitle = page.getByRole('button', {
        name: 'Cancel checklist item title',
        exact: true,
      });
      await press(page, 'Tab', saveTitle, titleInput, 'after tabbing to Save checklist item title');
      await press(
        page,
        'Tab',
        cancelTitle,
        saveTitle,
        'after tabbing to Cancel checklist item title'
      );
      await press(
        page,
        'Enter',
        renamedEdit,
        cancelTitle,
        'after cancelling the title with its button'
      );
      await expect(renamedEdit).toBeVisible();

      const middleTitle = itemTitles[15];
      const nextTitle = itemTitles[16];
      if (middleTitle === undefined || nextTitle === undefined) {
        throw new Error('The middle checklist titles were not created');
      }
      const removeMiddle = page.getByRole('button', {
        name: `Remove checklist item ${middleTitle}`,
        exact: true,
      });
      const nextEdit = page.getByRole('button', {
        name: `Edit checklist item ${nextTitle}`,
        exact: true,
      });
      await press(
        page,
        'Enter',
        nextEdit,
        removeMiddle,
        'after removing the middle checklist item'
      );
      await expect(checklistRows(page)).toHaveCount(29);
      await expect(nextEdit).toBeVisible();

      const undo = page.getByRole('button', {
        name: `Undo removing ${middleTitle}`,
        exact: true,
      });
      const restoredEdit = page.getByRole('button', {
        name: `Edit checklist item ${middleTitle}`,
        exact: true,
      });
      await press(page, 'Enter', restoredEdit, undo, 'after undoing the middle checklist removal');
      await expect(checklistRows(page)).toHaveCount(30);
      await expect(restoredEdit).toBeVisible();

      const lastItemTitle = uniqueTitle('Only checklist item');
      const lastItemTask = await api.createTask({
        title: uniqueTitle('Checklist focus empty state'),
        checklist: [{ title: lastItemTitle }],
      });
      await page.goto(`/tasks?task=${lastItemTask.id}`);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after loading the one-item checklist',
        allowBodyFocus: true,
      });
      const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
      const removeLastItem = page.getByRole('button', {
        name: `Remove checklist item ${lastItemTitle}`,
        exact: true,
      });
      await press(page, 'Enter', addItem, removeLastItem, 'after removing the last checklist item');
      await expect(checklistRows(page)).toHaveCount(0);
      await expect(addItem).toBeVisible();
      await expectUiInvariants(page, { step: 'after removing the last checklist item' });
      expect((await requireTask(api, lastItemTask.id)).checklist).toEqual([]);
    });
  }
});

test.describe('keeps focus while reordering the checklist', { tag: ['@BUG-144.3'] }, () => {
  for (const viewport of checklistViewports) {
    test(`${viewport.width}x${viewport.height}`, async ({ api, page }) => {
      await page.setViewportSize(viewport);
      const titles = [
        uniqueTitle('First reorder item'),
        uniqueTitle('Second reorder item'),
        uniqueTitle('Third reorder item'),
      ];
      const task = await api.createTask({
        title: uniqueTitle(`Checklist reorder focus ${viewport.width}x${viewport.height}`),
        checklist: titles.map((title) => ({ title })),
      });

      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the reorder checklist at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      const [firstTitle, secondTitle, thirdTitle] = titles;
      if (firstTitle === undefined || secondTitle === undefined || thirdTitle === undefined) {
        throw new Error('The checklist reorder titles were not created');
      }
      const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
      const firstDown = page.getByRole('button', {
        name: `Move ${firstTitle} down`,
        exact: true,
      });
      const firstUp = page.getByRole('button', {
        name: `Move ${firstTitle} up`,
        exact: true,
      });
      await press(page, 'Enter', firstDown, reorder, 'after entering checklist reorder mode');

      await press(page, 'Enter', firstDown, firstDown, 'after moving the first item to the middle');
      await press(page, 'Enter', firstUp, firstDown, 'after moving the first item to the bottom');
      await press(
        page,
        'Enter',
        firstUp,
        firstUp,
        'after moving the first item up from the bottom'
      );
      await press(page, 'Enter', firstDown, firstUp, 'after moving the first item to the top');
      await press(page, 'Enter', firstDown, firstDown, 'after moving the first item down again');

      const saveOrder = page.getByRole('button', { name: 'Save checklist order', exact: true });
      await press(page, 'Enter', reorder, saveOrder, 'after saving the reordered checklist');
      await expect(checklistRows(page).nth(0)).toContainText(secondTitle);
      await expect(checklistRows(page).nth(1)).toContainText(firstTitle);
      await expect(checklistRows(page).nth(2)).toContainText(thirdTitle);
      await expectUiInvariants(page, { step: 'after saving the reordered checklist' });
      expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toEqual([
        secondTitle,
        firstTitle,
        thirdTitle,
      ]);

      const nextFirstDown = page.getByRole('button', {
        name: `Move ${secondTitle} down`,
        exact: true,
      });
      await press(
        page,
        'Enter',
        nextFirstDown,
        reorder,
        'after re-entering checklist reorder mode'
      );
      const cancelOrder = page.getByRole('button', {
        name: 'Cancel checklist order',
        exact: true,
      });
      await press(page, 'Enter', reorder, cancelOrder, 'after cancelling checklist reorder mode');
    });
  }
});
