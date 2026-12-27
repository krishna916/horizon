import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import type { CreatedTask } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { taskOpenerName, waitForTaskDetailOverlay } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

const openCloseViewports = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 600 },
  { width: 1280, height: 900 },
] as const;

const scrollViewports = [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function press(
  page: Page,
  key: string,
  expected: Locator,
  target: Locator,
  step: string
): Promise<void> {
  await pressAndExpectFocus(page, key, expected, { target, step });
  await expectUiInvariants(page, { step });
}

async function tabUntilFocused(page: Page, target: Locator, step: string): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < 80 && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, { step: `${step} after Tab ${tabStop + 1}` });
  }
  expect(reached, `${step}: Tab reaches the Task row`).toBe(true);
  await expect(target).toBeFocused();
}

async function shiftTabUntilFocused(page: Page, target: Locator, step: string): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < 80 && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Shift+Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, { step: `${step} after Shift+Tab ${tabStop + 1}` });
  }
  expect(reached, `${step}: Shift+Tab reaches the notice action`).toBe(true);
  await expect(target).toBeFocused();
}

async function expectFullyVisibleIn(
  target: Locator,
  scrollportSelector: string,
  step: string
): Promise<void> {
  await expect
    .poll(
      () =>
        target.evaluate((element, selector) => {
          const scrollport = document.querySelector<HTMLElement>(selector);
          if (!scrollport) return false;
          const scrollportRect = scrollport.getBoundingClientRect();
          const elementRect = element.getBoundingClientRect();
          const top = scrollportRect.top + scrollport.clientTop + 4;
          const bottom = scrollportRect.top + scrollport.clientTop + scrollport.clientHeight - 4;
          return elementRect.top >= top && elementRect.bottom <= bottom;
        }, scrollportSelector),
      { message: `${step}: focused control is fully visible with outline room` }
    )
    .toBe(true);
}

async function measureRowInList(row: Locator): Promise<{ offset: number; roomBelow: number }> {
  return row.evaluate((element) => {
    const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
    if (!pane) throw new Error('Task row is not inside the list pane.');
    const rowRect = element.getBoundingClientRect();
    const paneRect = pane.getBoundingClientRect();
    return {
      offset: rowRect.top - paneRect.top + pane.scrollTop,
      roomBelow: paneRect.top + pane.clientTop + pane.clientHeight - rowRect.bottom,
    };
  });
}

async function measureRowScreenTopAfterTwoFrames(row: Locator): Promise<number> {
  return row.evaluate(async (element) => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return element.getBoundingClientRect().top;
  });
}

async function measureRowTopInPaneAfterTwoFrames(row: Locator): Promise<number> {
  return row.evaluate(async (element) => {
    const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
    if (!pane) throw new Error('Task row is not inside the list pane.');
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return element.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  });
}

/** Wheels the list pane to about its middle without moving focus (focusing Sort scrolls to the top). */
async function scrollPaneToMiddleByWheel(page: Page): Promise<void> {
  const pane = page.getByTestId('task-list-pane');
  const box = await pane.boundingBox();
  if (!box) throw new Error('The list pane has no box.');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 700);
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
}

async function firstFullyVisibleTaskOpener(page: Page): Promise<Locator> {
  const taskId = await page.locator('[data-testid="task-list-pane"]').evaluate((paneElement) => {
    const pane = paneElement as HTMLElement;
    const paneRect = pane.getBoundingClientRect();
    const top = paneRect.top + pane.clientTop;
    const bottom = top + pane.clientHeight;
    const row = Array.from(pane.querySelectorAll<HTMLElement>('[data-task-row]')).find(
      (candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.top >= top && rect.bottom <= bottom;
      }
    );
    return row?.dataset.taskRow ?? null;
  });
  if (!taskId) throw new Error('The list pane has no fully visible Task row.');
  return page.locator(`[data-task-row="${taskId}"] [data-task-open]`);
}

async function placeRowAtPaneOffset(row: Locator, offset: number): Promise<void> {
  await row.evaluate((element, desiredOffset) => {
    const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
    if (!pane) throw new Error('Task row is not inside the list pane.');
    const paneTop = pane.getBoundingClientRect().top + pane.clientTop;
    pane.scrollTop += element.getBoundingClientRect().top - paneTop - desiredOffset;
  }, offset);
}

function expectRowTopToStayWithinTwoPixels(actual: number, expected: number, step: string): void {
  expect(
    Math.abs(actual - expected),
    `${step}: Task row top moves at most 2px`
  ).toBeLessThanOrEqual(2);
}

async function expectListPaneAtLeast60Percent(page: Page, step: string): Promise<void> {
  const ratio = await page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>('[data-testid="tasks-route-frame"]');
    const pane = document.querySelector<HTMLElement>('[data-testid="task-list-pane"]');
    if (!frame || !pane || frame.clientHeight === 0) return 0;
    return pane.clientHeight / frame.clientHeight;
  });
  expect(ratio, `${step}: Task list pane keeps at least 60% of the frame`).toBeGreaterThanOrEqual(
    0.6
  );
}

function taskOpenButton(page: Page, task: { key: string; title: string }): Locator {
  return page.getByRole('button', { name: taskOpenerName(task) });
}

function taskTitleReadButton(page: Page, title: string): Locator {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

for (const viewport of openCloseViewports) {
  test(
    `opens and closes a Task without losing focus at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task open focus ${viewport.width}`),
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Task list at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
      await addTask.focus();
      await expectUiInvariants(page, {
        step: `after setting a known starting focus at ${viewport.width}x${viewport.height}`,
      });
      await tabUntilFocused(
        page,
        row,
        `reaching the Task row at ${viewport.width}x${viewport.height}`
      );
      const title = taskTitleReadButton(page, task.title);
      const openTarget = viewport.width < 845 ? title : row;
      await press(
        page,
        'Enter',
        openTarget,
        row,
        `after opening the Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      await expectUiInvariants(page, {
        step: `after the Task details loaded at ${viewport.width}x${viewport.height}`,
      });

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Enter',
        row,
        close,
        `after closing the Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(/\/tasks$/);
      await expectUiInvariants(page, {
        step: `after returning to the Task list at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `closes a deep-linked Task to its row at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Deep-linked Task close focus') });
      await page.setViewportSize(viewport);
      await page.goto(`/tasks?task=${task.id}`);
      await waitForTaskDetailOverlay(page);
      const rowTarget = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      const title = taskTitleReadButton(page, task.title);
      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await expect(title).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a deep-linked Task at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });
      if (viewport.width < 845) await expect(title).toBeFocused();

      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Enter',
        rowTarget,
        close,
        `after closing a deep-linked Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page).toHaveURL(/\/tasks$/);

      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expect(row).toBeFocused();
      await expectUiInvariants(page, {
        step: `after returning from the deep-linked Task at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `@BUG-144.25 Complete Anyway focuses the ${viewport.width < 845 ? 'panel' : 'row'} checkbox while saving`,
    { tag: ['@BUG-144.25'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Complete Anyway focus ${viewport.width}`),
        checklist: [{ title: uniqueTitle('Unfinished item') }],
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Task for Complete Anyway at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      const title = taskTitleReadButton(page, task.title);
      const openTarget = viewport.width < 845 ? title : row;
      await row.focus();
      await expectUiInvariants(page, {
        step: `after focusing the Task row for Complete Anyway at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Enter',
        openTarget,
        row,
        `after opening the Task for Complete Anyway at ${viewport.width}x${viewport.height}`
      );
      if (viewport.width < 845) await waitForTaskDetailOverlay(page);

      const checkbox =
        viewport.width < 845
          ? page.getByRole('dialog').locator('[data-task-completion-toggle]')
          : page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const cancel = page.getByRole('button', { name: 'Cancel completion', exact: true });
      const completeAnyway = page.getByRole('button', { name: 'Complete Anyway', exact: true });
      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the ${viewport.width < 845 ? 'panel' : 'row'} completion checkbox`,
      });
      await press(
        page,
        'Space',
        cancel,
        checkbox,
        `after opening the ${viewport.width < 845 ? 'panel' : 'row'} completion dialog`
      );
      await press(page, 'Tab', completeAnyway, cancel, 'after moving to Complete Anyway');

      const held = await holdRequest(page, new RegExp(`/api/v1/tasks/${task.id}/complete$`));
      try {
        await press(
          page,
          'Enter',
          checkbox,
          completeAnyway,
          `after confirming completion at ${viewport.width}x${viewport.height}`
        );
        await held.seen;
        await expect(checkbox).toBeFocused();
        await expect(checkbox).toHaveAttribute('aria-checked', 'true');
        await expectUiInvariants(page, {
          step: `while Complete Anyway is saving at ${viewport.width}x${viewport.height}`,
        });
      } finally {
        held.released();
      }
      await expect(checkbox).toHaveAttribute('aria-checked', 'true');
      await expectUiInvariants(page, {
        step: `after Complete Anyway finishes at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

test(
  '@BUG-144.26 keeps the create Due date focused and unchanged while the request is held',
  { tag: ['@BUG-144.26'] },
  async ({ api, page }) => {
    void api;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    await expect(addTask).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the Create due date scenario',
      allowBodyFocus: true,
    });
    const createTitle = uniqueTitle('Held create due date');
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await press(page, 'Enter', title, addTask, 'after opening Create for the due date test');
    await title.fill(createTitle);
    await expectUiInvariants(page, { step: 'after entering the Task title for the due date test' });
    const dueDate = page.locator('#task-create-due-date');
    await dueDate.fill('2026-12-30');
    await expectUiInvariants(page, { step: 'after entering the Task due date' });

    const held = await holdRequest(page, '**/api/v1/tasks');
    try {
      await press(page, 'Enter', dueDate, dueDate, 'after submitting from the Task due date');
      await held.seen;
      await expect(dueDate).toHaveAttribute('readonly', '');
      await expect(dueDate).toHaveJSProperty('disabled', false);
      const value = await dueDate.inputValue();
      const dateBox = await dueDate.boundingBox();
      if (!dateBox) throw new Error('Expected the Task due date input to be visible');
      await dueDate.click({ position: { x: dateBox.width - 8, y: dateBox.height / 2 } });
      await expect(dueDate).toBeFocused();
      await expectUiInvariants(page, { step: 'after trying the held Task date picker' });
      await press(
        page,
        'Alt+ArrowDown',
        dueDate,
        dueDate,
        'after trying to open the held Task date picker'
      );
      await press(
        page,
        'ArrowUp',
        dueDate,
        dueDate,
        'after trying to change the held Task due date'
      );
      await expect(dueDate).toHaveValue(value);
    } finally {
      held.released();
    }
    const createdTitle = taskTitleReadButton(page, createTitle);
    await expect(createdTitle).toBeVisible();
    await expect(createdTitle).toBeFocused();
    await expectUiInvariants(page, { step: 'after the held Create with a Task due date finishes' });
  }
);

test(
  '@BUG-144.26 keeps the checklist draft due date focused and unchanged while the request is held',
  { tag: ['@BUG-144.26'] },
  async ({ api, page }) => {
    void api;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    await expect(addTask).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the checklist draft due date scenario',
      allowBodyFocus: true,
    });
    const createTitle = uniqueTitle('Held checklist draft due date');
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    await press(page, 'Enter', title, addTask, 'after opening Create for the checklist date test');
    await title.fill(createTitle);
    await expectUiInvariants(page, { step: 'after entering the Task title for checklist date' });

    const addChecklistItem = page.getByRole('button', {
      name: 'Add checklist draft item',
      exact: true,
    });
    const itemTitle = page.getByRole('textbox', { name: 'Checklist item 1 title', exact: true });
    await addChecklistItem.focus();
    await expectUiInvariants(page, { step: 'after focusing Add checklist draft item' });
    await press(page, 'Enter', itemTitle, addChecklistItem, 'after adding a checklist draft item');
    await itemTitle.fill(uniqueTitle('Held checklist draft item'));
    await expectUiInvariants(page, { step: 'after entering the checklist draft title' });

    const dueDate = page.getByLabel('Checklist item 1 due date');
    await dueDate.fill('2026-12-31');
    await expectUiInvariants(page, { step: 'after entering the checklist draft due date' });
    const held = await holdRequest(page, '**/api/v1/tasks');
    try {
      await press(
        page,
        'Enter',
        dueDate,
        dueDate,
        'after submitting from the checklist draft date'
      );
      await held.seen;
      await expect(dueDate).toHaveAttribute('readonly', '');
      await expect(dueDate).toHaveJSProperty('disabled', false);
      const value = await dueDate.inputValue();
      const dateBox = await dueDate.boundingBox();
      if (!dateBox) throw new Error('Expected the checklist draft due date input to be visible');
      await dueDate.click({ position: { x: dateBox.width - 8, y: dateBox.height / 2 } });
      await expect(dueDate).toBeFocused();
      await expectUiInvariants(page, { step: 'after trying the held checklist date picker' });
      await press(
        page,
        'Alt+ArrowDown',
        dueDate,
        dueDate,
        'after trying to open the held checklist date picker'
      );
      await press(
        page,
        'ArrowUp',
        dueDate,
        dueDate,
        'after trying to change the held checklist draft due date'
      );
      await expect(dueDate).toHaveValue(value);
    } finally {
      held.released();
    }
    const createdTitle = taskTitleReadButton(page, createTitle);
    await expect(createdTitle).toBeVisible();
    await expect(createdTitle).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after the held Create with a checklist draft due date finishes',
    });
  }
);

