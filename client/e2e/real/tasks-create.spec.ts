import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { TaskDetail, TaskSummary } from '../support/api';
import { expect, test } from '../support/fixtures';
import { openTaskCreateForm } from '../support/task-create';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof import('../support/api').createApi>;

const dueDate = '2027-01-15';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: TaskSummary): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${task.title}`;
}

async function createTitleOnly(page: Page, title: string): Promise<void> {
  const createForm = await openTaskCreateForm(page);
  await expectUiInvariants(page, {
    step: 'after opening the Task creation form',
    allowBodyFocus: true,
  });
  await createForm.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await expectUiInvariants(page, { step: 'after entering the Task title' });
  await createForm.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
  // known defect #144: the route-changing Create action can leave focus on body.
  await expectUiInvariants(page, {
    step: 'after creating a Task from the creation form',
    allowBodyFocus: true,
  });
}

async function taskForTitle(api: TaskApi, title: string): Promise<TaskSummary> {
  const tasks = await api.listTasks();
  const task = tasks.find((item) => item.title === title);
  if (!task) throw new Error(`Task with title "${title}" was not returned by the task list`);
  expect(task.key).toMatch(/^TASK-\d+$/);
  return task;
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

function richTextContent(value: unknown): string {
  if (typeof value !== 'object' || value === null) return '';
  const node = value as { text?: unknown; content?: unknown };
  const ownText = typeof node.text === 'string' ? node.text : '';
  const children = Array.isArray(node.content) ? node.content.map(richTextContent).join('') : '';
  return ownText + children;
}

function hasEmptyDescription(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'object') return false;
  const document = value as { type?: unknown };
  return document.type === 'doc' && richTextContent(value).trim() === '';
}

test.describe('AC-18.2 and AC-18.6 task create flow', { tag: ['@AC-18.2', '@AC-18.6'] }, () => {
  test('creates a title-only task in Active and opens its detail', async ({ api, page }) => {
    const title = uniqueTitle('Create flow task');
    await createTitleOnly(page, title);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();

    const tasks = await api.listTasks();
    expect(tasks).toHaveLength(1);
    const [created] = tasks;
    if (!created) throw new Error('The created task was not returned by the task list');
    expect(created.title).toBe(title);
    expect(created.key).toMatch(/^TASK-\d+$/);
    expect(new URL(page.url()).searchParams.get('task')).toBe(String(created.id));

    const detailPane = page.getByTestId('task-detail-pane');
    await expect(detailPane.getByText(created.key, { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: taskOpenerName(created), exact: true })
    ).toBeVisible();
    // known defect #144: opening a Task row re-renders its opener and can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after opening the created Task detail',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(
      page.getByTestId('task-detail-pane').getByText(created.key, { exact: true })
    ).toBeVisible();
    await expect(
      page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: taskOpenerName(created), exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the created Task detail',
      allowBodyFocus: true,
    });
  });
});

test.describe('AC-18.3 optional task fields', { tag: ['@AC-18.3'] }, () => {
  test('persists selected fields and leaves omitted fields empty', async ({ api, page }) => {
    const title = uniqueTitle('Optional fields task');
    const descriptionText = `Saved task description ${randomUUID()}`;

    const createForm = await openTaskCreateForm(page);
    await expectUiInvariants(page, {
      step: 'after opening the optional Task fields form',
      allowBodyFocus: true,
    });
    await createForm.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
    await expectUiInvariants(page, { step: 'after entering the optional-field Task title' });
    await createForm.getByLabel('Priority (optional)').selectOption('HIGH');
    await expectUiInvariants(page, { step: 'after selecting Task priority' });
    await createForm.getByLabel('Due date (optional)').fill(dueDate);
    await expectUiInvariants(page, { step: 'after entering the Task due date' });
    await createForm.getByLabel('Description (optional) editor').fill(descriptionText);
    await expectUiInvariants(page, { step: 'after entering the Task description' });
    await createForm.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
    // known defect #144: the route-changing Create action can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after creating a Task with optional fields',
      allowBodyFocus: true,
    });

    const listedTask = await taskForTitle(api, title);
    const detail = await requireTask(api, listedTask.id);
    expect(detail.key).toBe(listedTask.key);
    expect(detail.priority).toBe('HIGH');
    expect(detail.dueDate).toBe(dueDate);
    expect(detail.description).not.toBeNull();
    expect(richTextContent(detail.description)).toContain(descriptionText);

    await page.reload();
    const detailPane = page.getByTestId('task-detail-pane');
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(
      detailPane.getByRole('button', { name: 'Priority: High', exact: true })
    ).toBeVisible();
    await expect(
      detailPane.getByRole('button', { name: 'Due date: Jan 15', exact: true })
    ).toBeVisible();
    await expect(detailPane.getByText(descriptionText, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the Task optional fields',
      allowBodyFocus: true,
    });

    const titleOnlyTitle = uniqueTitle('Title-only optional fields task');
    await createTitleOnly(page, titleOnlyTitle);
    const titleOnlySummary = await taskForTitle(api, titleOnlyTitle);
    const titleOnly = await requireTask(api, titleOnlySummary.id);
    expect(titleOnly.key).toBe(titleOnlySummary.key);
    expect(titleOnly.priority).toBeNull();
    expect(titleOnly.dueDate).toBeNull();
    expect(hasEmptyDescription(titleOnly.description)).toBe(true);
  });
});
