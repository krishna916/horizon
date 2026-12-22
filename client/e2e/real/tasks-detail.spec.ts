import { randomUUID } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { createApi, type CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';
import { expectUiInvariants } from '../support/ui-invariants';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function createOtherOwnerTask(
  browser: Browser,
  baseURL: string | undefined
): Promise<CreatedTask> {
  if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');
  const otherContext = await browser.newContext({ baseURL });
  try {
    await registerUser(otherContext.request);
    return await createApi(otherContext.request).createTask({
      title: uniqueTitle('Other owner task'),
    });
  } finally {
    await otherContext.close();
  }
}

async function expectUnavailableAfterNavigation(
  page: Page,
  taskId: number,
  previousTitle: string
): Promise<void> {
  await page.goto(`/tasks/${taskId}`);
  await expect(page.getByRole('alert')).toContainText('task is unavailable');
  await expect(page.getByText(previousTitle, { exact: true })).toHaveCount(0);
  await expectUiInvariants(page, {
    step: `after navigating to unavailable Task ${taskId}`,
    allowBodyFocus: true,
  });
}

test.describe('AC-19.3 canonical task detail page', { tag: ['@AC-19.3'] }, () => {
  test('opens the canonical URL and survives reload and direct navigation', async ({
    api,
    page,
  }) => {
    const task = await api.createTask({ title: uniqueTitle('Canonical detail task') });
    await page.goto(`/tasks?task=${task.id}`);

    await page.getByRole('button', { name: 'Open full page' }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
    await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
    // Known defect #141: focus is left on body after Open full page.
    await expectUiInvariants(page, {
      step: 'after opening the canonical Task full page',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the canonical Task full page',
      allowBodyFocus: true,
    });

    const directPage = await page.context().newPage();
    try {
      await directPage.goto(`/tasks/${task.id}`);
      await expect(
        directPage.getByRole('heading', { name: task.title, exact: true })
      ).toBeVisible();
      await expectUiInvariants(directPage, {
        step: 'after direct navigation to the canonical Task page',
        allowBodyFocus: true,
      });
    } finally {
      await directPage.close();
    }
  });
});

test.describe('AC-19.5 unavailable task details', { tag: ['@AC-19.5'] }, () => {
  test('hides the previous task for other-owner, missing and deleted details', async ({
    api,
    browser,
    baseURL,
    page,
  }) => {
    const previousTask = await api.createTask({ title: uniqueTitle('Owner A task') });
    const deletedTask = await api.createTask({ title: uniqueTitle('Deleted owner A task') });

    await page.goto(`/tasks/${previousTask.id}`);
    await expect(
      page.getByRole('heading', { name: previousTask.title, exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the owned Task detail',
      allowBodyFocus: true,
    });

    const otherTask = await createOtherOwnerTask(browser, baseURL);
    await expectUnavailableAfterNavigation(page, otherTask.id, previousTask.title);
    await expectUnavailableAfterNavigation(page, 999999999, previousTask.title);

    await api.deleteTask(deletedTask.id);
    await expectUnavailableAfterNavigation(page, deletedTask.id, previousTask.title);
  });
});
