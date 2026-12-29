import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { MockSession, createMockTask } from '../support/mock-session';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import { observePrivateContentVisibility } from '../support/session';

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
  deletedAt: string | null;
  checklist: ChecklistItem[];
};

type HeldLifecycle = 'archive' | 'restore' | 'trash';

type ApiControls = {
  task: Task;
  createdTask: Task | null;
  createRequests: number;
  holdNextTaskList: ((resume: () => void) => void) | null;
  failNextTaskDetail: boolean;
  holdNextCreate: ((resume: () => void) => void) | null;
  failNextCompletion: boolean;
  holdNextCompletion: ((resume: () => void) => void) | null;
  failNextTaskCompletion: boolean;
  holdNextTaskCompletion: ((resume: () => void) => void) | null;
  holdNextTaskUpdate: ((resume: () => void) => void) | null;
  holdNextTagUpdate: ((resume: () => void) => void) | null;
  holdNextLifecycle: Record<HeldLifecycle, ((resume: () => void) => void) | null>;
  failNextLifecycle: Set<HeldLifecycle>;
  lifecycleRequests: HeldLifecycle[];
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
    createdTask: null,
    createRequests: 0,
    holdNextTaskList: null,
    failNextTaskDetail: false,
    holdNextCreate: null,
    failNextCompletion: false,
    holdNextCompletion: null,
    failNextTaskCompletion: false,
    holdNextTaskCompletion: null,
    holdNextTaskUpdate: null,
    holdNextTagUpdate: null,
    holdNextLifecycle: { archive: null, restore: null, trash: null },
    failNextLifecycle: new Set(),
    lifecycleRequests: [],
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
      if (controls.holdNextTaskList) {
        const hold = controls.holdNextTaskList;
        controls.holdNextTaskList = null;
        await new Promise<void>((resume) => hold(resume));
      }
      const { description: _, deletedAt: __, checklist: ___, ...summary } = controls.task;
      let createdSummary: TaskSummary | null = null;
      if (controls.createdTask) {
        const {
          description: _createdDescription,
          deletedAt: _createdDeletedAt,
          checklist: _createdChecklist,
          ...created
        } = controls.createdTask;
        createdSummary = created;
      }
      await respond({
        items: [
          ...(controls.task.deletedAt === null ? [summary] : []),
          ...(controls.createdTask?.deletedAt === null && createdSummary ? [createdSummary] : []),
        ],
      });
      return;
    }
    if (path === '/tasks' && method === 'POST') {
      controls.createRequests += 1;
      if (controls.holdNextCreate) {
        const hold = controls.holdNextCreate;
        controls.holdNextCreate = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      const body = route.request().postDataJSON() as { title: string };
      controls.createdTask = {
        ...controls.task,
        id: 2,
        key: 'TASK-2',
        title: body.title,
        priority: null,
        dueDate: null,
        completedAt: null,
        archivedAt: null,
        deletedAt: null,
        checklist: [],
        updatedAt: new Date().toISOString(),
      };
      await respond(controls.createdTask, 201);
      return;
    }
    const requestedTaskId = path.match(/^\/tasks\/(\d+)$/)?.[1];
    if (requestedTaskId && method === 'GET') {
      if (controls.failNextTaskDetail) {
        controls.failNextTaskDetail = false;
        await respond({ message: 'Task detail unavailable' }, 500);
        return;
      }
      const requested = Number(requestedTaskId) === 1 ? controls.task : controls.createdTask;
      if (!requested || requested.deletedAt !== null) {
        await respond({}, 404);
        return;
      }
      await respond(requested);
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

    const lifecycleOperation = path.match(/^\/tasks\/1\/(archive|restore)$/)?.[1] as
      'archive' | 'restore' | undefined;
    const lifecycleAction: HeldLifecycle | null =
      lifecycleOperation ?? (path === '/tasks/1' && method === 'DELETE' ? 'trash' : null);
    if (
      lifecycleAction &&
      ((lifecycleAction === 'trash' && method === 'DELETE') ||
        (lifecycleAction !== 'trash' && method === 'POST'))
    ) {
      controls.lifecycleRequests.push(lifecycleAction);
      const hold = controls.holdNextLifecycle[lifecycleAction];
      if (hold) {
        controls.holdNextLifecycle[lifecycleAction] = null;
        await new Promise<void>((resolve) => hold(resolve));
      }
      if (controls.failNextLifecycle.delete(lifecycleAction)) {
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if (lifecycleAction === 'archive') {
        controls.task = { ...controls.task, archivedAt: new Date().toISOString() };
      } else if (lifecycleAction === 'restore') {
        controls.task = { ...controls.task, archivedAt: null };
      } else if (lifecycleAction === 'trash') {
        controls.task = { ...controls.task, deletedAt: new Date().toISOString() };
        await route.fulfill({ status: 204 });
        return;
      }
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

async function shiftTabUntilFocused(page: Page, target: Locator, step: string): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < 80 && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Shift+Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, { step: `${step} after Shift+Tab ${tabStop + 1}` });
  }
  expect(reached, `${step}: Shift+Tab reaches the target`).toBe(true);
  await expect(target).toBeFocused();
}

test(
  'creates one Task on a held double Enter and focuses its title when details load',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(addTask).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the mocked Task list before create',
      allowBodyFocus: true,
    });
    await pressAndExpectFocus(page, 'Enter', title, {
      target: addTask,
      step: 'after opening the mocked create form',
    });
    await expectUiInvariants(page, { step: 'after opening the mocked create form' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextCreate = (resume) => {
      release = resume;
      markStarted?.();
    };
    const createdTitle = 'Held create focus target';
    await page.keyboard.type(createdTitle);
    await title.press('Enter');
    await started;
    try {
      const createPending = page.getByRole('button', { name: 'Creating…', exact: true });
      await expect(title).toHaveAttribute('readonly', '');
      await expect(createPending).toHaveAttribute('aria-disabled', 'true');
      await expect(createPending).toHaveJSProperty('disabled', false);
      await pressAndExpectFocus(page, 'Enter', title, {
        target: title,
        step: 'after the second Enter during a held create',
      });
      await expect(controls.createRequests).toBe(1);
      await expectUiInvariants(page, { step: 'while the create request is held' });
    } finally {
      release?.();
    }

    const titleRead = page.getByRole('button', {
      name: `Task title: ${createdTitle}`,
      exact: true,
    });
    await expect(titleRead).toBeFocused();
    await expectUiInvariants(page, { step: 'after the held create and Task detail load' });
  }
);

