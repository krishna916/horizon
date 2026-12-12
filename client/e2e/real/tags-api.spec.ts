import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext } from '@playwright/test';
import { createApi, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { registerUser } from '../support/users';

type TaskApi = ReturnType<typeof createApi>;
type TaskTag = { id: number; name: string };

function uniqueTagName(): string {
  return `Horizon-${randomUUID().slice(0, 8)}`;
}

function uniqueTaskTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function onlyTag(task: TaskDetail): TaskTag {
  expect(task.tags).toHaveLength(1);
  const tag = task.tags[0];
  if (!tag) throw new Error(`Task ${task.id} did not return its tag`);
  return tag;
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

async function createOtherOwnerContext(
  browser: Browser,
  baseURL: string | undefined
): Promise<BrowserContext> {
  if (!baseURL) throw new Error('The real e2e baseURL is required to register another owner');

  const context = await browser.newContext({ baseURL });
  try {
    await registerUser(context.request);
    return context;
  } catch (error) {
    await context.close();
    throw error;
  }
}

function caseVariant(name: string, mask: number): string {
  let letterIndex = 0;
  return [...name]
    .map((character) => {
      if (!/[a-z]/i.test(character)) return character;
      if (letterIndex >= 3) {
        letterIndex += 1;
        return character;
      }

      const uppercase = (mask & (1 << letterIndex)) !== 0;
      letterIndex += 1;
      return uppercase ? character.toUpperCase() : character.toLowerCase();
    })
    .join('');
}

test(
  'resolves case variants to one tag identity and preserves the first display spelling',
  { tag: ['@AC-56.2', '@AC-57.1'] },
  async ({ api }) => {
    const name = uniqueTagName();
    const variants = [name, name.toLowerCase(), name.toUpperCase()];
    const tasks = [];

    for (const [index, variant] of variants.entries()) {
      const created = await api.createTask({
        title: uniqueTaskTitle(`Tag case variant ${index}`),
        tags: [{ name: variant }],
      });
      tasks.push(await requireTask(api, created.id));
    }

    const tags = tasks.map(onlyTag);
    expect(new Set(tags.map((tag) => tag.id)).size).toBe(1);
    expect(tags[0]?.name).toBe(name);
    expect(await api.suggestTags(name)).toEqual([tags[0]]);

    const summaries = await api.listTasks();
    for (const task of tasks) {
      expect(summaries.find((summary) => summary.id === task.id)?.tags).toEqual(task.tags);
    }
  }
);

test(
  'gives two owners separate tags with the same name and owner-scoped suggestions',
  { tag: ['@AC-56.3'] },
  async ({ api, browser, baseURL }) => {
    const name = uniqueTagName();
    const ownerTask = await api.createTask({
      title: uniqueTaskTitle('First owner shared tag'),
      tags: [{ name }],
    });
    const ownerTag = onlyTag(await requireTask(api, ownerTask.id));
    const otherContext = await createOtherOwnerContext(browser, baseURL);

    try {
      const otherApi = createApi(otherContext.request);
      const otherTask = await otherApi.createTask({
        title: uniqueTaskTitle('Second owner shared tag'),
        tags: [{ name }],
      });
      const otherTag = onlyTag(await requireTask(otherApi, otherTask.id));

      expect(otherTag.id).not.toBe(ownerTag.id);
      expect(await api.suggestTags(name)).toEqual([ownerTag]);
      expect(await otherApi.suggestTags(name)).toEqual([otherTag]);
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'offers a newly created tag in later suggestions with the task tag identity',
  { tag: ['@AC-57.2'] },
  async ({ api }) => {
    const name = uniqueTagName();
    expect(await api.suggestTags(name)).toEqual([]);

    const created = await api.createTask({
      title: uniqueTaskTitle('Tag suggestion creation'),
      tags: [{ name }],
    });
    const tag = onlyTag(await requireTask(api, created.id));

    expect(await api.suggestTags(name)).toEqual([tag]);
  }
);

test(
  'keeps an unreferenced tag available for suggestions and reuse',
  { tag: ['@AC-56.5', '@AC-57.3'] },
  async ({ api }) => {
    const name = uniqueTagName();
    const firstTask = await api.createTask({
      title: uniqueTaskTitle('Unreferenced tag task'),
      tags: [{ name }],
    });
    const originalTag = onlyTag(await requireTask(api, firstTask.id));

    const updated = await api.updateTask(firstTask.id, { tags: [] });
    expect(updated.tags).toEqual([]);
    expect((await requireTask(api, firstTask.id)).tags).toEqual([]);
    expect(await api.suggestTags(name)).toEqual([originalTag]);

    const secondTask = await api.createTask({
      title: uniqueTaskTitle('Reused unreferenced tag task'),
      tags: [{ name }],
    });
    expect(onlyTag(await requireTask(api, secondTask.id))).toEqual(originalTag);
    expect(await api.suggestTags(name)).toEqual([originalTag]);
  }
);

test(
  'does not disclose another owner’s tag for shared, blank, or one-character prefixes',
  { tag: ['@AC-57.4'] },
  async ({ api, browser, baseURL }) => {
    const prefix = uniqueTagName();
    const ownerTask = await api.createTask({
      title: uniqueTaskTitle('Private suggestion tag'),
      tags: [{ name: `${prefix}-private` }],
    });
    const ownerTag = onlyTag(await requireTask(api, ownerTask.id));
    const otherContext = await createOtherOwnerContext(browser, baseURL);

    try {
      const otherApi = createApi(otherContext.request);
      const suggestionSets = await Promise.all([
        otherApi.suggestTags(prefix),
        otherApi.suggestTags(''),
        otherApi.suggestTags(prefix.slice(0, 1)),
      ]);

      for (const suggestions of suggestionSets) {
        expect(
          suggestions.some((tag) => tag.id === ownerTag.id || tag.name === ownerTag.name)
        ).toBe(false);
      }
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'concurrent case-variant task creation resolves to one shared tag identity',
  { tag: ['@AC-57.5'] },
  async ({ api }) => {
    const name = uniqueTagName();
    const variants = Array.from({ length: 8 }, (_, mask) => caseVariant(name, mask));
    expect(new Set(variants).size).toBe(8);

    const createdTasks = await Promise.all(
      variants.map((variant, index) =>
        api.createTask({
          title: uniqueTaskTitle(`Concurrent tag task ${index}`),
          tags: [{ name: variant }],
        })
      )
    );
    const tags = await Promise.all(
      createdTasks.map(async (task) => onlyTag(await requireTask(api, task.id)))
    );

    expect(new Set(tags.map((tag) => tag.id)).size).toBe(1);
    const suggestions = await api.suggestTags(name);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.name.toLowerCase()).toBe(name.toLowerCase());
    expect(suggestions[0]?.id).toBe(tags[0]?.id);
  }
);

test(
  'requires authentication and validates suggestion query while returning owner-scoped results',
  { tag: ['@AC-57.7'] },
  async ({ api, browser, baseURL, request }) => {
    const name = uniqueTagName();
    const task = await api.createTask({
      title: uniqueTaskTitle('Authenticated tag suggestions'),
      tags: [{ name }],
    });
    const tag = onlyTag(await requireTask(api, task.id));

    const missingPrefix = await request.get('/api/v1/tags/suggestions');
    expect(missingPrefix.status()).toBe(400);
    const missingPrefixBody = (await missingPrefix.json()) as {
      status?: number;
      errors?: Record<string, unknown>;
    };
    expect(missingPrefixBody.status).toBe(400);
    expect(missingPrefixBody.errors?.q).toBeDefined();

    const overlongPrefix = Array.from({ length: 101 }, () => '😀').join('');
    expect(Array.from(overlongPrefix)).toHaveLength(101);
    const overlongResponse = await request.get('/api/v1/tags/suggestions', {
      params: { q: overlongPrefix },
    });
    expect(overlongResponse.status()).toBe(400);
    const overlongBody = (await overlongResponse.json()) as {
      status?: number;
      errors?: Record<string, unknown>;
    };
    expect(overlongBody.status).toBe(400);
    expect(overlongBody.errors?.q).toBeDefined();

    const validResponse = await request.get('/api/v1/tags/suggestions', { params: { q: name } });
    expect(validResponse.status()).toBe(200);
    const validBody = (await validResponse.json()) as { items: TaskTag[] };
    expect(validBody.items).toEqual([tag]);

    if (!baseURL)
      throw new Error('The real e2e baseURL is required for an unauthenticated request');
    const unauthenticatedContext = await browser.newContext({ baseURL });
    try {
      expect(await unauthenticatedContext.cookies()).toEqual([]);
      const unauthenticatedResponse = await unauthenticatedContext.request.get(
        '/api/v1/tags/suggestions',
        { params: { q: name } }
      );
      expect(unauthenticatedResponse.status()).toBe(401);
    } finally {
      await unauthenticatedContext.close();
    }
  }
);
