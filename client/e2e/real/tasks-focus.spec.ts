import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { createApi, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { uniqueTagName } from '../support/tag-test-helpers';
import { waitForTaskDetailOverlay } from '../support/task-visibility';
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
  step: string,
  clockControlled = false
): Promise<void> {
  await pressAndExpectFocus(page, key, expected, { target, step });
  await expectUiInvariants(page, { step, clockControlled });
}

async function tabUntilFocused(
  page: Page,
  target: Locator,
  step: string,
  maxTabs = 12,
  clockControlled = false
): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < maxTabs && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, {
      step: `${step} after Tab ${tabStop + 1}`,
      clockControlled,
    });
  }
  expect(reached).toBe(true);
  await expect(target).toBeFocused();
}

async function shiftTabUntilFocused(
  page: Page,
  target: Locator,
  step: string,
  maxTabs = 12,
  clockControlled = false
): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < maxTabs && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Shift+Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, {
      step: `${step} after Shift+Tab ${tabStop + 1}`,
      clockControlled,
    });
  }
  expect(reached).toBe(true);
  await expect(target).toBeFocused();
}

test(
  'adds checklist items in a row without leaving the field',
  { tag: ['@BUG-144.1'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First focus item');
    const secondTitle = uniqueTitle('Second focus item');
    const task = await api.createTask({ title: uniqueTitle('Checklist focus add') });

    await page.goto(`/tasks?task=${task.id}`);
    await waitForTaskDetailOverlay(page);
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
      await waitForTaskDetailOverlay(page);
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
      await waitForTaskDetailOverlay(page);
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

test(
  'restores a removed checklist item while Priority is open',
  { tag: ['@BUG-144.2'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const removedTitle = uniqueTitle('Undo during Priority edit');
    const remainingTitle = uniqueTitle('Remaining checklist item');
    const task = await api.createTask({
      title: uniqueTitle('Undo while Priority is open'),
      priority: 'HIGH',
      checklist: [{ title: removedTitle }, { title: remainingTitle }],
    });
    await page.goto(`/tasks?task=${task.id}`);
    await waitForTaskDetailOverlay(page);
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the Task for Undo during Priority edit',
      allowBodyFocus: true,
    });

    const remove = page.getByRole('button', {
      name: `Remove checklist item ${removedTitle}`,
      exact: true,
    });
    const remainingEdit = page.getByRole('button', {
      name: `Edit checklist item ${remainingTitle}`,
      exact: true,
    });
    await press(
      page,
      'Enter',
      remainingEdit,
      remove,
      'after removing an item before Priority edit'
    );

    const priority = page.getByRole('button', { name: 'Priority: High', exact: true });
    const prioritySelect = page.getByRole('combobox', { name: 'Priority', exact: true });
    await press(page, 'Enter', prioritySelect, priority, 'after opening the Priority editor');

    const undo = page.getByRole('button', {
      name: `Undo removing ${removedTitle}`,
      exact: true,
    });
    await shiftTabUntilFocused(page, undo, 'while reaching Undo with Priority open');
    const checklistHeading = page.getByRole('heading', { name: 'Checklist', exact: true });
    await press(page, 'Enter', checklistHeading, undo, 'after restoring during Priority edit');

    await expect(checklistRows(page)).toHaveCount(2);
    expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toContain(
      removedTitle
    );
    await expectUiInvariants(page, { step: 'after restoring the item during Priority edit' });
  }
);

test(
  'restores a removed checklist item while a reorder draft is dirty',
  { tag: ['@BUG-144.2', '@BUG-144.3', '@BUG-159.7'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const firstTitle = uniqueTitle('First dirty reorder item');
    const secondTitle = uniqueTitle('Second dirty reorder item');
    const removedTitle = uniqueTitle('Undo during dirty reorder');
    const task = await api.createTask({
      title: uniqueTitle('Undo while reorder is dirty'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: removedTitle }],
    });
    await page.goto(`/tasks?task=${task.id}`);
    await waitForTaskDetailOverlay(page);
    await expect(checklistRows(page)).toHaveCount(3);
    await expectUiInvariants(page, {
      step: 'after loading the Task for Undo during reorder',
      allowBodyFocus: true,
    });

    const remove = page.getByRole('button', {
      name: `Remove checklist item ${removedTitle}`,
      exact: true,
    });
    const secondEdit = page.getByRole('button', {
      name: `Edit checklist item ${secondTitle}`,
      exact: true,
    });
    await press(page, 'Enter', secondEdit, remove, 'after removing an item before reordering');

    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const firstDown = page.getByRole('button', { name: `Move ${firstTitle} down`, exact: true });
    await press(page, 'Enter', firstDown, reorder, 'after entering reorder mode before Undo');
    const secondUp = page.getByRole('button', { name: `Move ${secondTitle} up`, exact: true });
    const secondDown = page.getByRole('button', { name: `Move ${secondTitle} down`, exact: true });
    await press(page, 'Enter', secondDown, secondUp, 'after making the reorder draft dirty');

    const undo = page.getByRole('button', {
      name: `Undo removing ${removedTitle}`,
      exact: true,
    });
    await tabUntilFocused(page, undo, 'while reaching Undo with a dirty reorder draft');
    const restoredItemUp = page.getByRole('button', {
      name: `Move ${removedTitle} up`,
      exact: true,
    });
    await press(page, 'Enter', restoredItemUp, undo, 'after restoring during dirty reorder');

    expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toContain(
      removedTitle
    );
    await expectUiInvariants(page, { step: 'after restoring the item during dirty reorder' });
  }
);

test(
  'drops an expired checklist handoff before an unchanged Priority save',
  { tag: ['@BUG-144.2', '@BUG-144.7'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const removedTitle = uniqueTitle('Undo expires during Priority edit');
    const task = await api.createTask({
      title: uniqueTitle('Expired Undo before Priority save'),
      priority: 'HIGH',
      checklist: [{ title: removedTitle }],
    });
    await page.goto(`/tasks?task=${task.id}`);
    await waitForTaskDetailOverlay(page);
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await page.clock.install();
    await expectUiInvariants(page, {
      step: 'after installing the Task focus test clock',
      clockControlled: true,
      allowBodyFocus: true,
    });

    const remove = page.getByRole('button', {
      name: `Remove checklist item ${removedTitle}`,
      exact: true,
    });
    const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
    await press(page, 'Enter', addItem, remove, 'after removing the item before Undo expiry', true);

    const priority = page.getByRole('button', { name: 'Priority: High', exact: true });
    const prioritySelect = page.getByRole('combobox', { name: 'Priority', exact: true });
    await press(
      page,
      'Enter',
      prioritySelect,
      priority,
      'after opening Priority before Undo expiry',
      true
    );
    const undo = page.getByRole('button', {
      name: `Undo removing ${removedTitle}`,
      exact: true,
    });
    await shiftTabUntilFocused(page, undo, 'while reaching Undo with Priority open', 12, true);
    await page.clock.fastForward(8_000);
    const checklistHeading = page.getByRole('heading', { name: 'Checklist', exact: true });
    await expect(checklistHeading).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after Undo expires while Priority is open',
      clockControlled: true,
    });

    const prioritySave = page.getByRole('button', { name: 'Save', exact: true });
    await press(
      page,
      'Enter',
      priority,
      prioritySave,
      'after saving the unchanged Priority value after Undo expiry',
      true
    );
    await expectUiInvariants(page, {
      step: 'after saving unchanged Priority following Undo expiry',
      clockControlled: true,
    });
  }
);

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
      await waitForTaskDetailOverlay(page);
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

test.describe('returns focus to Task fields after save and cancel', { tag: ['@BUG-144.4'] }, () => {
  for (const viewport of checklistViewports) {
    test(`${viewport.width}x${viewport.height}`, async ({ api, page }) => {
      await page.setViewportSize(viewport);
      const task = await api.createTask({
        title: uniqueTitle(`Task field focus ${viewport.width}x${viewport.height}`),
        priority: 'HIGH',
        dueDate: '2027-01-15',
      });
      await page.goto(`/tasks?task=${task.id}`);
      await waitForTaskDetailOverlay(page);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading Task fields at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      const initialTitle = task.title;
      const updatedTitle = uniqueTitle('Updated focus title');
      const titleRead = (title: string) =>
        page.getByRole('button', { name: `Task title: ${title}`, exact: true });
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await press(
        page,
        'Enter',
        titleInput,
        titleRead(initialTitle),
        'after opening the Task title'
      );
      await titleInput.fill(updatedTitle);
      await expectUiInvariants(page, { step: 'after typing the updated Task title' });
      const titleSave = page.getByRole('button', { name: 'Save', exact: true });
      await press(page, 'Tab', titleSave, titleInput, 'after tabbing to Task title Save');
      await press(page, 'Enter', titleRead(updatedTitle), titleSave, 'after saving the Task title');
      await expect(titleRead(updatedTitle)).toBeVisible();

      await press(
        page,
        'Enter',
        titleInput,
        titleRead(updatedTitle),
        'after reopening the Task title editor for Cancel'
      );
      await titleInput.fill('Discard this title draft');
      await expectUiInvariants(page, { step: 'after typing the cancelled Task title' });
      const cancelTitleSave = page.getByRole('button', { name: 'Save', exact: true });
      const cancelTitle = page.getByRole('button', { name: 'Cancel', exact: true });
      await press(page, 'Tab', cancelTitleSave, titleInput, 'after tabbing to Task title Save');
      await press(page, 'Tab', cancelTitle, cancelTitleSave, 'after tabbing to Task title Cancel');
      await press(
        page,
        'Enter',
        titleRead(updatedTitle),
        cancelTitle,
        'after cancelling the Task title draft'
      );

      const priorityRead = (value: string) =>
        page.getByRole('button', { name: `Priority: ${value}`, exact: true });
      const priority = page.getByRole('combobox', { name: 'Priority', exact: true });
      await press(page, 'Enter', priority, priorityRead('High'), 'after opening Task priority');
      await press(page, 'ArrowDown', priority, priority, 'after changing Task priority');
      const prioritySave = page.getByRole('button', { name: 'Save', exact: true });
      await press(page, 'Tab', prioritySave, priority, 'after tabbing to Task priority Save');
      await press(
        page,
        'Enter',
        priorityRead('Medium'),
        prioritySave,
        'after saving Task priority'
      );

      await press(
        page,
        'Enter',
        priority,
        priorityRead('Medium'),
        'after reopening Task priority for Cancel'
      );
      await press(
        page,
        'ArrowUp',
        priority,
        priority,
        'after changing the cancelled priority draft'
      );
      const cancelPrioritySave = page.getByRole('button', { name: 'Save', exact: true });
      const cancelPriority = page.getByRole('button', { name: 'Cancel', exact: true });
      await press(
        page,
        'Tab',
        cancelPrioritySave,
        priority,
        'after tabbing to Task priority Save for Cancel'
      );
      await press(
        page,
        'Tab',
        cancelPriority,
        cancelPrioritySave,
        'after tabbing to Task priority Cancel'
      );
      await press(
        page,
        'Enter',
        priorityRead('Medium'),
        cancelPriority,
        'after cancelling the Task priority draft'
      );

      const dueDateRead = page.getByRole('button', { name: /^Due date:/ });
      const dueDate = page.locator('input[type="date"][aria-label="Due date"]');
      await press(page, 'Enter', dueDate, dueDateRead, 'after opening the Task due date');
      await dueDate.fill('2027-02-04');
      await expectUiInvariants(page, { step: 'after typing the updated Task due date' });
      const dueDateSave = page.getByRole('button', { name: 'Save', exact: true });
      await tabUntilFocused(page, dueDateSave, 'after reaching Task due-date Save', 8);
      await press(page, 'Enter', dueDateRead, dueDateSave, 'after saving the Task due date');

      await press(
        page,
        'Enter',
        dueDate,
        dueDateRead,
        'after reopening the Task due date for Cancel'
      );
      await dueDate.fill('2027-03-04');
      await expectUiInvariants(page, { step: 'after typing the cancelled Task due date' });
      const cancelDueDateSave = page.getByRole('button', { name: 'Save', exact: true });
      const cancelDueDate = page.getByRole('button', { name: 'Cancel', exact: true });
      await tabUntilFocused(
        page,
        cancelDueDateSave,
        'after reaching Task due-date Save for Cancel',
        8
      );
      await press(
        page,
        'Tab',
        cancelDueDate,
        cancelDueDateSave,
        'after tabbing to Task due-date Cancel'
      );
      await press(
        page,
        'Enter',
        dueDateRead,
        cancelDueDate,
        'after cancelling the Task due-date draft'
      );
    });
  }
});

test.describe(
  'hands focus to and from the Task description editor',
  { tag: ['@BUG-144.5'] },
  () => {
    for (const viewport of checklistViewports) {
      test(`${viewport.width}x${viewport.height}`, async ({ api, page }) => {
        await page.setViewportSize(viewport);
        const task = await api.createTask({
          title: uniqueTitle(`Task description focus ${viewport.width}x${viewport.height}`),
          description: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task details.' }] }],
          },
        });
        await page.goto(`/tasks?task=${task.id}`);
        await waitForTaskDetailOverlay(page);
        await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: `after loading description at ${viewport.width}x${viewport.height}`,
          allowBodyFocus: true,
        });
        if (viewport.width < 845) {
          await expect(
            page.getByRole('dialog', { name: 'Task details', exact: true })
          ).toBeVisible();
        }

        const editDescription = page.getByRole('button', {
          name: 'Edit task description',
          exact: true,
        });
        const editor = page.getByRole('textbox', { name: 'Task description editor', exact: true });
        await press(
          page,
          'Enter',
          editor,
          editDescription,
          'after opening the Task description editor'
        );
        await editor.fill('Updated task details.');
        await expectUiInvariants(page, { step: 'after typing the Task description draft' });
        const save = page.getByRole('button', { name: 'Save', exact: true });
        await tabUntilFocused(page, save, 'after reaching Task description Save', 32);
        await press(page, 'Enter', editDescription, save, 'after saving the Task description');

        await press(
          page,
          'Enter',
          editor,
          editDescription,
          'after reopening the Task description editor for Cancel'
        );
        await editor.fill('Discard this task description draft.');
        await expectUiInvariants(page, { step: 'after typing the cancelled description draft' });
        const cancelSave = page.getByRole('button', { name: 'Save', exact: true });
        const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
        await tabUntilFocused(
          page,
          cancelSave,
          'after reaching Task description Save for Cancel',
          32
        );
        await press(page, 'Tab', cancel, cancelSave, 'after tabbing to Task description Cancel');
        await press(
          page,
          'Enter',
          editDescription,
          cancel,
          'after cancelling the Task description'
        );

        const emptyTask = await api.createTask({ title: uniqueTitle('Empty description focus') });
        await page.goto(`/tasks?task=${emptyTask.id}`);
        await waitForTaskDetailOverlay(page);
        await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after loading the empty description Task',
          allowBodyFocus: true,
        });
        const addDescription = page.getByRole('button', { name: 'Add description…', exact: true });
        const emptyEditor = page.getByRole('textbox', {
          name: 'Task description editor',
          exact: true,
        });
        await press(
          page,
          'Enter',
          emptyEditor,
          addDescription,
          'after opening the empty Task description editor'
        );
        const emptySave = page.getByRole('button', { name: 'Save', exact: true });
        await tabUntilFocused(page, emptySave, 'after reaching empty Task description Save', 32);
        await press(
          page,
          'Enter',
          addDescription,
          emptySave,
          'after saving an empty Task description'
        );
      });
    }
  }
);

