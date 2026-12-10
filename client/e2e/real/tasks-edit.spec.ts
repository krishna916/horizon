import { randomUUID } from 'node:crypto';
import { createApi, type CreatedTask, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';

type TaskApi = ReturnType<typeof createApi>;

const dueDate = '2027-01-15';
const description = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task details' }] }],
};

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function taskOpenerName(task: CreatedTask, title = task.title): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${title}`;
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

function epochNanoseconds(timestamp: string): bigint {
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) throw new Error(`Invalid task timestamp: ${timestamp}`);

  const fraction = timestamp.match(/\.(\d+)(?=Z|[+-]\d{2}:\d{2}$)/)?.[1] ?? '';
  const subMillisecondNanoseconds = BigInt(fraction.padEnd(9, '0').slice(3) || '0');
  return BigInt(milliseconds) * 1_000_000n + subMillisecondNanoseconds;
}

test.describe('AC-20.2 per-field save and cancel', { tag: ['@AC-20.2'] }, () => {
  test.use({ timezoneId: 'UTC' });

  test('saves only the title and preserves other task fields', async ({ api, page }) => {
    const task = await api.createTask({
      title: uniqueTitle('Task title before save'),
      priority: 'HIGH',
      dueDate,
      description,
    });
    const before = await requireTask(api, task.id);
    const updatedTitle = uniqueTitle('Task title after save');

    await page.goto(`/tasks?task=${task.id}`);
    await page
      .getByRole('button', { name: `Task title: ${task.title}`, exact: true })
      .press('Enter');
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(updatedTitle);
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.getByRole('heading', { name: updatedTitle, exact: true })).toBeVisible();
    const activeSection = page.getByRole('region', { name: 'Active' });
    await expect(
      activeSection.getByRole('button', {
        name: taskOpenerName(task, updatedTitle),
        exact: true,
      })
    ).toBeVisible();

    const after = await requireTask(api, task.id);
    expect(after.title).toBe(updatedTitle);
    expect(after.priority).toEqual(before.priority);
    expect(after.dueDate).toEqual(before.dueDate);
    expect(after.description).toEqual(before.description);
    expect(after.completedAt).toEqual(before.completedAt);
    expect(after.archivedAt).toEqual(before.archivedAt);
    expect(epochNanoseconds(after.updatedAt)).toBeGreaterThan(epochNanoseconds(before.updatedAt));

    await page.reload();
    await expect(page.getByRole('heading', { name: updatedTitle, exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Active' }).getByRole('button', {
        name: taskOpenerName(task, updatedTitle),
        exact: true,
      })
    ).toBeVisible();
  });

  test('cancels a priority draft without writing and retains the original after reload', async ({
    api,
    page,
  }) => {
    const task = await api.createTask({
      title: uniqueTitle('Task priority before cancel'),
      priority: 'HIGH',
      dueDate,
      description,
    });
    const before = await requireTask(api, task.id);

    await page.goto(`/tasks?task=${task.id}`);
    await page.getByRole('button', { name: 'Priority: High', exact: true }).dblclick();
    await page.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('MEDIUM');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Priority: High', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Priority', exact: true })).toHaveCount(0);
    expect(await requireTask(api, task.id)).toEqual(before);

    await page.reload();
    await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Priority: High', exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Active' }).getByRole('button', {
        name: taskOpenerName(task),
        exact: true,
      })
    ).toBeVisible();
    expect(await requireTask(api, task.id)).toEqual(before);
  });
});
