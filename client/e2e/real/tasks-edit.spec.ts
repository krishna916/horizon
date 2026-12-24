import { randomUUID } from 'node:crypto';
import { createApi, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { taskOpenerName } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

const dueDate = '2027-01-15';
const description = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task details' }] }],
};

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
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
    await pressAndExpectFocus(page, 'Enter', page.locator('textarea[aria-label="Title"]'), {
      target: page.getByRole('button', { name: `Task title: ${task.title}`, exact: true }),
      step: 'after Enter opens the Task title editor',
    });
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(updatedTitle);
    await expectUiInvariants(page, {
      step: 'after entering the updated Task title',
    });
    const saveTitle = page.getByRole('button', { name: 'Save', exact: true });
    const updatedTitleRead = page.getByRole('button', {
      name: `Task title: ${updatedTitle}`,
      exact: true,
    });
    await pressAndExpectFocus(page, 'Tab', saveTitle, {
      target: page.getByRole('textbox', { name: 'Title', exact: true }),
      step: 'after tabbing to Task title Save',
    });
    await pressAndExpectFocus(page, 'Enter', updatedTitleRead, {
      target: saveTitle,
      step: 'after saving the updated Task title',
    });

    await expect(page.getByRole('heading', { name: updatedTitle, exact: true })).toBeVisible();
    const activeSection = page.getByRole('region', { name: 'Active' });
    await expect(
      activeSection.getByRole('button', {
        name: taskOpenerName(task, updatedTitle),
        exact: true,
      })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after saving the updated Task title',
    });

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
    await expectUiInvariants(page, {
      step: 'after reloading the updated Task title',
      allowBodyFocus: true,
    });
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
    const priorityRead = page.getByRole('button', { name: 'Priority: High', exact: true });
    const priority = page.getByRole('combobox', { name: 'Priority', exact: true });
    await pressAndExpectFocus(page, 'Enter', priority, {
      target: priorityRead,
      step: 'after opening the Task priority editor',
    });
    await expectUiInvariants(page, { step: 'after opening the Task priority editor' });
    await pressAndExpectFocus(page, 'ArrowDown', priority, {
      target: priority,
      step: 'after selecting the Task priority draft',
    });
    await expectUiInvariants(page, { step: 'after selecting the Task priority draft' });
    const savePriority = page.getByRole('button', { name: 'Save', exact: true });
    const cancelPriority = page.getByRole('button', { name: 'Cancel', exact: true });
    await pressAndExpectFocus(page, 'Tab', savePriority, {
      target: priority,
      step: 'after tabbing to Task priority Save',
    });
    await pressAndExpectFocus(page, 'Tab', cancelPriority, {
      target: savePriority,
      step: 'after tabbing to Task priority Cancel',
    });
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', {
        name: 'Priority: High',
        exact: true,
      }),
      {
        target: cancelPriority,
        step: 'after cancelling the Task priority draft',
      }
    );

    await expect(page.getByRole('button', { name: 'Priority: High', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Priority', exact: true })).toHaveCount(0);
    expect(await requireTask(api, task.id)).toEqual(before);
    await expectUiInvariants(page, {
      step: 'after cancelling the Task priority draft',
    });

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
    await expectUiInvariants(page, {
      step: 'after reloading the unchanged Task priority',
      allowBodyFocus: true,
    });
  });
});
