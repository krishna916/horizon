import type { Locator, Page, Route } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { installNotesFake } from '../support/notes-fake-api';
import { createMockTask, MockSession } from '../support/mock-session';
import { expectUiInvariants } from '../support/ui-invariants';

type ChecklistItem = {
  id: number;
  title: string;
  dueDate: string | null;
  completedAt: string | null;
  position: number;
};

type PromptTask = Omit<ReturnType<typeof createMockTask>, 'checklist'> & {
  checklist: ChecklistItem[];
};

type MockTaskControls = {
  readonly session: MockSession;
  readonly title: string;
  readonly key: string;
  readonly task: PromptTask;
  failNextPatch: boolean;
  patchRequests: number;
};

async function installPromptTask(
  page: Page,
  title: string,
  checklist: ChecklistItem[] = []
): Promise<MockTaskControls> {
  const session = new MockSession();
  const summary = createMockTask(41, title, 'Saved task description');
  session.tasksByUser.set(1, [summary]);
  await session.install(page);

  const task: PromptTask = { ...summary, deletedAt: null, checklist };
  const controls: MockTaskControls = {
    session,
    title,
    key: summary.key,
    task,
    failNextPatch: false,
    patchRequests: 0,
  };
  await page.route('**/api/v1/tasks/41', async (route: Route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(task),
      });
      return;
    }
    if (method === 'PATCH') {
      controls.patchRequests += 1;
      if (controls.failNextPatch) {
        controls.failNextPatch = false;
        await route.fulfill({ status: 500, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      const patch = route.request().postDataJSON() as { title?: string };
      if (patch.title !== undefined) {
        task.title = patch.title;
        summary.title = patch.title;
      }
      task.updatedAt = new Date().toISOString();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(task),
      });
      return;
    }
    await route.fallback();
  });
  return controls;
}

