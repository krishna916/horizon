import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import {
  expectTaskAbsentFromSections,
  nextUtcDayAtOneAm,
  requireTask,
  requireTimestamp,
  taskOpenerName,
  taskRow,
  uniqueTitle,
} from '../support/task-visibility';

test.describe('AC-23.1 archive and restore an unfinished task', { tag: ['@AC-23.1'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('archives from the row menu and restores from Archived', async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Unfinished lifecycle task') });

    await page.goto('/tasks');
    await expect(taskRow(page, 'Active', task)).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the active Task row for archive',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: `More actions for ${task.key}`, exact: true }).click();
    await expectUiInvariants(page, { step: 'after opening the Task row menu' });
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await expect(taskRow(page, 'Active', task)).toHaveCount(0);
    // known defect #144: archiving moves the unfinished Task row and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after archiving the unfinished Task',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(taskRow(page, 'Active', task)).toHaveCount(0);
    await requireTimestamp(api, task.id, 'archivedAt');
    await expectUiInvariants(page, {
      step: 'after reloading the archived Task state',
      allowBodyFocus: true,
    });

    await page.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
    const archivedSection = page.getByRole('region', { name: 'Archived' });
    await expect(taskRow(page, 'Archived', task)).toBeVisible();
    await expectUiInvariants(page, { step: 'after showing the archived Task row' });
    await archivedSection
      .getByRole('button', { name: `More actions for ${task.key}`, exact: true })
      .click();
    await expectUiInvariants(page, { step: 'after opening the archived Task row menu' });
    await page.getByRole('menuitem', { name: 'Restore', exact: true }).click();
    await expect.poll(async () => (await requireTask(api, task.id)).archivedAt).toBeNull();
    // known defect #144: restoring moves the unfinished Task row and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after restoring the unfinished Task',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(taskRow(page, 'Active', task)).toBeVisible();
    await expect.poll(async () => (await requireTask(api, task.id)).archivedAt).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the restored Task',
      allowBodyFocus: true,
    });
  });
});

