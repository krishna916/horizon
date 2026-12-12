import type { APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export interface CreateTaskInput {
  title: string;
  priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  dueDate?: string;
  description?: unknown;
  checklist?: { title: string; dueDate?: string | null }[];
  tags?: TaskTagInput[];
}

export type TaskTagInput = { name: string } | { id: number };

export interface TaskTag {
  id: number;
  name: string;
}

export interface CreatedTask {
  id: number;
  key: string;
  title: string;
}

export interface ChecklistItemResponse {
  id: number;
  title: string;
  dueDate: string | null;
  completedAt: string | null;
  position: number;
}

export interface TaskDetail {
  id: number;
  key: string;
  title: string;
  priority: string | null;
  dueDate: string | null;
  inbox: boolean;
  description: unknown;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  checklist: ChecklistItemResponse[];
  tags: TaskTag[];
}

export type UpdateTaskInput = Partial<
  Pick<TaskDetail, 'title' | 'priority' | 'dueDate' | 'description'>
> & { tags?: TaskTagInput[] };

export type ChecklistItemPatch = { title: string } | { dueDate: string | null };

export interface TaskSummary {
  id: number;
  key: string;
  title: string;
  priority: string | null;
  dueDate: string | null;
  inbox: boolean;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: TaskTag[];
}

export interface CreatedNote {
  id: number;
  title: string | null;
  version: number;
}

export interface NoteDetail {
  id: number;
  title: string | null;
  version: number;
  content: unknown;
}

/** Seeds data through the real HTTP API as the user owning `request`'s session. */
export function createApi(request: APIRequestContext) {
  return {
    async createTask(input: CreateTaskInput): Promise<CreatedTask> {
      const response = await request.post('/api/v1/tasks', { data: input });
      if (response.status() !== 201) {
        throw new Error(`Creating task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { id, key, title } = (await response.json()) as CreatedTask;
      return { id, key, title };
    },

    async getTask(id: number): Promise<{ status: number; task?: TaskDetail }> {
      const response = await request.get(`/api/v1/tasks/${id}`);
      if (response.status() === 404) return { status: 404 };
      if (response.status() !== 200) {
        throw new Error(`Getting task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return { status: 200, task: (await response.json()) as TaskDetail };
    },

    async updateTask(id: number, patch: UpdateTaskInput): Promise<TaskDetail> {
      const response = await request.patch(`/api/v1/tasks/${id}`, { data: patch });
      if (!response.ok()) {
        throw new Error(`Updating task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return (await response.json()) as TaskDetail;
    },

    async addChecklistItem(taskId: number, title: string): Promise<ChecklistItemResponse> {
      const response = await request.post(`/api/v1/tasks/${taskId}/checklist-items`, {
        data: { title },
      });
      if (!response.ok()) {
        throw new Error(
          `Adding checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async completeChecklistItem(taskId: number, itemId: number): Promise<ChecklistItemResponse> {
      const response = await request.post(
        `/api/v1/tasks/${taskId}/checklist-items/${itemId}/complete`
      );
      if (!response.ok()) {
        throw new Error(
          `Completing checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async patchChecklistItem(
      taskId: number,
      itemId: number,
      patch: ChecklistItemPatch
    ): Promise<ChecklistItemResponse> {
      const response = await request.patch(`/api/v1/tasks/${taskId}/checklist-items/${itemId}`, {
        data: patch,
      });
      if (!response.ok()) {
        throw new Error(
          `Updating checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async listTasks(): Promise<TaskSummary[]> {
      const response = await request.get('/api/v1/tasks');
      if (response.status() !== 200) {
        throw new Error(`Listing tasks failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { items } = (await response.json()) as { items: TaskSummary[] };
      return items;
    },

    async suggestTags(prefix: string): Promise<TaskTag[]> {
      const response = await request.get('/api/v1/tags/suggestions', {
        params: { q: prefix },
      });
      if (response.status() !== 200) {
        throw new Error(
          `Getting tag suggestions failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      const { items } = (await response.json()) as { items: TaskTag[] };
      return items;
    },

    async completeTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/complete`);
      if (!response.ok()) {
        throw new Error(
          `Completing task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async reopenTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/reopen`);
      if (!response.ok()) {
        throw new Error(
          `Reopening task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async archiveTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/archive`);
      if (!response.ok()) {
        throw new Error(
          `Archiving task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async restoreArchivedTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/restore`);
      if (!response.ok()) {
        throw new Error(
          `Restoring archived task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async deleteTask(id: number): Promise<void> {
      const response = await request.delete(`/api/v1/tasks/${id}`);
      if (!response.ok()) {
        throw new Error(`Deleting task failed: HTTP ${response.status()} ${await response.text()}`);
      }
    },

    async restoreDeletedTask(id: number): Promise<TaskDetail> {
      const response = await request.post(`/api/v1/tasks/${id}/restore-deleted`);
      if (!response.ok()) {
        throw new Error(
          `Restoring deleted task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as TaskDetail;
    },

    async createNote(input: { title?: string | null; content?: unknown }): Promise<CreatedNote> {
      const response = await request.post('/api/v1/notes', {
        data: input,
        headers: { 'Idempotency-Key': randomUUID() },
      });
      if (response.status() !== 201) {
        throw new Error(`Creating Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { id, title, version } = (await response.json()) as CreatedNote;
      return { id, title, version };
    },

    async updateNote(
      id: number,
      patch: { title?: string | null; content?: unknown; expectedVersion: number }
    ): Promise<{ status: number; version?: number }> {
      const response = await request.patch(`/api/v1/notes/${id}`, { data: patch });
      if (response.status() === 409) return { status: 409 };
      if (response.status() !== 200) {
        throw new Error(`Updating Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { version } = (await response.json()) as { version: number };
      return { status: 200, version };
    },

    async getNote(id: number): Promise<{ status: number; note?: NoteDetail }> {
      const response = await request.get(`/api/v1/notes/${id}`);
      if (response.status() === 404) return { status: 404 };
      if (response.status() !== 200) {
        throw new Error(`Getting Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return { status: 200, note: (await response.json()) as NoteDetail };
    },
  };
}
