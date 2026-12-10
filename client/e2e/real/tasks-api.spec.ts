import { randomUUID } from 'node:crypto';
import { createApi, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';

type TaskApi = ReturnType<typeof createApi>;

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

test.describe('AC-16.1 task creation', { tag: ['@AC-16.1'] }, () => {
  test('returns core fields and round-trips optional metadata', async ({ api }) => {
    const titleOnly = await api.createTask({ title: uniqueTitle('Task API title only') });
    expect(typeof titleOnly.id).toBe('number');
    expect(titleOnly.key).toMatch(/^TASK-\d+$/);

    const titleOnlyDetail = await requireTask(api, titleOnly.id);
    expect(titleOnlyDetail.id).toBe(titleOnly.id);
    expect(titleOnlyDetail.key).toBe(titleOnly.key);
    expect(titleOnlyDetail.title).toBe(titleOnly.title);
    expect(titleOnlyDetail.inbox).toBe(false);

    const description = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task details' }] }],
    };
    const withMetadata = await api.createTask({
      title: uniqueTitle('Task API metadata'),
      priority: 'HIGH',
      dueDate: '2027-01-15',
      description,
    });
    expect(withMetadata.key).toMatch(/^TASK-\d+$/);

    const metadataDetail = await requireTask(api, withMetadata.id);
    expect(metadataDetail.key).toBe(withMetadata.key);
    expect(metadataDetail.priority).toBe('HIGH');
    expect(metadataDetail.dueDate).toBe('2027-01-15');
    expect(metadataDetail.description).toEqual(description);
  });
});

test.describe('AC-16.2 task title validation', { tag: ['@AC-16.2'] }, () => {
  test('rejects a blank title without creating a task', async ({ request, api }) => {
    const response = await request.post('/api/v1/tasks', { data: { title: '   ' } });
    expect(response.status()).toBe(400);
    const body = (await response.json()) as { title?: unknown };
    expect(body.title).toBe('Validation Failed');
    expect(await api.listTasks()).toHaveLength(0);
  });
});

test.describe('AC-16.3 task updates', { tag: ['@AC-16.3'] }, () => {
  test('updates the title and timestamp while preserving identity fields', async ({
    request,
    api,
  }) => {
    const created = await api.createTask({ title: uniqueTitle('Task API update') });
    expect(created.key).toMatch(/^TASK-\d+$/);
    const before = await requireTask(api, created.id);
    expect(before.key).toBe(created.key);
    const renamedTitle = uniqueTitle('Task API renamed');

    const response = await request.patch(`/api/v1/tasks/${created.id}`, {
      data: { title: renamedTitle },
    });
    expect(response.status()).toBe(200);
    const updated = (await response.json()) as TaskDetail;
    expect(updated.id).toBe(before.id);
    expect(updated.key).toBe(before.key);
    expect(updated.createdAt).toBe(before.createdAt);
    expect(epochNanoseconds(updated.updatedAt)).toBeGreaterThan(epochNanoseconds(before.updatedAt));

    const fetched = await requireTask(api, created.id);
    expect(fetched.title).toBe(renamedTitle);
    const listed = await api.listTasks();
    expect(listed.find((task) => task.id === created.id)?.title).toBe(renamedTitle);
  });
});

test.describe('AC-16.4 task ownership', { tag: ['@AC-16.4'] }, () => {
  test('hides another owner’s task from reads, updates and lists', async ({
    api,
    browser,
    baseURL,
  }) => {
    const created = await api.createTask({ title: uniqueTitle('Owner task') });
    expect(created.key).toMatch(/^TASK-\d+$/);
    if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');

    const otherContext = await browser.newContext({ baseURL });
    try {
      await registerUser(otherContext.request);
      const otherApi = createApi(otherContext.request);

      const getResponse = await otherContext.request.get(`/api/v1/tasks/${created.id}`);
      expect(getResponse.status()).toBe(404);

      const patchResponse = await otherContext.request.patch(`/api/v1/tasks/${created.id}`, {
        data: { title: uniqueTitle('Other owner rename') },
      });
      expect(patchResponse.status()).toBe(404);

      const otherTaskIds = (await otherApi.listTasks()).map((task) => task.id);
      expect(otherTaskIds).not.toContain(created.id);

      const ownerTask = await requireTask(api, created.id);
      expect(ownerTask.title).toBe(created.title);
      expect(ownerTask.key).toBe(created.key);
    } finally {
      await otherContext.close();
    }
  });
});
