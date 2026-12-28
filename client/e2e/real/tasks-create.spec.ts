import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { TaskDetail, TaskSummary } from '../support/api';
import { expect, test } from '../support/fixtures';
import { openTaskCreateForm } from '../support/task-create';
import { taskOpenerName } from '../support/task-visibility';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest, settleRequests } from '../support/network';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof import('../support/api').createApi>;

const dueDate = '2027-01-15';

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function createTitleOnly(page: Page, title: string): Promise<void> {
  const createForm = await openTaskCreateForm(page);
  await expectUiInvariants(page, {
    step: 'after opening the Task creation form',
  });
  await createForm.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await expectUiInvariants(page, { step: 'after entering the Task title' });
  await createForm.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
  await expectUiInvariants(page, {
    step: 'after creating a Task from the creation form',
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
    await expectUiInvariants(page, {
      step: 'after opening the created Task detail',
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

test(
  'BUG-144.23 holds Create during a same-owner session check and saves once without navigation',
  { tag: ['@BUG-144.23'] },
  async ({ api, page, owner }) => {
    void owner;
    const title = uniqueTitle('Held create without navigation');
    await page.goto('/tasks');
    const createButton = page.getByRole('button', {
      name: 'Add a task to Active…',
      exact: true,
    });
    await expect(createButton).toBeVisible();
    await expectUiInvariants(page, {
      step: 'initial Tasks page before the same-owner Create check',
      allowBodyFocus: true,
    });
    const createRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
        createRequests.push(request.url());
      }
    });
    const heldCheck = await holdRequest(page, '**/api/v1/users/me');
    try {
      await createButton.click();
      await heldCheck.seen;
      const form = page.getByRole('region', { name: 'Create task', exact: true });
      await expect(form).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening Create during the held check' });
      const titleInput = form.getByRole('textbox', { name: 'Title', exact: true });
      await titleInput.fill(title);
      await expectUiInvariants(page, { step: 'after entering the held-create title' });
      await pressAndExpectFocus(page, 'Enter', titleInput, { target: titleInput });
      await expect(form.getByRole('button', { name: 'Creating…', exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'while Create waits for the same-owner check' });
      await settleRequests(page);
      expect(createRequests).toHaveLength(0);
      expect(await api.listTasks()).toHaveLength(0);
    } finally {
      heldCheck.released();
    }

    await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
    await expect(
      page.getByRole('button', { name: `Task title: ${title}`, exact: true })
    ).toBeFocused();
    expect(createRequests).toHaveLength(1);
    expect(await api.listTasks()).toHaveLength(1);
    const created = await taskForTitle(api, title);
    expect(created.title).toBe(title);
    await expectUiInvariants(page, { step: 'after same-owner held Create is confirmed' });
  }
);

test(
  'BUG-144.23 keeps a pending Create when browser Back is guarded until the check succeeds',
  { tag: ['@BUG-144.23'] },
  async ({ api, page, owner }) => {
    void owner;
    const title = uniqueTitle('Held create with guarded Back');
    await page.goto('/tasks');
    const createButton = page.getByRole('button', {
      name: 'Add a task to Active…',
      exact: true,
    });
    await expect(createButton).toBeVisible();
    await expectUiInvariants(page, {
      step: 'initial Tasks page before guarded Back during Create',
      allowBodyFocus: true,
    });
    const createRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
        createRequests.push(request.url());
      }
    });
    const heldCheck = await holdRequest(page, '**/api/v1/users/me');
    try {
      await createButton.click();
      await heldCheck.seen;
      const form = page.getByRole('region', { name: 'Create task', exact: true });
      await expect(form).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening Create before guarded Back' });
      const titleInput = form.getByRole('textbox', { name: 'Title', exact: true });
      await titleInput.fill(title);
      await expectUiInvariants(page, { step: 'after entering the guarded-create title' });
      await pressAndExpectFocus(page, 'Enter', titleInput, { target: titleInput });
      await expect(form.getByRole('button', { name: 'Creating…', exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'while Create is pending before browser Back' });
      await page.evaluate(() => window.history.back());
      const pendingGuard = page.getByRole('alertdialog');
      await expect(pendingGuard).toContainText('Creating task…');
      await expect(
        pendingGuard.getByRole('button', { name: 'Stay here', exact: true })
      ).toBeVisible();
      await expect(
        pendingGuard.getByRole('button', { name: 'Discard draft', exact: true })
      ).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after the pending Create guard opens' });
      await pendingGuard.getByRole('button', { name: 'Stay here', exact: true }).click();
      await expect(page).toHaveURL(/\/tasks\?create=true$/);
      await settleRequests(page);
      expect(createRequests).toHaveLength(0);
      expect(await api.listTasks()).toHaveLength(0);
      await expect(titleInput).toBeFocused();
    } finally {
      heldCheck.released();
    }

    await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
    expect(createRequests).toHaveLength(1);
    expect(await api.listTasks()).toHaveLength(1);
    const created = await taskForTitle(api, title);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${created.id}$`));
    await expect(
      page.getByRole('button', { name: `Task title: ${title}`, exact: true })
    ).toBeFocused();
  }
);

test(
  'BUG-144.61 Keep editing stays on Create Title and a successful held create opens on its title',
  { tag: ['@BUG-144.61'] },
  async ({ api, page, owner }) => {
    void owner;
    const form = await openTaskCreateForm(page);
    const title = uniqueTitle('Held create prompt focus');
    let createRequests = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
        createRequests += 1;
      }
    });
    await expectUiInvariants(page, { step: 'after opening Create for the prompt focus defect' });
    const titleInput = form.getByRole('textbox', { name: 'Title', exact: true });
    await titleInput.fill(title);
    await expectUiInvariants(page, { step: 'after entering the prompt focus defect title' });
    const heldCreate = await holdRequest(page, '**/api/v1/tasks', 0, 'POST');
    try {
      await pressAndExpectFocus(page, 'Enter', titleInput, { target: titleInput });
      await heldCreate.seen;
      await expect(form.getByRole('button', { name: 'Creating…', exact: true })).toBeVisible();
      await expectUiInvariants(page, { step: 'while the ordinary Create POST is held' });
      await page.evaluate(() => window.history.back());
      const pendingGuard = page.getByRole('alertdialog');
      await expect(pendingGuard).toContainText('Creating task…');
      const stayButton = pendingGuard.getByRole('button', { name: 'Stay here', exact: true });
      await expect(stayButton).toBeVisible();
      await expect(
        pendingGuard.getByRole('button', { name: 'Discard draft', exact: true })
      ).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after the ordinary pending Create guard opens' });
      await pressAndExpectFocus(page, 'Enter', titleInput, {
        target: stayButton,
        step: 'Stay here returns to Create Title while the POST is held',
      });
      await expect(pendingGuard).toHaveCount(0);
      await expect(page).toHaveURL(/\/tasks\?create=true$/);
      await expect(form).toBeVisible();
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after Stay here returns to held Create Title' });
    } finally {
      heldCreate.released();
    }
    await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
    expect(createRequests).toBe(1);
    const created = await taskForTitle(api, title);
    const createdTitle = page.getByRole('button', {
      name: `Task title: ${title}`,
      exact: true,
    });
    await expect(createdTitle).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${created.id}$`));
    await expectUiInvariants(page, { step: 'after the held Create opens the new Task title' });
  }
);

test.describe('AC-18.3 optional task fields', { tag: ['@AC-18.3'] }, () => {
  test('persists selected fields and leaves omitted fields empty', async ({ api, page }) => {
    const title = uniqueTitle('Optional fields task');
    const descriptionText = `Saved task description ${randomUUID()}`;

    const createForm = await openTaskCreateForm(page);
    await expectUiInvariants(page, {
      step: 'after opening the optional Task fields form',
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
    await expectUiInvariants(page, {
      step: 'after creating a Task with optional fields',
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
