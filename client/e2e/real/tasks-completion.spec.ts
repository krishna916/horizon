import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createApi, type CreatedTask, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';

type TaskApi = ReturnType<typeof createApi>;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: CreatedTask): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${task.title}`;
}

function completionControl(page: Page, action: 'Complete' | 'Reopen', task: CreatedTask) {
  return page.getByRole('checkbox', { name: `${action} ${task.key}`, exact: true });
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

async function waitForCompletionTimestamp(api: TaskApi, id: number): Promise<string> {
  await expect.poll(async () => (await requireTask(api, id)).completedAt).not.toBeNull();
  const completedAt = (await requireTask(api, id)).completedAt;
  if (!completedAt) throw new Error(`Task ${id} did not retain its completion timestamp`);
  return completedAt;
}

function nextUtcDayAtOneAm(now: number): Date {
  const currentDate = new Date(now);
  return new Date(
    Date.UTC(
      currentDate.getUTCFullYear(),
      currentDate.getUTCMonth(),
      currentDate.getUTCDate() + 1,
      1
    )
  );
}

test.describe('AC-21.1 task completion and reopening', { tag: ['@AC-21.1'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('persists completion and reopening through the row checkbox across reloads', async ({
    api,
    page,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Completion round trip') });
    await page.goto('/tasks');
    await expect(
      page.getByRole('button', { name: taskOpenerName(task), exact: true })
    ).toBeVisible();

    await completionControl(page, 'Complete', task).click();
    await waitForCompletionTimestamp(api, task.id);

    await page.reload();
    const completedSection = page.getByRole('region', { name: 'Completed' });
    const reopenControl = completionControl(page, 'Reopen', task);
    await expect(
      completedSection.getByRole('button', { name: taskOpenerName(task), exact: true })
    ).toBeVisible();
    await expect(reopenControl).toHaveAttribute('aria-checked', 'true');

    await reopenControl.click();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBeNull();

    await page.reload();
    const activeSection = page.getByRole('region', { name: 'Active' });
    await expect(
      activeSection.getByRole('button', { name: taskOpenerName(task), exact: true })
    ).toBeVisible();
    await expect(completionControl(page, 'Complete', task)).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });
});

test.describe('AC-21.3 completion placement after reentry', { tag: ['@AC-21.3'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('keeps today in Completed after reentry and reveals older completion through history', async ({
    api,
    page,
  }) => {
    const completedToday = await api.createTask({ title: uniqueTitle('Completed today') });
    const completedBeforeToday = await api.createTask({
      title: uniqueTitle('Completed before today'),
    });
    const activeTask = await api.createTask({ title: uniqueTitle('Still active') });
    await api.completeTask(completedToday.id);
    await api.completeTask(completedBeforeToday.id);
    await waitForCompletionTimestamp(api, completedToday.id);
    const oldCompletedAt = await waitForCompletionTimestamp(api, completedBeforeToday.id);

    await page.goto('/tasks');
    const activeSection = page.getByRole('region', { name: 'Active' });
    const completedSection = page.getByRole('region', { name: 'Completed' });
    await expect(
      completedSection.getByRole('button', {
        name: taskOpenerName(completedToday),
        exact: true,
      })
    ).toBeVisible();
    await expect(
      activeSection.getByRole('button', {
        name: taskOpenerName(completedToday),
        exact: true,
      })
    ).toHaveCount(0);

    await page.getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes$/);
    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(
      page
        .getByRole('region', { name: 'Completed' })
        .getByRole('button', { name: taskOpenerName(completedToday), exact: true })
    ).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: taskOpenerName(completedToday), exact: true })
    ).toHaveCount(0);

    await page.reload();
    await expect(
      page
        .getByRole('region', { name: 'Completed' })
        .getByRole('button', { name: taskOpenerName(completedToday), exact: true })
    ).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: taskOpenerName(completedToday), exact: true })
    ).toHaveCount(0);

    const historyPage = await page.context().newPage();
    try {
      await historyPage.clock.install({ time: nextUtcDayAtOneAm(Date.now()) });
      await historyPage.goto('/tasks');

      const historySwitch = historyPage.getByRole('switch', { name: 'Completed history' });
      await expect(historySwitch).not.toBeChecked();
      await expect(
        historyPage
          .getByRole('region', { name: 'Active' })
          .getByRole('button', { name: taskOpenerName(activeTask), exact: true })
      ).toBeVisible();
      await expect(
        historyPage.getByRole('region', { name: 'Completed' }).getByRole('button', {
          name: taskOpenerName(completedBeforeToday),
          exact: true,
        })
      ).toHaveCount(0);
      await expect(
        historyPage.getByRole('region', { name: 'Active' }).getByRole('button', {
          name: taskOpenerName(completedBeforeToday),
          exact: true,
        })
      ).toHaveCount(0);

      await historySwitch.check();
      await expect(
        historyPage.getByRole('region', { name: 'Completed' }).getByRole('button', {
          name: taskOpenerName(completedBeforeToday),
          exact: true,
        })
      ).toBeVisible();
      expect((await requireTask(api, completedBeforeToday.id)).completedAt).toBe(oldCompletedAt);

      await historyPage.reload();
      await expect(
        historyPage.getByRole('switch', { name: 'Completed history' })
      ).not.toBeChecked();
      await expect(
        historyPage
          .getByRole('region', { name: 'Active' })
          .getByRole('button', { name: taskOpenerName(activeTask), exact: true })
      ).toBeVisible();
      await expect(
        historyPage.getByRole('region', { name: 'Completed' }).getByRole('button', {
          name: taskOpenerName(completedBeforeToday),
          exact: true,
        })
      ).toHaveCount(0);
    } finally {
      await historyPage.close();
    }
  });
});

test.describe('AC-21.5 task completion ownership', { tag: ['@AC-21.5'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('rejects another user completing or reopening tasks without changing owner facts', async ({
    api,
    browser,
    baseURL,
  }) => {
    const activeTask = await api.createTask({ title: uniqueTitle('Owner active task') });
    const completedTask = await api.createTask({ title: uniqueTitle('Owner completed task') });
    expect(activeTask.key).toMatch(/^TASK-\d+$/);
    expect(completedTask.key).toMatch(/^TASK-\d+$/);
    await api.completeTask(completedTask.id);
    await waitForCompletionTimestamp(api, completedTask.id);

    const activeBefore = await requireTask(api, activeTask.id);
    const completedBefore = await requireTask(api, completedTask.id);
    expect(activeBefore.completedAt).toBeNull();
    expect(completedBefore.completedAt).not.toBeNull();

    if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');
    const otherContext = await browser.newContext({ baseURL });
    try {
      await registerUser(otherContext.request);
      const completeResponse = await otherContext.request.post(
        `/api/v1/tasks/${activeTask.id}/complete`
      );
      expect(completeResponse.status()).toBe(404);

      const reopenResponse = await otherContext.request.post(
        `/api/v1/tasks/${completedTask.id}/reopen`
      );
      expect(reopenResponse.status()).toBe(404);
    } finally {
      await otherContext.close();
    }

    expect(await requireTask(api, activeTask.id)).toEqual(activeBefore);
    expect(await requireTask(api, completedTask.id)).toEqual(completedBefore);
  });
});
