import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { taskOpenerName } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

const openCloseViewports = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 600 },
  { width: 1280, height: 900 },
] as const;

const scrollViewports = [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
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

async function tabUntilFocused(page: Page, target: Locator, step: string): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < 80 && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, { step: `${step} after Tab ${tabStop + 1}` });
  }
  expect(reached, `${step}: Tab reaches the Task row`).toBe(true);
  await expect(target).toBeFocused();
}

function taskOpenButton(page: Page, task: { key: string; title: string }): Locator {
  return page.getByRole('button', { name: taskOpenerName(task) });
}

function taskTitleReadButton(page: Page, title: string): Locator {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

for (const viewport of openCloseViewports) {
  test(
    `opens and closes a Task without losing focus at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task open focus ${viewport.width}`),
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Task list at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
      await addTask.focus();
      await expectUiInvariants(page, {
        step: `after setting a known starting focus at ${viewport.width}x${viewport.height}`,
      });
      await tabUntilFocused(
        page,
        row,
        `reaching the Task row at ${viewport.width}x${viewport.height}`
      );
      const title = taskTitleReadButton(page, task.title);
      const openTarget = viewport.width < 845 ? title : row;
      await press(
        page,
        'Enter',
        openTarget,
        row,
        `after opening the Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after the Task details loaded at ${viewport.width}x${viewport.height}`,
      });

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Enter',
        row,
        close,
        `after closing the Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(/\/tasks$/);
      await expectUiInvariants(page, {
        step: `after returning to the Task list at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `closes a deep-linked Task to its row at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Deep-linked Task close focus') });
      await page.setViewportSize(viewport);
      await page.goto(`/tasks?task=${task.id}`);
      const rowTarget = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      const title = taskTitleReadButton(page, task.title);
      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await expect(title).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a deep-linked Task at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) await expect(title).toBeFocused();

      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Enter',
        rowTarget,
        close,
        `after closing a deep-linked Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(/\/tasks$/);

      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expect(row).toBeFocused();
      await expectUiInvariants(page, {
        step: `after returning from the deep-linked Task at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `browser Back restores Task row focus at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Task browser Back focus') });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task for browser Back at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await row.focus();
      await expectUiInvariants(page, {
        step: `after focusing the Task row before open at ${viewport.width}x${viewport.height}`,
      });
      const title = taskTitleReadButton(page, task.title);
      await press(
        page,
        'Enter',
        viewport.width < 845 ? title : row,
        row,
        `after opening the Task before browser Back at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(/\/tasks$/);
      await expectUiInvariants(page, {
        step: `after browser Back at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      await expect(row).toBeVisible();
      await expect(row).toBeFocused();
    }
  );
}

test('keyboard opening Create task focuses Title at 390x800', async ({ owner, page }) => {
  void owner;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/tasks');
  const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await expect(addTask).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading Task list before opening Create task',
    allowBodyFocus: true,
  });

  await addTask.focus();
  await expectUiInvariants(page, { step: 'after focusing Add a task to Active' });
  await press(page, 'Enter', title, addTask, 'after opening Create task');
  await expect(page.getByRole('dialog', { name: 'Create task' })).toBeVisible();
  await expect(title).toBeFocused();
});

