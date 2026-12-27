import type { Locator, Page } from '@playwright/test';
import type { CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { failRequests, holdRequest, settleRequests } from '../support/network';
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
  waitForTaskDetailOverlay,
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
    await expectUiInvariants(page, {
      step: 'after archiving the unfinished Task',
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
    await expectUiInvariants(page, {
      step: 'after restoring the unfinished Task',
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
    await expectUiInvariants(page, {
      step: 'after archiving the completed Task from detail',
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
    await expectUiInvariants(page, {
      step: 'after restoring the completed Task',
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
      await expectUiInvariants(historyPage, {
        step: 'after restoring the older completed Task',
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
    await expectUiInvariants(page, {
      step: 'after opening the recoverable Task detail',
    });
    await detail.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText(`Move ${task.key} to Trash?`);
    await expectUiInvariants(page, { step: 'after opening the Move to Trash confirmation' });
    await confirmation.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await expectUiInvariants(page, {
      step: 'after moving the Task to Trash',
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

type RetrySource = 'row' | 'header' | 'notice';

const NOTICE_REGION = '[aria-label="Task updates"]';

async function expectInsideNoticeRegion(
  page: Page,
  target: Locator,
  clearance: number,
  step: string
): Promise<void> {
  await expect
    .poll(
      () =>
        target.evaluate(
          (element, { regionSelector, margin }) => {
            const region = document.querySelector<HTMLElement>(regionSelector);
            if (!region) return 'no Task updates region';
            const regionRect = region.getBoundingClientRect();
            const top = regionRect.top + region.clientTop + margin;
            const bottom = regionRect.top + region.clientTop + region.clientHeight - margin;
            const rect = element.getBoundingClientRect();
            if (rect.top < top) return `${top - rect.top}px above the region`;
            if (rect.bottom > bottom) return `${rect.bottom - bottom}px below the region`;
            return 'inside';
          },
          { regionSelector: NOTICE_REGION, margin: clearance }
        ),
      { message: `${step}: control plus ${clearance}px is inside the Task updates region` }
    )
    .toBe('inside');
  await expect(page.locator(NOTICE_REGION)).toBeVisible();
}

async function archiveFromRow(page: Page, task: CreatedTask): Promise<void> {
  await page.getByRole('button', { name: `More actions for ${task.key}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(
    page.getByRole('button', { name: `Undo ${task.key} archive`, exact: true })
  ).toBeVisible();
}

const UNDO_VIEWPORTS = [
  { label: 'one notice at 1280x360', width: 1280, height: 360, notices: 1, failing: 0 },
  {
    label: 'six notices, oldest fails, at 1280x800',
    width: 1280,
    height: 800,
    notices: 6,
    failing: 0,
  },
  {
    label: 'six notices, newest fails, at 1280x800',
    width: 1280,
    height: 800,
    notices: 6,
    failing: 5,
  },
] as const;

async function archiveTasksWithNotices(
  api: Parameters<Parameters<typeof test>[2]>[0]['api'],
  page: Page,
  config: (typeof UNDO_VIEWPORTS)[number]
): Promise<CreatedTask> {
  const tasks: CreatedTask[] = [];
  for (let index = 0; index < config.notices; index += 1) {
    tasks.push(await api.createTask({ title: uniqueTitle(`Failed undo ${index}`) }));
  }
  await page.setViewportSize({ width: config.width, height: config.height });
  await page.goto('/tasks');
  for (const task of tasks) await archiveFromRow(page, task);
  const failing = tasks[config.failing];
  if (!failing) throw new Error('The failing notice index is outside the created Tasks.');
  return failing;
}

test.describe('BUG-144.31 failed Undo and Retry stay visible', { tag: ['@BUG-144.31'] }, () => {
  for (const config of UNDO_VIEWPORTS) {
    test(`keeps the focused Undo and Retry fully visible: ${config.label}`, async ({
      api,
      page,
    }) => {
      const task = await archiveTasksWithNotices(api, page, config);
      const failure = await failRequests(page, `**/api/v1/tasks/${task.id}/restore`, 'POST', {
        times: 2,
      });
      const notice = page.locator(`[data-task-notice-task="${task.id}"]`);
      const undo = notice.getByRole('button', { name: `Undo ${task.key} archive`, exact: true });
      const retry = notice.getByRole('button', { name: `Retry undo for ${task.key}`, exact: true });
      const error = notice.getByRole('alert');

      await undo.focus();
      await pressAndExpectFocus(page, 'Enter', undo, {
        target: undo,
        step: 'while the Undo request is sent',
      });
      await expect(error).toBeVisible();
      await expect(undo).toBeFocused();
      await expectInsideNoticeRegion(page, undo, 2, 'after a failed Undo');
      await expectInsideNoticeRegion(page, error, 2, 'the error after a failed Undo');
      await expectUiInvariants(page, { step: 'after a failed Undo' });

      await pressAndExpectFocus(page, 'Tab', retry, {
        step: 'after Tab from the failed Undo reaches Retry',
      });
      await pressAndExpectFocus(page, 'Enter', retry, {
        target: retry,
        step: 'while the Retry request is sent',
      });
      await expect.poll(() => failure.failures()).toBe(2);
      await expect(retry).toHaveText('Retry');
      await expect(error).toBeVisible();
      await expect(retry).toBeFocused();
      await expectInsideNoticeRegion(page, retry, 2, 'after a failed Retry');
      await expectInsideNoticeRegion(page, error, 2, 'the error after a failed Retry');
      await expectUiInvariants(page, { step: 'after a failed Retry' });
    });

    test(`does not pull focus back to a failed Undo: ${config.label}`, async ({ api, page }) => {
      const task = await archiveTasksWithNotices(api, page, config);
      const failure = await failRequests(page, `**/api/v1/tasks/${task.id}/restore`, 'POST', {
        hold: true,
      });
      const notice = page.locator(`[data-task-notice-task="${task.id}"]`);
      const undo = notice.getByRole('button', { name: `Undo ${task.key} archive`, exact: true });
      const sort = page.getByRole('combobox', { name: 'Sort', exact: true });

      try {
        await undo.focus();
        await pressAndExpectFocus(page, 'Enter', undo, {
          target: undo,
          step: 'while the held Undo request is sent',
        });
        await failure.seen;
        await sort.focus();
        await expect(sort).toBeFocused();
      } finally {
        failure.released();
      }
      await expect(notice.getByRole('alert')).toBeVisible();
      await expect(sort).toBeFocused();
      await expectUiInvariants(page, { step: 'after a failed Undo finishes with focus elsewhere' });
    });
  }
});

interface TrashTasks {
  readonly newer: CreatedTask;
  readonly target: CreatedTask;
  readonly older: CreatedTask;
}

async function createTrashTasks(
  api: Parameters<Parameters<typeof test>[2]>[0]['api']
): Promise<TrashTasks> {
  const older = await api.createTask({ title: uniqueTitle('Trash retry older') });
  const target = await api.createTask({ title: uniqueTitle('Trash retry target') });
  const newer = await api.createTask({ title: uniqueTitle('Trash retry newer') });
  return { newer, target, older };
}

/** Fails the first move to Trash, closes its confirmation, and leaves the Retry controls. */
async function failFirstMoveToTrash(
  page: Page,
  task: CreatedTask,
  from: 'row' | 'header',
  failures = 1
): Promise<{ failures: () => number }> {
  const failure = await failRequests(page, `**/api/v1/tasks/${task.id}`, 'DELETE', {
    times: failures,
  });
  if (from === 'row') {
    await page.getByRole('button', { name: `More actions for ${task.key}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  }
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return failure;
}

function retryButton(page: Page, task: CreatedTask, source: RetrySource, scope?: Locator): Locator {
  if (source === 'notice') {
    return page.getByRole('button', { name: `Retry delete for ${task.key}`, exact: true });
  }
  if (source === 'row') {
    return page
      .locator(`[data-task-row="${task.id}"]`)
      .getByRole('button', { name: 'Retry', exact: true });
  }
  return (scope ?? page).getByRole('button', { name: 'Retry', exact: true });
}

async function watchForUnavailableTask(page: Page): Promise<void> {
  await page.evaluate(() => {
    const flagged = window as unknown as { unavailableTaskSeen: boolean };
    flagged.unavailableTaskSeen = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes('This task is unavailable')) {
        flagged.unavailableTaskSeen = true;
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

async function expectUnavailableTaskNeverShown(page: Page): Promise<void> {
  await expect(page.getByText('This task is unavailable')).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { unavailableTaskSeen: boolean }).unavailableTaskSeen
    )
  ).toBe(false);
}

function neighbourOpener(page: Page, task: CreatedTask): Locator {
  return page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
}

const DRAFT_TEXT = 'Unsaved description draft';

async function pastePlainText(editor: Locator, value: string): Promise<void> {
  await editor.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    );
  }, value);
}

/** Types an unsaved description draft into the open Task panel. */
async function startDescriptionDraft(page: Page): Promise<Locator> {
  const pane = page.getByTestId('task-detail-pane');
  const addDescription = pane.getByRole('button', { name: 'Add description…', exact: true });
  const editor = pane.getByLabel('Task description editor', { exact: true });
  await pressAndExpectFocus(page, 'Enter', editor, {
    target: addDescription,
    step: 'open description editor before typing a draft',
  });
  await expect(editor).toBeFocused();
  await pastePlainText(editor, DRAFT_TEXT);
  await expect(editor).toContainText(DRAFT_TEXT);
  return editor;
}

interface TaskRequestLog {
  readonly deletes: () => number;
  readonly sequence: () => readonly string[];
  readonly patchedDescriptions: () => readonly string[];
}

function logTaskRequests(page: Page, task: CreatedTask): TaskRequestLog {
  const sequence: string[] = [];
  const patched: string[] = [];
  page.on('request', (request) => {
    if (!request.url().endsWith(`/api/v1/tasks/${task.id}`)) return;
    if (request.method() === 'DELETE') sequence.push('DELETE');
    if (request.method() === 'PATCH') {
      sequence.push('PATCH');
      patched.push(JSON.stringify(request.postDataJSON()));
    }
  });
  return {
    deletes: () => sequence.filter((entry) => entry === 'DELETE').length,
    sequence: () => sequence,
    patchedDescriptions: () => patched,
  };
}

async function openTargetWithFailedTrash(
  page: Page,
  tasks: TrashTasks,
  opened: CreatedTask
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/tasks?task=${opened.id}`);
  await expect(
    page.getByTestId('task-detail-pane').locator('[data-task-field-read="title"]')
  ).toContainText(opened.title);
  await failFirstMoveToTrash(page, tasks.target, 'row');
}

function draftPrompt(page: Page): Locator {
  return page.getByRole('alertdialog');
}

async function expectInside(target: Locator, containerSelector: string, step: string) {
  const problem = await target.evaluate((element, selector) => {
    const container = document.querySelector(selector);
    if (!container) return 'container not found';
    const box = container.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) return 'outside vertically';
    if (rect.left < box.left || rect.right > box.right) return 'outside horizontally';
    return 'inside';
  }, containerSelector);
  expect(problem, `${step}: the focused control is visible`).toBe('inside');
}

/** Opens `other` while a delete is held, moves focus to Sort, then lets the delete finish. */
async function openOtherTaskAndRelease(
  page: Page,
  other: CreatedTask,
  sort: Locator,
  held: { released: () => void }
): Promise<void> {
  await page.getByRole('button', { name: taskOpenerName(other), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${other.id}$`));
  await expect(
    page.getByTestId('task-detail-pane').locator('[data-task-field-read="title"]')
  ).toContainText(other.title);
  await sort.focus();
  await expect(sort).toBeFocused();
  held.released();
}

test.describe('BUG-144.32 Retry of a failed move to Trash', { tag: ['@BUG-144.32'] }, () => {
  const splitViewCases = [
    { from: 'row', open: 'target' },
    { from: 'header', open: 'target' },
    { from: 'notice', open: 'target' },
    { from: 'row', open: 'other' },
    { from: 'notice', open: 'other' },
  ] as const;

  for (const { from, open } of splitViewCases) {
    test(`from the ${from} with ${open === 'target' ? 'that' : 'another'} Task open`, async ({
      api,
      page,
    }) => {
      const { newer, target, older } = await createTrashTasks(api);
      const opened = open === 'target' ? target : newer;
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/tasks?task=${opened.id}`);
      const pane = page.getByTestId('task-detail-pane');
      await expect(pane.locator('[data-task-field-read="title"]')).toContainText(opened.title);
      await failFirstMoveToTrash(page, target, from === 'header' ? 'header' : 'row');
      await watchForUnavailableTask(page);

      const retry = retryButton(page, target, from, pane);
      const expectedFocus =
        from === 'notice'
          ? page.getByRole('button', { name: `Undo ${target.key} delete`, exact: true })
          : neighbourOpener(page, older);
      await retry.focus();
      await pressAndExpectFocus(page, 'Enter', expectedFocus, {
        target: retry,
        step: `after Retry from the ${from}`,
      });

      await expect(page.locator(`[data-task-row="${target.id}"]`)).toHaveCount(0);
      if (open === 'target') {
        await expect(page).toHaveURL(/\/tasks$/);
        await expect(pane).toBeHidden();
      } else {
        await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${opened.id}$`));
        await expect(pane.locator('[data-task-field-read="title"]')).toContainText(opened.title);
      }
      await expectUnavailableTaskNeverShown(page);
      await expect.poll(async () => (await api.getTask(target.id)).status).toBe(404);
      await expectUiInvariants(page, { step: `after Retry from the ${from}` });
    });
  }

  for (const from of ['notice', 'header'] as const) {
    test(`from the ${from} on the full page returns to the list`, async ({ api, page }) => {
      const { target } = await createTrashTasks(api);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/tasks/${target.id}`);
      await expect(page.locator('[data-task-field-read="title"]')).toContainText(target.title);
      await failFirstMoveToTrash(page, target, 'header');

      const retry = retryButton(page, target, from);
      // Measured: with no list on the full page, a header Retry lands on the list heading.
      const expectedFocus =
        from === 'notice'
          ? page.getByRole('button', { name: `Undo ${target.key} delete`, exact: true })
          : page.locator('[data-task-list-heading]');
      await retry.focus();
      await pressAndExpectFocus(page, 'Enter', expectedFocus, {
        target: retry,
        step: `after Retry from the ${from} on the full page`,
      });
      await expect(page).toHaveURL(/\/tasks$/);
      await expect(page.getByText('This task is unavailable')).toHaveCount(0);
      await expect.poll(async () => (await api.getTask(target.id)).status).toBe(404);
      await expectUiInvariants(page, { step: `after Retry from the ${from} on the full page` });
    });
  }

  for (const layout of [
    { name: 'split view at 1280x900', width: 1280, height: 900, kind: 'split' },
    { name: 'overlay at 390x800', width: 390, height: 800, kind: 'overlay' },
    { name: 'full page at 1280x900', width: 1280, height: 900, kind: 'full' },
  ] as const) {
    test(`keeps every header control and the error inside the panel: ${layout.name}`, async ({
      api,
      page,
    }) => {
      const { target } = await createTrashTasks(api);
      await page.setViewportSize({ width: layout.width, height: layout.height });
      if (layout.kind === 'split') await page.goto(`/tasks?task=${target.id}`);
      else if (layout.kind === 'full') await page.goto(`/tasks/${target.id}`);
      else {
        await page.goto('/tasks');
        await page.getByRole('button', { name: taskOpenerName(target), exact: true }).click();
        await waitForTaskDetailOverlay(page);
      }
      await expect(page.locator('[data-task-field-read="title"]')).toContainText(target.title);
      await failFirstMoveToTrash(page, target, 'header');
      await expect(
        page
          .locator(layout.kind === 'full' ? 'main' : 'section[aria-label="Task details"]')
          .getByRole('button', { name: 'Retry', exact: true })
      ).toBeVisible();

      const expectedControls =
        layout.kind === 'full'
          ? ['Archive task', 'Move to Trash']
          : ['Archive task', 'Move to Trash', 'Open full page', 'Close task details'];
      const measured = await page.evaluate(
        ({ names, kind }) => {
          const container = document.querySelector<HTMLElement>(
            kind === 'full' ? 'main' : 'section[aria-label="Task details"]'
          );
          const alert = [
            ...(container?.querySelectorAll<HTMLElement>('[role="alert"]') ?? []),
          ].find((element) => element.textContent?.includes("Couldn't move this task to Trash"));
          if (!container || !alert) return { problems: ['container or error not found'] };
          const box = container.getBoundingClientRect();
          const problems: string[] = [];
          const inside = (label: string, element: Element) => {
            const rect = element.getBoundingClientRect();
            if (rect.left < box.left - 0.5)
              problems.push(`${label} ${box.left - rect.left}px left`);
            if (rect.right > box.right + 0.5)
              problems.push(`${label} ${rect.right - box.right}px right`);
          };
          for (const name of names) {
            const control = container.querySelector(`button[aria-label="${name}"]`);
            if (control) inside(name, control);
            else problems.push(`${name} is missing`);
          }
          inside('error', alert);
          inside('Retry', alert.querySelector('button') ?? alert);
          for (const element of [alert, ...alert.querySelectorAll<HTMLElement>('*')]) {
            if (element.scrollWidth > element.clientWidth + 1) {
              problems.push(`${element.tagName} text is clipped`);
            }
          }
          return { problems };
        },
        { names: expectedControls, kind: layout.kind }
      );
      expect(measured.problems).toEqual([]);
      await expectUiInvariants(page, {
        step: `after a failed move to Trash in the ${layout.name}`,
      });
    });
  }

  for (const from of ['row', 'header', 'notice'] as const) {
    test(`activating the ${from} Retry twice sends one more DELETE`, async ({ api, page }) => {
      const { target } = await createTrashTasks(api);
      const deleteUrl = `**/api/v1/tasks/${target.id}`;
      const deletes: string[] = [];
      page.on('request', (request) => {
        if (request.method() === 'DELETE' && request.url().endsWith(`/api/v1/tasks/${target.id}`)) {
          deletes.push(request.url());
        }
      });
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/tasks?task=${target.id}`);
      const pane = page.getByTestId('task-detail-pane');
      await expect(pane.locator('[data-task-field-read="title"]')).toContainText(target.title);
      await failFirstMoveToTrash(page, target, 'row');
      expect(deletes).toHaveLength(1);

      const held = await holdRequest(page, deleteUrl, 0, 'DELETE');
      try {
        await retryButton(page, target, from, pane).dblclick();
        await held.seen;
        await settleRequests(page);
        expect(deletes).toHaveLength(2);
      } finally {
        held.released();
      }
      await expect(page.locator(`[data-task-row="${target.id}"]`)).toHaveCount(0);
      await settleRequests(page);
      expect(deletes).toHaveLength(2);
    });
  }

  test('from the panel header at 390x800 with the panel as an overlay', async ({ api, page }) => {
    const { target, older } = await createTrashTasks(api);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/tasks');
    await page.getByRole('button', { name: taskOpenerName(target), exact: true }).click();
    await waitForTaskDetailOverlay(page);
    const overlay = page.getByRole('dialog', { name: 'Task details', exact: true });
    await failFirstMoveToTrash(page, target, 'header');
    await watchForUnavailableTask(page);

    const retry = retryButton(page, target, 'header', overlay);
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', neighbourOpener(page, older), {
      target: retry,
      step: 'after Retry from the overlay header',
    });
    await expect(overlay).toHaveCount(0);
    await expect(page).toHaveURL(/\/tasks$/);
    await expectUnavailableTaskNeverShown(page);
    await expectUiInvariants(page, { step: 'after Retry from the overlay header' });
  });

  test('Retry from the notice asks about an unsaved draft before any DELETE, and Keep editing changes nothing', async ({
    api,
    page,
  }) => {
    const tasks = await createTrashTasks(api);
    const { target } = tasks;
    const requests = logTaskRequests(page, target);
    await openTargetWithFailedTrash(page, tasks, target);
    const editor = await startDescriptionDraft(page);
    expect(requests.deletes()).toBe(1);
    await watchForUnavailableTask(page);

    const retry = retryButton(page, target, 'notice');
    const keepEditing = draftPrompt(page).getByRole('button', {
      name: 'Keep editing',
      exact: true,
    });
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: retry,
      step: 'after Retry from the notice with an unsaved draft',
    });
    await expect(draftPrompt(page)).toContainText('Your task draft has unsaved changes');
    await settleRequests(page);
    expect(requests.deletes()).toBe(1);

    await keepEditing.click();
    await expect(draftPrompt(page)).toHaveCount(0);
    await settleRequests(page);
    expect(requests.deletes()).toBe(1);
    await expect(editor).toContainText(DRAFT_TEXT);
    await expect(page.getByTestId('task-detail-pane')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${target.id}$`));
    await expect(retry).toBeVisible();
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: retry,
      step: 'after a second Retry with the unsaved draft',
    });
    const discard = draftPrompt(page).getByRole('button', {
      name: 'Discard and continue',
      exact: true,
    });
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', { name: `Undo ${target.key} delete`, exact: true }),
      { target: discard, step: 'after Discard and continue from the notice' }
    );
    expect(requests.deletes()).toBe(2);
    await expect(page.getByTestId('task-detail-pane')).toBeHidden();
    await expect(page).toHaveURL(/\/tasks$/);
    await expectUnavailableTaskNeverShown(page);
    await expectUiInvariants(page, { step: 'after Discard and continue from the notice' });
  });

  test('Retry from the header with an unsaved draft saves it, then deletes once', async ({
    api,
    page,
  }) => {
    const tasks = await createTrashTasks(api);
    const { target, older } = tasks;
    const requests = logTaskRequests(page, target);
    await openTargetWithFailedTrash(page, tasks, target);
    await startDescriptionDraft(page);
    await watchForUnavailableTask(page);

    const retry = retryButton(page, target, 'header', page.getByTestId('task-detail-pane'));
    const keepEditing = draftPrompt(page).getByRole('button', {
      name: 'Keep editing',
      exact: true,
    });
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: retry,
      step: 'after Retry from the header with an unsaved draft',
    });
    await settleRequests(page);
    expect(requests.deletes()).toBe(1);

    const save = draftPrompt(page).getByRole('button', { name: 'Save and continue', exact: true });
    await pressAndExpectFocus(page, 'Tab', save, { step: 'after Tab to Save and continue' });
    await pressAndExpectFocus(page, 'Enter', neighbourOpener(page, older), {
      target: save,
      step: 'after Save and continue from the header',
    });
    expect(requests.sequence()).toEqual(['DELETE', 'PATCH', 'DELETE']);
    expect(requests.patchedDescriptions().join('')).toContain(DRAFT_TEXT);
    await expect(page.getByTestId('task-detail-pane')).toBeHidden();
    await expect(page).toHaveURL(/\/tasks$/);
    await expectUnavailableTaskNeverShown(page);
    await expectUiInvariants(page, { step: 'after Save and continue from the header' });
  });

  test('Retry from the row with an unsaved draft and Discard focuses the neighbour', async ({
    api,
    page,
  }) => {
    const tasks = await createTrashTasks(api);
    const { target, older } = tasks;
    const requests = logTaskRequests(page, target);
    await openTargetWithFailedTrash(page, tasks, target);
    await startDescriptionDraft(page);
    await watchForUnavailableTask(page);

    const retry = retryButton(page, target, 'row');
    const keepEditing = draftPrompt(page).getByRole('button', {
      name: 'Keep editing',
      exact: true,
    });
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: retry,
      step: 'after Retry from the row with an unsaved draft',
    });
    await settleRequests(page);
    expect(requests.deletes()).toBe(1);

    const discard = draftPrompt(page).getByRole('button', {
      name: 'Discard and continue',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', neighbourOpener(page, older), {
      target: discard,
      step: 'after Discard and continue from the row',
    });
    expect(requests.deletes()).toBe(2);
    await expect(page.getByTestId('task-detail-pane')).toBeHidden();
    await expectUnavailableTaskNeverShown(page);
    await expectUiInvariants(page, { step: 'after Discard and continue from the row' });
  });

  test('a draft on a different open Task does not block Retry from the notice', async ({
    api,
    page,
  }) => {
    const tasks = await createTrashTasks(api);
    const { target, newer } = tasks;
    const requests = logTaskRequests(page, target);
    await openTargetWithFailedTrash(page, tasks, newer);
    const editor = await startDescriptionDraft(page);

    const retry = retryButton(page, target, 'notice');
    await retry.focus();
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', { name: `Undo ${target.key} delete`, exact: true }),
      { target: retry, step: 'after Retry from the notice with a draft on another Task' }
    );
    await expect(draftPrompt(page)).toHaveCount(0);
    await expect.poll(() => requests.deletes()).toBe(2);
    await expect(editor).toContainText(DRAFT_TEXT);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${newer.id}$`));
    await expect(page.locator(`[data-task-row="${target.id}"]`)).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after Retry with a draft on another Task' });
  });

  for (const from of ['header', 'row'] as const) {
    test(`a repeated failure of the ${from} Retry keeps focus on a visible Retry`, async ({
      api,
      page,
    }) => {
      const { target } = await createTrashTasks(api);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/tasks?task=${target.id}`);
      const pane = page.getByTestId('task-detail-pane');
      await expect(pane.locator('[data-task-field-read="title"]')).toContainText(target.title);
      const failure = await failFirstMoveToTrash(page, target, 'row', 2);

      const retry = retryButton(page, target, from, pane);
      await retry.focus();
      await pressAndExpectFocus(page, 'Enter', retry, {
        target: retry,
        step: `while the ${from} Retry is sent`,
      });
      await expect.poll(() => failure.failures()).toBe(2);
      await expect(retry).toBeVisible();
      await expect(retry).toBeFocused();
      await expectInside(
        retry,
        from === 'header' ? 'section[aria-label="Task details"]' : '[data-testid="task-list-pane"]',
        `after a repeated failure of the ${from} Retry`
      );
      await expectUiInvariants(page, { step: `after a repeated failure of the ${from} Retry` });
    });
  }

  for (const layout of [
    { name: '390x800', width: 390, height: 800, panelOpen: false },
    { name: '1280x900 with the Task panel open', width: 1280, height: 900, panelOpen: true },
  ] as const) {
    test(`keeps the row title, controls and error inside the row after a failed move to Trash at ${layout.name}`, async ({
      api,
      page,
    }) => {
      const { target } = await createTrashTasks(api);
      await page.setViewportSize({ width: layout.width, height: layout.height });
      await page.goto(layout.panelOpen ? `/tasks?task=${target.id}` : '/tasks');
      const row = page.locator(`[data-task-row="${target.id}"]`);
      await expect(row).toBeVisible();
      await failFirstMoveToTrash(page, target, 'row');
      const retry = row.getByRole('button', { name: 'Retry', exact: true });
      await expect(retry).toBeVisible();

      const measured = await row.evaluate((rowElement) => {
        const box = rowElement.getBoundingClientRect();
        const problems: string[] = [];
        const inside = (label: string, element: Element) => {
          const rect = element.getBoundingClientRect();
          if (rect.left < box.left - 0.5) problems.push(`${label} ${box.left - rect.left}px left`);
          if (rect.right > box.right + 0.5)
            problems.push(`${label} ${rect.right - box.right}px right`);
          if (rect.top < box.top - 0.5) problems.push(`${label} ${box.top - rect.top}px above`);
          if (rect.bottom > box.bottom + 0.5)
            problems.push(`${label} ${rect.bottom - box.bottom}px below`);
        };
        for (const control of rowElement.querySelectorAll('button')) {
          inside(control.getAttribute('aria-label') ?? control.textContent ?? 'button', control);
        }
        const alert = rowElement.querySelector('[role="alert"]');
        if (alert) inside('error', alert);
        else problems.push('the row has no error');
        const title = rowElement.querySelector<HTMLElement>('[data-task-open]');
        return { problems, titleWidth: title?.getBoundingClientRect().width ?? 0 };
      });
      expect(measured.problems).toEqual([]);
      expect(measured.titleWidth, 'the row title button width').toBeGreaterThanOrEqual(150);
      await expectUiInvariants(page, { step: `after a failed move to Trash at ${layout.name}` });
    });
  }

  for (const from of ['row', 'header', 'confirm'] as const) {
    test(`a slow delete retried from the ${from} does not close another Task opened meanwhile`, async ({
      api,
      page,
    }) => {
      const { newer, target } = await createTrashTasks(api);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/tasks?task=${target.id}`);
      const pane = page.getByTestId('task-detail-pane');
      await expect(pane.locator('[data-task-field-read="title"]')).toContainText(target.title);
      const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
      const deleteUrl = `**/api/v1/tasks/${target.id}`;

      if (from === 'confirm') {
        await failRequests(page, deleteUrl, 'DELETE');
        await pane.getByRole('button', { name: 'Move to Trash', exact: true }).click();
        const dialog = page.getByRole('alertdialog');
        const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
        await confirm.click();
        await expect(dialog.getByRole('alert')).toBeVisible();
        const held = await holdRequest(page, deleteUrl, 0, 'DELETE');
        try {
          await confirm.click();
          await held.seen;
          await pressAndExpectFocus(
            page,
            'Escape',
            pane.getByRole('button', { name: 'Move to Trash', exact: true }),
            { step: 'after Escape while the confirmed delete is pending' }
          );
          await expect(dialog).toHaveCount(0);
          await openOtherTaskAndRelease(page, newer, sort, held);
        } finally {
          held.released();
        }
      } else {
        await failFirstMoveToTrash(page, target, 'row');
        const held = await holdRequest(page, deleteUrl, 0, 'DELETE');
        try {
          await retryButton(page, target, from, pane).click();
          await held.seen;
          await openOtherTaskAndRelease(page, newer, sort, held);
        } finally {
          held.released();
        }
      }

      await expect(page.locator(`[data-task-row="${target.id}"]`)).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${newer.id}$`));
      await expect(pane.locator('[data-task-field-read="title"]')).toContainText(newer.title);
      await expect(sort).toBeFocused();
      await expect.poll(async () => (await api.getTask(target.id)).status).toBe(404);
      await expectUiInvariants(page, { step: `after a slow ${from} delete finishes elsewhere` });
    });
  }

  test('a slow delete retried on the full page does not close another Task opened meanwhile', async ({
    api,
    page,
  }) => {
    const { newer, target } = await createTrashTasks(api);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${target.id}`);
    await expect(page.locator('[data-task-field-read="title"]')).toContainText(target.title);
    await failFirstMoveToTrash(page, target, 'header');
    const held = await holdRequest(page, `**/api/v1/tasks/${target.id}`, 0, 'DELETE');
    try {
      await retryButton(page, target, 'header').click();
      await held.seen;
      await page.getByRole('button', { name: 'Back to Tasks', exact: true }).click();
      await expect(page).toHaveURL(/\/tasks$/);
      const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
      await openOtherTaskAndRelease(page, newer, sort, held);
    } finally {
      held.released();
    }
    const pane = page.getByTestId('task-detail-pane');
    await expect(page.locator(`[data-task-row="${target.id}"]`)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${newer.id}$`));
    await expect(pane.locator('[data-task-field-read="title"]')).toContainText(newer.title);
    await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toBeFocused();
    await expect.poll(async () => (await api.getTask(target.id)).status).toBe(404);
    await expectUiInvariants(page, { step: 'after a slow full-page delete finishes elsewhere' });
  });

  test('Dismissing the "Couldn\'t confirm" notice clears the row error and Move to Trash works again', async ({
    api,
    page,
  }) => {
    const { target } = await createTrashTasks(api);
    const requests = logTaskRequests(page, target);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.locator(`[data-task-row="${target.id}"]`);
    await expect(row).toBeVisible();
    await failFirstMoveToTrash(page, target, 'row');
    await expect(row.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();

    await page.getByRole('button', { name: `Dismiss ${target.key} notice`, exact: true }).click();
    await expect(page.getByText(`Couldn't confirm moving ${target.key} to Trash`)).toHaveCount(0);
    await expect(row.getByRole('alert')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after Dismissing the unconfirmed delete notice' });

    await row.getByRole('button', { name: `More actions for ${target.key}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Move to Trash', exact: true })
      .click();
    await expect(row).toHaveCount(0);
    expect(requests.deletes()).toBe(2);
    await expect.poll(async () => (await api.getTask(target.id)).status).toBe(404);
    await expectUiInvariants(page, { step: 'after Move to Trash works again' });
  });
});

test(
  'BUG-144.61 Keep editing returns to the focused description editor and keeps typing at its caret',
  { tag: ['@BUG-144.61'] },
  async ({ api, page }) => {
    const { target } = await createTrashTasks(api);
    const requests = logTaskRequests(page, target);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${target.id}`);
    const pane = page.getByTestId('task-detail-pane');
    await expect(pane.locator('[data-task-field-read="title"]')).toContainText(target.title);
    const editor = await startDescriptionDraft(page);
    const moveToTrash = pane.getByRole('button', { name: 'Move to Trash', exact: true });
    const keepEditing = page.getByRole('button', { name: 'Keep editing', exact: true });
    const middle = Math.floor(DRAFT_TEXT.length / 2);
    await editor.evaluate((element, offset) => {
      const textNode = element.firstChild?.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
        throw new Error('Task description text node is missing');
      }
      const range = document.createRange();
      const selection = window.getSelection();
      range.setStart(textNode, offset);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }, middle);
    await expect(editor).toBeFocused();
    await pressAndExpectFocus(page, 'Enter', keepEditing, {
      target: moveToTrash,
      step: 'open Task prompt from Move to Trash while description is dirty',
    });
    const prompt = draftPrompt(page);
    await expect(prompt).toContainText('Your task draft has unsaved changes');
    await pressAndExpectFocus(page, 'Enter', editor, {
      target: keepEditing,
      step: 'Keep editing returns to the Task description editor',
    });
    await expect(prompt).toHaveCount(0);
    await settleRequests(page);
    expect(requests.deletes()).toBe(0);
    await expect(editor).toContainText(DRAFT_TEXT);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${target.id}$`));
    await expect(editor).toBeFocused();
    await pressAndExpectFocus(page, 'x', editor, {
      target: editor,
      step: 'type at the middle of the restored description draft',
    });
    await expect(editor).toContainText(
      `${DRAFT_TEXT.slice(0, middle)}x${DRAFT_TEXT.slice(middle)}`
    );
    await expectUiInvariants(page, { step: 'after typing at the restored description caret' });
  }
);
