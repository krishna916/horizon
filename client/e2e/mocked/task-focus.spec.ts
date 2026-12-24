import { expect, test, type Page, type Route } from '@playwright/test';
import { MockSession, createMockTask } from '../support/mock-session';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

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
  failNextTaskCompletion: boolean;
  holdNextTaskCompletion: ((resume: () => void) => void) | null;
  holdNextTaskUpdate: ((resume: () => void) => void) | null;
  holdNextTagUpdate: ((resume: () => void) => void) | null;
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
    failNextTaskCompletion: false,
    holdNextTaskCompletion: null,
    holdNextTaskUpdate: null,
    holdNextTagUpdate: null,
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
    if (path === '/tasks/1' && method === 'PATCH') {
      if (controls.holdNextTaskUpdate) {
        const hold = controls.holdNextTaskUpdate;
        controls.holdNextTaskUpdate = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      if (controls.holdNextTagUpdate) {
        const hold = controls.holdNextTagUpdate;
        controls.holdNextTagUpdate = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      const body = route.request().postDataJSON() as {
        title?: string;
        priority?: 'HIGH' | null;
        tags?: Array<{ id?: number; name?: string }>;
      };
      const tags = body.tags?.flatMap((tag) => {
        if (tag.id === 21) return [{ id: 21, name: 'Focus tag' }];
        if (tag.name) return [{ id: 22, name: tag.name }];
        return [];
      });
      controls.task = {
        ...controls.task,
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.priority === undefined ? {} : { priority: body.priority }),
        ...(tags === undefined ? {} : { tags }),
        updatedAt: new Date().toISOString(),
      };
      await respond(controls.task);
      return;
    }

    const taskCompletion = path.match(/^\/tasks\/1\/(complete|reopen)$/);
    if (taskCompletion && method === 'POST') {
      if (taskCompletion[1] === 'complete' && controls.holdNextTaskCompletion) {
        const hold = controls.holdNextTaskCompletion;
        controls.holdNextTaskCompletion = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      if (taskCompletion[1] === 'complete' && controls.failNextTaskCompletion) {
        controls.failNextTaskCompletion = false;
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }

      controls.task = {
        ...controls.task,
        completedAt: taskCompletion[1] === 'complete' ? new Date().toISOString() : null,
        updatedAt: new Date().toISOString(),
      };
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

test(
  'allows reopening while completion retry is pending and keeps checkbox focus',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    const checklistItem = controls.task.checklist[0];
    if (!checklistItem) throw new Error('The mocked Task needs one checklist item');
    controls.task = {
      ...controls.task,
      checklist: [
        {
          ...checklistItem,
          completedAt: '2026-10-20T11:00:00Z',
        },
      ],
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    const row = page
      .getByRole('region', { name: 'Active', exact: true })
      .locator('[data-task-row="1"]');
    const complete = row.getByRole('checkbox', { name: 'Complete TASK-1', exact: true });
    const reopen = row.getByRole('checkbox', { name: 'Reopen TASK-1', exact: true });
    await expect(complete).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the mocked Task row for completion retry',
      allowBodyFocus: true,
    });

    controls.failNextTaskCompletion = true;
    await pressAndExpectFocus(page, 'Space', complete, {
      target: complete,
      step: 'after the mocked Task completion save fails',
    });
    await expect(page.getByRole('alert')).toContainText('Could not save TASK-1.');
    await expect(complete).not.toBeChecked();
    await expectUiInvariants(page, { step: 'after the failed completion save' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextTaskCompletion = (resume) => {
      release = resume;
      markStarted?.();
    };

    const retry = row.getByRole('button', {
      name: 'Retry TASK-1 completion save',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', reopen, {
      target: retry,
      step: 'after activating completion retry',
    });
    await started;
    try {
      await expect(reopen).not.toHaveAttribute('aria-disabled', 'true');
      await expect(reopen).toHaveJSProperty('disabled', false);
      await expect(reopen).toBeFocused();
      await expectUiInvariants(page, { step: 'while the completion retry is pending' });
      await pressAndExpectFocus(page, 'Space', complete, {
        target: reopen,
        step: 'after reopening while the completion retry is pending',
      });
    } finally {
      release?.();
    }

    await expect(complete).not.toBeChecked();
    await expect(complete).toBeFocused();
    await expectUiInvariants(page, { step: 'after the queued reopen succeeds' });
  }
);

test(
  'does not steal focus after the user moves on from a held title save',
  { tag: ['@BUG-144.7'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await openTask(page);

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextTaskUpdate = (resume) => {
      release = resume;
      markStarted?.();
    };

    const titleRead = page.getByRole('button', {
      name: 'Task title: Checklist focus task',
      exact: true,
    });
    await titleRead.press('Enter');
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(titleInput).toBeFocused();
    await titleInput.fill('Renamed focus task');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await save.press('Enter');
    await started;
    const priority = page.getByRole('button', { name: 'Priority: High', exact: true });
    try {
      const saving = page.getByRole('button', { name: 'Saving…', exact: true });
      await saving.press('Tab');
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      await expect(cancel).toBeFocused();
      await priority.focus();
      await expect(priority).toBeFocused();
    } finally {
      release?.();
    }

    await expect(
      page.getByRole('button', { name: 'Task title: Renamed focus task' })
    ).toBeVisible();
    await expect(priority).toBeFocused();
  }
);

test(
  'does not steal focus during a slow Task tag save',
  { tag: ['@BUG-144.7'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    controls.task = { ...controls.task, tags: [{ id: 21, name: 'Focus tag' }] };
    await openTask(page);

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextTagUpdate = (resume) => {
      release = resume;
      markStarted?.();
    };

    const edit = page.getByRole('button', { name: 'Edit tags', exact: true });
    const tagInput = page.getByRole('combobox', { name: 'Add tags', exact: true });
    const remove = page.getByRole('button', { name: 'Remove tag Focus tag', exact: true });
    await edit.press('Enter');
    await expect(tagInput).toBeFocused();
    await remove.focus();
    await remove.press('Enter');
    await expect(tagInput).toBeFocused();
    const save = page.getByRole('button', { name: 'Save tags', exact: true });
    await tagInput.press('Tab');
    await expect(save).toBeFocused();
    await save.press('Enter');
    await started;
    try {
      const saving = page.getByRole('button', { name: 'Saving…', exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel tags', exact: true });
      await expect(saving).toHaveAttribute('aria-disabled', 'true');
      await expect(saving).toHaveJSProperty('disabled', false);
      await expect(cancel).toHaveAttribute('aria-disabled', 'true');
      await expect(cancel).toHaveJSProperty('disabled', false);
      await expect(tagInput).toHaveJSProperty('disabled', true);
      const priority = page.getByRole('button', { name: 'Priority: High', exact: true });
      await priority.focus();
      release?.();
      await expect(edit).toBeVisible();
      await expect(priority).toBeFocused();
    } finally {
      release?.();
    }
  }
);

test('keeps the list row and scroll position through open and close session checks', async ({
  page,
}) => {
  const session = new MockSession();
  const tasks = Array.from({ length: 40 }, (_, index) =>
    createMockTask(41 + index, `Account A scroll task ${index + 1}`, 'Saved description')
  );
  session.tasksByUser.set(1, tasks);
  await session.install(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tasks');
  await page.waitForLoadState('networkidle');
  const listPane = page.getByTestId('task-list-pane');
  const rows = page.getByRole('region', { name: 'Active' }).getByRole('button', { name: /^Open / });
  await expect(rows).toHaveCount(40);
  await expectUiInvariants(page, {
    step: 'after loading the mocked Task list',
    allowBodyFocus: true,
  });

  await listPane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const row = rows.nth(35);
  await row.focus();
  await expectUiInvariants(page, { step: 'after focusing a lower mocked Task row' });
  const scrollTop = await listPane.evaluate((element) => element.scrollTop);

  const opening = session.pauseNextMe();
  session.queueMeResponse(page, 'deferred');
  await pressAndExpectFocus(page, 'Enter', row, {
    target: row,
    step: 'while opening a Task with /users/me held',
  });
  await opening.started;
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  expect(await listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  await expectUiInvariants(page, { step: 'while the Task open session check is held' });
  session.releaseDeferredMe();
  await opening.releasePromise;
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectUiInvariants(page, { step: 'after the Task open session check resolves' });

  const closing = session.pauseNextMe();
  session.queueMeResponse(page, 'deferred');
  const close = page.getByRole('button', { name: 'Close task details', exact: true });
  await close.focus();
  await expectUiInvariants(page, { step: 'after focusing Close task details before closing' });
  await pressAndExpectFocus(page, 'Enter', row, {
    target: close,
    step: 'while closing a Task with /users/me held',
  });
  await closing.started;
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  expect(await listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  await expectUiInvariants(page, { step: 'while the Task close session check is held' });
  session.releaseDeferredMe();
  await closing.releasePromise;
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  expect(await listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
  await expectUiInvariants(page, { step: 'after the Task close session check resolves' });
});

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 800 },
] as const) {
  test(`browser Back restores the Task row at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await installTaskApi(page);
    await page.setViewportSize(viewport);
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    const row = page.getByRole('button', { name: /^Open Checklist focus task/ });
    await expect(row).toBeVisible();
    await expectUiInvariants(page, {
      step: `after loading the mocked list at ${viewport.width}x${viewport.height}`,
      allowBodyFocus: true,
    });

    await row.focus();
    await expectUiInvariants(page, {
      step: `after focusing the mocked Task row at ${viewport.width}x${viewport.height}`,
    });
    const title = page.getByRole('button', {
      name: 'Task title: Checklist focus task',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', viewport.width < 845 ? title : row, {
      target: row,
      step: `after opening the mocked Task at ${viewport.width}x${viewport.height}`,
    });
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: `after the mocked Task opens at ${viewport.width}x${viewport.height}`,
    });

    await page.goBack();
    await expect(page).toHaveURL(/\/tasks$/);
    await expectUiInvariants(page, {
      step: `after browser Back at ${viewport.width}x${viewport.height}`,
      allowBodyFocus: true,
    });
    await expect(row).toBeVisible();
    await expect(row).toBeFocused();
  });
}

test('keeps private content hidden during a held window-focus session check', async ({ page }) => {
  const session = new MockSession();
  await session.install(page);
  await page.goto('/tasks?task=41');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Account A private task').first()).toBeVisible();
  await expect(page.getByText('account-a@example.com')).toBeVisible();

  const paused = session.pauseNextMe();
  session.queueMeResponse(page, 'deferred');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await paused.started;

  const privateContent = page.getByTestId('private-content');
  await expect(privateContent).toHaveAttribute('aria-hidden', 'true');
  await expect(privateContent).toBeHidden();
  await expect(page.getByRole('status').filter({ visible: true }).last()).toContainText(
    'Verifying session'
  );

  session.releaseDeferredMe();
  await paused.releasePromise;
  await expect(privateContent).toHaveAttribute('aria-hidden', 'false');
  await expect(page.getByText('Account A private task').first()).toBeVisible();
});
