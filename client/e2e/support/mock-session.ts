import type { Page, Route } from '@playwright/test';

export type User = { id: number; email: string };
export type MockTask = {
  id: number;
  key: string;
  title: string;
  priority: null;
  dueDate: null;
  inbox: false;
  completedAt: null;
  archivedAt: null;
  createdAt: string;
  updatedAt: string;
  tags: [];
  description: { type: 'doc'; content: Array<Record<string, unknown>> } | null;
  deletedAt: null;
  checklist: [];
};
type MeResponse = 'normal' | 'unauthorized' | 'unavailable' | 'deferred';

export const markerKey = 'horizon:auth-session-change:v1';

export function createMockTask(id: number, title: string, note: string): MockTask {
  return {
    id,
    key: `TASK-${id}`,
    title,
    priority: null,
    dueDate: null,
    inbox: false,
    completedAt: null,
    archivedAt: null,
    createdAt: '2026-11-01T10:00:00Z',
    updatedAt: '2026-11-01T10:00:00Z',
    tags: [],
    description: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: note }] }],
    },
    deletedAt: null,
    checklist: [],
  };
}

export class MockSession {
  userId: number | null = 1;
  readonly tasksByUser = new Map<number, MockTask[]>([
    [1, [createMockTask(41, 'Account A private task', 'Account A saved note')]],
    [2, [createMockTask(92, 'Account B task', 'Account B note')]],
  ]);
  private readonly meResponses = new WeakMap<Page, MeResponse[]>();
  private deferredMe: { started: () => void; release: () => void } | null = null;
  private releaseMe: (() => void) | null = null;

  queueMeResponse(page: Page, response: MeResponse) {
    const responses = this.meResponses.get(page) ?? [];
    responses.push(response);
    this.meResponses.set(page, responses);
  }

  pauseNextMe() {
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => (started = resolve));
    const releasePromise = new Promise<void>((resolve) => (release = resolve));
    this.deferredMe = { started, release };
    return { started: startedPromise, releasePromise };
  }

  async install(page: Page) {
    await page.route('**/api/v1/**', async (route) => this.handle(route, page));
  }

  releaseDeferredMe() {
    const release = this.releaseMe;
    if (!release) throw new Error('No deferred /users/me response is pending');
    this.releaseMe = null;
    release();
  }

  private async handle(route: Route, page: Page) {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();

    if (path === '/users/me' && method === 'GET') {
      const response = this.meResponses.get(page)?.shift() ?? 'normal';
      if (response === 'deferred') {
        const deferred = this.deferredMe;
        if (!deferred) throw new Error('No deferred /users/me response was prepared');
        this.deferredMe = null;
        deferred.started();
        await new Promise<void>((resolve) => {
          const release = deferred.release;
          this.releaseMe = () => {
            release();
            resolve();
          };
        });
      } else if (response === 'unauthorized') {
        await route.fulfill({ status: 401, contentType: 'application/problem+json', body: '{}' });
        return;
      } else if (response === 'unavailable') {
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      await this.fulfillCurrentUser(route);
      return;
    }

    if (path === '/auth/login' && method === 'POST') {
      const body = route.request().postDataJSON() as { email: string };
      this.userId = body.email === 'account-b@example.com' ? 2 : 1;
      await this.fulfillCurrentUser(route);
      return;
    }

    if (path === '/auth/logout' && method === 'POST') {
      this.userId = null;
      await route.fulfill({ status: 204 });
      return;
    }

    if (path === '/tasks' && method === 'GET') {
      const items = (this.userId === null ? [] : (this.tasksByUser.get(this.userId) ?? [])).map(
        ({ description: _description, deletedAt: _deletedAt, checklist: _checklist, ...item }) =>
          item
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items }),
      });
      return;
    }

    const taskMatch = /^\/tasks\/(\d+)$/.exec(path);
    if (taskMatch && method === 'GET') {
      const id = Number(taskMatch[1]);
      const found =
        this.userId === null
          ? undefined
          : this.tasksByUser.get(this.userId)?.find((item) => item.id === id);
      await route.fulfill({
        status: found ? 200 : 404,
        contentType: found ? 'application/json' : 'application/problem+json',
        body: JSON.stringify(found ?? {}),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  }

  private async fulfillCurrentUser(route: Route) {
    if (this.userId === null) {
      await route.fulfill({ status: 401, contentType: 'application/problem+json', body: '{}' });
      return;
    }
    const user: User = {
      id: this.userId,
      email: this.userId === 1 ? 'account-a@example.com' : 'account-b@example.com',
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(user),
    });
  }
}