test(
  'BUG-144.21 waits for the Task list before focusing a row after an in-app return with a failed detail request',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    let releaseList: (() => void) | undefined;
    let signalListHeld: () => void = () => {};
    const listHeld = new Promise<void>((resolve) => {
      signalListHeld = resolve;
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks?task=1');
    await expect(
      page.getByRole('button', { name: 'Task title: Checklist focus task', exact: true })
    ).toBeVisible();

    await page.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    const homeHeading = page.getByRole('heading', {
      name: /^Good (morning|afternoon|evening), task-focus$/,
    });
    await expect(homeHeading).toBeVisible();
    await page.reload();
    await expect(homeHeading).toBeVisible();

    controls.holdNextTaskList = (resume) => {
      releaseList = resume;
      signalListHeld();
    };
    controls.failNextTaskDetail = true;

    try {
      await page.goBack();
      await expect(page).toHaveURL(/\/tasks\?task=1$/);
      await listHeld;

      await expect(page.getByRole('alert')).toBeVisible();
      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await expect(close).toBeVisible();
      await expect(close).not.toBeFocused();
      await expect(controls.failNextTaskDetail).toBe(false);

      if (!releaseList) throw new Error('The Task list request should still be held.');
      releaseList();
      releaseList = undefined;

      const rowOpener = page.locator('[data-task-row="1"] [data-task-open]');
      await expect(rowOpener).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after the list settles with a visible row for the failed Task detail',
      });
    } finally {
      releaseList?.();
    }
  }
);

