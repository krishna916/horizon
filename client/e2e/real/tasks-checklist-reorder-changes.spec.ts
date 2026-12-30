import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createApi, type CreatedTask, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { taskOpenerName } from '../support/task-visibility';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

test.use({ timezoneId: 'UTC' });

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function openTaskPanel(page: Page, task: CreatedTask): Promise<void> {
  await page.goto('/tasks');
  const opener = page
    .getByRole('region', { name: 'Active' })
    .getByRole('button', { name: taskOpenerName(task), exact: true });
  await expect(opener).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading Tasks before opening the checklist panel',
    allowBodyFocus: true,
  });
  await opener.click();
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await expectUiInvariants(page, { step: 'after opening the checklist side panel' });
}

async function openFullTask(page: Page, task: CreatedTask): Promise<void> {
  await page.goto(`/tasks/${task.id}`);
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after opening the checklist full-page deep link',
    allowBodyFocus: true,
  });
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

function reorderRows(page: Page) {
  return page.getByRole('list', { name: 'Checklist reorder draft' }).getByRole('listitem');
}

async function expectChecklistTitles(page: Page, titles: readonly string[]): Promise<void> {
  const rows = checklistRows(page);
  await expect(rows).toHaveCount(titles.length);
  for (const [index, title] of titles.entries()) {
    await expect(rows.nth(index)).toContainText(title);
  }
}

async function expectReorderTitles(page: Page, titles: readonly string[]): Promise<void> {
  const rows = reorderRows(page);
  await expect(rows).toHaveCount(titles.length);
  for (const [index, title] of titles.entries()) {
    await expect(rows.nth(index)).toContainText(title);
  }
}

async function enterReorderAndMoveFirstDown(page: Page, firstTitle: string): Promise<void> {
  const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
  const firstDown = page.getByRole('button', { name: `Move ${firstTitle} down`, exact: true });
  await pressAndExpectFocus(page, 'Enter', firstDown, {
    target: reorder,
    step: 'after entering checklist reorder mode',
  });
  await expectUiInvariants(page, { step: 'after entering checklist reorder mode' });
  await pressAndExpectFocus(page, 'Enter', firstDown, {
    target: firstDown,
    step: 'after moving the first checklist item down',
  });
  await expectUiInvariants(page, { step: 'after moving the first checklist item down' });
}

function orderResponseFor(page: Page, taskId: number) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname === `/api/v1/tasks/${taskId}/checklist-items/order`
  );
}

test(
  'BUG-159.1 first Save merges a new long item at the end and persists the reordered list',
  { tag: ['@BUG-159.1'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const thirdTitle = uniqueTitle('Third item');
    const addedTitle = 'X'.repeat(255);
    const task = await api.createTask({
      title: uniqueTitle('Checklist item added elsewhere'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: thirdTitle }],
    });
    await openTaskPanel(page, task);
    await enterReorderAndMoveFirstDown(page, firstTitle);

    const added = await api.addChecklistItem(task.id, addedTitle);
    expect(added.position).toBe(3);
    await expectReorderTitles(page, [secondTitle, firstTitle, thirdTitle]);
    await expect(reorderRows(page).getByText(addedTitle, { exact: true })).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after another client added an item during reorder' });

    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const save = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await pressAndExpectFocus(page, 'Enter', reorder, {
      target: save,
      step: 'after saving the order with a newly added checklist item',
    });
    await expectChecklistTitles(page, [secondTitle, firstTitle, thirdTitle, addedTitle]);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after saving the order with the new item appended' });

    await page.reload();
    await expectChecklistTitles(page, [secondTitle, firstTitle, thirdTitle, addedTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the merged checklist order',
      allowBodyFocus: true,
    });
    const persisted = await requireTask(api, task.id);
    expect(persisted.checklist.map(({ title }) => title)).toEqual([
      secondTitle,
      firstTitle,
      thirdTitle,
      addedTitle,
    ]);
    expect(persisted.checklist.map(({ position }) => position)).toEqual([0, 1, 2, 3]);
  }
);

