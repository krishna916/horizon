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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function taskOpenerName(
  task: Pick<CreatedTask, 'key' | 'title'>,
  title = task.title
): RegExp {
  expect(task.key).toMatch(/^TASK-\d+$/);
  return new RegExp(`^Open ${escapeRegExp(title)}\\b`);
}

export function taskRow(page: Page, section: TaskSectionName, task: CreatedTask) {
  return page
    .getByRole('region', { name: section })
    .getByRole('button', { name: taskOpenerName(task) });
}

export async function waitForTaskDetailOverlay(page: Page): Promise<void> {
  const viewportWidth = page.viewportSize()?.width;
  if (viewportWidth === undefined || viewportWidth >= 845) return;
  await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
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