test(
  'does not steal focus after the user moves on during a held create',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await pressAndExpectFocus(page, 'Enter', title, {
      target: addTask,
      step: 'after opening create before moving focus',
    });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextCreate = (resume) => {
      release = resume;
      markStarted?.();
    };
    await page.keyboard.type('Create while focus moves');
    await title.press('Enter');
    await started;

    const close = page.getByRole('button', { name: 'Close create task', exact: true });
    await pressAndExpectFocus(page, 'Shift+Tab', close, {
      target: title,
      step: 'after moving from Title to Close create task',
    });
    await shiftTabUntilFocused(page, addTask, 'moving back to Add a task to Active');
    await expectUiInvariants(page, { step: 'after moving focus during the held create' });

    try {
      release?.();
      await expect(
        page.getByRole('button', { name: 'Task title: Create while focus moves', exact: true })
      ).toBeVisible();
      await expect(addTask).toBeFocused();
      await expectUiInvariants(page, { step: 'after create resolves after focus moved on' });
    } finally {
      release?.();
    }
  }
);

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

test(
  'keeps an Undo notice focused while pending and sends one restore request',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    const row = page.locator('[data-task-row="1"]');
    const opener = row.getByRole('button', { name: /^Open Checklist focus task/ });
    const moreActions = row.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const sectionToggle = page.getByRole('button', {
      name: 'Collapse Active section',
      exact: true,
    });

    await opener.focus();
    await pressAndExpectFocus(page, 'Tab', moreActions, {
      target: opener,
      step: 'after focusing the mocked Task row before archive',
    });
    await pressAndExpectFocus(page, 'Enter', archive, {
      target: moreActions,
      step: 'after opening the mocked Task action menu',
    });
    await pressAndExpectFocus(page, 'Enter', sectionToggle, {
      target: archive,
      step: 'after archiving the mocked Task',
    });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.restore = (resume) => {
      release = resume;
      markStarted?.();
    };
    const undo = page.getByRole('button', { name: 'Undo TASK-1 archive', exact: true });
    await undo.focus();
    await pressAndExpectFocus(page, 'Enter', undo, {
      target: undo,
      step: 'while the mocked Undo request is pending',
    });
    await started;
    try {
      await expect(undo).toHaveAttribute('aria-disabled', 'true');
      await expect(undo).toHaveJSProperty('disabled', false);
      await expect(undo).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', undo, {
        target: undo,
        step: 'after pressing Undo a second time while it is pending',
      });
      expect(controls.lifecycleRequests.filter((action) => action === 'restore')).toHaveLength(1);
    } finally {
      release?.();
    }

    await expect(opener).toBeVisible();
    await expect(opener).toBeFocused();
    await expectUiInvariants(page, { step: 'after the mocked Task was restored from its notice' });
  }
);

test(
  'keeps Retry undo focused after a second failed restore',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    const row = page.locator('[data-task-row="1"]');
    const opener = row.getByRole('button', { name: /^Open Checklist focus task/ });
    const moreActions = row.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const sectionToggle = page.getByRole('button', {
      name: 'Collapse Active section',
      exact: true,
    });

    await opener.focus();
    await pressAndExpectFocus(page, 'Tab', moreActions, { target: opener });
    await pressAndExpectFocus(page, 'Enter', archive, { target: moreActions });
    await pressAndExpectFocus(page, 'Enter', sectionToggle, { target: archive });

    controls.failNextLifecycle.add('restore');
    const undo = page.getByRole('button', { name: 'Undo TASK-1 archive', exact: true });
    await undo.focus();
    await pressAndExpectFocus(page, 'Enter', undo, { target: undo });
    const retry = page.getByRole('button', { name: 'Retry undo for TASK-1', exact: true });
    await expect(retry).toBeVisible();
    await pressAndExpectFocus(page, 'Tab', retry, { target: undo });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.restore = (resume) => {
      release = resume;
      markStarted?.();
    };
    controls.failNextLifecycle.add('restore');
    await pressAndExpectFocus(page, 'Enter', retry, { target: retry });
    await started;
    try {
      await expect(retry).toHaveAttribute('aria-disabled', 'true');
      await expect(retry).toHaveJSProperty('disabled', false);
      await expect(retry).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', retry, { target: retry });
      expect(controls.lifecycleRequests.filter((action) => action === 'restore')).toHaveLength(2);
    } finally {
      release?.();
    }

    await expect(retry).toBeFocused();
    await expectUiInvariants(page, { step: 'after the second mocked Undo retry failed' });
  }
);