for (const viewport of [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps the Task list usable as notices pile up at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.13'] },
    async ({ api, page }) => {
      const tasks: Array<{ id: number; key: string; title: string }> = [];
      for (let index = 1; index <= 8; index += 1) {
        tasks.push(await api.createTask({ title: uniqueTitle(`Notice overflow ${index}`) }));
      }
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      await page.setViewportSize(viewport);
      await page.goto('/tasks');

      const active = page.getByRole('region', { name: 'Active', exact: true });
      const rows = active.locator('[data-task-row]');
      await expect(rows).toHaveCount(8);
      await expectUiInvariants(page, {
        step: `after loading notice overflow Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      let currentIds = await rows.evaluateAll((elements) =>
        elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
      );
      const archived: Array<{ id: number; key: string; title: string }> = [];
      let focusedRow: Locator | null = null;

      for (let index = 0; index < 8; index += 1) {
        const taskId = currentIds[0];
        if (taskId === undefined) throw new Error('Expected another Task to archive.');
        const task = taskById.get(taskId);
        if (!task) throw new Error(`The Task ${taskId} was not seeded by this test.`);
        const row = page.locator(`[data-task-row="${task.id}"]`);
        const more = row.getByRole('button', {
          name: `More actions for ${task.key}`,
          exact: true,
        });
        const archiveItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
        if (focusedRow) {
          await press(
            page,
            'Tab',
            more,
            focusedRow,
            `after reaching More actions for archive ${index + 1}`
          );
        } else {
          await more.focus();
          await expectUiInvariants(page, {
            step: `after focusing More actions for archive ${index + 1}`,
          });
        }

        await press(
          page,
          'Enter',
          archiveItem,
          more,
          `after opening the Archive menu for notice ${index + 1}`
        );

        const neighbourId = currentIds[1];
        const neighbour =
          neighbourId === undefined
            ? page.getByRole('button', { name: 'Collapse Active section', exact: true })
            : page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);
        await press(
          page,
          'Enter',
          neighbour,
          archiveItem,
          `after archiving Task ${index + 1} at ${viewport.width}x${viewport.height}`
        );
        await expect(rows).toHaveCount(7 - index);
        await expect(neighbour).toBeFocused();
        await expectFullyVisibleIn(
          neighbour,
          '[data-testid="task-list-pane"]',
          `after archive ${index + 1}`
        );

        archived.push(task);
        const newestUndo = page.getByRole('button', {
          name: `Undo ${task.key} archive`,
          exact: true,
        });
        await expect(newestUndo).toBeVisible();
        await expectFullyVisibleIn(newestUndo, '[aria-label="Task updates"]', 'newest Undo');
        await expectListPaneAtLeast60Percent(page, `after archive ${index + 1}`);
        focusedRow = neighbourId === undefined ? null : neighbour;
        currentIds = currentIds.slice(1);
      }

      const firstTask = archived[0];
      if (!firstTask) throw new Error('The first archived Task was not recorded.');
      const firstUndo = page.getByRole('button', {
        name: `Undo ${firstTask.key} archive`,
        exact: true,
      });
      await shiftTabUntilFocused(page, firstUndo, 'reaching the first notice Undo');
      let previousAction = firstUndo;
      for (let index = 0; index < archived.length; index += 1) {
        const task = archived[index];
        if (!task) throw new Error(`Notice ${index + 1} was not recorded.`);
        const undo = page.getByRole('button', { name: `Undo ${task.key} archive`, exact: true });
        const dismiss = page.getByRole('button', {
          name: `Dismiss ${task.key} notice`,
          exact: true,
        });
        if (index > 0) {
          await press(page, 'Tab', undo, previousAction, `after tabbing to Undo ${task.key}`);
        } else {
          await expect(undo).toBeFocused();
        }
        await expectFullyVisibleIn(undo, '[aria-label="Task updates"]', `Undo ${task.key}`);
        await press(
          page,
          'Tab',
          dismiss,
          undo,
          index === archived.length - 1
            ? 'after tabbing from the last notice Undo to its Dismiss'
            : `after tabbing to Dismiss ${task.key}`
        );
        await expectFullyVisibleIn(dismiss, '[aria-label="Task updates"]', `Dismiss ${task.key}`);
        previousAction = dismiss;
      }

      const newestTask = archived[7];
      if (!newestTask) throw new Error('The newest archived Task was not recorded.');
      const newestDismiss = page.getByRole('button', {
        name: `Dismiss ${newestTask.key} notice`,
        exact: true,
      });
      const newestUndo = page.getByRole('button', {
        name: `Undo ${newestTask.key} archive`,
        exact: true,
      });
      await press(page, 'Shift+Tab', newestUndo, newestDismiss, 'after returning to newest Undo');
      const restoredRow = page.locator(`[data-task-row="${newestTask.id}"] [data-task-open]`);
      await press(page, 'Enter', restoredRow, newestUndo, 'after undoing the newest Task notice');
      await expect(restoredRow).toBeVisible();
      await expectFullyVisibleIn(restoredRow, '[data-testid="task-list-pane"]', 'restored Task');

      const middleTask = archived[3];
      const nextTask = archived[4];
      if (!middleTask || !nextTask) throw new Error('The middle notice pair is missing.');
      const middleDismiss = page.getByRole('button', {
        name: `Dismiss ${middleTask.key} notice`,
        exact: true,
      });
      const nextDismiss = page.getByRole('button', {
        name: `Dismiss ${nextTask.key} notice`,
        exact: true,
      });
      await shiftTabUntilFocused(page, middleDismiss, 'reaching the middle notice Dismiss');
      await expectFullyVisibleIn(middleDismiss, '[aria-label="Task updates"]', 'middle Dismiss');
      await press(
        page,
        'Enter',
        nextDismiss,
        middleDismiss,
        'after dismissing the middle Task notice'
      );
      await expect(nextDismiss).toBeFocused();
      await expectFullyVisibleIn(nextDismiss, '[aria-label="Task updates"]', 'next Dismiss');
    }
  );
}

test(
  'sends notice Undo to All Tasks when the restored section is collapsed',
  { tag: ['@BUG-144.13'] },
  async ({ api, page }) => {
    const target = await api.createTask({ title: uniqueTitle('Collapsed notice target') });
    const neighbourTask = await api.createTask({
      title: uniqueTitle('Collapsed notice neighbour'),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = taskOpenButton(page, target);
    const neighbour = taskOpenButton(page, neighbourTask);
    const moreActions = page.getByRole('button', {
      name: `More actions for ${target.key}`,
      exact: true,
    });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const collapse = page.getByRole('button', { name: 'Collapse Active section', exact: true });
    const expand = page.getByRole('button', { name: 'Expand Active section', exact: true });
    const undo = page.getByRole('button', { name: `Undo ${target.key} archive`, exact: true });
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await expect(row).toBeVisible();
    await expect(neighbour).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading the Tasks for collapsed notice Undo',
      allowBodyFocus: true,
    });

    await row.focus();
    await press(page, 'Tab', moreActions, row, 'after reaching the target Task actions');
    await press(page, 'Enter', archive, moreActions, 'after opening the target Task menu');
    await press(page, 'Enter', neighbour, archive, 'after archiving the notice target');
    await collapse.focus();
    await press(page, 'Enter', expand, collapse, 'after collapsing the Active section');
    await shiftTabUntilFocused(page, undo, 'reaching Undo for the collapsed Task');
    await press(page, 'Enter', heading, undo, 'after undoing into the collapsed section');

    await expect(row).toHaveCount(0);
    await expect(heading).toBeFocused();
  }
);

test(
  'returns full-page notice Undo focus to the Task title',
  { tag: ['@BUG-144.13'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Full-page notice Undo') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const titleRead = taskTitleReadButton(page, task.title);
    await expect(titleRead).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading a Task for full-page notice Undo',
      allowBodyFocus: true,
    });

    const archive = page.getByRole('button', { name: 'Archive task', exact: true });
    const restore = page.getByRole('button', { name: 'Restore task', exact: true });
    await archive.focus();
    await press(page, 'Enter', restore, archive, 'after archiving from the full Task page');
    const undo = page.getByRole('button', { name: `Undo ${task.key} archive`, exact: true });
    await shiftTabUntilFocused(page, undo, 'reaching Undo on the full Task page');
    await press(page, 'Enter', titleRead, undo, 'after undoing from the full Task page');
    await expect(titleRead).toBeFocused();
  }
);

test(
  'moves Dismiss focus through neighbouring notices and back to All Tasks',
  { tag: ['@BUG-144.13'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 3; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Dismiss notice ${index}`) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
    await expect(activeRows).toHaveCount(3);
    const taskIds = await activeRows.evaluateAll((rows) =>
      rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
    );
    const tasksInListOrder = taskIds.map((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Missing created Task ${taskId}`);
      return task;
    });

    for (const task of tasksInListOrder) {
      const currentIds = await activeRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const currentIndex = currentIds.indexOf(task.id);
      const neighbourId = currentIds[currentIndex + 1] ?? currentIds[currentIndex - 1];
      const expected = neighbourId
        ? page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`)
        : page.getByRole('button', { name: 'Collapse Active section', exact: true });
      const row = taskOpenButton(page, task);
      const moreActions = page.getByRole('button', {
        name: `More actions for ${task.key}`,
        exact: true,
      });
      const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await row.focus();
      await press(page, 'Tab', moreActions, row, `after reaching ${task.key} actions for Dismiss`);
      await press(
        page,
        'Enter',
        archive,
        moreActions,
        `after opening ${task.key}'s menu for Dismiss`
      );
      await press(page, 'Enter', expected, archive, `after archiving ${task.key} for Dismiss`);
    }

    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    await addTask.focus();
    const firstDismiss = page.getByRole('button', {
      name: `Dismiss ${tasksInListOrder[0]?.key} notice`,
      exact: true,
    });
    const secondDismiss = page.getByRole('button', {
      name: `Dismiss ${tasksInListOrder[1]?.key} notice`,
      exact: true,
    });
    const thirdUndo = page.getByRole('button', {
      name: `Undo ${tasksInListOrder[2]?.key} archive`,
      exact: true,
    });
    const thirdDismiss = page.getByRole('button', {
      name: `Dismiss ${tasksInListOrder[2]?.key} notice`,
      exact: true,
    });
    await shiftTabUntilFocused(page, firstDismiss, 'reaching the first Dismiss notice');
    await press(page, 'Enter', secondDismiss, firstDismiss, 'after dismissing the first notice');
    await press(page, 'Tab', thirdUndo, secondDismiss, 'after reaching the last notice Undo');
    await press(page, 'Tab', thirdDismiss, thirdUndo, 'after reaching the last notice Dismiss');
    await press(page, 'Enter', secondDismiss, thirdDismiss, 'after dismissing the last notice');
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await press(page, 'Enter', heading, secondDismiss, 'after dismissing the remaining notice');
    await expect(heading).toBeFocused();
  }
);

test(
  'BUG-144.28 dismisses the last notice to the first visible Task without moving the list',
  { tag: ['@BUG-144.28'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 30; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Last notice row ${index}`) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const pane = page.getByTestId('task-list-pane');
    const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
    await expect(activeRows).toHaveCount(30);
    await expectUiInvariants(page, {
      step: 'after loading thirty Tasks for last-notice focus',
      allowBodyFocus: true,
    });

    const orderedIds = await activeRows.evaluateAll((rows) =>
      rows.map((element) => Number((element as HTMLElement).dataset.taskRow))
    );
    const archivedId = orderedIds[orderedIds.length - 1];
    const neighbourId = orderedIds[orderedIds.length - 2];
    const archivedTask = tasks.find((candidate) => candidate.id === archivedId);
    if (!archivedTask || neighbourId === undefined) {
      throw new Error('The bottom Task and its neighbour were not created.');
    }
    const row = page.locator(`[data-task-row="${archivedTask.id}"]`);
    const more = row.getByRole('button', {
      name: `More actions for ${archivedTask.key}`,
      exact: true,
    });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    await more.focus();
    await expectUiInvariants(page, { step: 'after focusing the last-notice archive row' });
    await press(page, 'Enter', archive, more, 'after opening the last-notice Archive menu');
    const neighbour = page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);
    await press(page, 'Enter', neighbour, archive, 'after archiving the last-notice Task');
    await expect(row).toHaveCount(0);

    const paneBox = await pane.boundingBox();
    if (!paneBox) throw new Error('The Task list pane is not visible.');
    await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + paneBox.height / 2);
    // Focusing the archived Task's neighbour left the list scrolled to its end, and the pane
    // grows when the notice goes, which would clamp an end-of-list scrollTop. Wheel up to mid-list.
    await page.mouse.wheel(0, -800);
    await expect
      .poll(() =>
        pane.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)
      )
      .toBeGreaterThan(400);
    await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const firstVisible = await firstFullyVisibleTaskOpener(page);
    const listScrollTop = await pane.evaluate((element) => element.scrollTop);
    const firstVisibleTop = await measureRowTopInPaneAfterTwoFrames(firstVisible);
    const dismiss = page.getByRole('button', {
      name: `Dismiss ${archivedTask.key} notice`,
      exact: true,
    });
    await dismiss.focus();
    await expectUiInvariants(page, { step: 'after focusing the last Task notice Dismiss' });
    await press(page, 'Enter', firstVisible, dismiss, 'after dismissing the last Task notice');
    await expect(firstVisible).toBeFocused();
    await expectFullyVisibleIn(
      firstVisible,
      '[data-testid="task-list-pane"]',
      'last notice target'
    );
    expect(await pane.evaluate((element) => element.scrollTop)).toBe(listScrollTop);
    expectRowTopToStayWithinTwoPixels(
      await measureRowTopInPaneAfterTwoFrames(firstVisible),
      firstVisibleTop,
      'dismissing the last notice'
    );
  }
);

test(
  'BUG-144.28 closing an archived middle Task keeps the first visible row in place',
  { tag: ['@BUG-144.28'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 30; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Archived panel row ${index}`) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
    await expect(activeRows).toHaveCount(30);
    const orderedIds = await activeRows.evaluateAll((rows) =>
      rows.map((element) => Number((element as HTMLElement).dataset.taskRow))
    );
    const task = tasks.find((candidate) => candidate.id === orderedIds[15]);
    if (!task) throw new Error('The panel Task was not created.');
    const row = taskOpenButton(page, task);
    await row.focus();
    await expectUiInvariants(page, { step: 'after focusing the archived panel Task row' });
    await press(page, 'Enter', row, row, 'after opening the Task panel that will archive itself');
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();

    const archive = page.getByRole('button', { name: 'Archive task', exact: true });
    await archive.focus();
    // The same control keeps focus; once the archive lands its name flips to "Restore task".
    const archiveOrRestore = page.getByRole('button', { name: /^(Archive|Restore) task$/ });
    await press(
      page,
      'Enter',
      archiveOrRestore,
      archive,
      'after archiving the open Task from its panel'
    );
    await expect(page.locator(`[data-task-row="${task.id}"]`)).toHaveCount(0);
    const firstVisible = await firstFullyVisibleTaskOpener(page);
    const firstVisibleTop = await measureRowScreenTopAfterTwoFrames(firstVisible);
    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await close.focus();
    await expectUiInvariants(page, { step: 'after focusing Close on the archived Task panel' });
    await press(page, 'Enter', firstVisible, close, 'after closing the archived Task panel');
    await expect(firstVisible).toBeFocused();
    await expectFullyVisibleIn(
      firstVisible,
      '[data-testid="task-list-pane"]',
      'archived panel close'
    );
    expectRowTopToStayWithinTwoPixels(
      await measureRowScreenTopAfterTwoFrames(firstVisible),
      firstVisibleTop,
      'closing the archived Task panel'
    );
  }
);

test(
  'BUG-144.28 closing an invalid Task panel keeps the first visible row in place',
  { tag: ['@BUG-144.28'] },
  async ({ api, page }) => {
    for (let index = 1; index <= 30; index += 1) {
      await api.createTask({ title: uniqueTitle(`Invalid panel focus neighbour ${index}`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks?task=abc');
    const pane = page.getByTestId('task-list-pane');
    await expect(page.locator('[data-task-section="Active"] [data-task-row]')).toHaveCount(30);
    await pane.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 2;
    });
    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await expect(close).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after loading an invalid Task panel',
      allowBodyFocus: true,
    });
    const firstVisible = await firstFullyVisibleTaskOpener(page);
    const firstVisibleTop = await measureRowScreenTopAfterTwoFrames(firstVisible);
    await close.focus();
    await expectUiInvariants(page, { step: 'after focusing Close on the invalid Task panel' });
    await press(page, 'Enter', firstVisible, close, 'after closing an invalid Task panel');
    await expect(firstVisible).toBeFocused();
    await expectFullyVisibleIn(
      firstVisible,
      '[data-testid="task-list-pane"]',
      'invalid panel close'
    );
    expectRowTopToStayWithinTwoPixels(
      await measureRowScreenTopAfterTwoFrames(firstVisible),
      firstVisibleTop,
      'closing the invalid Task panel'
    );
  }
);

test(
  'BUG-144.28 a second held archive skips the first removed neighbour',
  { tag: ['@BUG-144.28'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (const title of ['First archive neighbour', 'Middle slow archive', 'Last slow archive']) {
      tasks.push(await api.createTask({ title: uniqueTitle(title) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
    await expect(activeRows).toHaveCount(3);
    await expectUiInvariants(page, {
      step: 'after loading adjacent Tasks for held archive fallbacks',
      allowBodyFocus: true,
    });

    const orderedIds = await activeRows.evaluateAll((elements) =>
      elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
    );
    const firstId = orderedIds[0];
    const middleId = orderedIds[1];
    const lastId = orderedIds[2];
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    const firstTask = firstId === undefined ? undefined : tasksById.get(firstId);
    const middleTask = middleId === undefined ? undefined : tasksById.get(middleId);
    const lastTask = lastId === undefined ? undefined : tasksById.get(lastId);
    if (!firstTask || !middleTask || !lastTask) {
      throw new Error('The two held archive actions need three adjacent Tasks.');
    }

    const middleRow = page.locator(`[data-task-row="${middleTask.id}"]`);
    const lastRow = page.locator(`[data-task-row="${lastTask.id}"]`);
    const firstOpen = page.locator(`[data-task-row="${firstTask.id}"] [data-task-open]`);
    const middleMore = middleRow.getByRole('button', {
      name: `More actions for ${middleTask.key}`,
      exact: true,
    });
    const lastMore = lastRow.getByRole('button', {
      name: `More actions for ${lastTask.key}`,
      exact: true,
    });
    const archiveItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const middleHeld = await holdRequest(
      page,
      new RegExp(`/api/v1/tasks/${middleTask.id}/archive$`)
    );
    const lastHeld = await holdRequest(page, new RegExp(`/api/v1/tasks/${lastTask.id}/archive$`));

    try {
      await middleMore.focus();
      await press(page, 'Enter', archiveItem, middleMore, 'after opening the middle Archive menu');
      await press(page, 'Enter', middleMore, archiveItem, 'while the middle archive is held');
      await middleHeld.seen;

      await lastMore.focus();
      await expectUiInvariants(page, { step: 'after focusing the last adjacent Task' });
      await press(page, 'Enter', archiveItem, lastMore, 'after opening the last Archive menu');
      await press(page, 'Enter', lastMore, archiveItem, 'while the last archive is held');
      await lastHeld.seen;

      middleHeld.released();
      await expect(middleRow).toHaveCount(0);
      await expect(lastMore).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after the first held archive leaves the last action focused',
      });

      lastHeld.released();
      await expect(lastRow).toHaveCount(0);
      await expect(firstOpen).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after the second held archive skips the removed neighbour',
      });
    } finally {
      middleHeld.released();
      lastHeld.released();
    }
  }
);

test(
  'BUG-144.29 browser Back keeps Sort focused and preserves the list position',
  { tag: ['@BUG-144.29'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 30; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Browser Back Sort row ${index}`) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const pane = page.getByTestId('task-list-pane');
    await expect(page.locator('[data-task-section="Active"] [data-task-row]')).toHaveCount(30);
    await expectUiInvariants(page, {
      step: 'after loading thirty Tasks for browser Back with Sort focused',
      allowBodyFocus: true,
    });
    await pane.evaluate((element) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
    });
    const row = await firstFullyVisibleTaskOpener(page);
    await row.focus();
    await press(page, 'Enter', row, row, 'after opening the Task before moving to Sort');
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
    await shiftTabUntilFocused(page, sort, 'reaching Sort while the Task panel is open');
    await scrollPaneToMiddleByWheel(page);
    const visibleRow = await firstFullyVisibleTaskOpener(page);
    const visibleRowTop = await measureRowTopInPaneAfterTwoFrames(visibleRow);

    await page.goBack();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(sort).toBeFocused();
    expectRowTopToStayWithinTwoPixels(
      await measureRowTopInPaneAfterTwoFrames(visibleRow),
      visibleRowTop,
      'browser Back with Sort focused'
    );
    await expectUiInvariants(page, { step: 'after browser Back with Sort focused' });
  }
);

test(
  'BUG-144.29 browser Back from Create keeps Sort focused and the list in place',
  { tag: ['@BUG-144.29'] },
  async ({ api, page }) => {
    for (let index = 1; index <= 30; index += 1) {
      await api.createTask({ title: uniqueTitle(`Create Back Sort row ${index}`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const pane = page.getByTestId('task-list-pane');
    await expect(page.locator('[data-task-section="Active"] [data-task-row]')).toHaveCount(30);
    await pane.evaluate((element) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
    });
    const opener = page.locator('[data-task-create-opener]');
    await opener.focus();
    await press(
      page,
      'Enter',
      page.getByRole('textbox', { name: 'Title', exact: true }),
      opener,
      'after opening Create before moving to Sort'
    );
    const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
    await sort.focus();
    await expect(sort).toBeFocused();
    await scrollPaneToMiddleByWheel(page);
    const visibleRow = await firstFullyVisibleTaskOpener(page);
    const visibleRowTop = await measureRowTopInPaneAfterTwoFrames(visibleRow);

    await page.goBack();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveCount(0);
    await expect(sort).toBeFocused();
    expectRowTopToStayWithinTwoPixels(
      await measureRowTopInPaneAfterTwoFrames(visibleRow),
      visibleRowTop,
      'browser Back from Create with Sort focused'
    );
    await expectUiInvariants(page, { step: 'after browser Back from Create with Sort focused' });
  }
);

test(
  'BUG-144.27 closing a deep-linked oldest Task overlay at 390x800 focuses its visible row',
  { tag: ['@BUG-144.27'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 25; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Deep link close row ${index}`) }));
    }
    const oldest = tasks[0];
    if (!oldest) throw new Error('The deep-link close test needs Tasks.');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/tasks?task=${oldest.id}`);
    await waitForTaskDetailOverlay(page);
    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await close.focus();
    await expectUiInvariants(page, { step: 'after focusing Close on the deep-linked overlay' });
    const row = taskOpenButton(page, oldest);
    await press(page, 'Enter', row, close, 'after closing the deep-linked oldest Task overlay');
    await expectFullyVisibleIn(row, '[data-testid="task-list-pane"]', 'deep-link close target');
  }
);

test(
  'BUG-144.29 closing after a resize across overlay width restores the Task row without scrolling',
  { tag: ['@BUG-144.29'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Resize overlay close target') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = taskOpenButton(page, task);
    await expectUiInvariants(page, {
      step: 'after loading a Task for the overlay resize close',
      allowBodyFocus: true,
    });
    await row.focus();
    await press(page, 'Enter', row, row, 'after opening the Task before resizing');
    await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
    const title = taskTitleReadButton(page, task.title);
    await title.focus();
    await expect(title).toBeFocused();

    await page.setViewportSize({ width: 390, height: 800 });
    await waitForTaskDetailOverlay(page);
    await expect(title).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after resizing the open Task into the overlay layout',
    });
    await press(page, 'Escape', row, title, 'after closing the resized Task overlay with Escape');
    await expectFullyVisibleIn(row, '[data-testid="task-list-pane"]', 'resized Task close target');
  }
);

test(
  'BUG-144.30 a held archive does not reveal its off-screen control after a real wheel scroll',
  { tag: ['@BUG-144.30'] },
  async ({ api, page }) => {
    const tasks: CreatedTask[] = [];
    for (let index = 1; index <= 30; index += 1) {
      tasks.push(
        await api.createTask({
          title: uniqueTitle(`Held archive wheel ${index} ${'Long title '.repeat(16)}`),
        })
      );
    }
    for (let index = 1; index <= 12; index += 1) {
      const completedTask = await api.createTask({
        title: uniqueTitle(`Completed wheel ${index}`),
      });
      await api.completeTask(completedTask.id);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
    await expect(activeRows).toHaveCount(30);
    await expectUiInvariants(page, {
      step: 'after loading Tasks for the held archive wheel',
      allowBodyFocus: true,
    });
    const historySwitch = page.getByRole('switch', { name: 'Completed history', exact: true });
    await historySwitch.focus();
    await press(page, 'Space', historySwitch, historySwitch, 'after showing Completed history');
    await expect(page.locator('[data-task-section="Completed"] [data-task-row]')).toHaveCount(12);
    await expectUiInvariants(page, {
      step: 'after showing Completed history for the held archive',
    });

    const orderedIds = await activeRows.evaluateAll((elements) =>
      elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
    );
    const taskId = orderedIds[orderedIds.length - 1];
    const neighbourId = orderedIds[orderedIds.length - 2];
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (!task || neighbourId === undefined) throw new Error('The held archive needs a neighbour.');
    const row = page.locator(`[data-task-row="${task.id}"]`);
    const more = row.getByRole('button', {
      name: `More actions for ${task.key}`,
      exact: true,
    });
    const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
    const neighbour = page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);
    const pane = page.getByTestId('task-list-pane');
    await pane.evaluate((element, rowId) => {
      const target = element.querySelector<HTMLElement>(`[data-task-row="${rowId}"]`);
      if (!target) throw new Error('The held archive row is not in the Task list pane.');
      const paneTop = element.getBoundingClientRect().top + element.clientTop;
      element.scrollTop += target.getBoundingClientRect().top - paneTop - 10;
    }, task.id);
    await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expectFullyVisibleIn(more, '[data-testid="task-list-pane"]', 'held archive control');
    const rowHeight = await row.evaluate((element) => element.getBoundingClientRect().height);
    expect(rowHeight).toBeGreaterThan(70);
    const held = await holdRequest(page, new RegExp(`/api/v1/tasks/${task.id}/archive$`));
    try {
      await more.focus();
      await press(page, 'Enter', archive, more, 'after opening the held Archive menu');
      await press(page, 'Enter', more, archive, 'while the held archive starts');
      await held.seen;
      const paneBox = await pane.boundingBox();
      if (!paneBox) throw new Error('The Task list pane is not visible.');
      await page.mouse.move(paneBox.x + paneBox.width / 2, paneBox.y + paneBox.height / 2);
      await page.mouse.wheel(0, 300);
      await expectUiInvariants(page, {
        step: 'after wheeling the held Archive control out of view',
      });
      const controlIsOutsidePane = await more.evaluate((element) => {
        const paneElement = element.closest('[data-testid="task-list-pane"]');
        if (!(paneElement instanceof HTMLElement)) return false;
        const paneRect = paneElement.getBoundingClientRect();
        const top = paneRect.top + paneElement.clientTop;
        const bottom = top + paneElement.clientHeight;
        const rect = element.getBoundingClientRect();
        return rect.bottom <= top || rect.top >= bottom;
      });
      expect(controlIsOutsidePane).toBe(true);
      const rowIsOutsidePane = await row.evaluate((element) => {
        const paneElement = element.closest('[data-testid="task-list-pane"]');
        if (!(paneElement instanceof HTMLElement)) return false;
        const paneRect = paneElement.getBoundingClientRect();
        const paneTop = paneRect.top + paneElement.clientTop;
        const paneBottom = paneTop + paneElement.clientHeight;
        const rect = element.getBoundingClientRect();
        return rect.bottom <= paneTop || rect.top >= paneBottom;
      });
      expect(rowIsOutsidePane).toBe(true);
      const visibleRow = await firstFullyVisibleTaskOpener(page);
      const visibleRowTop = await measureRowTopInPaneAfterTwoFrames(visibleRow);

      held.released();
      await expect(neighbour).toBeFocused();
      expectRowTopToStayWithinTwoPixels(
        await measureRowTopInPaneAfterTwoFrames(visibleRow),
        visibleRowTop,
        'finishing Archive after scrolling its control away'
      );
      await expectUiInvariants(page, {
        step: 'after the held archive finishes after scrolling away',
      });
    } finally {
      held.released();
    }
  }
);

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `browser Back restores Task row focus at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.8'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Task browser Back focus') });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = taskOpenButton(page, task);
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task for browser Back at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await row.focus();
      await expectUiInvariants(page, {
        step: `after focusing the Task row before open at ${viewport.width}x${viewport.height}`,
      });
      const title = taskTitleReadButton(page, task.title);
      await press(
        page,
        'Enter',
        viewport.width < 845 ? title : row,
        row,
        `after opening the Task before browser Back at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(/\/tasks$/);
      await expect(row).toBeVisible();
      await expect(row).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

test('keyboard opening Create task focuses Title at 390x800', async ({ owner, page }) => {
  void owner;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/tasks');
  const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await expect(addTask).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading Task list before opening Create task',
    allowBodyFocus: true,
  });

  await addTask.focus();
  await expectUiInvariants(page, { step: 'after focusing Add a task to Active' });
  await press(page, 'Enter', title, addTask, 'after opening Create task');
  await expect(page.getByRole('dialog', { name: 'Create task' })).toBeVisible();
  await expect(title).toBeFocused();
});

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus through Task creation at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.14', '@BUG-144.61'] },
    async ({ owner, page }) => {
      void owner;
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const addTask = page.getByRole('button', {
        name: 'Add a task to Active…',
        exact: true,
      });
      const title = page.getByRole('textbox', { name: 'Title', exact: true });
      const openCreate = async (step: string) => {
        await press(page, 'Enter', title, addTask, `${step}: opening Create task`);
        await expect(title).toBeVisible();
      };

      await expect(addTask).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Tasks list before Create at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await openCreate(`Cancel at ${viewport.width}x${viewport.height}`);
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      await tabUntilFocused(page, cancel, 'reaching Cancel in the create form');
      await press(page, 'Enter', addTask, cancel, 'after cancelling Create');

      await openCreate(`Close button at ${viewport.width}x${viewport.height}`);
      const close = page.getByRole('button', { name: 'Close create task', exact: true });
      await press(page, 'Shift+Tab', close, title, 'after reaching Close create task');
      await press(page, 'Enter', addTask, close, 'after closing Create from its panel button');

      await openCreate(`Escape at ${viewport.width}x${viewport.height}`);
      if (viewport.width === 390) {
        await press(page, 'Escape', addTask, title, 'after closing Create with Escape');
        await expect(title).not.toBeVisible();
      } else {
        await press(page, 'Escape', title, title, 'after Escape in the split Create form');
        await expect(title).toBeVisible();
      }

      if (viewport.width === 390) {
        await openCreate(`Escape with tag suggestions at ${viewport.width}x${viewport.height}`);
      }
      const tags = page.getByRole('combobox', { name: 'Add tags', exact: true });
      await tags.focus();
      await page.keyboard.type('escape check');
      await expect(page.getByRole('listbox', { name: 'Tag suggestions' })).toBeVisible();
      await expectUiInvariants(page, {
        step: `with create tag suggestions open at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Escape',
        tags,
        tags,
        `after Escape closes tag suggestions at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('listbox', { name: 'Tag suggestions' })).not.toBeVisible();
      await expect(title).toBeVisible();

      const closeAfterTagEscape = page.getByRole('button', {
        name: 'Close create task',
        exact: true,
      });
      await shiftTabUntilFocused(page, closeAfterTagEscape, 'reaching Close after tag Escape');
      await press(
        page,
        'Enter',
        addTask,
        closeAfterTagEscape,
        'after closing the Create form after tag Escape'
      );

      await openCreate(`browser Back at ${viewport.width}x${viewport.height}`);
      await page.goBack();
      await expect(page).toHaveURL(/\/tasks$/);
      await expect(addTask).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back closes Create at ${viewport.width}x${viewport.height}`,
      });

      await openCreate(`dirty guard at ${viewport.width}x${viewport.height}`);
      await page.keyboard.type(uniqueTitle('Unsaved create draft'));
      await expect(title).toHaveValue(/Unsaved create draft/);
      const closeDirty = page.getByRole('button', {
        name: 'Close create task',
        exact: true,
      });
      await press(
        page,
        'Shift+Tab',
        closeDirty,
        title,
        'after reaching Close create task for a dirty draft'
      );
      const keepEditing = page.getByRole('button', { name: 'Keep editing', exact: true });
      await press(
        page,
        'Enter',
        keepEditing,
        closeDirty,
        'after requesting to close a dirty create'
      );
      const discard = page.getByRole('button', { name: 'Discard draft', exact: true });
      await expect(discard).toBeVisible();
      await tabUntilFocused(page, discard, 'reaching Discard draft');
      await press(page, 'Enter', addTask, discard, 'after discarding the create draft');

      await openCreate(`submit at ${viewport.width}x${viewport.height}`);
      const newTitle = uniqueTitle(`Created through keyboard ${viewport.width}`);
      await page.keyboard.type(newTitle);
      const titleRead = taskTitleReadButton(page, newTitle);
      await press(page, 'Enter', titleRead, title, 'after creating the Task from Title');
      await expect(titleRead).toBeFocused();
      await expectUiInvariants(page, {
        step: `after creating a Task at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

for (const viewport of scrollViewports) {
  test(
    `keeps the Task list position when opening and closing at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.9'] },
    async ({ api, page }) => {
      await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          api.createTask({ title: uniqueTitle(`Scrollable Task ${index + 1}`) })
        )
      );
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const listPane = page.getByTestId('task-list-pane');
      const rows = page
        .getByRole('region', { name: 'Active' })
        .getByRole('button', { name: /^Open / });
      await expect(rows).toHaveCount(40);
      await expectUiInvariants(page, {
        step: `after loading 40 Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await listPane.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const row = rows.nth(35);
      await row.focus();
      await expectUiInvariants(page, {
        step: `after reaching a lower Task in the list at ${viewport.width}x${viewport.height}`,
      });
      const scrollTop = await listPane.evaluate((element) => element.scrollTop);
      expect(scrollTop).toBeGreaterThan(0);

      const selectedTitle = await row.locator('p').first().innerText();
      const title = taskTitleReadButton(page, selectedTitle);
      const openTarget = viewport.width < 845 ? title : row;
      await press(
        page,
        'Enter',
        openTarget,
        row,
        `after opening a lower Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      if (viewport.width < 845) {
        // Overlay mode keeps the list width fixed, so its scroll position must remain exact.
        await expect.poll(() => listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
      } else {
        // Split mode can scroll to keep the focused row visible after titles wrap.
        await expect(row).toBeFocused();
        // Visibility with outline room is the split-view position guarantee.
        await expectFullyVisibleIn(
          row,
          '[data-testid="task-list-pane"]',
          'lower Task after opening'
        );
      }
      await expectUiInvariants(page, {
        step: `after the lower Task details loaded at ${viewport.width}x${viewport.height}`,
      });

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      await close.focus();
      await expectUiInvariants(page, {
        step: `after focusing Close task details for the scrolled Task at ${viewport.width}x${viewport.height}`,
      });
      await press(page, 'Enter', row, close, 'after closing the scrolled Task');
      if (viewport.width < 845) {
        // Overlay mode leaves the list geometry unchanged after the panel closes.
        await expect.poll(() => listPane.evaluate((element) => element.scrollTop)).toBe(scrollTop);
      } else {
        // Split mode may retain a corrected scroll position after the list widens.
        await expect(row).toBeFocused();
        // The restored row must still have room for its focus outline.
        await expectFullyVisibleIn(
          row,
          '[data-testid="task-list-pane"]',
          'lower Task after closing'
        );
      }
      await expectUiInvariants(page, {
        step: `after returning to the scrolled Task list at ${viewport.width}x${viewport.height}`,
      });
    }
  );
}

test(
  'keeps the middle row offset and returns scrollTop after a split Task opens and closes',
  { tag: ['@BUG-144.8', '@BUG-144.9'] },
  async ({ api, page }) => {
    const shortTitleSuffix = randomUUID().slice(0, 6);
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        api.createTask({ title: `S${index + 1}-${shortTitleSuffix}` })
      )
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const rows = page
      .getByRole('region', { name: 'Active', exact: true })
      .getByRole('button', { name: /^Open / });
    await expect(rows).toHaveCount(40);

    await listPane.evaluate((element) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
    });
    const middleRow = rows.nth(20);
    await middleRow.focus();
    const startingScrollTop = await listPane.evaluate((element) => element.scrollTop);
    const screenTopBeforeOpen = await measureRowScreenTopAfterTwoFrames(middleRow);
    await expectUiInvariants(page, { step: 'after focusing a middle Task row' });
    await press(page, 'Enter', middleRow, middleRow, 'after opening a middle Task in split view');
    await expect(page.getByRole('button', { name: 'Open full page', exact: true })).toBeVisible();
    await expect(middleRow).toBeFocused();
    await expectFullyVisibleIn(middleRow, '[data-testid="task-list-pane"]', 'middle Task row');
    const screenTopAfterOpen = await measureRowScreenTopAfterTwoFrames(middleRow);
    expectRowTopToStayWithinTwoPixels(
      screenTopAfterOpen,
      screenTopBeforeOpen,
      'middle row offset after opening the split Task'
    );

    const close = page.getByRole('button', { name: 'Close task details', exact: true });
    await close.focus();
    await press(page, 'Enter', middleRow, close, 'after closing the middle Task panel');
    await expect(middleRow).toBeFocused();
    await expectFullyVisibleIn(
      middleRow,
      '[data-testid="task-list-pane"]',
      'middle Task after closing'
    );
    const screenTopAfterClose = await measureRowScreenTopAfterTwoFrames(middleRow);
    expectRowTopToStayWithinTwoPixels(
      screenTopAfterClose,
      screenTopBeforeOpen,
      'middle row offset after closing the split Task'
    );
    await expect
      .poll(() => listPane.evaluate((element) => element.scrollTop))
      .toBe(startingScrollTop);
  }
);

