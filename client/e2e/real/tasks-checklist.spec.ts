import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import {
  createApi,
  type ChecklistItemResponse,
  type CreatedTask,
  type TaskDetail,
} from '../support/api';
import { expect, test } from '../support/fixtures';

type TaskApi = ReturnType<typeof createApi>;

test.use({ timezoneId: 'UTC' });

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: CreatedTask): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${task.title}`;
}

async function openTask(page: Page, task: CreatedTask): Promise<void> {
  await page.goto('/tasks');
  const opener = page
    .getByRole('region', { name: 'Active' })
    .getByRole('button', { name: taskOpenerName(task), exact: true });
  await expect(opener).toBeVisible();
  await opener.click();
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

async function requireChecklistItem(
  api: TaskApi,
  taskId: number,
  itemId: number
): Promise<ChecklistItemResponse> {
  const task = await requireTask(api, taskId);
  const item = task.checklist.find((candidate) => candidate.id === itemId);
  if (!item) throw new Error(`Checklist item ${itemId} was not returned for task ${taskId}`);
  return item;
}

function checklistRows(page: Page) {
  return page.getByRole('list', { name: 'Checklist items' }).getByRole('listitem');
}

async function expectChecklistTitles(page: Page, titles: readonly string[]): Promise<void> {
  const rows = checklistRows(page);
  await expect(rows).toHaveCount(titles.length);
  for (const [index, title] of titles.entries()) {
    await expect(rows.nth(index)).toContainText(title);
  }
}

test(
  'adds checklist entries in order and preserves them across reload',
  { tag: ['@AC-22.1'] },
  async ({ page, api }) => {
    const task = await api.createTask({ title: uniqueTitle('Checklist order') });
    const firstTitle = uniqueTitle('First checklist item');
    const secondTitle = uniqueTitle('Second checklist item');
    await openTask(page, task);

    const addItem = page.getByRole('textbox', { name: 'Add checklist item' });
    await addItem.fill(firstTitle);
    await addItem.press('Enter');
    await expect(checklistRows(page).getByText(firstTitle)).toBeVisible();
    await addItem.fill(secondTitle);
    await addItem.press('Enter');
    await expectChecklistTitles(page, [firstTitle, secondTitle]);

    await page.reload();
    await expectChecklistTitles(page, [firstTitle, secondTitle]);
    const persisted = await requireTask(api, task.id);
    expect(persisted.checklist.map(({ title }) => title)).toEqual([firstTitle, secondTitle]);
    expect(persisted.checklist.map(({ position }) => position)).toEqual([0, 1]);
  }
);

test(
  'renames, removes, and reorders checklist items without touching another task',
  { tag: ['@AC-22.2'] },
  async ({ page, api }) => {
    const firstTitle = uniqueTitle('First checklist item');
    const secondTitle = uniqueTitle('Removed checklist item');
    const thirdTitle = uniqueTitle('Reordered checklist item');
    const renamedTitle = uniqueTitle('Renamed checklist item');
    const taskA = await api.createTask({
      title: uniqueTitle('Checklist task A'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: thirdTitle }],
    });
    const taskB = await api.createTask({
      title: uniqueTitle('Checklist task B'),
      checklist: [
        { title: uniqueTitle('Task B first item') },
        { title: uniqueTitle('Task B second item') },
      ],
    });
    const beforeB = (await requireTask(api, taskB.id)).checklist;
    await openTask(page, taskA);

    await page.getByRole('button', { name: `Edit checklist item ${firstTitle}` }).click();
    await page.getByRole('textbox', { name: 'Checklist item title' }).fill(renamedTitle);
    await page.getByRole('button', { name: 'Save checklist item title' }).click();
    await expect(
      page.getByRole('button', { name: `Edit checklist item ${renamedTitle}` })
    ).toBeVisible();

    const undoButton = page.getByRole('button', { name: `Undo removing ${secondTitle}` });
    await page.getByRole('button', { name: `Remove checklist item ${secondTitle}` }).click();
    await expect(checklistRows(page).getByText(secondTitle)).toHaveCount(0);
    await expect(undoButton).toBeVisible();
    await expect
      .poll(async () => (await requireTask(api, taskA.id)).checklist.map(({ title }) => title), {
        timeout: 5_000,
        message: 'the removal should persist while its Undo action is still available',
      })
      .toEqual([renamedTitle, thirdTitle]);
    await expect(undoButton).toBeVisible();

    await page.reload();
    await expectChecklistTitles(page, [renamedTitle, thirdTitle]);

    await page.getByRole('button', { name: 'Reorder checklist' }).click();
    await page.getByRole('button', { name: `Move ${thirdTitle} up` }).click();
    await page.getByRole('button', { name: 'Save checklist order' }).click();
    await expectChecklistTitles(page, [thirdTitle, renamedTitle]);

    await page.reload();
    await expectChecklistTitles(page, [thirdTitle, renamedTitle]);
    const afterA = await requireTask(api, taskA.id);
    expect(afterA.checklist.map(({ title }) => title)).toEqual([thirdTitle, renamedTitle]);
    expect(afterA.checklist.map(({ position }) => position)).toEqual([0, 1]);
    expect((await requireTask(api, taskB.id)).checklist).toEqual(beforeB);
  }
);

test(
  'completes and reopens an item independently of parent completion across reload',
  { tag: ['@AC-22.3'] },
  async ({ page, api }) => {
    const itemTitle = uniqueTitle('Checklist completion item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist completion'),
      checklist: [{ title: itemTitle }],
    });
    const initial = await requireTask(api, task.id);
    const itemId = initial.checklist[0]?.id;
    if (itemId === undefined) throw new Error('The seeded checklist item was not returned');
    expect(initial.completedAt).toBeNull();
    await openTask(page, task);

    await page.getByRole('checkbox', { name: `Complete checklist item ${itemTitle}` }).click();
    await expect(
      page.getByRole('checkbox', { name: `Reopen checklist item ${itemTitle}` })
    ).toBeChecked();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).completedAt)
      .not.toBeNull();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBeNull();
    const completedAt = (await requireChecklistItem(api, task.id, itemId)).completedAt;
    if (!completedAt) throw new Error('The checklist completion timestamp was not returned');

    await page.reload();
    await expect(
      page.getByRole('checkbox', { name: `Reopen checklist item ${itemTitle}` })
    ).toBeChecked();
    expect((await requireTask(api, task.id)).completedAt).toBeNull();

    await page.getByRole('checkbox', { name: `Reopen checklist item ${itemTitle}` }).click();
    await expect(
      page.getByRole('checkbox', { name: `Complete checklist item ${itemTitle}` })
    ).not.toBeChecked();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).completedAt)
      .toBeNull();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBeNull();
    await page.reload();
    await expect(
      page.getByRole('checkbox', { name: `Complete checklist item ${itemTitle}` })
    ).not.toBeChecked();
    expect((await requireTask(api, task.id)).completedAt).toBeNull();
  }
);

test(
  'round-trips item due dates separately from the parent due date',
  { tag: ['@AC-22.4'] },
  async ({ page, api }) => {
    const itemTitle = uniqueTitle('Checklist due date item');
    const parentDueDateBefore = '2027-01-15';
    const itemDueDate = '2027-02-04';
    const parentDueDateAfter = '2027-03-02';
    const task = await api.createTask({
      title: uniqueTitle('Checklist due dates'),
      dueDate: parentDueDateBefore,
      checklist: [{ title: itemTitle }],
    });
    const initial = await requireTask(api, task.id);
    const itemId = initial.checklist[0]?.id;
    if (itemId === undefined) throw new Error('The seeded checklist item was not returned');
    expect(initial.dueDate).toBe(parentDueDateBefore);
    expect(initial.checklist[0]?.dueDate).toBeNull();
    await openTask(page, task);

    const itemDateButton = page.getByRole('button', { name: `Set due date for ${itemTitle}` });
    await itemDateButton.click();
    await page.getByRole('textbox', { name: `Due date for ${itemTitle}` }).fill(itemDueDate);
    await expect(itemDateButton).toContainText(itemDueDate);
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).dueDate)
      .toBe(itemDueDate);
    expect((await requireTask(api, task.id)).dueDate).toBe(parentDueDateBefore);

    await page.reload();
    await expect(itemDateButton).toContainText(itemDueDate);
    expect((await requireTask(api, task.id)).checklist[0]?.dueDate).toBe(itemDueDate);

    await api.updateTask(task.id, { dueDate: parentDueDateAfter });
    await page.reload();
    const afterParentChange = await requireTask(api, task.id);
    expect(afterParentChange.dueDate).toBe(parentDueDateAfter);
    expect(afterParentChange.checklist[0]?.dueDate).toBe(itemDueDate);
    await expect(itemDateButton).toContainText(itemDueDate);

    await itemDateButton.click();
    await page.getByRole('button', { name: `Clear due date for ${itemTitle}` }).click();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).dueDate)
      .toBeNull();
    await page.reload();
    await expect(itemDateButton).toContainText('Add date');
    const afterClear = await requireTask(api, task.id);
    expect(afterClear.dueDate).toBe(parentDueDateAfter);
    expect(afterClear.checklist[0]?.dueDate).toBeNull();
  }
);
