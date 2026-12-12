import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext } from '@playwright/test';
import { expect } from '@playwright/test';
import type { TaskDetail, TaskTag } from './api';
import { registerUser } from './users';

export function uniqueTagName(): string {
  return `Horizon-${randomUUID().slice(0, 8)}`;
}

export function onlyTag(task: TaskDetail): TaskTag {
  expect(task.tags).toHaveLength(1);
  const tag = task.tags[0];
  if (!tag) throw new Error(`Task ${task.id} did not return its tag`);
  return tag;
}

export async function createOtherOwnerContext(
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
