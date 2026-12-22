import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import {
  createApi,
  type ChecklistItemResponse,
  type CreatedTask,
  type TaskDetail,
} from '../support/api';
import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

test.use({ timezoneId: 'UTC' });

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: CreatedTask): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${task.title}`;
}

async function openTask(
  page: Page,
  task: CreatedTask,
  section: 'Active' | 'Archived' = 'Active'
): Promise<void> {
  await page.goto('/tasks');
  if (section === 'Archived') {
    await page.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
  }
  const opener = page
    .getByRole('region', { name: section })
    .getByRole('button', { name: taskOpenerName(task), exact: true });
  await expect(opener).toBeVisible();
  await expectUiInvariants(page, {
    step: `after loading ${section} checklist tasks`,
    allowBodyFocus: true,
  });
  await opener.click();
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  // known defect #144: opening a Task row re-renders its opener and can leave focus on body.
  await expectUiInvariants(page, {
    step: 'after opening Task checklist detail',
    allowBodyFocus: true,
  });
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
    await expectUiInvariants(page, { step: 'after entering the first checklist title' });
    // g4-exempt: known defect #144 drops focus to body after adding a checklist item.
    await addItem.press('Enter');
    await expect(checklistRows(page).getByText(firstTitle)).toBeVisible();
    // known defect #144: adding a checklist item can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after adding the first checklist item',
      allowBodyFocus: true,
    });
    await addItem.fill(secondTitle);
    await expectUiInvariants(page, { step: 'after entering the second checklist title' });
    // g4-exempt: known defect #144 drops focus to body after adding a checklist item.
    await addItem.press('Enter');
    await expectChecklistTitles(page, [firstTitle, secondTitle]);
    // known defect #144: adding a checklist item can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after adding the second checklist item',
      allowBodyFocus: true,
    });

    await page.reload();
    await expectChecklistTitles(page, [firstTitle, secondTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading ordered checklist items',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, { step: 'after opening the checklist item title editor' });
    await page.getByRole('textbox', { name: 'Checklist item title' }).fill(renamedTitle);
    await expectUiInvariants(page, { step: 'after entering a renamed checklist item title' });
    await page.getByRole('button', { name: 'Save checklist item title' }).click();
    await expect(
      page.getByRole('button', { name: `Edit checklist item ${renamedTitle}` })
    ).toBeVisible();
    // known defect #144: saving the checklist item title can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after saving the renamed checklist item title',
      allowBodyFocus: true,
    });

    const undoButton = page.getByRole('button', { name: `Undo removing ${secondTitle}` });
    await page.getByRole('button', { name: `Remove checklist item ${secondTitle}` }).click();
    await expect(checklistRows(page).getByText(secondTitle)).toHaveCount(0);
    await expect(undoButton).toBeVisible();
    // known defect #144: removing a checklist row can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after removing the checklist item',
      allowBodyFocus: true,
    });
    await expect
      .poll(async () => (await requireTask(api, taskA.id)).checklist.map(({ title }) => title), {
        timeout: 5_000,
        message: 'the removal should persist while its Undo action is still available',
      })
      .toEqual([renamedTitle, thirdTitle]);
    await expect(undoButton).toBeVisible();

    await page.reload();
    await expectChecklistTitles(page, [renamedTitle, thirdTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the remaining checklist items',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Reorder checklist' }).click();
    // known defect #144: the Reorder checklist button is replaced by reorder mode.
    await expectUiInvariants(page, {
      step: 'after entering checklist reorder mode',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: `Move ${thirdTitle} up` }).click();
    // known defect #144: the moved item's Move up control re-renders at its new position.
    await expectUiInvariants(page, {
      step: 'after moving the checklist item up',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Save checklist order' }).click();
    await expectChecklistTitles(page, [thirdTitle, renamedTitle]);
    // known defect #144: Save checklist order leaves reorder mode and its button unmounts.
    await expectUiInvariants(page, {
      step: 'after saving the checklist order',
      allowBodyFocus: true,
    });

    await page.reload();
    await expectChecklistTitles(page, [thirdTitle, renamedTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the reordered checklist items',
      allowBodyFocus: true,
    });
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
    // known defect #144: completing a checklist item can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after completing the checklist item',
      allowBodyFocus: true,
    });
    const completedAt = (await requireChecklistItem(api, task.id, itemId)).completedAt;
    if (!completedAt) throw new Error('The checklist completion timestamp was not returned');

    await page.reload();
    await expect(
      page.getByRole('checkbox', { name: `Reopen checklist item ${itemTitle}` })
    ).toBeChecked();
    expect((await requireTask(api, task.id)).completedAt).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the completed checklist item',
      allowBodyFocus: true,
    });

    await page.getByRole('checkbox', { name: `Reopen checklist item ${itemTitle}` }).click();
    await expect(
      page.getByRole('checkbox', { name: `Complete checklist item ${itemTitle}` })
    ).not.toBeChecked();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).completedAt)
      .toBeNull();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBeNull();
    // known defect #144: reopening a checklist item can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after reopening the checklist item',
      allowBodyFocus: true,
    });
    await page.reload();
    await expect(
      page.getByRole('checkbox', { name: `Complete checklist item ${itemTitle}` })
    ).not.toBeChecked();
    expect((await requireTask(api, task.id)).completedAt).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the reopened checklist item',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, { step: 'after opening the checklist due-date picker' });
    await page.getByRole('textbox', { name: `Due date for ${itemTitle}` }).fill(itemDueDate);
    await expect(itemDateButton).toContainText(itemDueDate);
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).dueDate)
      .toBe(itemDueDate);
    expect((await requireTask(api, task.id)).dueDate).toBe(parentDueDateBefore);
    // known defect #144: setting a checklist due date can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after setting the checklist item due date',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(itemDateButton).toContainText(itemDueDate);
    expect((await requireTask(api, task.id)).checklist[0]?.dueDate).toBe(itemDueDate);
    await expectUiInvariants(page, {
      step: 'after reloading the checklist item due date',
      allowBodyFocus: true,
    });

    await api.updateTask(task.id, { dueDate: parentDueDateAfter });
    await page.reload();
    const afterParentChange = await requireTask(api, task.id);
    expect(afterParentChange.dueDate).toBe(parentDueDateAfter);
    expect(afterParentChange.checklist[0]?.dueDate).toBe(itemDueDate);
    await expect(itemDateButton).toContainText(itemDueDate);
    await expectUiInvariants(page, {
      step: 'after reloading the checklist item after the parent due-date change',
      allowBodyFocus: true,
    });

    await itemDateButton.click();
    await expectUiInvariants(page, { step: 'after reopening the checklist due-date picker' });
    await page.getByRole('button', { name: `Clear due date for ${itemTitle}` }).click();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, itemId)).dueDate)
      .toBeNull();
    // known defect #144: clearing a checklist due date can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after clearing the checklist item due date',
      allowBodyFocus: true,
    });
    await page.reload();
    await expect(itemDateButton).toContainText('Add date');
    const afterClear = await requireTask(api, task.id);
    expect(afterClear.dueDate).toBe(parentDueDateAfter);
    expect(afterClear.checklist[0]?.dueDate).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the cleared checklist item due date',
      allowBodyFocus: true,
    });
  }
);

test(
  'completing and reopening the parent preserves checklist completion facts',
  { tag: ['@AC-22.5'] },
  async ({ page, api }) => {
    const completedTitle = uniqueTitle('Previously completed checklist item');
    const openTitle = uniqueTitle('Still open checklist item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist parent completion'),
      checklist: [{ title: completedTitle }, { title: openTitle }],
    });
    const initial = await requireTask(api, task.id);
    const completedItemId = initial.checklist[0]?.id;
    const openItemId = initial.checklist[1]?.id;
    if (completedItemId === undefined || openItemId === undefined) {
      throw new Error('The seeded checklist items were not returned');
    }

    await api.completeChecklistItem(task.id, completedItemId);
    const recordedCompletedAt = (await requireTask(api, task.id)).checklist[0]?.completedAt;
    if (!recordedCompletedAt) throw new Error('The completed checklist timestamp was not returned');
    await openTask(page, task);

    const detail = page.getByTestId('task-detail-pane');
    await expect(
      detail.getByRole('checkbox', { name: `Reopen checklist item ${completedTitle}`, exact: true })
    ).toBeChecked();
    await expect(
      detail.getByRole('checkbox', { name: `Complete checklist item ${openTitle}`, exact: true })
    ).not.toBeChecked();

    await detail.getByRole('checkbox', { name: `Complete ${task.key}`, exact: true }).click();
    const warning = page.getByRole('alertdialog');
    await expect(warning).toContainText(`Complete ${task.key} with unfinished items?`);
    await expect(warning).toContainText('1 checklist item is unfinished.');
    await expectUiInvariants(page, { step: 'after opening the parent completion warning' });
    await warning.getByRole('button', { name: 'Complete Anyway', exact: true }).click();
    await expect(
      detail.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true })
    ).toBeChecked();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).not.toBeNull();
    // known defect #144: confirming the dialog can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after confirming parent completion',
      allowBodyFocus: true,
    });

    const afterParentComplete = await requireTask(api, task.id);
    expect(afterParentComplete.checklist[0]?.completedAt).toBe(recordedCompletedAt);
    expect(afterParentComplete.checklist[1]?.completedAt).toBeNull();
    await page.reload();
    await expect(
      detail.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true })
    ).toBeChecked();
    await expect(
      detail.getByRole('checkbox', { name: `Reopen checklist item ${completedTitle}`, exact: true })
    ).toBeChecked();
    await expect(
      detail.getByRole('checkbox', { name: `Complete checklist item ${openTitle}`, exact: true })
    ).not.toBeChecked();
    await expectUiInvariants(page, {
      step: 'after reloading the completed parent task',
      allowBodyFocus: true,
    });

    await detail.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true }).click();
    await expect(
      detail.getByRole('checkbox', { name: `Complete ${task.key}`, exact: true })
    ).not.toBeChecked();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBeNull();
    // known defect #144: reopening the Task moves its row and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after reopening the parent task',
      allowBodyFocus: true,
    });
    const afterParentReopen = await requireTask(api, task.id);
    expect(afterParentReopen.checklist).toEqual(afterParentComplete.checklist);
    expect(afterParentReopen.checklist[0]?.completedAt).toBe(recordedCompletedAt);
    expect(afterParentReopen.checklist[1]?.completedAt).toBeNull();

    await page.reload();
    await expect(
      detail.getByRole('checkbox', { name: `Complete ${task.key}`, exact: true })
    ).not.toBeChecked();
    await expect(
      detail.getByRole('checkbox', { name: `Reopen checklist item ${completedTitle}`, exact: true })
    ).toBeChecked();
    await expect(
      detail.getByRole('checkbox', { name: `Complete checklist item ${openTitle}`, exact: true })
    ).not.toBeChecked();
    await expectUiInvariants(page, {
      step: 'after reloading the reopened parent task',
      allowBodyFocus: true,
    });
  }
);

test(
  'keeps archived checklists editable and restores all item facts',
  { tag: ['@AC-22.5'] },
  async ({ page, api }) => {
    const completedTitle = uniqueTitle('Archived completed item');
    const openTitle = uniqueTitle('Archived editable item');
    const task = await api.createTask({
      title: uniqueTitle('Archived checklist'),
      checklist: [
        { title: completedTitle, dueDate: '2027-01-11' },
        { title: openTitle, dueDate: '2027-02-12' },
      ],
    });
    const initial = await requireTask(api, task.id);
    const completedItemId = initial.checklist[0]?.id;
    const openItemId = initial.checklist[1]?.id;
    if (completedItemId === undefined || openItemId === undefined) {
      throw new Error('The seeded checklist items were not returned');
    }
    const completedItem = await api.completeChecklistItem(task.id, completedItemId);
    expect(completedItem.completedAt).not.toBeNull();
    const beforeArchive = await requireTask(api, task.id);

    await api.archiveTask(task.id);
    expect((await requireTask(api, task.id)).checklist).toEqual(beforeArchive.checklist);
    await openTask(page, task, 'Archived');
    await expectChecklistTitles(page, [completedTitle, openTitle]);

    await page
      .getByRole('checkbox', { name: `Complete checklist item ${openTitle}`, exact: true })
      .click();
    await expect(
      page.getByRole('checkbox', { name: `Reopen checklist item ${openTitle}`, exact: true })
    ).toBeChecked();
    await expect
      .poll(async () => (await requireChecklistItem(api, task.id, openItemId)).completedAt)
      .not.toBeNull();
    // known defect #144: completing an archived checklist item can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after completing an archived checklist item',
      allowBodyFocus: true,
    });
    await page.reload();
    await expectChecklistTitles(page, [completedTitle, openTitle]);
    await expect(
      page.getByRole('checkbox', { name: `Reopen checklist item ${openTitle}`, exact: true })
    ).toBeChecked();
    await expectUiInvariants(page, {
      step: 'after reloading the archived checklist item',
      allowBodyFocus: true,
    });

    const beforeRestore = await requireTask(api, task.id);
    expect(beforeRestore.checklist[0]?.completedAt).toBe(beforeArchive.checklist[0]?.completedAt);
    expect(beforeRestore.checklist[1]?.completedAt).not.toBeNull();
    await api.restoreArchivedTask(task.id);
    const afterRestore = await requireTask(api, task.id);
    expect(afterRestore.archivedAt).toBeNull();
    expect(afterRestore.checklist).toEqual(beforeRestore.checklist);
  }
);

test(
  'returns 404 for checklist operations on deleted parents and restores item facts',
  { tag: ['@AC-22.5'] },
  async ({ api, request }) => {
    const firstTitle = uniqueTitle('Deleted checklist completed item');
    const secondTitle = uniqueTitle('Deleted checklist open item');
    const task = await api.createTask({
      title: uniqueTitle('Deleted checklist parent'),
      checklist: [
        { title: firstTitle, dueDate: '2027-03-13' },
        { title: secondTitle, dueDate: '2027-04-14' },
      ],
    });
    const initial = await requireTask(api, task.id);
    const completedItemId = initial.checklist[0]?.id;
    const openItemId = initial.checklist[1]?.id;
    if (completedItemId === undefined || openItemId === undefined) {
      throw new Error('The seeded checklist items were not returned');
    }
    await api.completeChecklistItem(task.id, completedItemId);
    const beforeDelete = await requireTask(api, task.id);
    const checklistPath = `/api/v1/tasks/${task.id}/checklist-items`;
    const completedItemPath = `${checklistPath}/${completedItemId}`;

    await api.deleteTask(task.id);
    const responses = [
      await request.post(checklistPath, {
        data: { title: uniqueTitle('Rejected checklist item') },
      }),
      await request.patch(completedItemPath, { data: { title: uniqueTitle('Rejected rename') } }),
      await request.patch(completedItemPath, { data: { dueDate: '2027-05-15' } }),
      await request.post(`${completedItemPath}/complete`),
      await request.post(`${completedItemPath}/reopen`),
      await request.put(`${checklistPath}/order`, {
        data: { itemIds: beforeDelete.checklist.map(({ id }) => id) },
      }),
      await request.delete(`${checklistPath}/${openItemId}`),
      await request.post(`${checklistPath}/${openItemId}/restore`),
    ];
    for (const response of responses) expect(response.status()).toBe(404);

    const restored = await api.restoreDeletedTask(task.id);
    expect(restored.checklist).toEqual(beforeDelete.checklist);
    expect((await requireTask(api, task.id)).checklist).toEqual(beforeDelete.checklist);
  }
);

test(
  'rejects checklist operations from another owner and cross-parent item ids',
  { tag: ['@AC-22.6'] },
  async ({ api, request, browser, baseURL }) => {
    const taskA = await api.createTask({
      title: uniqueTitle('Checklist ownership task A'),
      checklist: [
        { title: uniqueTitle('Task A first item') },
        { title: uniqueTitle('Task A second item') },
      ],
    });
    const taskB = await api.createTask({
      title: uniqueTitle('Checklist ownership task B'),
      checklist: [{ title: uniqueTitle('Task B item') }],
    });
    const beforeA = await requireTask(api, taskA.id);
    const beforeB = await requireTask(api, taskB.id);
    const firstItemId = beforeA.checklist[0]?.id;
    if (firstItemId === undefined) throw new Error('Task A checklist item was not returned');
    if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');

    const otherContext = await browser.newContext({ baseURL });
    try {
      await registerUser(otherContext.request);
      const checklistPath = `/api/v1/tasks/${taskA.id}/checklist-items`;
      const itemPath = `${checklistPath}/${firstItemId}`;
      const otherOwnerResponses = [
        await otherContext.request.post(checklistPath, {
          data: { title: uniqueTitle('Other owner item') },
        }),
        await otherContext.request.patch(itemPath, {
          data: { title: uniqueTitle('Other owner rename') },
        }),
        await otherContext.request.patch(itemPath, { data: { dueDate: '2027-06-16' } }),
        await otherContext.request.post(`${itemPath}/complete`),
        await otherContext.request.post(`${itemPath}/reopen`),
        await otherContext.request.put(`${checklistPath}/order`, {
          data: { itemIds: beforeA.checklist.map(({ id }) => id) },
        }),
        await otherContext.request.delete(itemPath),
        await otherContext.request.post(`${itemPath}/restore`),
      ];
      for (const response of otherOwnerResponses) expect(response.status()).toBe(404);
    } finally {
      await otherContext.close();
    }

    const foreignChildPath = `/api/v1/tasks/${taskB.id}/checklist-items/${firstItemId}`;
    const crossParentResponses = [
      await request.post(`${foreignChildPath}/complete`),
      await request.patch(foreignChildPath, {
        data: { title: uniqueTitle('Rejected foreign item') },
      }),
    ];
    for (const response of crossParentResponses) expect(response.status()).toBe(404);
    expect(await requireTask(api, taskA.id)).toEqual(beforeA);
    expect(await requireTask(api, taskB.id)).toEqual(beforeB);
  }
);
