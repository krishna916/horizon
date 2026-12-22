import type { Page } from '@playwright/test';
import type { CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { expectUiInvariants } from '../support/ui-invariants';
import {
  expectTaskAbsentFromSections,
  nextUtcDayAtOneAm,
  requireTimestamp,
  taskRow,
  uniqueTitle,
} from '../support/task-visibility';

type TaskApi = ReturnType<typeof import('../support/api').createApi>;

interface VisibilityTasks {
  active: CreatedTask;
  oldCompleted: CreatedTask;
  archivedActive: CreatedTask;
  archivedOldCompleted: CreatedTask;
}

test.use({ timezoneId: 'UTC' });

async function seedVisibilityTasks(api: TaskApi): Promise<VisibilityTasks> {
  const active = await api.createTask({ title: uniqueTitle('Visibility active') });

  const oldCompleted = await api.createTask({ title: uniqueTitle('Visibility completed today') });
  await api.completeTask(oldCompleted.id);
  await requireTimestamp(api, oldCompleted.id, 'completedAt');

  const archivedActive = await api.createTask({ title: uniqueTitle('Visibility archived active') });
  await api.archiveTask(archivedActive.id);
  await requireTimestamp(api, archivedActive.id, 'archivedAt');

  const archivedOldCompleted = await api.createTask({
    title: uniqueTitle('Visibility archived completed'),
  });
  await api.completeTask(archivedOldCompleted.id);
  await requireTimestamp(api, archivedOldCompleted.id, 'completedAt');
  await api.archiveTask(archivedOldCompleted.id);
  await requireTimestamp(api, archivedOldCompleted.id, 'archivedAt');

  return { active, oldCompleted, archivedActive, archivedOldCompleted };
}

async function openNextUtcDay(page: Page): Promise<Page> {
  const nextDayPage = await page.context().newPage();
  await nextDayPage.clock.install({ time: nextUtcDayAtOneAm(Date.now()) });
  await nextDayPage.goto('/tasks');
  return nextDayPage;
}

async function expectOnlyInArchived(page: Page, task: CreatedTask): Promise<void> {
  await expect(taskRow(page, 'Archived', task)).toHaveCount(1);
  await expect(taskRow(page, 'Active', task)).toHaveCount(0);
  await expect(taskRow(page, 'Completed', task)).toHaveCount(0);
}

async function expectOnlyInCompleted(page: Page, task: CreatedTask): Promise<void> {
  await expect(taskRow(page, 'Completed', task)).toHaveCount(1);
  await expect(taskRow(page, 'Active', task)).toHaveCount(0);
  await expect(taskRow(page, 'Archived', task)).toHaveCount(0);
}

test(
  'shows active and today-completed tasks by default, then hides old and archived tasks next UTC day',
  { tag: ['@AC-25.1'] },
  async ({ api, page }) => {
    const tasks = await seedVisibilityTasks(api);

    await page.goto('/tasks');
    await expect(
      page.getByRole('switch', { name: 'Completed history', exact: true })
    ).not.toBeChecked();
    await expect(
      page.getByRole('switch', { name: 'Archived tasks', exact: true })
    ).not.toBeChecked();
    await expect(taskRow(page, 'Active', tasks.active)).toBeVisible();
    await expectOnlyInCompleted(page, tasks.oldCompleted);
    await expectTaskAbsentFromSections(page, tasks.archivedActive);
    await expectTaskAbsentFromSections(page, tasks.archivedOldCompleted);
    await expectUiInvariants(page, {
      step: 'after loading today task visibility',
      allowBodyFocus: true,
    });

    const nextDayPage = await openNextUtcDay(page);
    try {
      await expect(
        nextDayPage.getByRole('switch', { name: 'Completed history', exact: true })
      ).not.toBeChecked();
      await expect(
        nextDayPage.getByRole('switch', { name: 'Archived tasks', exact: true })
      ).not.toBeChecked();
      await expect(taskRow(nextDayPage, 'Active', tasks.active)).toBeVisible();
      await expectTaskAbsentFromSections(nextDayPage, tasks.oldCompleted);
      await expectTaskAbsentFromSections(nextDayPage, tasks.archivedActive);
      await expectTaskAbsentFromSections(nextDayPage, tasks.archivedOldCompleted);
      await expectUiInvariants(nextDayPage, {
        step: 'after loading next-day task visibility',
        allowBodyFocus: true,
        clockControlled: true,
      });
    } finally {
      await nextDayPage.close();
    }
  }
);

test(
  'Completed history reveals old completed tasks without revealing archived tasks',
  { tag: ['@AC-25.2'] },
  async ({ api, page }) => {
    const tasks = await seedVisibilityTasks(api);
    const nextDayPage = await openNextUtcDay(page);

    try {
      const historySwitch = nextDayPage.getByRole('switch', {
        name: 'Completed history',
        exact: true,
      });
      const archivedSwitch = nextDayPage.getByRole('switch', {
        name: 'Archived tasks',
        exact: true,
      });
      await expect(historySwitch).not.toBeChecked();
      await expect(archivedSwitch).not.toBeChecked();
      await historySwitch.check();

      await expect(historySwitch).toBeChecked();
      await expectOnlyInCompleted(nextDayPage, tasks.oldCompleted);
      await expectTaskAbsentFromSections(nextDayPage, tasks.archivedActive);
      await expectTaskAbsentFromSections(nextDayPage, tasks.archivedOldCompleted);
      await expect(archivedSwitch).not.toBeChecked();
      await expectUiInvariants(nextDayPage, {
        step: 'after enabling completed task history',
        clockControlled: true,
      });
    } finally {
      await nextDayPage.close();
    }
  }
);

test(
  'shows archived tasks once in Archived with both switches on, including after reload',
  { tag: ['@AC-25.3'] },
  async ({ api, page }) => {
    const tasks = await seedVisibilityTasks(api);
    const nextDayPage = await openNextUtcDay(page);

    try {
      const historySwitch = nextDayPage.getByRole('switch', {
        name: 'Completed history',
        exact: true,
      });
      const archivedSwitch = nextDayPage.getByRole('switch', {
        name: 'Archived tasks',
        exact: true,
      });
      await expect(historySwitch).not.toBeChecked();
      await archivedSwitch.check();
      await expect(archivedSwitch).toBeChecked();
      await expectUiInvariants(nextDayPage, {
        step: 'after enabling archived Task visibility',
        clockControlled: true,
      });

      await expectOnlyInArchived(nextDayPage, tasks.archivedActive);
      await expectOnlyInArchived(nextDayPage, tasks.archivedOldCompleted);
      await expectTaskAbsentFromSections(nextDayPage, tasks.oldCompleted);
      await historySwitch.check();
      await expect(historySwitch).toBeChecked();
      await expect(archivedSwitch).toBeChecked();

      await expectOnlyInCompleted(nextDayPage, tasks.oldCompleted);
      await expectOnlyInArchived(nextDayPage, tasks.archivedOldCompleted);
      await expectOnlyInArchived(nextDayPage, tasks.archivedActive);
      await expectUiInvariants(nextDayPage, {
        step: 'after enabling Task completion history with archived visibility',
        clockControlled: true,
      });

      await nextDayPage.reload();
      await expect(
        nextDayPage.getByRole('switch', { name: 'Completed history', exact: true })
      ).not.toBeChecked();
      await expect(
        nextDayPage.getByRole('switch', { name: 'Archived tasks', exact: true })
      ).not.toBeChecked();
      await expectUiInvariants(nextDayPage, {
        step: 'after reloading Task visibility switches',
        allowBodyFocus: true,
        clockControlled: true,
      });

      await nextDayPage.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
      await nextDayPage.getByRole('switch', { name: 'Completed history', exact: true }).check();
      await expect(
        nextDayPage.getByRole('switch', { name: 'Completed history', exact: true })
      ).toBeChecked();
      await expect(
        nextDayPage.getByRole('switch', { name: 'Archived tasks', exact: true })
      ).toBeChecked();
      await expectUiInvariants(nextDayPage, {
        step: 'after re-enabling Task visibility switches',
        clockControlled: true,
      });

      await expectOnlyInCompleted(nextDayPage, tasks.oldCompleted);
      await expectOnlyInArchived(nextDayPage, tasks.archivedOldCompleted);
      await expectOnlyInArchived(nextDayPage, tasks.archivedActive);
    } finally {
      await nextDayPage.close();
    }
  }
);