test(
  'keeps the focused row visible when a split Task makes long titles wrap',
  { tag: ['@BUG-144.8', '@BUG-144.9'] },
  async ({ api, page }) => {
    const longTitlePrefix = 'A long Task title that wraps when the list narrows '.repeat(2);
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        api.createTask({ title: `${longTitlePrefix}${index + 1}-${randomUUID().slice(0, 6)}` })
      )
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const rows = page
      .getByRole('region', { name: 'Active', exact: true })
      .getByRole('button', { name: /^Open / });
    await expect(rows).toHaveCount(40);

    const middleRow = rows.nth(20);
    await middleRow.evaluate((element) => {
      const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
      if (!pane) throw new Error('Task row is not inside the list pane.');
      const rowRect = element.getBoundingClientRect();
      const paneRect = pane.getBoundingClientRect();
      const rowOffset = rowRect.top - paneRect.top + pane.scrollTop;
      pane.scrollTop = Math.max(0, rowOffset - pane.clientHeight + rowRect.height + 20);
    });
    await middleRow.focus();
    await expectUiInvariants(page, { step: 'after focusing a long-title middle Task row' });
    await expectFullyVisibleIn(
      middleRow,
      '[data-testid="task-list-pane"]',
      'long-title Task before opening'
    );
    const positionBeforeOpen = await measureRowInList(middleRow);
    await press(
      page,
      'Enter',
      middleRow,
      middleRow,
      'after opening a long-title middle Task in split view'
    );
    await expect(page.getByRole('button', { name: 'Open full page', exact: true })).toBeVisible();
    await expect(middleRow).toBeFocused();
    const positionAfterOpen = await measureRowInList(middleRow);
    // Movement beyond the original clearance proves the titles above this row wrapped.
    expect(positionAfterOpen.offset - positionBeforeOpen.offset).toBeGreaterThan(
      positionBeforeOpen.roomBelow
    );
    await expectFullyVisibleIn(
      middleRow,
      '[data-testid="task-list-pane"]',
      'long-title Task after opening'
    );
    const closeLongTitleTask = page.getByRole('button', {
      name: 'Close task details',
      exact: true,
    });
    await closeLongTitleTask.focus();
    await press(
      page,
      'Enter',
      middleRow,
      closeLongTitleTask,
      'after closing the long-title middle Task panel'
    );
    await expect(middleRow).toBeFocused();
    await expectFullyVisibleIn(
      middleRow,
      '[data-testid="task-list-pane"]',
      'long-title Task after closing'
    );

    await listPane.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const lastRow = rows.nth(39);
    await lastRow.focus();
    await expectUiInvariants(page, { step: 'after focusing the last Task row at the list bottom' });
    await expectFullyVisibleIn(
      lastRow,
      '[data-testid="task-list-pane"]',
      'last Task before opening'
    );
    await press(page, 'Enter', lastRow, lastRow, 'after opening the last Task row in split view');
    await expect(page.getByRole('button', { name: 'Open full page', exact: true })).toBeVisible();
    await expect(lastRow).toBeFocused();
    await expectFullyVisibleIn(
      lastRow,
      '[data-testid="task-list-pane"]',
      'last Task after opening'
    );
  }
);

