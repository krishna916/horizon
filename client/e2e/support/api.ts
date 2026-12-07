import type { APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export interface CreateTaskInput {
  title: string;
  priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  dueDate?: string;
}

export interface CreatedTask {
  id: number;
  key: string;
  title: string;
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