function taskTitleRead(page: Page, title: string) {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

async function openMockTask(
  page: Page,
  title: string,
  viewport: { width: number; height: number }
) {
  await page.setViewportSize(viewport);
  await page.goto('/tasks?task=41');
  await expect(taskTitleRead(page, title)).toBeVisible();
  await expectUiInvariants(page, {
    step: `after opening mocked Task at ${viewport.width}x${viewport.height}`,
    allowBodyFocus: true,
  });
}

async function openMockTitleEditor(page: Page, title: string) {
  const read = taskTitleRead(page, title);
  const input = page.getByRole('textbox', { name: 'Title', exact: true });
  await pressAndExpectFocus(page, 'Enter', input, {
    target: read,
    step: 'open the mocked Task title editor',
  });
  await expectUiInvariants(page, { step: 'after opening mocked Task title editor' });
  return input;
}

async function openTaskGuard(page: Page): Promise<{ dialog: Locator; keep: Locator }> {
  const dialog = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
  const keep = dialog.getByRole('button', { name: 'Keep editing', exact: true });
  await pressAndExpectFocus(page, 'Enter', keep, {
    target: page.getByRole('button', { name: 'Close task details', exact: true }),
    step: 'open the mocked Task draft prompt',
  });
  await expect(dialog).toBeVisible();
  await expectUiInvariants(page, { step: 'after opening the mocked Task draft prompt' });
  return { dialog, keep };
}

async function failCurrentSessionCheck(page: Page, session: MockSession) {
  session.queueMeResponse(page, 'unavailable');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const retry = page.getByRole('button', { name: 'Retry session verification', exact: true });
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();
  await expectUiInvariants(page, { step: 'after the mocked session check fails' });
  await pressAndExpectFocus(page, 'Escape', retry, {
    target: retry,
    step: 'Escape leaves Retry session verification focused',
  });
  await expectUiInvariants(page, { step: 'after Escape on the failed session screen' });
  return retry;
}

async function retrySessionByClick(page: Page, retry: Locator) {
  await retry.click();
  await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
}

async function retrySessionByEnter(page: Page, retry: Locator, expected: Locator) {
  await pressAndExpectFocus(page, 'Enter', expected, {
    target: retry,
    step: 'retry session verification with Enter',
  });
  await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
}

for (const field of ['title', 'description'] as const) {
  test(
    `failed ${field} Save returns focus to that editor`,
    { tag: ['@BUG-144.64'] },
    async ({ page }) => {
      const title = `Failed ${field} prompt focus`;
      const controls = await installPromptTask(page, title);
      await openMockTask(page, title, { width: 1280, height: 800 });
      let editor: Locator;
      if (field === 'title') {
        editor = await openMockTitleEditor(page, title);
        await editor.fill('Failed title draft');
      } else {
        const read = page.getByRole('button', { name: 'Edit task description', exact: true });
        editor = page.getByLabel('Task description editor', { exact: true });
        await pressAndExpectFocus(page, 'Enter', editor, { target: read });
        await editor.fill('Failed description draft');
      }
      controls.failNextPatch = true;
      const save = page.getByRole('button', { name: 'Save', exact: true });
      await pressAndExpectFocus(page, 'Enter', editor, {
        target: save,
        step: `save the Task ${field} with an injected PATCH failure`,
      });
      await expect(page.getByRole('alert')).toContainText(
        field === 'description' ? 'Could not save this description' : 'Could not save this field'
      );
      await expect(editor).toBeFocused();
      await expectUiInvariants(page, { step: `after the failed Task ${field} PATCH` });
    }
  );
}

const taskPromptReturnCases = [
  { width: 1280, height: 800, method: 'click' },
  { width: 800, height: 844, method: 'click' },
  { width: 390, height: 800, method: 'click' },
  { width: 800, height: 844, method: 'enter' },
  { width: 390, height: 800, method: 'enter' },
] as const;

for (const scenario of taskPromptReturnCases) {
  test(
    `Task prompt stays accessible and focused through failed session Retry at ${scenario.width}x${scenario.height} by ${scenario.method}`,
    { tag: ['@BUG-144.63'] },
    async ({ page }) => {
      const title = `Task modal session ${scenario.width} ${scenario.method}`;
      const controls = await installPromptTask(page, title);
      await openMockTask(page, title, scenario);
      const titleInput = await openMockTitleEditor(page, title);
      await titleInput.fill(`${title} draft`);
      const hiddenTitleInput = page.locator('textarea[aria-label="Title"]');
      const { dialog, keep } = await openTaskGuard(page);
      await expect(
        page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, {
        step: 'Task prompt is discoverable before session recheck',
      });

      const retry = await failCurrentSessionCheck(page, controls.session);
      if (scenario.method === 'enter') await retrySessionByEnter(page, retry, keep);
      else await retrySessionByClick(page, retry);
      await expect(dialog).toBeVisible();
      await expect(keep).toBeFocused();
      await expect(hiddenTitleInput).toHaveValue(`${title} draft`);
      await expect(page).toHaveURL(/\/tasks\?task=41$/);
      await expectUiInvariants(page, { step: 'after retry preserves the Task prompt and draft' });
    }
  );
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 844 },
  { width: 390, height: 800 },
] as const) {
  test(
    `Trash dialog stays open after session Retry click without deleting the Task at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.63', '@BUG-144.66'] },
    async ({ page }) => {
      const title = `Trash modal session ${viewport.width}`;
      const controls = await installPromptTask(page, title);
      await openMockTask(page, title, viewport);
      const moveToTrash = page.getByRole('button', { name: 'Move to Trash', exact: true });
      const dialog = page.getByRole('alertdialog');
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
      await pressAndExpectFocus(page, 'Enter', cancel, {
        target: moveToTrash,
        step: 'open Task Trash dialog before session check',
      });
      await expect(dialog).toBeVisible();
      await expect(page.getByRole('alertdialog')).toHaveCount(1);
      await expectUiInvariants(page, { step: 'Trash dialog is accessible before session recheck' });
      let deleteRequests = 0;
      page.on('request', (request) => {
        if (
          request.method() === 'DELETE' &&
          new URL(request.url()).pathname === '/api/v1/tasks/41'
        ) {
          deleteRequests += 1;
        }
      });

      const retry = await failCurrentSessionCheck(page, controls.session);
      await retrySessionByClick(page, retry);
      await expect(dialog).toBeVisible();
      await expect(cancel).toBeFocused();
      expect(deleteRequests).toBe(0);
      await expectUiInvariants(page, {
        step: 'Trash dialog survives Retry without sending DELETE',
      });
    }
  );
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 844 },
  { width: 390, height: 800 },
] as const) {
  test(
    `unfinished checklist completion prompt stays role-visible and focused through Retry at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.63', '@BUG-144.66'] },
    async ({ page }) => {
      const title = `Completion modal session ${viewport.width}`;
      const checklist: ChecklistItem[] = [
        {
          id: 101,
          title: 'First unfinished checklist item',
          dueDate: null,
          completedAt: null,
          position: 0,
        },
        {
          id: 102,
          title: 'Second unfinished checklist item',
          dueDate: null,
          completedAt: null,
          position: 1,
        },
      ];
      const controls = await installPromptTask(page, title, checklist);
      await openMockTask(page, title, viewport);
      const taskScope =
        viewport.width < 845
          ? page.getByRole('dialog', { name: 'Task details', exact: true })
          : page.getByTestId('task-detail-pane');
      const completeTask = taskScope.getByRole('checkbox', {
        name: `Complete ${controls.key}`,
        exact: true,
      });
      const dialog = page.getByRole('alertdialog');
      const cancel = dialog.getByRole('button', { name: 'Cancel completion', exact: true });
      await pressAndExpectFocus(page, 'Space', cancel, {
        target: completeTask,
        step: 'open unfinished checklist completion prompt before session check',
      });
      await expect(page.getByRole('alertdialog')).toContainText('2 checklist items are unfinished');
      await expectUiInvariants(page, {
        step: 'completion prompt is role-visible before the session recheck',
      });

      const retry = await failCurrentSessionCheck(page, controls.session);
      if (viewport.width === 390) await retrySessionByEnter(page, retry, cancel);
      else await retrySessionByClick(page, retry);
      await expect(dialog).toBeVisible();
      await expect(cancel).toBeFocused();
      await expect(page).toHaveURL(/\/tasks\?task=41$/);
      await expectUiInvariants(page, { step: 'after retry preserves unfinished checklist prompt' });
    }
  );
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 800, height: 844 },
  { width: 390, height: 800 },
] as const) {
  test(
    `Note prompt returns to Stay after a failed session check at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.63', '@BUG-144.66'] },
    async ({ page }) => {
      const noteTitle = `Note modal session ${viewport.width}`;
      const fake = await installNotesFake(page, [{ title: noteTitle }]);
      await page.setViewportSize(viewport);
      await page.goto('/notes');
      await page.getByRole('button', { name: 'Cards', exact: true }).click();
      await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();
      await expectUiInvariants(page, { step: 'after switching Notes to Cards view' });
      const noteLink = page
        .getByRole('list', { name: 'Notes cards' })
        .getByRole('link', { name: noteTitle });
      const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
      await pressAndExpectFocus(page, 'Enter', backToNotes, {
        target: noteLink,
        step: 'open Note from its list by keyboard',
      });
      const title = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(title).toHaveValue(noteTitle);
      const heldSave = fake.rule('PATCH', /\/notes\/1$/, { hold: true, times: 1 });
      try {
        await title.fill(`${noteTitle} draft`);
        await heldSave.seen;
        await page.goBack();
        const noteDialog = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
        const stay = noteDialog.getByRole('button', { name: 'Stay', exact: true });
        await expect(noteDialog).toBeVisible();
        await expect(stay).toBeFocused();
        await expectUiInvariants(page, { step: 'after Note save opens the pending leave prompt' });

        let failNextCheck = true;
        await page.route('**/api/v1/users/me', async (route: Route) => {
          if (failNextCheck) {
            failNextCheck = false;
            await route.fulfill({
              status: 503,
              contentType: 'application/problem+json',
              body: '{}',
            });
            return;
          }
          await route.fallback();
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        const retry = page.getByRole('button', {
          name: 'Retry session verification',
          exact: true,
        });
        await expect(retry).toBeVisible();
        await expect(retry).toBeFocused();
        await expectUiInvariants(page, { step: 'after session check fails over Note prompt' });
        await pressAndExpectFocus(page, 'Escape', retry, {
          target: retry,
          step: 'Escape does not close hidden Note prompt',
        });
        await retry.click();
        await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
        await expect(noteDialog).toBeVisible();
        await expect(stay).toBeFocused();
        await expect(title).toHaveValue(`${noteTitle} draft`);
        await expectUiInvariants(page, { step: 'after Retry restores Note prompt and draft' });
      } finally {
        heldSave.release();
      }
    }
  );
}

for (const field of ['title', 'description'] as const) {
  test(
    `failed ${field} Save and continue keeps that button focused`,
    { tag: ['@BUG-144.62'] },
    async ({ page }) => {
      const title = `Failed ${field} continue focus`;
      const controls = await installPromptTask(page, title);
      await openMockTask(page, title, { width: 1280, height: 800 });
      if (field === 'title') {
        const titleControl = await openMockTitleEditor(page, title);
        await titleControl.fill(`${title} changed`);
      } else {
        const addDescription = page.getByRole('button', {
          name: 'Edit task description',
          exact: true,
        });
        const editor = page.getByRole('textbox', { name: 'Task description editor', exact: true });
        await pressAndExpectFocus(page, 'Enter', editor, { target: addDescription });
        await editor.fill('Changed description');
      }
      const prompt = await openTaskGuard(page);
      const saveAndContinue = prompt.dialog.getByRole('button', {
        name: 'Save and continue',
        exact: true,
      });
      controls.failNextPatch = true;
      await pressAndExpectFocus(page, 'Enter', saveAndContinue, { target: saveAndContinue });
      await expect(prompt.dialog).toBeVisible();
      await expect(prompt.dialog).toContainText('Could not save this field');
      await expect(saveAndContinue).toBeFocused();
      if (field === 'title') {
        await expect(page.locator('textarea[aria-label="Title"]')).toHaveValue(`${title} changed`);
      }
      await expectUiInvariants(page, { step: `after failed ${field} Save and continue` });
    }
  );
}

test(
  'a failed session Retry restores the Note file removal dialog and its focused Cancel control',
  { tag: ['@BUG-144.63', '@BUG-144.66'] },
  async ({ page }) => {
    const filename = 'session-attachment.pdf';
    const fake = await installNotesFake(page, [
      { title: 'Attachment session note', files: [filename] },
    ]);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/notes');
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();
    await expectUiInvariants(page, { step: 'after switching Notes to Cards for file dialog' });
    const noteLink = page
      .getByRole('list', { name: 'Notes cards' })
      .getByRole('link', { name: 'Attachment session note' });
    const backToNotes = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await pressAndExpectFocus(page, 'Enter', backToNotes, { target: noteLink });
    await expect(page.getByRole('heading', { name: 'Files 1', exact: true })).toBeVisible();
    const remove = page.getByRole('button', { name: `Remove ${filename}`, exact: true });
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?', exact: true });
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    await pressAndExpectFocus(page, 'Enter', cancel, { target: remove });
    await expect(dialog).toBeVisible();
    await expect(cancel).toBeFocused();

    let failNextCheck = true;
    await page.route('**/api/v1/users/me', async (route) => {
      if (failNextCheck) {
        failNextCheck = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: '{}',
        });
        return;
      }
      await route.fallback();
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const retry = page.getByRole('button', { name: 'Retry session verification', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toBeFocused();
    await pressAndExpectFocus(page, 'Escape', retry, { target: retry });
    await retry.click();
    await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
    await expect(dialog).toBeVisible();
    await expect(cancel).toBeFocused();
    await expect(remove).toBeVisible();
    expect(fake.countRequests('DELETE', /\/notes\/1\/files\//)).toBe(0);
    await expectUiInvariants(page, { step: 'after Retry restores the Note file removal dialog' });
  }
);

test(
  'BUG-144.66 a failed session check focuses Retry and restores the Task title field and draft',
  { tag: ['@BUG-144.66'] },
  async ({ page }) => {
    const title = 'Task field session failure';
    const controls = await installPromptTask(page, title);
    await openMockTask(page, title, { width: 1280, height: 800 });
    const input = await openMockTitleEditor(page, title);
    await input.fill('Unsaved title draft');
    const retry = await failCurrentSessionCheck(page, controls.session);
    await retrySessionByEnter(page, retry, input);
    await expect(input).toHaveValue('Unsaved title draft');
    await expect(input).toBeFocused();
    await expectUiInvariants(page, { step: 'after retry restores the Task title draft' });
  }
);

for (const scenario of [
  { width: 1280, height: 800, method: 'click' },
  { width: 800, height: 844, method: 'enter' },
  { width: 390, height: 800, method: 'click' },
] as const) {
  test(
    `failed session Retry keeps a clean Task open at ${scenario.width}x${scenario.height}`,
    { tag: ['@BUG-144.63'] },
    async ({ page }) => {
      const title = `Clean Task session retry ${scenario.width}`;
      const controls = await installPromptTask(page, title);
      await openMockTask(page, title, scenario);
      const titleRead = taskTitleRead(page, title);
      await titleRead.focus();
      await expect(titleRead).toBeFocused();
      const retry = await failCurrentSessionCheck(page, controls.session);
      if (scenario.method === 'enter') await retrySessionByEnter(page, retry, titleRead);
      else await retrySessionByClick(page, retry);
      if (scenario.width < 845) {
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
      } else {
        await expect(page.getByTestId('task-detail-pane')).toBeVisible();
        await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toHaveCount(
          0
        );
      }
      await expect(titleRead).toBeFocused();
      await expect(page).toHaveURL(/\/tasks\?task=41$/);
      await expectUiInvariants(page, { step: 'after session Retry preserves the clean Task' });
    }
  );
}
