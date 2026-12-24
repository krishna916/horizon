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