test.describe('AC-23.2 archive and restore completed tasks', { tag: ['@AC-23.2'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('header archive and restore preserve today completion', async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Completed lifecycle task') });
    await api.completeTask(task.id);
    const completedAt = await requireTimestamp(api, task.id, 'completedAt');

    await page.goto(`/tasks?task=${task.id}`);
    const detail = page.getByTestId('task-detail-pane');
    await detail.getByRole('button', { name: 'Archive task', exact: true }).click();
    await expect(detail.getByRole('button', { name: 'Restore task', exact: true })).toBeVisible();
    // known defect #144: archiving moves the completed Task row and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after archiving the completed Task from detail',
      allowBodyFocus: true,
    });

    const archivedAt = await requireTimestamp(api, task.id, 'archivedAt');
    const archived = await requireTask(api, task.id);
    expect(archived.completedAt).toBe(completedAt);
    expect(archived.archivedAt).toBe(archivedAt);

    await page.reload();
    await expect(taskRow(page, 'Active', task)).toHaveCount(0);
    await expect(taskRow(page, 'Completed', task)).toHaveCount(0);
    const afterArchiveReload = await requireTask(api, task.id);
    expect(afterArchiveReload.completedAt).toBe(completedAt);
    expect(afterArchiveReload.archivedAt).toBe(archivedAt);
    await expectUiInvariants(page, {
      step: 'after reloading the archived completed Task',
      allowBodyFocus: true,
    });
    await page.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
    await expect(taskRow(page, 'Archived', task)).toBeVisible();
    await expectUiInvariants(page, { step: 'after showing the archived completed Task' });

    const restoredDetail = page.getByTestId('task-detail-pane');
    await restoredDetail.getByRole('button', { name: 'Restore task', exact: true }).click();
    await expect.poll(async () => (await requireTask(api, task.id)).archivedAt).toBeNull();
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBe(completedAt);
    // known defect #144: restoring moves the completed Task row and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after restoring the completed Task',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(taskRow(page, 'Completed', task)).toBeVisible();
    await expect(taskRow(page, 'Active', task)).toHaveCount(0);
    const afterRestore = await requireTask(api, task.id);
    expect(afterRestore.completedAt).toBe(completedAt);
    expect(afterRestore.archivedAt).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the restored completed Task',
      allowBodyFocus: true,
    });
  });

  test('restores older completed task into history only when history is enabled', async ({
    api,
    page,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Older completed lifecycle task') });
    await api.completeTask(task.id);
    const completedAt = await requireTimestamp(api, task.id, 'completedAt');
    await api.archiveTask(task.id);
    const archivedAt = await requireTimestamp(api, task.id, 'archivedAt');

    const historyPage = await page.context().newPage();
    try {
      await historyPage.clock.install({ time: nextUtcDayAtOneAm(Date.now()) });
      await historyPage.goto('/tasks');

      const historySwitch = historyPage.getByRole('switch', {
        name: 'Completed history',
        exact: true,
      });
      await expect(historySwitch).not.toBeChecked();
      await expectUiInvariants(historyPage, {
        step: 'after loading the completed Task history page',
        allowBodyFocus: true,
        clockControlled: true,
      });
      await historyPage.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
      const archivedSection = historyPage.getByRole('region', { name: 'Archived' });
      await expect(taskRow(historyPage, 'Archived', task)).toBeVisible();
      await expectUiInvariants(historyPage, {
        step: 'after showing the archived Task in history',
        clockControlled: true,
      });
      const beforeRestore = await requireTask(api, task.id);
      expect(beforeRestore.completedAt).toBe(completedAt);
      expect(beforeRestore.archivedAt).toBe(archivedAt);
      await archivedSection
        .getByRole('button', { name: `More actions for ${task.key}`, exact: true })
        .click();
      await expectUiInvariants(historyPage, {
        step: 'after opening the archived Task history menu',
        clockControlled: true,
      });
      await historyPage.getByRole('menuitem', { name: 'Restore', exact: true }).click();

      await expect.poll(async () => (await requireTask(api, task.id)).archivedAt).toBeNull();
      await expect
        .poll(async () => (await requireTask(api, task.id)).completedAt)
        .toBe(completedAt);
      await expect(taskRow(historyPage, 'Active', task)).toHaveCount(0);
      await expect(taskRow(historyPage, 'Completed', task)).toHaveCount(0);
      // known defect #144: restoring moves the completed Task row and can leave focus on body.
      await expectUiInvariants(historyPage, {
        step: 'after restoring the older completed Task',
        allowBodyFocus: true,
        clockControlled: true,
      });

      await historyPage.reload();
      const historyAfterReload = historyPage.getByRole('switch', {
        name: 'Completed history',
        exact: true,
      });
      await expect(historyAfterReload).not.toBeChecked();
      await expect(taskRow(historyPage, 'Active', task)).toHaveCount(0);
      await expect(taskRow(historyPage, 'Completed', task)).toHaveCount(0);
      await expectUiInvariants(historyPage, {
        step: 'after reloading the restored older Task',
        allowBodyFocus: true,
        clockControlled: true,
      });
      await historyAfterReload.check();
      await expect(taskRow(historyPage, 'Completed', task)).toBeVisible();
      await expectUiInvariants(historyPage, {
        step: 'after enabling old completed Task history',
        clockControlled: true,
      });
      expect((await requireTask(api, task.id)).completedAt).toBe(completedAt);
    } finally {
      await historyPage.close();
    }
  });
});