test(
  'moves focus from a successful Retry delete to the replacement Undo notice',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    const row = page.locator('[data-task-row="1"]');
    const opener = row.getByRole('button', { name: /^Open Checklist focus task/ });
    const moreActions = row.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const trash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    const dialog = page.getByRole('alertdialog');
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    const confirm = dialog.getByRole('button', { name: /^(Move to Trash|Moving…)/ });
    controls.failNextLifecycle.add('trash');

    await opener.focus();
    await pressAndExpectFocus(page, 'Tab', moreActions, { target: opener });
    await pressAndExpectFocus(page, 'Enter', archive, { target: moreActions });
    await pressAndExpectFocus(page, 'ArrowDown', trash, { target: archive });
    await pressAndExpectFocus(page, 'Enter', cancel, { target: trash });
    await pressAndExpectFocus(page, 'Tab', confirm, { target: cancel });
    await pressAndExpectFocus(page, 'Enter', confirm, { target: confirm });
    await expect(dialog).toBeVisible();
    await pressAndExpectFocus(page, 'Escape', moreActions, {
      target: confirm,
      step: 'after closing the failed mocked Trash confirmation',
    });
    await expect(dialog).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Retry delete for TASK-1', exact: true });
    await expect(retry).toBeVisible();

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.trash = (resume) => {
      release = resume;
      markStarted?.();
    };
    await retry.focus();
    await pressAndExpectFocus(page, 'Enter', retry, { target: retry });
    await started;
    try {
      await expect(retry).toHaveAttribute('aria-disabled', 'true');
      await expect(retry).toHaveJSProperty('disabled', false);
      await pressAndExpectFocus(page, 'Enter', retry, { target: retry });
      expect(controls.lifecycleRequests.filter((action) => action === 'trash')).toHaveLength(2);
    } finally {
      release?.();
    }

    const undo = page.getByRole('button', { name: 'Undo TASK-1 delete', exact: true });
    await expect(undo).toBeFocused();
    await expectUiInvariants(page, { step: 'after Retry delete replaced its notice with Undo' });
  }
);