test(
  "BUG-159.2 first Save drops an item removed in another tab and persists the user's order",
  { tag: ['@BUG-159.2'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const removedTitle = uniqueTitle('Removed in second tab');
    const task = await api.createTask({
      title: uniqueTitle('Checklist item removed elsewhere'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: removedTitle }],
    });
    await openTaskPanel(page, task);
    await enterReorderAndMoveFirstDown(page, firstTitle);

    const otherPage = await page.context().newPage();
    await openTaskPanel(otherPage, task);
    await otherPage.getByRole('button', { name: `Remove checklist item ${removedTitle}` }).click();
    await expectChecklistTitles(otherPage, [firstTitle, secondTitle]);
    await expectUiInvariants(otherPage, { step: 'after removing the checklist item in tab two' });
    expect((await requireTask(api, task.id)).checklist.map(({ title }) => title)).toEqual([
      firstTitle,
      secondTitle,
    ]);

    await page.bringToFront();
    await expectReorderTitles(page, [secondTitle, firstTitle, removedTitle]);
    await expectUiInvariants(page, {
      step: 'after returning to the stale reorder draft in tab one',
      allowBodyFocus: true,
    });
    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const save = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await pressAndExpectFocus(page, 'Enter', reorder, {
      target: save,
      step: 'after saving the order without the removed checklist item',
    });
    await expectChecklistTitles(page, [secondTitle, firstTitle]);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after saving the order after a second-tab removal' });

    await page.reload();
    await expectChecklistTitles(page, [secondTitle, firstTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the checklist without the removed item',
      allowBodyFocus: true,
    });
    const persisted = await requireTask(api, task.id);
    expect(persisted.checklist.map(({ title }) => title)).toEqual([secondTitle, firstTitle]);
    expect(persisted.checklist.map(({ position }) => position)).toEqual([0, 1]);
  }
);

test(
  'BUG-159.3 Save and continue from the side-panel navigation prompt persists merged items',
  { tag: ['@BUG-159.3'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const removedTitle = uniqueTitle('Removed item');
    const addedTitle = uniqueTitle('Added item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist navigation guard'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: removedTitle }],
    });
    await openTaskPanel(page, task);
    await enterReorderAndMoveFirstDown(page, firstTitle);
    await api.addChecklistItem(task.id, addedTitle);
    const liveItems = (await requireTask(api, task.id)).checklist;
    const removedItem = liveItems.find(({ title }) => title === removedTitle);
    if (!removedItem) throw new Error('The checklist item selected for removal was not returned');
    await api.removeChecklistItem(task.id, removedItem.id);
    await expectReorderTitles(page, [secondTitle, firstTitle, removedTitle]);
    await expectUiInvariants(page, {
      step: 'after another client changed the guarded reorder list',
    });

    const notesSidebarLink = page.getByRole('link', { name: 'Notes', exact: true }).first();
    await notesSidebarLink.click();
    const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
    await expect(prompt).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the side-panel reorder save prompt' });
    const saveAndContinue = prompt.getByRole('button', {
      name: 'Save and continue',
      exact: true,
    });
    const notesHeading = page.getByRole('main').getByRole('heading', {
      name: 'Notes',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', notesSidebarLink, {
      target: saveAndContinue,
      step: 'after saving the reorder and continuing to Notes',
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(prompt).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after continuing from the checklist guard to Notes' });

    const persisted = await requireTask(api, task.id);
    expect(persisted.checklist.map(({ title }) => title)).toEqual([
      secondTitle,
      firstTitle,
      addedTitle,
    ]);
    await page.reload();
    await expect(notesHeading).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading Notes following the saved checklist navigation',
      allowBodyFocus: true,
    });
  }
);

test(
  'BUG-159.3 Save and continue from the sign-out prompt persists merged items and signs out',
  { tag: ['@BUG-159.3'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const removedTitle = uniqueTitle('Removed item');
    const addedTitle = uniqueTitle('Added item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist sign-out guard'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: removedTitle }],
    });
    await openTaskPanel(page, task);
    await enterReorderAndMoveFirstDown(page, firstTitle);
    await api.addChecklistItem(task.id, addedTitle);
    const liveItems = (await requireTask(api, task.id)).checklist;
    const removedItem = liveItems.find(({ title }) => title === removedTitle);
    if (!removedItem) throw new Error('The checklist item selected for removal was not returned');
    await api.removeChecklistItem(task.id, removedItem.id);
    await expectReorderTitles(page, [secondTitle, firstTitle, removedTitle]);
    await expectUiInvariants(page, {
      step: 'after another client changed the sign-out reorder list',
    });

    await page.getByRole('button', { name: 'Sign out', exact: true }).first().click();
    const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
    await expect(prompt).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the checklist sign-out save prompt' });
    const saveAndContinue = prompt.getByRole('button', {
      name: 'Save and continue',
      exact: true,
    });
    const welcomeHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    const orderResponse = orderResponseFor(page, task.id);
    await pressAndExpectFocus(page, 'Enter', welcomeHeading, {
      target: saveAndContinue,
      step: 'after saving the reorder and continuing sign out',
    });
    await expect(page).toHaveURL(/\/login\/?$/);
    const response = await orderResponse;
    expect(response.status()).toBe(200);
    const responseItems = (await response.json()) as Array<{ title: string }>;
    expect(responseItems.map(({ title }) => title)).toEqual([secondTitle, firstTitle, addedTitle]);
    await expect(prompt).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after signing out after the checklist reorder save' });

    await page.reload();
    await expect(welcomeHeading).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the sign-in page after checklist sign-out',
      allowBodyFocus: true,
    });
  }
);

