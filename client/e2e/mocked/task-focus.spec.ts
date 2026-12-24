import { expect, test, type Page, type Route } from '@playwright/test';

type ChecklistItem = {
  id: number;
  title: string;
  dueDate: string | null;
  completedAt: string | null;
  position: number;
};

type TaskSummary = {
  id: number;
  key: string;
  title: string;
  priority: 'HIGH' | null;
  dueDate: string | null;
  inbox: boolean;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: Array<{ id: number; name: string }>;
};

type Task = TaskSummary & {
  description: null;
  deletedAt: null;
  checklist: ChecklistItem[];
};

type ApiControls = {
  task: Task;
  failNextCompletion: boolean;
  holdNextCompletion: ((resume: () => void) => void) | null;
};

function task(): Task {
  return {
    id: 1,
    key: 'TASK-1',
    title: 'Checklist focus task',
    priority: 'HIGH',
    dueDate: null,
    inbox: false,
    completedAt: null,
    archivedAt: null,
    createdAt: '2026-10-20T10:00:00Z',
    updatedAt: '2026-10-20T10:00:00Z',
    tags: [],
    description: null,
    deletedAt: null,
    checklist: [
      {
        id: 11,
        title: 'Focus checklist item',
        dueDate: null,
        completedAt: null,
        position: 0,
      },
    ],
  };
}

async function installTaskApi(page: Page): Promise<ApiControls> {
  const controls: ApiControls = {
    task: task(),
    failNextCompletion: false,
    holdNextCompletion: null,
  };

  await page.route('**/api/v1/users/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 1, email: 'task-focus@example.com' }),
    })
  );
  await page.route('**/api/v1/tasks**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    const respond = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (path === '/tasks' && method === 'GET') {
      const { description: _, deletedAt: __, checklist: ___, ...summary } = controls.task;
      await respond({ items: [summary] });
      return;
    }
    if (path === '/tasks/1' && method === 'GET') {
      await respond(controls.task);
      return;
    }

    const completion = path.match(/^\/tasks\/1\/checklist-items\/11\/(complete|reopen)$/);
    if (completion && method === 'POST') {
      if (completion[1] === 'complete' && controls.holdNextCompletion) {
        const hold = controls.holdNextCompletion;
        controls.holdNextCompletion = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      if (completion[1] === 'complete' && controls.failNextCompletion) {
        controls.failNextCompletion = false;
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }

      const item = controls.task.checklist[0];
      if (!item) {
        await respond({}, 404);
        return;
      }
      const updatedItem = {
        ...item,
        completedAt: completion[1] === 'complete' ? new Date().toISOString() : null,
      };
      controls.task = {
        ...controls.task,
        checklist: [updatedItem],
        updatedAt: new Date().toISOString(),
      };
      await respond(updatedItem);
      return;
    }

    await route.fallback();
  });

  return controls;
}

async function openTask(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tasks?task=1');
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
}

test('keeps focus during a slow checklist save', { tag: ['@BUG-144.7'] }, async ({ page }) => {
  const controls = await installTaskApi(page);
  await openTask(page);

  let release: (() => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  controls.holdNextCompletion = (resume) => {
    release = resume;
    markStarted?.();
  };

  const complete = page.getByRole('checkbox', {
    name: 'Complete checklist item Focus checklist item',
    exact: true,
  });
  const reopen = page.getByRole('checkbox', {
    name: 'Reopen checklist item Focus checklist item',
    exact: true,
  });
  await complete.press('Space');
  await started;
  try {
    await expect(complete).toHaveAttribute('aria-disabled', 'true');
    await expect(complete).toHaveJSProperty('disabled', false);
    await expect(complete).toBeFocused();
  } finally {
    release?.();
  }

  await expect(reopen).toBeChecked();
  await expect(reopen).toBeFocused();
});

test('keeps focus after a failed save', { tag: ['@BUG-144.7'] }, async ({ page }) => {
  const controls = await installTaskApi(page);
  await openTask(page);
  controls.failNextCompletion = true;

  const complete = page.getByRole('checkbox', {
    name: 'Complete checklist item Focus checklist item',
    exact: true,
  });
  await complete.press('Space');

  await expect(page.getByRole('alert')).toBeVisible();
  await expect(complete).not.toBeChecked();
  await expect(complete).toBeFocused();
});

test('does not steal focus after the user moves on', { tag: ['@BUG-144.7'] }, async ({ page }) => {
  const controls = await installTaskApi(page);
  await openTask(page);

  let release: (() => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  controls.holdNextCompletion = (resume) => {
    release = resume;
    markStarted?.();
  };

  const complete = page.getByRole('checkbox', {
    name: 'Complete checklist item Focus checklist item',
    exact: true,
  });
  const edit = page.getByRole('button', {
    name: 'Edit checklist item Focus checklist item',
    exact: true,
  });
  const reopen = page.getByRole('checkbox', {
    name: 'Reopen checklist item Focus checklist item',
    exact: true,
  });
  await complete.press('Space');
  await started;
  try {
    await complete.press('Tab');
    await expect(edit).toBeFocused();
  } finally {
    release?.();
  }

  await expect(reopen).toBeChecked();
  await expect(edit).toBeFocused();
});