test('keeps the row offset through open and close session checks and restores scrollTop', async ({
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
  const measureRowOffset = async () =>
    row.evaluate((element) => {
      const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
      if (!pane) throw new Error('Task row is not inside the list pane.');
      return element.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    });
  await row.focus();
  await expectUiInvariants(page, { step: 'after focusing a lower mocked Task row' });
  const startingScrollTop = await listPane.evaluate((element) => element.scrollTop);
  const rowOffset = await measureRowOffset();

  const opening = session.pauseNextMe();
  session.queueMeResponse(page, 'deferred');
  await pressAndExpectFocus(page, 'Enter', row, {
    target: row,
    step: 'while opening a Task with /users/me held',
  });
  await opening.started;
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  expect(Math.abs((await measureRowOffset()) - rowOffset)).toBeLessThanOrEqual(2);
  await expectUiInvariants(page, { step: 'while the Task open session check is held' });
  session.releaseDeferredMe();
  await opening.releasePromise;
  await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(Math.abs((await measureRowOffset()) - rowOffset)).toBeLessThanOrEqual(2);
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
  expect(Math.abs((await measureRowOffset()) - rowOffset)).toBeLessThanOrEqual(2);
  await expectUiInvariants(page, { step: 'while the Task close session check is held' });
  session.releaseDeferredMe();
  await closing.releasePromise;
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  expect(Math.abs((await measureRowOffset()) - rowOffset)).toBeLessThanOrEqual(2);
  await expect
    .poll(() => listPane.evaluate((element) => element.scrollTop))
    .toBe(startingScrollTop);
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

test(
  'BUG-144.65 keeps private content exposed and Task typing usable during a held return check',
  { tag: ['@BUG-144.65'] },
  async ({ page }) => {
    const session = new MockSession();
    await session.install(page);
    await page.goto('/tasks?task=41');
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Account A private task').first()).toBeVisible();
    await expect(page.getByText('account-a@example.com')).toBeVisible();
    const titleRead = page.getByRole('button', {
      name: 'Task title: Account A private task',
      exact: true,
    });
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await titleRead.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: titleRead,
      step: 'opening the Task title editor before the held return check',
    });
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );

    const paused = session.pauseNextMe();
    session.queueMeResponse(page, 'deferred');
    const finishVisibilityTrace = await observePrivateContentVisibility(page);
    const responseSeen = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/users/me'
    );
    let canReleaseSessionCheck = false;
    let sessionCheckReleased = false;
    const releaseSessionCheck = () => {
      if (canReleaseSessionCheck && !sessionCheckReleased) {
        sessionCheckReleased = true;
        session.releaseDeferredMe();
      }
    };
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await paused.started;
      canReleaseSessionCheck = true;

      const privateContent = page.getByTestId('private-content');
      await expect(privateContent).not.toHaveAttribute('aria-hidden', 'true');
      await expect(privateContent).not.toHaveAttribute('inert');
      await expect(titleInput).toBeFocused();
      await page.keyboard.type('during return');
      await expect(titleInput).toHaveValue('Before during return');
      await expectUiInvariants(page, { step: 'while the quiet Task return check is held' });

      releaseSessionCheck();
      await paused.releasePromise;
      expect((await responseSeen).status()).toBe(200);
      expect(await finishVisibilityTrace()).toBe(false);
      await expect(titleInput).toHaveValue('Before during return');
      await expect(page.getByText('Account A private task').first()).toBeVisible();
    } finally {
      releaseSessionCheck();
    }
  }
);

test(
  'keeps row Archive focused while pending and does not steal focus after the user moves on',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');

    const more = page.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    await more.focus();
    await expectUiInvariants(page, { step: 'after focusing mocked More actions before Archive' });
    await pressAndExpectFocus(page, 'Enter', archive, {
      target: more,
      step: 'after opening the mocked Archive menu',
    });
    await expectUiInvariants(page, { step: 'after opening the mocked Archive menu' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.archive = (resume) => {
      release = resume;
      markStarted?.();
    };
    await pressAndExpectFocus(page, 'Enter', more, {
      target: archive,
      step: 'while mocked row Archive is pending',
    });
    await started;
    try {
      await expect(more).toHaveAttribute('aria-disabled', 'true');
      await expect(more).toHaveJSProperty('disabled', false);
      await expect(more).toBeFocused();
      await expectUiInvariants(page, { step: 'while mocked row Archive is pending' });

      const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
      await addTask.focus();
      await expectUiInvariants(page, { step: 'after moving away from pending row Archive' });
    } finally {
      release?.();
    }

    await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Add a task to Active…', exact: true })
    ).toBeFocused();
    await expectUiInvariants(page, { step: 'after the held row Archive finishes' });
  }
);