// Regression guard: today's server already accepts this complete live item set.
test(
  'BUG-159.4 the last save wins when another writer reordered the same checklist items',
  { tag: ['@BUG-159.4'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const thirdTitle = uniqueTitle('Third item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist reorder last writer'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: thirdTitle }],
    });
    const initial = await requireTask(api, task.id);
    await openFullTask(page, task);
    await enterReorderAndMoveFirstDown(page, firstTitle);

    await api.reorderChecklist(task.id, [
      initial.checklist[2]!.id,
      initial.checklist[0]!.id,
      initial.checklist[1]!.id,
    ]);
    await expectReorderTitles(page, [secondTitle, firstTitle, thirdTitle]);
    await expectUiInvariants(page, { step: 'after another writer reordered the same items' });
    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const save = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await pressAndExpectFocus(page, 'Enter', reorder, {
      target: save,
      step: 'after saving the last writer order for the checklist',
    });
    await expectChecklistTitles(page, [secondTitle, firstTitle, thirdTitle]);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after the last writer saved the checklist order' });

    await page.reload();
    await expectChecklistTitles(page, [secondTitle, firstTitle, thirdTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the last writer checklist order',
      allowBodyFocus: true,
    });
  }
);

test(
  'BUG-159.7 Undo restores an item into the open reorder draft and Save keeps its position',
  { tag: ['@BUG-159.7'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const restoredTitle = uniqueTitle('Restored item');
    const thirdTitle = uniqueTitle('Third item');
    const fourthTitle = uniqueTitle('Fourth item');
    const task = await api.createTask({
      title: uniqueTitle('Checklist undo during reorder'),
      checklist: [
        { title: firstTitle },
        { title: restoredTitle },
        { title: thirdTitle },
        { title: fourthTitle },
      ],
    });
    const createdItems = (await requireTask(api, task.id)).checklist;
    const itemToRestore = createdItems.find(({ title }) => title === restoredTitle);
    if (!itemToRestore) throw new Error('The checklist item selected for Undo was not returned');
    await openTaskPanel(page, task);

    await page.getByRole('button', { name: `Remove checklist item ${restoredTitle}` }).click();
    await expectChecklistTitles(page, [firstTitle, thirdTitle, fourthTitle]);
    const undo = page.getByRole('button', { name: `Undo removing ${restoredTitle}`, exact: true });
    await expect(undo).toBeVisible();
    await expectUiInvariants(page, { step: 'after removing the item that will be restored' });

    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const firstDown = page.getByRole('button', { name: `Move ${firstTitle} down`, exact: true });
    await pressAndExpectFocus(page, 'Enter', firstDown, {
      target: reorder,
      step: 'after entering reorder mode before Undo',
    });
    await expectUiInvariants(page, { step: 'after entering reorder mode before Undo' });
    const thirdUp = page.getByRole('button', { name: `Move ${thirdTitle} up`, exact: true });
    const thirdDown = page.getByRole('button', { name: `Move ${thirdTitle} down`, exact: true });
    await pressAndExpectFocus(page, 'Enter', thirdDown, {
      target: thirdUp,
      step: 'after moving the third item above the first item',
    });
    await expectUiInvariants(page, { step: 'after making the reorder draft dirty before Undo' });

    const restoreResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes(`/checklist-items/${itemToRestore.id}/restore`)
    );
    await undo.click();
    const restoreResponse = await restoreResponsePromise;
    expect(restoreResponse.status()).toBe(200);
    const restored = await requireTask(api, task.id);
    expect(restored.checklist.map(({ title }) => title)).toEqual([
      firstTitle,
      restoredTitle,
      thirdTitle,
      fourthTitle,
    ]);
    await expect(
      page.getByRole('button', { name: `Move ${restoredTitle} down`, exact: true })
    ).toBeFocused();
    await expectReorderTitles(page, [thirdTitle, restoredTitle, firstTitle, fourthTitle]);
    await expectUiInvariants(page, { step: 'after Undo restores an item into the reorder draft' });

    const save = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await pressAndExpectFocus(page, 'Enter', reorder, {
      target: save,
      step: 'after saving the restored item in its merged draft position',
    });
    await expectChecklistTitles(page, [thirdTitle, restoredTitle, firstTitle, fourthTitle]);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after saving the Undo-restored checklist item' });

    await page.reload();
    await expectChecklistTitles(page, [thirdTitle, restoredTitle, firstTitle, fourthTitle]);
    await expectUiInvariants(page, {
      step: 'after reloading the Undo-restored checklist order',
      allowBodyFocus: true,
    });
  }
);