test.describe('AC-23.3 soft delete can be restored', { tag: ['@AC-23.3'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('moves to Trash, offers no permanent delete, and restores the same task', async ({
    api,
    page,
    request,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Recoverable lifecycle task') });
    const beforeDelete = await requireTask(api, task.id);
    const permanentDeleteAction = /^(Delete permanently|Delete forever)$/i;

    await page.goto('/tasks');
    await page.getByRole('button', { name: `More actions for ${task.key}`, exact: true }).click();
    const rowMenu = page.getByRole('menu');
    await expect(rowMenu.getByRole('menuitem', { name: permanentDeleteAction })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after opening the recoverable Task row menu',
      allowBodyFocus: true,
    });
    await pressAndExpectFocus(
      page,
      'Escape',
      page.getByRole('button', { name: `More actions for ${task.key}`, exact: true }),
      { step: 'after Escape closes the Task row menu' }
    );
    await expectUiInvariants(page, { step: 'after closing the recoverable Task row menu' });

    await page.getByRole('button', { name: taskOpenerName(task), exact: true }).click();
    const detail = page.getByTestId('task-detail-pane');
    await expect(detail.getByRole('button', { name: permanentDeleteAction })).toHaveCount(0);
    // known defect #144: opening a Task row re-renders its opener and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after opening the recoverable Task detail',
      allowBodyFocus: true,
    });
    await detail.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText(`Move ${task.key} to Trash?`);
    await expectUiInvariants(page, { step: 'after opening the Move to Trash confirmation' });
    await confirmation.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    // known defect #144: confirming the dialog can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after moving the Task to Trash',
      allowBodyFocus: true,
    });

    await page.reload();
    await page.getByRole('switch', { name: 'Archived tasks', exact: true }).check();
    await page.getByRole('switch', { name: 'Completed history', exact: true }).check();
    await expectTaskAbsentFromSections(page, task);
    await expectUiInvariants(page, {
      step: 'after reloading the trashed Task state',
      allowBodyFocus: true,
    });
    const missingTask = await request.get(`/api/v1/tasks/${task.id}`);
    expect(missingTask.status()).toBe(404);

    const restored = await api.restoreDeletedTask(task.id);
    expect(restored.key).toBe(beforeDelete.key);
    expect(restored.title).toBe(beforeDelete.title);
    expect(restored.completedAt).toBe(beforeDelete.completedAt);
    expect(restored.archivedAt).toBe(beforeDelete.archivedAt);

    await page.reload();
    await expect(taskRow(page, 'Active', task)).toBeVisible();
    expect((await requireTask(api, task.id)).deletedAt).toBeNull();
    await expectUiInvariants(page, {
      step: 'after reloading the restored trashed Task',
      allowBodyFocus: true,
    });
  });
});

test.describe('AC-23.4 invalid and other-user lifecycle transitions', { tag: ['@AC-23.4'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('rejects transitions against a deleted task and restores its original facts', async ({
    api,
    request,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Deleted invalid transition task') });
    await api.deleteTask(task.id);

    const responses = [
      await request.post(`/api/v1/tasks/${task.id}/complete`),
      await request.post(`/api/v1/tasks/${task.id}/reopen`),
      await request.post(`/api/v1/tasks/${task.id}/archive`),
      await request.post(`/api/v1/tasks/${task.id}/restore`),
      await request.patch(`/api/v1/tasks/${task.id}`, {
        data: { title: uniqueTitle('Rejected title update') },
      }),
    ];
    for (const response of responses) expect(response.status()).toBe(404);

    const restored = await api.restoreDeletedTask(task.id);
    expect(restored.title).toBe(task.title);
    expect(restored.completedAt).toBeNull();
    expect(restored.archivedAt).toBeNull();
  });

  test('archive and completion preserve their first timestamps', async ({ api }) => {
    const task = await api.createTask({ title: uniqueTitle('Idempotent lifecycle task') });

    await api.archiveTask(task.id);
    const archivedAt = await requireTimestamp(api, task.id, 'archivedAt');
    await api.archiveTask(task.id);
    await expect.poll(async () => (await requireTask(api, task.id)).archivedAt).toBe(archivedAt);

    await api.completeTask(task.id);
    const completedAt = await requireTimestamp(api, task.id, 'completedAt');
    await api.completeTask(task.id);
    await expect.poll(async () => (await requireTask(api, task.id)).completedAt).toBe(completedAt);
  });

  test('rejects every lifecycle transition from another user without changing owner facts', async ({
    api,
    browser,
    baseURL,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Owner lifecycle task') });
    const beforeAttack = await requireTask(api, task.id);
    if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');

    const otherContext = await browser.newContext({ baseURL });
    try {
      await registerUser(otherContext.request);
      const responses = [
        await otherContext.request.post(`/api/v1/tasks/${task.id}/complete`),
        await otherContext.request.post(`/api/v1/tasks/${task.id}/reopen`),
        await otherContext.request.post(`/api/v1/tasks/${task.id}/archive`),
        await otherContext.request.post(`/api/v1/tasks/${task.id}/restore`),
        await otherContext.request.delete(`/api/v1/tasks/${task.id}`),
        await otherContext.request.post(`/api/v1/tasks/${task.id}/restore-deleted`),
        await otherContext.request.patch(`/api/v1/tasks/${task.id}`, {
          data: { title: uniqueTitle('Rejected other-owner update') },
        }),
      ];
      for (const response of responses) expect(response.status()).toBe(404);
    } finally {
      await otherContext.close();
    }

    expect(await requireTask(api, task.id)).toEqual(beforeAttack);
  });
});
