import type { APIRequestContext } from '@playwright/test';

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
  };
}