test(
  'BUG-159.9 an untouched reorder draft adopts the server order after Undo refetches',
  { tag: ['@BUG-159.9'] },
  async ({ api, page }) => {
    const firstTitle = uniqueTitle('First item');
    const secondTitle = uniqueTitle('Second item');
    const removedTitle = uniqueTitle('Restored item');
    const task = await api.createTask({
      title: uniqueTitle('Clean checklist reorder refresh'),
      checklist: [{ title: firstTitle }, { title: secondTitle }, { title: removedTitle }],
    });
    const initial = await requireTask(api, task.id);
    const firstItem = initial.checklist.find(({ title }) => title === firstTitle);
    const secondItem = initial.checklist.find(({ title }) => title === secondTitle);
    const removedItem = initial.checklist.find(({ title }) => title === removedTitle);
    if (!firstItem || !secondItem || !removedItem) {
      throw new Error('The checklist items for the clean refresh test were not returned');
    }
    await openTaskPanel(page, task);

    await page
      .getByRole('button', { name: `Remove checklist item ${removedTitle}`, exact: true })
      .click();
    await expectChecklistTitles(page, [firstTitle, secondTitle]);
    const undo = page.getByRole('button', { name: `Undo removing ${removedTitle}`, exact: true });
    await expect(undo).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after removing an item before opening the clean draft',
    });

    const reorder = page.getByRole('button', { name: 'Reorder checklist', exact: true });
    const firstDown = page.getByRole('button', { name: `Move ${firstTitle} down`, exact: true });
    await pressAndExpectFocus(page, 'Enter', firstDown, {
      target: reorder,
      step: 'after opening an untouched reorder draft',
    });
    await expectReorderTitles(page, [firstTitle, secondTitle]);
    await expectUiInvariants(page, { step: 'after opening the untouched reorder draft' });

    await api.reorderChecklist(task.id, [secondItem.id, firstItem.id]);
    await expectUiInvariants(page, { step: 'after another client reordered the active items' });

    const restoreResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes(`/checklist-items/${removedItem.id}/restore`)
    );
    await undo.click();
    const restoreResponse = await restoreResponsePromise;
    expect(restoreResponse.status()).toBe(200);
    await expectReorderTitles(page, [secondTitle, firstTitle, removedTitle]);
    const restoredMoveUp = page.getByRole('button', {
      name: `Move ${removedTitle} up`,
      exact: true,
    });
    await expect(restoredMoveUp).toBeFocused();
    await expectUiInvariants(page, { step: 'after Undo refetched the changed server order' });

    const save = page.getByRole('button', { name: 'Save checklist order', exact: true });
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    const notesLink = page.getByRole('link', { name: 'Notes', exact: true }).first();
    await notesLink.click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(
      page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
    ).toHaveCount(0);
    await expect(notesLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after leaving the clean reorder draft without a prompt',
    });
  }
);

for (const remainingCount of [1, 0]) {
  test(
    `BUG-159.8 Save succeeds and focuses Checklist when ${remainingCount} items remain`,
    { tag: ['@BUG-159.8'] },
    async ({ api, page }) => {
      const firstTitle = uniqueTitle('First item');
      const secondTitle = uniqueTitle('Second item');
      const thirdTitle = uniqueTitle('Third item');
      const task = await api.createTask({
        title: uniqueTitle(`Checklist ${remainingCount} items remain`),
        checklist: [{ title: firstTitle }, { title: secondTitle }, { title: thirdTitle }],
      });
      const initial = await requireTask(api, task.id);
      await openTaskPanel(page, task);
      await enterReorderAndMoveFirstDown(page, firstTitle);

      const keepId = remainingCount === 1 ? initial.checklist[1]!.id : undefined;
      for (const item of initial.checklist) {
        if (item.id !== keepId) await api.removeChecklistItem(task.id, item.id);
      }
      expect((await requireTask(api, task.id)).checklist.map(({ id }) => id)).toEqual(
        keepId === undefined ? [] : [keepId]
      );
      await expectReorderTitles(page, [secondTitle, firstTitle, thirdTitle]);
      await expectUiInvariants(page, {
        step: `after another client removed items, leaving ${remainingCount}`,
      });

      const responsePromise = orderResponseFor(page, task.id);
      await page.getByRole('button', { name: 'Save checklist order', exact: true }).click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      await expectChecklistTitles(page, keepId === undefined ? [] : [secondTitle]);
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeFocused();
      await expect(
        page.getByRole('button', { name: 'Reorder checklist', exact: true })
      ).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: `after saving when ${remainingCount} checklist items remain`,
      });

      await page.reload();
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectChecklistTitles(page, keepId === undefined ? [] : [secondTitle]);
      await expectUiInvariants(page, {
        step: `after reloading when ${remainingCount} checklist items remain`,
        allowBodyFocus: true,
      });
      expect((await requireTask(api, task.id)).checklist.map(({ position }) => position)).toEqual(
        keepId === undefined ? [] : [0]
      );
    }
  );
}
