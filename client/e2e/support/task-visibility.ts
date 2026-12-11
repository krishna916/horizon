import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createApi, type CreatedTask, type TaskDetail } from './api';
import { expect } from './fixtures';

type TaskApi = ReturnType<typeof createApi>;
type TaskSectionName = 'Active' | 'Completed' | 'Archived';
type TaskTimestamp = 'archivedAt' | 'completedAt';

export function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

export function taskOpenerName(task: CreatedTask): string {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return `Open ${task.key}: ${task.title}`;
}

export function taskRow(page: Page, section: TaskSectionName, task: CreatedTask) {
  return page
    .getByRole('region', { name: section })
    .getByRole('button', { name: taskOpenerName(task), exact: true });
}

export async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

export async function requireTimestamp(
  api: TaskApi,
  id: number,
  field: TaskTimestamp
): Promise<string> {
  await expect.poll(async () => (await requireTask(api, id))[field]).not.toBeNull();
  const timestamp = (await requireTask(api, id))[field];
  if (!timestamp) throw new Error(`Task ${id} did not retain ${field}`);
  return timestamp;
}

export async function expectTaskAbsentFromSections(page: Page, task: CreatedTask): Promise<void> {
  for (const section of ['Active', 'Completed', 'Archived'] as const) {
    await expect(taskRow(page, section, task)).toHaveCount(0);
  }
}

export function nextUtcDayAtOneAm(now: number): Date {
  const currentDate = new Date(now);
  return new Date(
    Date.UTC(
      currentDate.getUTCFullYear(),
      currentDate.getUTCMonth(),
      currentDate.getUTCDate() + 1,
      1
    )
  );
}
