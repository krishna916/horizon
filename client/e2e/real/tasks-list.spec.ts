import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { expectUiInvariants } from '../support/ui-invariants';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: CreatedTask): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.title} ${task.key}`;
}

function taskRow(page: Page, task: CreatedTask) {
  return page.getByRole('button', {
    name: taskOpenerName(task),
    exact: true,
  });
}

// Known defect #144: opening a Task row re-renders its opener and leaves focus on body.
test.fail(
  'moves focus off body after opening a Task from its row at split width',
  async ({ api, page }) => {
    const title = uniqueTitle('Task row opener focus');
    const task = await api.createTask({ title });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/tasks');
    await taskRow(page, task).click();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    // readiness: Task detail content visible in split mode at 1280px
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  }
);

test.describe('AC-17.1 authenticated task list', { tag: ['@AC-17.1'] }, () => {
  test('shows API tasks and retains them after reload', async ({ api, page }) => {
    const first = await api.createTask({ title: uniqueTitle('First list task') });
    const second = await api.createTask({ title: uniqueTitle('Second list task') });

    await page.goto('/tasks');
    await expect(taskRow(page, first)).toBeVisible();
    await expect(taskRow(page, second)).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the authenticated Task list',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(taskRow(page, first)).toBeVisible();
    await expect(taskRow(page, second)).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the authenticated Task list',
      allowBodyFocus: true,
    });
  });
});

test.describe('AC-17.2 persisted task lifecycle sections', { tag: ['@AC-17.2'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('shows active and completed tasks while hiding archived and deleted tasks by default', async ({
    api,
    page,
  }) => {
    const active = await api.createTask({ title: uniqueTitle('Active lifecycle task') });
    const completed = await api.createTask({ title: uniqueTitle('Completed lifecycle task') });
    const archived = await api.createTask({ title: uniqueTitle('Archived lifecycle task') });
    const deleted = await api.createTask({ title: uniqueTitle('Deleted lifecycle task') });

    await api.completeTask(completed.id);
    await api.archiveTask(archived.id);
    await api.deleteTask(deleted.id);

    await page.goto('/tasks');
    await expect(page.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    await expect(page.getByRole('switch', { name: 'Archived tasks' })).not.toBeChecked();

    const activeSection = page.getByRole('region', { name: 'Active' });
    const completedSection = page.getByRole('region', { name: 'Completed' });
    await expect(activeSection.getByRole('heading', { name: 'Active', exact: true })).toBeVisible();
    await expect(
      completedSection.getByRole('heading', { name: 'Completed', exact: true })
    ).toBeVisible();
    await expect(activeSection.getByRole('button', { name: taskOpenerName(active) })).toBeVisible();
    await expect(
      completedSection.getByRole('button', { name: taskOpenerName(completed) })
    ).toBeVisible();
    await expect(page.getByText(archived.title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(deleted.title, { exact: true })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after loading Task lifecycle sections',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('switch', { name: 'Completed history' })).not.toBeChecked();
    await expect(page.getByRole('switch', { name: 'Archived tasks' })).not.toBeChecked();
    const reloadedActiveSection = page.getByRole('region', { name: 'Active' });
    const reloadedCompletedSection = page.getByRole('region', { name: 'Completed' });
    await expect(
      reloadedActiveSection.getByRole('heading', { name: 'Active', exact: true })
    ).toBeVisible();
    await expect(
      reloadedCompletedSection.getByRole('heading', { name: 'Completed', exact: true })
    ).toBeVisible();
    await expect(
      reloadedActiveSection.getByRole('button', { name: taskOpenerName(active) })
    ).toBeVisible();
    await expect(
      reloadedCompletedSection.getByRole('button', { name: taskOpenerName(completed) })
    ).toBeVisible();
    await expect(page.getByText(archived.title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(deleted.title, { exact: true })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading Task lifecycle sections',
      allowBodyFocus: true,
    });
  });
});

test.describe('AC-17.4 new-user empty task list', { tag: ['@AC-17.4'] }, () => {
  test('shows the empty state without task rows', async ({ owner, page }) => {
    void owner;
    await page.goto('/tasks');

    await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
    await expect(page.getByText('No active tasks.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open .* TASK-\d+$/ })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after loading the empty Task list',
      allowBodyFocus: true,
    });
  });
});