for (const width of [1280, 1440] as const) {
  test(
    `BUG-144.27 keeps middle and near-end row positions through panel and history changes at ${width}x900`,
    { tag: ['@BUG-144.27'] },
    async ({ api, page }) => {
      const titlePrefix =
        'A deliberately long Task title that fits the full list and wraps after the split panel opens ';
      await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          api.createTask({ title: `${titlePrefix}${index + 1}-${randomUUID().slice(0, 6)}` })
        )
      );
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/tasks');
      const rows = page
        .getByRole('region', { name: 'Active', exact: true })
        .getByRole('button', { name: /^Open / });
      await expect(rows).toHaveCount(30);
      await expectUiInvariants(page, {
        step: `after loading 30 long-title Tasks at ${width}x900`,
        allowBodyFocus: true,
      });

      const firstTitle = rows.first().locator('p').first();
      const firstTitleHeightBeforeOpen = await firstTitle.evaluate(
        (element) => element.getBoundingClientRect().height
      );
      const middleRow = rows.nth(15);
      await placeRowAtPaneOffset(middleRow, 160);
      await middleRow.focus();
      await expectFullyVisibleIn(middleRow, '[data-testid="task-list-pane"]', 'middle anchor row');
      const middleTopBeforeOpen = await measureRowScreenTopAfterTwoFrames(middleRow);
      await expectUiInvariants(page, { step: `after focusing a middle row at ${width}x900` });
      await press(
        page,
        'Enter',
        middleRow,
        middleRow,
        `after opening the middle Task at ${width}x900`
      );
      await expect(page.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
      expect(
        await firstTitle.evaluate((element) => element.getBoundingClientRect().height)
      ).toBeGreaterThan(firstTitleHeightBeforeOpen);
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(middleRow),
        middleTopBeforeOpen,
        `middle row after opening at ${width}x900`
      );

      const switchedRow = rows.nth(16);
      const switchedTopBeforeSelection = await measureRowScreenTopAfterTwoFrames(switchedRow);
      await switchedRow.focus();
      await press(
        page,
        'Enter',
        switchedRow,
        switchedRow,
        `after switching to another open Task at ${width}x900`
      );
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(switchedRow),
        switchedTopBeforeSelection,
        `selected row after switching Tasks at ${width}x900`
      );

      const close = page.getByRole('button', { name: 'Close task details', exact: true });
      const switchedTopBeforeClose = await measureRowScreenTopAfterTwoFrames(switchedRow);
      await close.focus();
      await press(
        page,
        'Enter',
        switchedRow,
        close,
        `after closing the switched Task at ${width}x900`
      );
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(switchedRow),
        switchedTopBeforeClose,
        `selected row after closing at ${width}x900`
      );

      await middleRow.focus();
      await press(
        page,
        'Enter',
        middleRow,
        middleRow,
        `after reopening the middle Task for history at ${width}x900`
      );
      const historyTopBeforeBack = await measureRowScreenTopAfterTwoFrames(middleRow);
      await page.goBack();
      await expect(page).toHaveURL(/\/tasks$/);
      await expect(middleRow).toBeFocused();
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(middleRow),
        historyTopBeforeBack,
        `middle row after browser Back at ${width}x900`
      );
      await expectUiInvariants(page, { step: `after browser Back at ${width}x900` });

      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=\\d+$`));
      await expect(middleRow).toBeFocused();
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(middleRow),
        historyTopBeforeBack,
        `middle row after browser Forward at ${width}x900`
      );
      await expectUiInvariants(page, { step: `after browser Forward at ${width}x900` });
      await page.goBack();
      await expect(page).toHaveURL(/\/tasks$/);

      if (width === 1280) {
        const scrolledRow = rows.nth(5);
        await placeRowAtPaneOffset(scrolledRow, 180);
        await scrolledRow.focus();
        await press(
          page,
          'Enter',
          scrolledRow,
          scrolledRow,
          'after opening a Task before the user scrolls the list'
        );
        const closeScrolledTask = page.getByRole('button', {
          name: 'Close task details',
          exact: true,
        });
        await closeScrolledTask.focus();
        const listPaneBox = await page.getByTestId('task-list-pane').boundingBox();
        if (!listPaneBox) throw new Error('Task list pane has no visible bounds.');
        await page.mouse.move(
          listPaneBox.x + listPaneBox.width / 2,
          listPaneBox.y + listPaneBox.height / 2
        );
        const listPane = page.getByTestId('task-list-pane');
        const scrollTopBeforeUserScroll = await listPane.evaluate((element) => element.scrollTop);
        await page.mouse.wheel(0, 500);
        await expect
          .poll(() => listPane.evaluate((element) => element.scrollTop))
          .toBeGreaterThan(scrollTopBeforeUserScroll);
        const visibleAnchorId = await listPane.evaluate((element) => {
          const paneTop = element.getBoundingClientRect().top + element.clientTop;
          const paneBottom = paneTop + element.clientHeight;
          return (
            Array.from(element.querySelectorAll<HTMLElement>('[data-task-row]')).find((row) => {
              const rect = row.getBoundingClientRect();
              return rect.top >= paneTop && rect.bottom <= paneBottom;
            })?.dataset.taskRow ?? null
          );
        });
        expect(visibleAnchorId).not.toBeNull();
        if (visibleAnchorId === null) throw new Error('No fully visible row after scrolling.');
        const visibleAnchor = page.locator(`[data-task-row="${visibleAnchorId}"]`);
        const visibleAnchorTop = await measureRowScreenTopAfterTwoFrames(visibleAnchor);
        await press(
          page,
          'Enter',
          scrolledRow,
          closeScrolledTask,
          'after closing the Task after the user scrolled the list'
        );
        // Closing reflows long titles; keep the user's visible row in place through that reflow.
        expectRowTopToStayWithinTwoPixels(
          await measureRowScreenTopAfterTwoFrames(visibleAnchor),
          visibleAnchorTop,
          'visible row after closing the Task the user scrolled away from'
        );
      }

      const nearEndRow = rows.nth(27);
      await nearEndRow.evaluate((element) => {
        const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
        if (!pane) throw new Error('Task row is not inside the list pane.');
        const paneRect = pane.getBoundingClientRect();
        const desiredTop = pane.clientHeight - element.getBoundingClientRect().height - 140;
        pane.scrollTop += element.getBoundingClientRect().top - paneRect.top - desiredTop;
      });
      await nearEndRow.focus();
      await expectFullyVisibleIn(
        nearEndRow,
        '[data-testid="task-list-pane"]',
        'near-end anchor row'
      );
      const nearEndTopBeforeOpen = await measureRowScreenTopAfterTwoFrames(nearEndRow);
      await expectUiInvariants(page, { step: `after focusing a near-end row at ${width}x900` });
      await press(
        page,
        'Enter',
        nearEndRow,
        nearEndRow,
        `after opening a near-end Task at ${width}x900`
      );
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(nearEndRow),
        nearEndTopBeforeOpen,
        `near-end row after opening at ${width}x900`
      );

      const closeNearEnd = page.getByRole('button', { name: 'Close task details', exact: true });
      const nearEndTopBeforeClose = await measureRowScreenTopAfterTwoFrames(nearEndRow);
      await closeNearEnd.focus();
      await press(
        page,
        'Enter',
        nearEndRow,
        closeNearEnd,
        `after closing a near-end Task at ${width}x900`
      );
      expectRowTopToStayWithinTwoPixels(
        await measureRowScreenTopAfterTwoFrames(nearEndRow),
        nearEndTopBeforeClose,
        `near-end row after closing at ${width}x900`
      );

      const partlyClippedRow = rows.nth(12);
      await placeRowAtPaneOffset(partlyClippedRow, -8);
      await partlyClippedRow.evaluate((element) => element.focus({ preventScroll: true }));
      await press(
        page,
        'Enter',
        partlyClippedRow,
        partlyClippedRow,
        `after opening a Task whose row began partly clipped at ${width}x900`
      );
      await expectFullyVisibleIn(
        partlyClippedRow,
        '[data-testid="task-list-pane"]',
        `partly clipped row after opening at ${width}x900`
      );
    }
  );
}

test(
  'BUG-144.27 keeps the first visible row in place when Create opens from a scrolled list',
  { tag: ['@BUG-144.27'] },
  async ({ api, page }) => {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        api.createTask({ title: `Create anchor Task ${index + 1}-${randomUUID().slice(0, 6)}` })
      )
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const rows = page
      .getByRole('region', { name: 'Active', exact: true })
      .getByRole('button', { name: /^Open / });
    const addTask = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    const title = page.getByRole('textbox', { name: 'Title', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(rows).toHaveCount(12);
    await expect(addTask).toBeVisible();

    await listPane.evaluate((element) => {
      // One pixel is the smallest nonzero scroll position while the opener and a full row remain visible.
      element.scrollTop = 1;
    });
    await expect(addTask).toBeVisible();
    const anchorRow = rows.first();
    await expectFullyVisibleIn(anchorRow, '[data-testid="task-list-pane"]', 'Create anchor row');
    const anchorTopBeforeOpen = await measureRowScreenTopAfterTwoFrames(anchorRow);
    const startingScrollTop = await listPane.evaluate((element) => element.scrollTop);

    await addTask.focus();
    await press(page, 'Enter', title, addTask, 'after opening Create from a scrolled list');
    await expect(title).toBeVisible();
    expectRowTopToStayWithinTwoPixels(
      await measureRowScreenTopAfterTwoFrames(anchorRow),
      anchorTopBeforeOpen,
      'first fully visible row after opening Create'
    );

    await cancel.focus();
    await press(page, 'Enter', addTask, cancel, 'after cancelling Create from a scrolled list');
    expectRowTopToStayWithinTwoPixels(
      await measureRowScreenTopAfterTwoFrames(anchorRow),
      anchorTopBeforeOpen,
      'first fully visible row after cancelling Create'
    );
    await expect
      .poll(() => listPane.evaluate((element) => element.scrollTop))
      .toBe(startingScrollTop);
  }
);

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus through repeated archive and Undo notices at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.13'] },
    async ({ api, page }) => {
      const tasks: CreatedTask[] = [];
      for (let index = 1; index <= 3; index += 1) {
        tasks.push(await api.createTask({ title: uniqueTitle(`Notice sequence ${index}`) }));
      }
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const activeRows = page.locator('[data-task-section="Active"] [data-task-row]');
      await expect(activeRows).toHaveCount(3);
      await expectUiInvariants(page, {
        step: `after loading notice sequence Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      const taskIds = await activeRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      for (const taskId of taskIds) {
        const task = tasks.find((candidate) => candidate.id === taskId);
        if (!task) throw new Error(`Missing created Task ${taskId}`);
        const currentIds = await activeRows.evaluateAll((rows) =>
          rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
        );
        const currentIndex = currentIds.indexOf(taskId);
        const neighbourId = currentIds[currentIndex + 1] ?? currentIds[currentIndex - 1];
        if (neighbourId === undefined) throw new Error('The notice sequence needs a neighbour row');

        const row = taskOpenButton(page, task);
        const moreActions = page.getByRole('button', {
          name: `More actions for ${task.key}`,
          exact: true,
        });
        const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
        const neighbour = page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);
        await row.focus();
        await expectUiInvariants(page, {
          step: `after focusing ${task.key} before archive at ${viewport.width}x${viewport.height}`,
        });
        await press(
          page,
          'Tab',
          moreActions,
          row,
          `after reaching More actions for ${task.key} at ${viewport.width}x${viewport.height}`
        );
        await press(
          page,
          'Enter',
          archive,
          moreActions,
          `after opening ${task.key}'s action menu at ${viewport.width}x${viewport.height}`
        );
        await press(
          page,
          'Enter',
          neighbour,
          archive,
          `after archiving ${task.key} at ${viewport.width}x${viewport.height}`
        );

        const undo = page.getByRole('button', { name: `Undo ${task.key} archive`, exact: true });
        await shiftTabUntilFocused(
          page,
          undo,
          `reaching ${task.key}'s Undo notice at ${viewport.width}x${viewport.height}`
        );
        await press(
          page,
          'Enter',
          row,
          undo,
          `after undoing ${task.key} archive at ${viewport.width}x${viewport.height}`
        );
        await expect(row).toBeVisible();
        await expect(row).toBeFocused();
        await expect(undo).toHaveCount(0);
        await expectUiInvariants(page, {
          step: `after restoring ${task.key} from its notice at ${viewport.width}x${viewport.height}`,
        });
      }
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps the exact neighbour focused through repeated keyboard Trash at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11'] },
    async ({ api, page }) => {
      const created: Array<{ id: number; key: string }> = [];
      for (let index = 1; index <= 4; index += 1) {
        created.push(await api.createTask({ title: uniqueTitle(`Repeated Trash ${index}`) }));
      }
      const taskKeys = new Map(created.map((task) => [task.id, task.key]));
      await page.setViewportSize(viewport);
      await page.goto('/tasks');

      const active = page.getByRole('region', { name: 'Active', exact: true });
      const rows = active.locator('[data-task-row]');
      await expect(rows).toHaveCount(4);
      await expectUiInvariants(page, {
        step: `after loading repeated Trash Tasks at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      let currentOrder = await rows.evaluateAll((elements) =>
        elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
      );
      for (let index = 0; index < 3; index += 1) {
        const taskId = currentOrder[0];
        const neighbourId = currentOrder[1];
        if (taskId === undefined || neighbourId === undefined) {
          throw new Error('Each repeated Trash action needs a remaining neighbour.');
        }
        const taskKey = taskKeys.get(taskId);
        if (!taskKey) throw new Error('The repeated Trash target has no Task key.');

        const row = page.locator(`[data-task-row="${taskId}"]`);
        const more = row.getByRole('button', { name: `More actions for ${taskKey}`, exact: true });
        const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
        const trash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
        const cancel = page.getByRole('alertdialog').getByRole('button', {
          name: 'Cancel',
          exact: true,
        });
        const confirm = page.getByRole('alertdialog').getByRole('button', {
          name: 'Move to Trash',
          exact: true,
        });
        const neighbour = page.locator(`[data-task-row="${neighbourId}"] [data-task-open]`);

        await more.focus();
        await expectUiInvariants(page, {
          step: `after focusing More actions for repeated Trash ${index + 1}`,
        });
        await press(page, 'Enter', archive, more, `after opening repeated Trash menu ${index + 1}`);
        await press(
          page,
          'ArrowDown',
          trash,
          archive,
          `after reaching repeated Trash ${index + 1}`
        );
        await press(
          page,
          'Enter',
          cancel,
          trash,
          `after opening repeated Trash dialog ${index + 1}`
        );
        await press(page, 'Tab', confirm, cancel, `after reaching repeated confirm ${index + 1}`);
        await press(
          page,
          'Enter',
          neighbour,
          confirm,
          `after repeated Trash ${index + 1} succeeds`
        );
        await expect(row).toHaveCount(0);
        await expect(neighbour).toBeFocused();
        currentOrder = await rows.evaluateAll((elements) =>
          elements.map((element) => Number((element as HTMLElement).dataset.taskRow))
        );
      }
    }
  );

  test(
    `moves focus to the neighbour through row Archive, Restore, and Trash at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11', '@BUG-144.28'] },
    async ({ api, page }) => {
      const previous = await api.createTask({ title: uniqueTitle('Lifecycle previous row') });
      const longTitle = 'L'.repeat(255);
      expect(longTitle).toHaveLength(255);
      const archivedTask = await api.createTask({ title: longTitle });
      const next = await api.createTask({ title: uniqueTitle('Lifecycle next row') });
      const taskKeys = new Map([
        [previous.id, previous.key],
        [archivedTask.id, archivedTask.key],
        [next.id, next.key],
      ]);
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const active = page.getByRole('region', { name: 'Active', exact: true });
      const activeRows = active.locator('[data-task-row]');
      await expect(activeRows).toHaveCount(3);
      await expectUiInvariants(page, {
        step: 'after loading Tasks for row lifecycle focus',
        allowBodyFocus: true,
      });

      const archivedRow = page.locator(`[data-task-row="${archivedTask.id}"]`);
      const rowOrder = await activeRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const archivedIndex = rowOrder.indexOf(archivedTask.id);
      expect(archivedIndex).toBe(1);
      const archiveNeighbourId = rowOrder[archivedIndex + 1] ?? rowOrder[archivedIndex - 1];
      if (archiveNeighbourId === undefined)
        throw new Error('The Archive target needs a neighbour.');
      const archiveNeighbour = page.locator(
        `[data-task-row="${archiveNeighbourId}"] [data-task-open]`
      );
      const archiveMore = archivedRow.getByRole('button', {
        name: `More actions for ${archivedTask.key}`,
        exact: true,
      });
      await archiveMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Archive' });
      const archiveItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await press(page, 'Enter', archiveItem, archiveMore, 'after opening the Archive row menu');
      await press(
        page,
        'Enter',
        archiveNeighbour,
        archiveItem,
        'after archiving the Task from its row menu'
      );
      await expect(archivedRow).toHaveCount(0);

      const archivedTasksSwitch = page.getByRole('switch', { name: 'Archived tasks', exact: true });
      await press(
        page,
        'Space',
        archivedTasksSwitch,
        archivedTasksSwitch,
        'after showing Archived Tasks for restore'
      );
      const archivedSection = page.getByRole('region', { name: 'Archived', exact: true });
      const restoreMore = archivedSection
        .locator(`[data-task-row="${archivedTask.id}"]`)
        .getByRole('button', { name: `More actions for ${archivedTask.key}`, exact: true });
      await restoreMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Restore' });
      const restoreItem = page.getByRole('menuitem', { name: 'Restore', exact: true });
      const firstActiveOpen = page
        .locator('[data-task-section="Active"] [data-task-row] [data-task-open]')
        .first();
      await press(page, 'Enter', restoreItem, restoreMore, 'after opening the Restore row menu');
      await press(
        page,
        'Enter',
        firstActiveOpen,
        restoreItem,
        'after restoring the only Archived Task and removing its section'
      );
      await expect(firstActiveOpen).toBeFocused();
      await expect(page.getByRole('heading', { name: 'Archived', exact: true })).toHaveCount(0);

      const currentActiveRows = page
        .getByRole('region', { name: 'Active', exact: true })
        .locator('[data-task-row]');
      const currentOrder = await currentActiveRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const lastRowId = currentOrder.at(-1);
      const previousRowId = currentOrder.at(-2);
      if (lastRowId === undefined || previousRowId === undefined) {
        throw new Error('The Active section needs two rows for the last-row Archive case.');
      }
      const lastRowKey = taskKeys.get(lastRowId);
      if (!lastRowKey) throw new Error('The last Active row has no Task key.');
      const lastRow = page.locator(`[data-task-row="${lastRowId}"]`);
      const previousOpen = page.locator(`[data-task-row="${previousRowId}"] [data-task-open]`);
      const lastMore = lastRow.getByRole('button', {
        name: `More actions for ${lastRowKey}`,
        exact: true,
      });
      await lastMore.focus();
      await expectUiInvariants(page, { step: 'after focusing the last Active row actions' });
      await press(page, 'Enter', archiveItem, lastMore, 'after opening Archive for the last row');
      await press(page, 'Enter', previousOpen, archiveItem, 'after archiving the last Active row');

      const remainingRows = page
        .getByRole('region', { name: 'Active', exact: true })
        .locator('[data-task-row]');
      const remainingIds = await remainingRows.evaluateAll((rows) =>
        rows.map((row) => Number((row as HTMLElement).dataset.taskRow))
      );
      const trashId = remainingIds[0];
      const trashNeighbourId = remainingIds[1];
      if (trashId === undefined || trashNeighbourId === undefined) {
        throw new Error('The Trash case needs a Task and a neighbour.');
      }
      const trashKey = taskKeys.get(trashId);
      if (!trashKey) throw new Error('The Trash target has no Task key.');
      const trashRow = page.locator(`[data-task-row="${trashId}"]`);
      const trashMore = trashRow.getByRole('button', {
        name: `More actions for ${trashKey}`,
        exact: true,
      });
      const trashNeighbour = page.locator(`[data-task-row="${trashNeighbourId}"] [data-task-open]`);
      await trashMore.focus();
      await expectUiInvariants(page, { step: 'after focusing More actions before Trash' });
      const trashItem = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
      const archiveTrashItem = page.getByRole('menuitem', { name: 'Archive', exact: true });
      await press(page, 'Enter', archiveTrashItem, trashMore, 'after opening the Trash row menu');
      await press(page, 'ArrowDown', trashItem, archiveTrashItem, 'after reaching Move to Trash');
      const dialog = page.getByRole('alertdialog');
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
      const confirm = dialog.getByRole('button', { name: 'Move to Trash', exact: true });
      await press(page, 'Enter', cancel, trashItem, 'after opening the row Trash dialog');
      await press(page, 'Tab', confirm, cancel, 'after reaching Trash confirmation by keyboard');
      await press(page, 'Enter', trashNeighbour, confirm, 'after confirming row Trash');
      await expect(trashRow).toHaveCount(0);
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `moves focus to the Active section toggle after archiving its only row at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.11'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: uniqueTitle('Only Active lifecycle row') });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = page.locator(`[data-task-row="${task.id}"]`);
      const more = row.getByRole('button', { name: `More actions for ${task.key}`, exact: true });
      await expect(more).toBeVisible();
      await expectUiInvariants(page, {
        step: 'after loading the only Active Task',
        allowBodyFocus: true,
      });

      await more.focus();
      await expectUiInvariants(page, { step: 'after focusing actions for the only Active Task' });
      const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
      const sectionToggle = page.getByRole('button', {
        name: 'Collapse Active section',
        exact: true,
      });
      await press(page, 'Enter', archive, more, 'after opening Archive for the only row');
      await press(page, 'Enter', sectionToggle, archive, 'after archiving the only Active row');
    }
  );
}

for (const viewport of [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const) {
  test(
    `keeps focus when completing and reopening a Task at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task completion focus ${viewport.width}`),
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const active = page.getByRole('region', { name: 'Active', exact: true });
      const complete = active.getByRole('checkbox', {
        name: `Complete ${task.key}`,
        exact: true,
      });
      const reopen = active.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true });
      await expect(complete).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task to complete at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the completion checkbox at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        reopen,
        checkbox,
        `after completing a Task at ${viewport.width}x${viewport.height}`
      );
      await expect(reopen).toBeChecked();
      await press(
        page,
        'Space',
        complete,
        reopen,
        `after reopening an Active Task at ${viewport.width}x${viewport.height}`
      );
      await expect(complete).not.toBeChecked();
    }
  );

  test(
    `returns focus from the row completion dialog at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Task row completion dialog ${viewport.width}`),
        checklist: [{ title: uniqueTitle('Unfinished item') }],
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const complete = page.getByRole('checkbox', { name: `Complete ${task.key}`, exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel completion', exact: true });
      await expect(complete).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading a Task with unfinished checklist items at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the row checkbox at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        cancel,
        checkbox,
        `after opening the row completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await press(
        page,
        'Escape',
        complete,
        cancel,
        `after cancelling the row completion dialog at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    }
  );

  test(
    `moves focus to the first visible row when the last Completed Task is reopened at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.10', '@BUG-144.28'] },
    async ({ api, page }) => {
      const task = await api.createTask({
        title: uniqueTitle(`Last Completed Task ${viewport.width}`),
      });
      await api.completeTask(task.id);
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const checkbox = page.locator(`[data-task-row="${task.id}"] [data-task-completion-toggle]`);
      const reopen = page.getByRole('checkbox', { name: `Reopen ${task.key}`, exact: true });
      const firstActiveOpen = page
        .locator('[data-task-section="Active"] [data-task-row] [data-task-open]')
        .first();
      await expect(reopen).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the only Completed Task at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await checkbox.focus();
      await expectUiInvariants(page, {
        step: `after focusing the last Completed Task at ${viewport.width}x${viewport.height}`,
      });
      await press(
        page,
        'Space',
        firstActiveOpen,
        checkbox,
        `after reopening the last Completed Task at ${viewport.width}x${viewport.height}`
      );
      await expect(page.getByRole('region', { name: 'Completed', exact: true })).toHaveCount(0);
      await expect(firstActiveOpen).toBeFocused();
    }
  );
}