test.describe('hands focus to and from Task tags', { tag: ['@BUG-144.6'] }, () => {
  for (const viewport of checklistViewports) {
    test(`${viewport.width}x${viewport.height}`, async ({ api, page }) => {
      await page.setViewportSize(viewport);
      const tagName = uniqueTagName();
      const task = await api.createTask({
        title: uniqueTitle(`Task tags focus ${viewport.width}x${viewport.height}`),
        tags: [{ name: tagName }],
      });

      await page.goto(`/tasks?task=${task.id}`);
      await waitForTaskDetailOverlay(page);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading Task tags at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      const edit = page.getByRole('button', { name: 'Edit tags', exact: true });
      const tagInput = page.getByRole('combobox', { name: 'Add tags', exact: true });
      const remove = page.getByRole('button', { name: `Remove tag ${tagName}`, exact: true });
      await press(page, 'Enter', tagInput, edit, 'after opening Task tags');
      await press(page, 'Shift+Tab', remove, tagInput, 'after reaching the Task tag chip');
      await press(page, 'Enter', tagInput, remove, 'after removing the Task tag chip');

      const save = page.getByRole('button', { name: 'Save tags', exact: true });
      await press(page, 'Tab', save, tagInput, 'after reaching Save tags');
      await press(page, 'Enter', edit, save, 'after saving the removed Task tag');
      expect((await requireTask(api, task.id)).tags).toEqual([]);

      await press(page, 'Enter', tagInput, edit, 'after reopening Task tags');
      await tagInput.fill(tagName);
      const suggestion = page.getByRole('option', { name: tagName, exact: true });
      await expect(suggestion).toBeVisible();
      await expectUiInvariants(page, { step: 'after finding the Task tag suggestion' });
      await press(
        page,
        'ArrowDown',
        tagInput,
        tagInput,
        'after highlighting the Task tag suggestion'
      );
      await press(page, 'Enter', tagInput, tagInput, 'after selecting the Task tag suggestion');
      await press(page, 'Shift+Tab', remove, tagInput, 'after reaching the restored Task tag chip');
      await press(page, 'Enter', tagInput, remove, 'after removing the staged Task tag');
      await press(page, 'Tab', save, tagInput, 'after reaching Save tags for Cancel');
      const cancel = page.getByRole('button', { name: 'Cancel tags', exact: true });
      await press(page, 'Tab', cancel, save, 'after reaching Cancel tags');
      await press(page, 'Enter', edit, cancel, 'after cancelling the Task tag draft');
      expect((await requireTask(api, task.id)).tags).toEqual([]);

      if (viewport.width === 390) {
        await press(page, 'Enter', tagInput, edit, 'after reopening Task tags for Escape');
        await tagInput.fill(tagName);
        await expect(page.getByRole('option', { name: tagName, exact: true })).toBeVisible();
        await press(page, 'Escape', tagInput, tagInput, 'after Escape closes Task tag suggestions');
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
        await expect(page.getByRole('listbox', { name: 'Tag suggestions' })).toHaveCount(0);

        const taskRow = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
        await press(
          page,
          'Escape',
          taskRow,
          tagInput,
          'after the second Escape closes Task details and restores the Task row'
        );
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toHaveCount(
          0
        );
        await expect(taskRow).toBeFocused();
      }
    });
  }
});