test(
  'keeps row More actions focused through a failed lifecycle save and its Retry',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    controls.failNextLifecycle.add('archive');

    const more = page.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    await more.focus();
    await pressAndExpectFocus(page, 'Enter', archive, {
      target: more,
      step: 'after opening the row Archive menu for failure coverage',
    });
    await expectUiInvariants(page, {
      step: 'after opening the row Archive menu for failure coverage',
    });
    await pressAndExpectFocus(page, 'Enter', more, {
      target: archive,
      step: 'after the row Archive request fails',
    });
    await expect(page.getByRole('alert')).toContainText(/couldn't archive this task/i);
    await expectUiInvariants(page, { step: 'after the failed row Archive request' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.archive = (resume) => {
      release = resume;
      markStarted?.();
    };
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await pressAndExpectFocus(page, 'Enter', more, {
      target: retry,
      step: 'after activating the row lifecycle Retry',
    });
    await started;
    try {
      await expect(more).toHaveAttribute('aria-disabled', 'true');
      await expect(more).toHaveJSProperty('disabled', false);
      await expect(more).toBeFocused();
      await expectUiInvariants(page, { step: 'while the row lifecycle Retry is pending' });
    } finally {
      release?.();
    }

    await expect(
      page.getByRole('button', { name: 'Collapse Active section', exact: true })
    ).toBeFocused();
    await expectUiInvariants(page, { step: 'after the row lifecycle Retry succeeds' });
  }
);

test(
  'keeps row Restore focused while pending and ignores a second activation',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    controls.task = { ...controls.task, archivedAt: '2026-10-20T11:00:00Z' };
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks');
    await page.waitForLoadState('networkidle');
    const archivedSwitch = page.getByRole('switch', { name: 'Archived tasks', exact: true });
    await pressAndExpectFocus(page, 'Space', archivedSwitch, {
      target: archivedSwitch,
      step: 'after showing the mocked Archived section',
    });
    await expectUiInvariants(page, { step: 'after showing the mocked Archived section' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.restore = (resume) => {
      release = resume;
      markStarted?.();
    };
    const more = page.getByRole('button', { name: 'More actions for TASK-1', exact: true });
    const restore = page.getByRole('menuitem', { name: 'Restore', exact: true });
    await more.focus();
    await expectUiInvariants(page, { step: 'after focusing mocked More actions before Restore' });
    await pressAndExpectFocus(page, 'Enter', restore, {
      target: more,
      step: 'after opening the mocked Restore menu',
    });
    await expectUiInvariants(page, { step: 'after opening the mocked Restore menu' });
    await pressAndExpectFocus(page, 'Enter', more, {
      target: restore,
      step: 'while row Restore is pending',
    });
    await started;
    try {
      await expect(more).toHaveAttribute('aria-disabled', 'true');
      await expect(more).toHaveJSProperty('disabled', false);
      await expect(more).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', more, {
        target: more,
        step: 'after a second activation while row Restore is pending',
      });
      expect(controls.lifecycleRequests).toEqual(['restore']);
      await expectUiInvariants(page, { step: 'while mocked row Restore is pending' });
    } finally {
      release?.();
    }

    const restoredRow = page.locator('[data-task-row="1"] [data-task-open]');
    await expect(restoredRow).toBeVisible();
    await expect(restoredRow).toBeFocused();
    await expectUiInvariants(page, { step: 'after mocked row Restore succeeds' });
  }
);

test(
  'keeps panel Archive and Restore focused while their saves are pending',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks?task=1');
    await page.waitForLoadState('networkidle');
    const archiveOrRestore = page.getByRole('button', {
      name: /^(Archive task|Restore task)$/,
    });
    await expect(archiveOrRestore).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the mocked panel lifecycle Task',
      allowBodyFocus: true,
    });

    let releaseArchive: (() => void) | undefined;
    let markArchiveStarted: (() => void) | undefined;
    const archiveStarted = new Promise<void>((resolve) => {
      markArchiveStarted = resolve;
    });
    controls.holdNextLifecycle.archive = (resume) => {
      releaseArchive = resume;
      markArchiveStarted?.();
    };
    await archiveOrRestore.focus();
    await expectUiInvariants(page, { step: 'after focusing panel Archive' });
    await pressAndExpectFocus(page, 'Enter', archiveOrRestore, {
      target: archiveOrRestore,
      step: 'while panel Archive is pending',
    });
    await archiveStarted;
    try {
      await expect(archiveOrRestore).toHaveAttribute('aria-disabled', 'true');
      await expect(archiveOrRestore).toHaveJSProperty('disabled', false);
      await expect(archiveOrRestore).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', archiveOrRestore, {
        target: archiveOrRestore,
        step: 'after a second activation while panel Archive is pending',
      });
      expect(controls.lifecycleRequests).toEqual(['archive']);
      await expectUiInvariants(page, { step: 'while panel Archive is pending' });
    } finally {
      releaseArchive?.();
    }
    await expect(page.getByRole('button', { name: 'Restore task', exact: true })).toBeFocused();

    let releaseRestore: (() => void) | undefined;
    let markRestoreStarted: (() => void) | undefined;
    const restoreStarted = new Promise<void>((resolve) => {
      markRestoreStarted = resolve;
    });
    controls.holdNextLifecycle.restore = (resume) => {
      releaseRestore = resume;
      markRestoreStarted?.();
    };
    const restore = page.getByRole('button', { name: 'Restore task', exact: true });
    await pressAndExpectFocus(page, 'Enter', restore, {
      target: restore,
      step: 'while panel Restore is pending',
    });
    await restoreStarted;
    try {
      await expect(restore).toHaveAttribute('aria-disabled', 'true');
      await expect(restore).toHaveJSProperty('disabled', false);
      await expect(restore).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', restore, {
        target: restore,
        step: 'after a second activation while panel Restore is pending',
      });
      expect(controls.lifecycleRequests).toEqual(['archive', 'restore']);
      await expectUiInvariants(page, { step: 'while panel Restore is pending' });
    } finally {
      releaseRestore?.();
    }
    await expect(page.getByRole('button', { name: 'Archive task', exact: true })).toBeFocused();
  }
);