for (const viewport of scrollViewports) {
  test(
    `keeps the Task list position when opening and closing at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.9'] },
    async ({ api, page }) => {
      await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          api.createTask({ title: uniqueTitle(`Scrollable Task ${index + 1}`) })
        )
      );
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const listPane = page.getByTestId('task-list-pane');
      const rows = page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: /^Open / });
      await expect(rows).toHaveCount(40);
      await expectUiInvariants(page, {
        step: `after loading 40 Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await listPane.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const row = rows.nth(35);
      await row.focus();
      await expectUiInvariants(page, {
        step: `after reaching a lower Task in the list at ${viewport.width}x${viewport.height}`,
      });
      const scrollTop = await listPane.evaluate((element) => element.scrollTop);
      expect(scrollTop).toBeGreaterThan(0);

      const selectedTitle = await row.locator('p').first().innerText();
      const title = taskTitleReadButton(page, selectedTitle);
      const openTarget = viewport.width < 845 ? title : row;
      await press(
        page,
        'Enter',
        openTarget,
        row,
        `after opening a lower Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expect.poll(() => listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
      await expectUiInvariants(page, {
        step: `after the lower Task details loaded at ${viewport.width}x${viewport.height}`,
      });

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details for the scrolled Task at ${viewport.width}x${viewport.height}`,
      });
      await press(page, 'Enter', row, close, 'after closing the scrolled Task');
      await expect.poll(() => listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
      await expectUiInvariants(page, {
        step: `after returning to the scrolled Task list at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps the exact neighbour focused through repeated keyboard Trash at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11'] },
    async ({ api, page }) => {
      const created: Array<{ id: number; key: string }> = [];
      for (let index = 1; index <= 4; index += 1) {
        created.push(await api.createTask({ title: uniqueTitle(`Repeated Trash ${index}`) }));
      }
      const taskKeys = new Map(created.map((task) => [task.id, task.key]));
      await page.setViewportSize(viewport);
      await page.goto('/tasks');

      const active = page.getByRole('region', { name: 'Active', exact: true });
      const rows = active.locator('[data-task-row]');
      await expect(rows).toHaveCount(4);
      await expectUiInvariants(page, {
        step: `after loading repeated Trash Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      let currentOrder = await rows.evaluateAll((elements) =>
        elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
      );
      for (let index = 0; index < 3; index += 1) {
        const taskId = currentOrder[0];
        const neighbourId = currentOrder[1];
        if (taskId === undefined || neighbourId === undefined) {
          throw new Error('Each repeated Trash action needs a remaining neighbour.');
        }
        const taskKey = taskKeys.get(taskId);
        if (!taskKey) throw new Error('The repeated Trash target has no Task key.');

        const row = page.locator(`[data-task-row="${taskId}"]`);
        const more = row.getByRole('button', { name: `More actions for ${taskKey}`, exact: true });
        const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
        const trash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
        const cancel = page.getByRole('alertdialog').getByRole('button', {
          name: 'Cancel',
          exact: true,
        });
        const confirm = page.getByRole('alertdialog').getByRole('button', {
          name: 'Move to Trash',
          exact: true,
        });
        const neighbour = page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);

        await more.focus();
        await expectUiInvariants(page, {
          step: `after focusing More actions for repeated Trash ${index + 1}`,
        });
        await press(page, 'Enter', archive, more, `after opening repeated Trash menu ${index + 1}`);
        await press(
          page,
          'ArrowDown',
          trash,
          archive,
          `after reaching repeated Trash ${index + 1}`
        );
        await press(
          page,
          'Enter',
          cancel,
          trash,
          `after opening repeated Trash dialog ${index + 1}`
        );
        await press(page, 'Tab', confirm, cancel, `after reaching repeated confirm ${index + 1}`);
        await press(
          page,
          'Enter',
          neighbour,
          confirm,
          `after repeated Trash ${index + 1} succeeds`
        );
        await expect(row).toHaveCount(0);
        await expect(neighbour).toBeFocused();
        currentOrder = await rows.evaluateAll((elements) =>
          elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
        );
      }
    }
  );

  test(
    `moves focus to the neighbour through row Archive, Restore, and Trash at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11'] },
    async ({ api, page }) => {
      const previous = await api.createTask({ title: uniqueTitle('Lifecycle previous row') });
      const longTitle = 'L'.repeat(255);
      expect(longTitle).toHaveLength(255);
      const archivedTask = await api.createTask({ title: longTitle });
      const next = await api.createTask({ title: uniqueTitle('Lifecycle next row') });
      const taskKeys = new Map([
        [previous.id, previous.key],
        [archivedTask.id, archivedTask.key],
        [next.id, next.key],
      ]);
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const active = page.getByRole('region', { name: 'Active', exact: true });
      const activeRows = active.locator('[data-task-row]');
      await expect(activeRows).toHaveCount(3);
      await expectUiInvariants(page, {
        step: 'after loading Tasks for row lifecycle focus',
        allowBodyFocus: true,
      });

      const archivedRow = page.locator(`[data-task-row="${archivedTask.id}"]`);
      const rowOrder = await activeRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const archivedIndex = rowOrder.indexOf(archivedTask.id);
      expect(archivedIndex).toBe(1);
      const archiveNeighbourId = rowOrder[archivedIndex + 1] ?? rowOrder[archivedIndex - 1];
      if (archiveNeighbourId === undefined)
        throw new Error('The Archive target needs a neighbour.');
      const archiveNeighbour = page.locator(
        `[data-task-row="${archiveNeighbourId}"] [data-task-open]`
      );
      const archiveMore = archivedRow.getByRole('button', {
        name: `More actions for ${archivedTask.key}`,
        exact: true,
      });
      await archiveMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Archive' });
      const archiveItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await press(page, 'Enter', archiveItem, archiveMore, 'after opening the Archive row menu');
      await press(
        page,
        'Enter',
        archiveNeighbour,
        archiveItem,
        'after archiving the Task from its row menu'
      );
      await expect(archivedRow).toHaveCount(0);

      const archivedTasksSwitch = page.getByRole('switch', { name: 'Archived tasks', exact: true });
      await press(
        page,
        'Space',
        archivedTasksSwitch,
        archivedTasksSwitch,
        'after showing Archived Tasks for restore'
      );
      const archivedSection = page.getByRole('region', { name: 'Archived', exact: true });
      const restoreMore = archivedSection
        .locator(`[data-task-row="${archivedTask.id}"]`)
        .getByRole('button', { name: `More actions for ${archivedTask.key}`, exact: true });
      await restoreMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Restore' });
      const restoreItem = page.getByRole('menuitem', { name: 'Restore', exact: true });
      const allTasksHeading = page.getByRole('heading', { name: 'All Tasks', exact: true });
      await press(page, 'Enter', restoreItem, restoreMore, 'after opening the Restore row menu');
      await press(
        page,
        'Enter',
        allTasksHeading,
        restoreItem,
        'after restoring the only Archived Task and removing its section'
      );
      await expect(page.getByRole('heading', { name: 'Archived', exact: true })).toHaveCount(0);

      const currentActiveRows = page
        .getByRole('region', { name: 'Active', exact: true })
        .locator('[data-task-row]');
      const currentOrder = await currentActiveRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const lastRowId = currentOrder.at(-1);
      const previousRowId = currentOrder.at(-2);
      if (lastRowId === undefined || previousRowId === undefined) {
        throw new Error('The Active section needs two rows for the last-row Archive case.');
      }
      const lastRowKey = taskKeys.get(lastRowId);
      if (!lastRowKey) throw new Error('The last Active row has no Task key.');
      const lastRow = page.locator(`[data-task-row="${lastRowId}"]`);
      const previousOpen = page.locator(`[data-task-row="${previousRowId}"] [data-task-open]`);
      const lastMore = lastRow.getByRole('button', {
        name: `More actions for ${lastRowKey}`,
        exact: true,
      });
      await lastMore.focus();
      await expectUiInvariants(page, { step: 'after focusing the last Active row actions' });
      await press(page, 'Enter', archiveItem, lastMore, 'after opening Archive for the last row');
      await press(page, 'Enter', previousOpen, archiveItem, 'after archiving the last Active row');

      const remainingRows = page
        .getByRole('region', { name: 'Active', exact: true })
        .locator('[data-task-row]');
      const remainingIds = await remainingRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const trashId = remainingIds[0];
      const trashNeighbourId = remainingIds[1];
      if (trashId === undefined || trashNeighbourId === undefined) {
        throw new Error('The Trash case needs a Task and a neighbour.');
      }
      const trashKey = taskKeys.get(trashId);
      if (!trashKey) throw new Error('The Trash target has no Task key.');
      const trashRow = page.locator(`[data-task-row="${trashId}"]`);
      const trashMore = trashRow.getByRole('button', {
        name: `More actions for ${trashKey}`,
        exact: true,
      });
      const trashNeighbour = page.locator(`[data-task-row="${trashNeighbourId}"] [data-task-open]`);
      await trashMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Trash' });
      const trashItem = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
      const archiveTrashItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await press(page, 'Enter', archiveTrashItem, trashMore, 'after opening the Trash row menu');
      await press(page, 'ArrowDown', trashItem, archiveTrashItem, 'after reaching Move to Trash');
      const dialog = page.getByRole('alertdialog');
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
      const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
      await press(page, 'Enter', cancel, trashItem, 'after opening the row Trash dialog');
      await press(page, 'Tab', confirm, cancel, 'after reaching Trash confirmation by keyboard');
      await press(page, 'Enter', trashNeighbour, confirm, 'after confirming row Trash');
      await expect(trashRow).toHaveCount(0);
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `moves focus to the Active section toggle after archiving its only row at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Only Active lifecycle row') });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = page.locator(`[data-task-row="${task.id}"]`);
      const more = row.getByRole('button', { name: `More actions for ${task.key}`, exact: true });
      await expect(more).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after loading the only Active Task',
        allowBodyFocus: true,
      });

      await more.focus();
      await expectUiInvariants(page, { step: 'after focusing actions for the only Active Task' });
      const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
      const sectionToggle = page.getByRole('button', {
        name: 'Collapse Active section',
        exact: true,
      });
      await press(page, 'Enter', archive, more, 'after opening Archive for the only row');
      await press(page, 'Enter', sectionToggle, archive, 'after archiving the only Active row');
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus when completing and reopening a Task at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task completion focus ${viewport.width}`),
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const active = page.getByRole('region', { name: 'Active', exact: true });
      const complete = active.getByRole('checkbox', {
        name: `Complete ${task.key}`,
        exact: true,
      });
      const reopen = active.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true });
      await expect(complete).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task to complete at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the completion checkbox at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        reopen,
        checkbox,
        `after completing a Task at ${viewport.width}x${viewport.height}`
      );
      await expect(reopen).toBeChecked();
      await press(
        page,
        'Space',
        complete,
        reopen,
        `after reopening an Active Task at ${viewport.width}x${viewport.height}`
      );
      await expect(complete).not.toBeChecked();
    }
  );

  test(
    `returns focus from the row completion dialog at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task row completion dialog ${viewport.width}`),
        checklist: [{ title: uniqueTitle('Unfinished item') }],
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const complete = page.getByRole('checkbox', { name: `Complete ${task.key}`, exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel completion', exact: true });
      await expect(complete).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task with unfinished checklist items at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the row checkbox at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        cancel,
        checkbox,
        `after opening the row completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await press(
        page,
        'Escape',
        complete,
        cancel,
        `after cancelling the row completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    }
  );

  test(
    `moves focus to All Tasks when the last Completed Task is reopened at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Last Completed Task ${viewport.width}`),
      });
      await api.completeTask(task.id);
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const reopen = page.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true });
      const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
      await expect(reopen).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the only Completed Task at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the last Completed Task at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        heading,
        checkbox,
        `after reopening the last Completed Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('region', { name: 'Completed', exact: true })).toHaveCount(0);
      await expect(heading).toBeFocused();
    }
  );
}