test(
  'keeps reordered checklist and description focus visible at 1280x360',
  { tag: ['@BUG-144.3', '@BUG-144.5'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 360 });
    const itemTitles = Array.from({ length: 10 }, (_, index) =>
      uniqueTitle(`Short viewport reorder item ${index + 1}`)
    );
    const task = await api.createTask({
      title: uniqueTitle('Short viewport focus handoff'),
      description: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Description cursor visibility.' }],
          },
        ],
      },
      checklist: itemTitles.map((title) => ({ title })),
    });

    await page.goto(`/tasks?task=${task.id}`);
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expect(checklistRows(page)).toHaveCount(10);
    await expectUiInvariants(page, {
      step: 'after loading the ten-item checklist at 1280x360',
      allowBodyFocus: true,
    });

    const firstTitle = itemTitles[0];
    if (firstTitle === undefined) throw new Error('The first checklist item was not created');
    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const firstDown = page.getByRole('button', {
      name: `Move ${firstTitle} down`,
      exact: true,
    });
    await press(page, 'Enter', firstDown, reorder, 'after entering short viewport reorder mode');
    await press(page, 'Enter', firstDown, firstDown, 'after moving the first short viewport item');

    const saveOrder = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await press(page, 'Enter', reorder, saveOrder, 'after saving the short viewport checklist');
    await expect(reorder).toBeInViewport({ ratio: 1 });
    const topGap = await reorder.evaluate((element) => {
      let container = element.parentElement;
      while (container) {
        const overflowY = window.getComputedStyle(container).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll') {
          return element.getBoundingClientRect().top - container.getBoundingClientRect().top;
        }
        container = container.parentElement;
      }
      return null;
    });
    if (topGap === null) throw new Error('The Reorder checklist button has no scroll container');
    expect(topGap).toBeGreaterThanOrEqual(4);
    const reorderControlIsUncovered = await reorder.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return [rect.top + 1, rect.top + rect.height / 2, rect.bottom - 1].every((y) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && (hit === element || element.contains(hit));
      });
    });
    expect(reorderControlIsUncovered).toBe(true);
    expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toEqual([
      ...itemTitles.slice(1, 2),
      firstTitle,
      ...itemTitles.slice(2),
    ]);

    const editDescription = page.getByRole('button', {
      name: 'Edit task description',
      exact: true,
    });
    const editor = page.getByRole('textbox', { name: 'Task description editor', exact: true });
    await press(
      page,
      'Enter',
      editor,
      editDescription,
      'after opening the short viewport description'
    );
    const caretIsVisibleAndUncovered = await editor.evaluate((element) => {
      const selection = document.getSelection();
      const anchorNode = selection?.anchorNode;
      if (
        !selection?.rangeCount ||
        !anchorNode ||
        !element.contains(anchorNode) ||
        anchorNode.nodeType !== Node.TEXT_NODE ||
        selection.anchorOffset === 0
      ) {
        return false;
      }
      const caret = document.createRange();
      caret.setStart(anchorNode, selection.anchorOffset - 1);
      caret.setEnd(anchorNode, selection.anchorOffset);
      const caretRect = caret.getBoundingClientRect();
      if (caretRect.top < 0 || caretRect.bottom > window.innerHeight) return false;
      const x = Math.min(window.innerWidth - 1, Math.max(0, caretRect.left + caretRect.width / 2));
      const y = Math.min(window.innerHeight - 1, Math.max(0, caretRect.top + caretRect.height / 2));
      const hit = document.elementFromPoint(x, y);
      return hit !== null && (hit === element || element.contains(hit));
    });
    expect(caretIsVisibleAndUncovered).toBe(true);
  }
);

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus when completing from the Task panel at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Panel completion focus ${viewport.width}`),
        checklist: [{ title: uniqueTitle('Unfinished panel item') }],
      });
      await page.setViewportSize(viewport);
      await page.goto(`/tasks?task=${task.id}`);
      await waitForTaskDetailOverlay(page);
      const detail = page.getByRole('region', { name: 'Task details', exact: true });
      const complete = detail.getByRole('checkbox', {
        name: `Complete ${task.key}`,
        exact: true,
      });
      const reopen = detail.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel completion', exact: true });
      const completeAnyway = page.getByRole('button', {
        name: 'Complete Anyway',
        exact: true,
      });
      await expect(complete).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task panel for completion at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      await complete.focus();
      await expectUiInvariants(page, {
        step: `after focusing the panel completion checkbox at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        cancel,
        complete,
        `after opening the panel completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await press(
        page,
        'Escape',
        complete,
        cancel,
        `after cancelling the panel completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(complete).toBeFocused();
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      await press(
        page,
        'Space',
        cancel,
        complete,
        `after reopening the panel completion dialog at ${viewport.width}x${viewport.height}`
      );
      await press(
        page,
        'Tab',
        completeAnyway,
        cancel,
        `after reaching Complete Anyway at ${viewport.width}x${viewport.height}`
      );
      await press(
        page,
        'Enter',
        reopen,
        completeAnyway,
        `after confirming panel completion at ${viewport.width}x${viewport.height}`
      );
      await expect(reopen).toBeChecked();
      await press(
        page,
        'Space',
        complete,
        reopen,
        `after reopening the Task from its panel at ${viewport.width}x${viewport.height}`
      );
      await expect(complete).not.toBeChecked();
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus for panel Archive, Restore, and Trash at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.12'] },
    async ({ api, page }) => {
      const neighbour = await api.createTask({ title: uniqueTitle('Panel lifecycle neighbour') });
      const task = await api.createTask({ title: uniqueTitle('Panel lifecycle target') });
      await page.setViewportSize(viewport);
      await page.goto(`/tasks?task=${task.id}`);
      await waitForTaskDetailOverlay(page);

      const archiveOrRestore = page.getByRole('button', {
        name: /^(Archive task|Restore task)$/,
      });
      const trash = page.getByRole('button', { name: 'Move to Trash', exact: true });
      await expect(archiveOrRestore).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the panel lifecycle Task at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      await archiveOrRestore.focus();
      await expectUiInvariants(page, {
        step: `after focusing the panel lifecycle action at ${viewport.width}x${viewport.height}`,
      });

      await press(
        page,
        'Enter',
        archiveOrRestore,
        archiveOrRestore,
        `after archiving from the panel at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('button', { name: 'Restore task', exact: true })).toBeFocused();
      await press(
        page,
        'Enter',
        archiveOrRestore,
        archiveOrRestore,
        `after restoring from the panel at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('button', { name: 'Archive task', exact: true })).toBeFocused();

      await trash.focus();
      await expectUiInvariants(page, {
        step: `after focusing panel Move to Trash at ${viewport.width}x${viewport.height}`,
      });
      const cancel = page.getByRole('alertdialog').getByRole('button', {
        name: 'Cancel',
        exact: true,
      });
      await press(
        page,
        'Enter',
        cancel,
        trash,
        `after opening the panel Trash dialog at ${viewport.width}x${viewport.height}`
      );
      await press(
        page,
        'Escape',
        trash,
        cancel,
        `after closing only the Trash dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(trash).toBeFocused();
      await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
      if (viewport.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      }

      await press(
        page,
        'Enter',
        cancel,
        trash,
        `after reopening the panel Trash dialog at ${viewport.width}x${viewport.height}`
      );
      const confirm = page.getByRole('alertdialog').getByRole('button', {
        name: 'Move to Trash',
        exact: true,
      });
      await press(
        page,
        'Tab',
        confirm,
        cancel,
        `after reaching panel Trash confirmation at ${viewport.width}x${viewport.height}`
      );
      const neighbourOpen = page.locator(`[data-task-row="${neighbour.id}"] [data-task-open]`);
      await press(
        page,
        'Enter',
        neighbourOpen,
        confirm,
        `after confirming panel Trash at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(/\/tasks$/);
      await expect(neighbourOpen).toBeFocused();
    }
  );
}