test(
  'keeps the Trash confirm button focused during a held panel delete',
  { tag: ['@BUG-144.15'] },
  async ({ page }) => {
    const controls = await installTaskApi(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tasks?task=1');
    await page.waitForLoadState('networkidle');
    const trash = page.getByRole('button', { name: 'Move to Trash', exact: true });
    await trash.focus();
    await expectUiInvariants(page, { step: 'after focusing panel Move to Trash' });

    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    controls.holdNextLifecycle.trash = (resume) => {
      release = resume;
      markStarted?.();
    };
    const cancel = page.getByRole('alertdialog').getByRole('button', {
      name: 'Cancel',
      exact: true,
    });
    await pressAndExpectFocus(page, 'Enter', cancel, {
      target: trash,
      step: 'after opening the mocked panel Trash dialog',
    });
    const confirm = page.getByRole('alertdialog').getByRole('button', {
      name: /^(Move to Trash|Moving…)$/,
    });
    await pressAndExpectFocus(page, 'Tab', confirm, {
      target: cancel,
      step: 'after reaching mocked panel Trash confirmation',
    });
    await pressAndExpectFocus(page, 'Enter', confirm, {
      target: confirm,
      step: 'while the mocked panel Trash save is pending',
    });
    await started;
    try {
      await expect(confirm).toHaveAttribute('aria-disabled', 'true');
      await expect(confirm).toHaveJSProperty('disabled', false);
      await expect(confirm).toBeFocused();
      await pressAndExpectFocus(page, 'Enter', confirm, {
        target: confirm,
        step: 'after a second activation while panel Trash is pending',
      });
      expect(controls.lifecycleRequests).toEqual(['trash']);
      await expectUiInvariants(page, { step: 'while the mocked panel Trash save is pending' });
    } finally {
      release?.();
    }
    await expect(
      page.getByRole('button', { name: 'Collapse Active section', exact: true })
    ).toBeFocused();
    await expectUiInvariants(page, { step: 'after mocked panel Trash closes the panel' });
  }
);
