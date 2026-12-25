import { test, expect } from '../support/fixtures';
import type { Locator, Page } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest } from '../support/network';
import { expireSession } from '../support/session';
import { taskOpenerName } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';
import { nextEmail } from '../support/users';

const BACK_CASES = [
  { path: '/', nextPath: '/today', label: 'Home', kind: 'home' },
  { path: '/today', nextPath: '/inbox', label: 'Today', kind: 'named' },
  { path: '/inbox', nextPath: '/settings', label: 'Inbox', kind: 'named' },
  { path: '/settings', nextPath: '/today', label: 'Settings', kind: 'named' },
] as const;

const VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 768, height: 360 },
  { width: 1280, height: 900 },
] as const;

function pageHeading(page: Page, item: (typeof BACK_CASES)[number]) {
  return item.kind === 'home'
    ? page.locator('main h1')
    : page.locator('main').getByRole('heading', { name: item.label, exact: true });
}

function taskTitleReadButton(page: Page, title: string) {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

async function expectTaskRowWithOutlineRoom(row: Locator) {
  await expect
    .poll(
      () =>
        row.evaluate((element) => {
          const pane = element.closest<HTMLElement>('[data-testid="task-list-pane"]');
          if (!pane) return false;
          const rowRect = element.getBoundingClientRect();
          const paneRect = pane.getBoundingClientRect();
          const top = paneRect.top + pane.clientTop;
          const bottom = top + pane.clientHeight;
          return rowRect.top >= top + 4 && rowRect.bottom <= bottom - 4;
        }),
      { message: 'the focused Task row stays inside the list pane with outline room' }
    )
    .toBe(true);
}

const TASK_RETURN_VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 1280, height: 900 },
] as const;

async function navigateFromShell(page: Page, label: string) {
  const link = page.getByRole('link', { name: label, exact: true }).first();
  if (await link.isVisible().catch(() => false)) {
    await link.click();
  } else {
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: label, exact: true }).click();
  }
}

async function signOut(page: Page) {
  const navigationTrigger = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await navigationTrigger.isVisible().catch(() => false)) {
    await navigationTrigger.click();
    await page
      .getByRole('dialog', { name: 'Navigation', exact: true })
      .getByRole('button', { name: 'Sign out', exact: true })
      .click();
  } else {
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/login$/);
}

async function dispatchTabReturnEvent(page: Page, visibilityState: 'hidden' | 'visible') {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: state,
    });
    if (state === 'hidden') {
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new Event('visibilitychange'));
      return;
    }
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  }, visibilityState);
}

async function returnFromSecondPage(
  page: Page,
  options: {
    readonly blurActive?: boolean;
    readonly expectedOutcome?: 'exposed' | 'signed-out';
    readonly focusDuringCheck?: Locator;
    readonly whileAway?: (secondPage: Page) => Promise<void>;
  } = {}
) {
  const heldCheck = await holdRequest(page, '**/api/v1/users/me');
  const secondPage = await page.context().newPage();
  try {
    await secondPage.goto('about:blank');
    await secondPage.bringToFront();
    // Headless Chromium does not emit tab focus/visibility events for bringToFront.
    await dispatchTabReturnEvent(page, 'hidden');
    await options.whileAway?.(secondPage);
    await page.bringToFront();
    await dispatchTabReturnEvent(page, 'visible');
    await heldCheck.seen;
    await expect(page.getByTestId('private-content')).toHaveAttribute('inert');
    if (options.blurActive) {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
    }
    await expect(options.focusDuringCheck ?? page.locator('body')).toBeFocused();
    await expectUiInvariants(page, {
      step: 'while same-owner session verification hides the page after tab return',
      allowBodyFocus: true,
    });
  } finally {
    heldCheck.released();
  }
  if (options.expectedOutcome === 'signed-out') {
    await expect(page).toHaveURL(/\/login$/);
  } else {
    await expect(page.getByTestId('private-content')).not.toHaveAttribute('inert');
  }
}

function noteDocument(text = '') {
  return {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph',
        content: text ? [{ type: 'text', text }] : [],
      },
    ],
  };
}

for (const viewport of VIEWPORTS) {
  test(`browser Back focuses Home, Today, Inbox, and Settings headings at ${viewport.width}×${viewport.height}`, async ({
    owner,
    page,
  }) => {
    void owner;
    await page.setViewportSize(viewport);

    for (const item of BACK_CASES) {
      await page.goto(item.path);
      const targetHeading = pageHeading(page, item);
      await expect(targetHeading).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading ${item.label} at ${viewport.width}×${viewport.height}`,
        allowBodyFocus: true,
      });

      const nextLabel = item.nextPath === '/today' ? 'Today' : item.nextPath.slice(1);
      await navigateFromShell(page, nextLabel[0]!.toUpperCase() + nextLabel.slice(1));
      await expect(page).toHaveURL(new RegExp(`${item.nextPath.replace('/', '\\/')}$`));
      await expectUiInvariants(page, {
        step: `after navigating from ${item.label} to ${nextLabel}`,
      });

      // The current route's shared navigation link stays mounted; put focus on body to exercise
      // the history-return handoff when the browser Back action loses its active element.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await expect(page.locator('body')).toBeFocused();
      await page.goBack();
      await expect(page).toHaveURL(
        item.path === '/' ? /\/$/ : new RegExp(`${item.path.replace('/', '\\/')}$`)
      );
      await expect(targetHeading).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back to ${item.label} at ${viewport.width}×${viewport.height}`,
      });
    }
  });
}

test(
  'focuses Login and Register headings, then Home after signing in and registering',
  { tag: ['@BUG-144.18'] },
  async ({ owner, page }) => {
    await page.goto('/');
    const homeHeading = page.locator('main h1');
    await expect(homeHeading).toBeVisible();
    await expectUiInvariants(page, { step: 'initial Home page', allowBodyFocus: true });

    await signOut(page);
    const loginHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    await expect(loginHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after signing out to Login' });

    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(owner.email);
    const loginPassword = page.getByRole('textbox', { name: 'Password', exact: true });
    await loginPassword.fill(owner.password);
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: loginPassword,
      step: 'after submitting Login',
    });
    await expectUiInvariants(page, { step: 'after signing in to Home' });

    await signOut(page);
    await expect(loginHeading).toBeFocused();
    const createAccountLink = page.getByRole('link', { name: 'Create Account', exact: true });
    await createAccountLink.click();
    const registerHeading = page.getByRole('heading', { name: 'Create your account', exact: true });
    await expect(registerHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after opening Register' });

    const registrationPassword = owner.password;
    await page
      .getByRole('textbox', { name: 'Email Address', exact: true })
      .fill(nextEmail('page-focus-registration'));
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(registrationPassword);
    const confirmPassword = page.getByRole('textbox', { name: 'Confirm Password', exact: true });
    await confirmPassword.fill(registrationPassword);
    await page
      .getByRole('checkbox', { name: /I agree to the Terms of Service and Privacy Policy/ })
      .check();
    await expectUiInvariants(page, { step: 'after agreeing to Register terms' });
    await pressAndExpectFocus(page, 'Enter', homeHeading, {
      target: confirmPassword,
      step: 'after submitting Register',
    });
    await expectUiInvariants(page, { step: 'after registering to Home' });
  }
);

for (const viewport of TASK_RETURN_VIEWPORTS) {
  test(
    `Back to Tasks, browser Back, and Forward keep the Task target at ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-144.16'] },
    async ({ api, page }) => {
      const task = await api.createTask({ title: `Task page focus ${viewport.width}` });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      const row = page.getByRole('button', {
        name: `Open ${task.title} ${task.key}`,
        exact: true,
      });
      await expect(row).toBeVisible();
      await expectUiInvariants(page, {
        step: `after loading the Task list at ${viewport.width}x${viewport.height}`,
        allowBodyFocus: true,
      });

      await row.focus();
      await expectUiInvariants(page, {
        step: `after focusing the Task row at ${viewport.width}px`,
      });
      const overlay = viewport.width < 845;
      const panelTarget = overlay ? taskTitleReadButton(page, task.title) : row;
      await pressAndExpectFocus(page, 'Enter', panelTarget, {
        target: row,
        step: `after opening the Task panel at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(panelTarget).toBeFocused();
      await expectUiInvariants(page, {
        step: `after opening the Task panel at ${viewport.width}px`,
      });

      const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
      await openFullPage.focus();
      await expectUiInvariants(page, {
        step: `after focusing Open full page at ${viewport.width}px`,
      });
      const pageTitle = taskTitleReadButton(page, task.title);
      await pressAndExpectFocus(page, 'Enter', pageTitle, {
        target: openFullPage,
        step: `after opening the full Task page at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expectUiInvariants(page, {
        step: `after opening the full Task page at ${viewport.width}px`,
      });

      const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
      await back.focus();
      await expectUiInvariants(page, {
        step: `after focusing Back to Tasks at ${viewport.width}px`,
      });
      await pressAndExpectFocus(page, 'Enter', panelTarget, {
        target: back,
        step: `after Back to Tasks returns to the Task panel at ${viewport.width}px`,
      });
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expectUiInvariants(page, {
        step: `after Back to Tasks returns to the Task panel at ${viewport.width}px`,
      });

      await page.goForward();
      await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
      await expect(pageTitle).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Forward to the Task page at ${viewport.width}px`,
      });
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
      await expect(panelTarget).toBeFocused();
      await expectUiInvariants(page, {
        step: `after browser Back to the Task panel at ${viewport.width}px`,
      });
    }
  );
}

test(
  'BUG-144.16 keeps the Task row focused when browser Back immediately returns from the full page',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Immediate full-page Task return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });

    await expect(row).toBeVisible();
    await row.focus();
    await pressAndExpectFocus(page, 'Enter', row, { target: row });
    await expect(page.getByRole('button', { name: 'Open full page', exact: true })).toBeVisible();

    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const taskPage = document.querySelector('[data-task-back]')?.parentElement;
        if (!taskPage?.querySelector('[data-task-field-read="title"]')) return;
        observer.disconnect();
        document.documentElement.dataset.immediateTaskBackTriggered = 'true';
        window.history.back();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });

    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await openFullPage.focus();
    await pressAndExpectFocus(page, 'Enter', row, {
      target: openFullPage,
      step: 'after the full-page Task title mounts and browser Back immediately returns',
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.dataset.immediateTaskBackTriggered === 'true')
      )
      .toBe(true);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    await expect(row).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after browser Back immediately returns from the full-page Task',
    });
  }
);

test(
  'returns to a scrolled Task row without losing the list position',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const tasks = [];
    for (let index = 0; index < 20; index += 1) {
      tasks.push(await api.createTask({ title: `Scrolled page focus ${index}` }));
    }
    const task = tasks[0];
    if (!task) throw new Error('The scroll focus test needs a Task.');

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const listPane = page.getByTestId('task-list-pane');
    const row = page.getByRole('button', {
      name: `Open ${task.title} ${task.key}`,
      exact: true,
    });
    await expect(row).toBeVisible();
    await listPane.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await row.focus();
    await expectUiInvariants(page, { step: 'after focusing a scrolled Task row' });

    await pressAndExpectFocus(page, 'Enter', row, {
      target: row,
      step: 'after opening a Task from the scrolled list',
    });
    const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
    await expect(openFullPage).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the Task panel in a scrolled list' });
    await expectTaskRowWithOutlineRoom(row);
    const originalScrollTop = await listPane.evaluate((element) => element.scrollTop);
    expect(originalScrollTop).toBeGreaterThan(0);

    await openFullPage.focus();
    const pageTitle = taskTitleReadButton(page, task.title);
    await pressAndExpectFocus(page, 'Enter', pageTitle, {
      target: openFullPage,
      step: 'after opening a scrolled Task as a full page',
    });
    const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
    await back.focus();
    await pressAndExpectFocus(page, 'Enter', row, {
      target: back,
      step: 'after returning to a scrolled Task list',
    });

    await expect(row).toBeFocused();
    await expect
      .poll(() => listPane.evaluate((element) => element.scrollTop))
      .toBe(originalScrollTop);
    await expectTaskRowWithOutlineRoom(row);
    await expectUiInvariants(page, { step: 'after restoring the scrolled Task row' });
  }
);

test(
  'does not focus a Task page after a direct deep link',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Direct Task deep link focus' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    await expect(taskTitleReadButton(page, task.title)).toBeVisible();
    await expect(page.locator('body')).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after loading a direct Task deep link',
      allowBodyFocus: true,
    });
  }
);

test('does not focus a Task page after reload', { tag: ['@BUG-144.16'] }, async ({ api, page }) => {
  const task = await api.createTask({ title: 'Reloaded Task focus' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/tasks/${task.id}`);
  await expect(taskTitleReadButton(page, task.title)).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading a Task page before reload',
    allowBodyFocus: true,
  });
  await page.reload();
  await expect(taskTitleReadButton(page, task.title)).toBeVisible();
  await expect(page.locator('body')).toBeFocused();
  await expectUiInvariants(page, {
    step: 'after reloading a direct Task page',
    allowBodyFocus: true,
  });
});

test(
  'returns to All Tasks after archiving a Task that is hidden from the list',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Archived hidden page Task' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const archive = page.getByRole('button', { name: 'Archive task', exact: true });
    const restore = page.getByRole('button', { name: 'Restore task', exact: true });
    await expect(archive).toBeVisible();
    await archive.focus();
    await expectUiInvariants(page, { step: 'after focusing Archive task on the full page' });
    await pressAndExpectFocus(page, 'Enter', restore, {
      target: archive,
      step: 'after archiving the Task from its full page',
    });
    await expectUiInvariants(page, { step: 'after archiving the Task from its full page' });

    const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
    await back.focus();
    await expectUiInvariants(page, { step: 'after focusing Back to Tasks for the archived Task' });
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await pressAndExpectFocus(page, 'Enter', heading, {
      target: back,
      step: 'after returning from an archived full-page Task',
    });
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(heading).toBeFocused();
    await expectUiInvariants(page, { step: 'after returning from an archived full-page Task' });
  }
);

test(
  'deleting a Task from its full page returns focus to All Tasks',
  { tag: ['@BUG-144.16'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Deleted full-page Task focus' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const deleteTask = page.getByRole('button', { name: 'Move to Trash', exact: true });
    await expect(deleteTask).toBeVisible();
    await deleteTask.focus();
    await expectUiInvariants(page, { step: 'after focusing Move to Trash on the Task page' });
    await pressAndExpectFocus(
      page,
      'Enter',
      page.getByRole('button', { name: 'Cancel', exact: true }),
      {
        target: deleteTask,
        step: 'after opening the Task trash confirmation',
      }
    );
    const confirm = page.getByRole('alertdialog').getByRole('button', {
      name: 'Move to Trash',
      exact: true,
    });
    const heading = page.getByRole('heading', { name: 'All Tasks', exact: true });
    await confirm.focus();
    await expectUiInvariants(page, { step: 'after focusing the Task trash confirmation' });
    await pressAndExpectFocus(page, 'Enter', heading, {
      target: confirm,
      step: 'after deleting the full-page Task',
    });
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(heading).toBeFocused();
    await expectUiInvariants(page, { step: 'after deleting the full-page Task' });
  }
);

test(
  'BUG-144.19 restores the focused Task row after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task row' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', { name: taskOpenerName(task) });
    await expect(row).toBeVisible();
    await row.focus();
    await expectUiInvariants(page, { step: 'before returning focus to a Task row' });

    await returnFromSecondPage(page);

    await expect(row).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring a Task row after tab return' });
  }
);

test(
  'BUG-144.19 restores the Task title editor and caret after returning from another page',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task title' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const titleRead = taskTitleReadButton(page, task.title);
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(titleRead).toBeVisible();
    await titleRead.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: titleRead,
      step: 'after opening the Task title editor before tab return',
    });
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the Task title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Task title tab return' });
  }
);

test(
  'BUG-144.19 restores the Task create Title field and its draft after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const openCreate = page.getByRole('button', { name: 'Add a task to Active…', exact: true });
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    await expect(openCreate).toBeVisible();
    await openCreate.focus();
    await pressAndExpectFocus(page, 'Enter', titleInput, {
      target: openCreate,
      step: 'after opening Task creation before tab return',
    });
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the create Title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the create Title tab return' });
  }
);

test(
  'BUG-144.19 restores Add checklist item and its draft after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return checklist item' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${task.id}`);
    const addItem = page.getByRole('textbox', { name: 'Add checklist item', exact: true });
    await expect(addItem).toBeVisible();
    await addItem.focus();
    await page.keyboard.type('Before ');
    await expectUiInvariants(page, { step: 'after typing before the checklist tab return' });

    await returnFromSecondPage(page);

    await expect(addItem).toBeFocused();
    await expect(addItem).toHaveValue('Before ');
    expect(await addItem.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(7);
    await page.keyboard.type('After');
    await expect(addItem).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the checklist tab return' });
  }
);

test(
  'BUG-144.19 restores the Note title field and its draft after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note title',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/notes/${note.id}`);
    const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(titleInput).toHaveValue('Tab return Note title');
    await titleInput.fill('Before ');
    await titleInput.evaluate((element: HTMLInputElement) =>
      element.setSelectionRange(element.value.length, element.value.length)
    );
    await expectUiInvariants(page, { step: 'after typing before the Note title tab return' });

    await returnFromSecondPage(page);

    await expect(titleInput).toBeFocused();
    await expect(titleInput).toHaveValue('Before ');
    expect(await titleInput.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(
      7
    );
    await page.keyboard.type('After');
    await expect(titleInput).toHaveValue('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Note title tab return' });
  }
);

test(
  'BUG-144.19 restores the TipTap body caret and draft after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note body',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/notes/${note.id}`);
    const editor = page.getByLabel('Note content editor', { exact: true });
    await expect(editor).toBeVisible();
    await editor.focus();
    await page.keyboard.type('Before ');
    await expectUiInvariants(page, { step: 'after typing before the Note body tab return' });

    await returnFromSecondPage(page);

    await expect(editor).toBeFocused();
    await expect(editor).toContainText('Before ');
    await page.keyboard.type('After');
    await expect(editor).toContainText('Before After');
    await expectUiInvariants(page, { step: 'after typing after the Note body tab return' });
  }
);

test(
  'BUG-144.19 restores the Note card and sidebar link after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: 'Tab return Note card',
      content: noteDocument(),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/notes');
    const card = page.locator(`[data-note-id="${note.id}"] a[href]`);
    await expect(card).toBeVisible();
    await card.focus();
    await returnFromSecondPage(page);
    await expect(card).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring a Note card after tab return' });

    const sidebarLink = page.getByRole('link', { name: 'Notes', exact: true }).first();
    await sidebarLink.focus();
    await returnFromSecondPage(page);
    await expect(sidebarLink).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after restoring the Notes sidebar link after tab return',
    });
  }
);

test(
  'BUG-144.19 keeps an open Radix Task dialog focused inside the dialog after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: 'Tab return Task dialog' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks/${task.id}`);
    const trash = page.getByRole('button', { name: 'Move to Trash', exact: true });
    const cancel = page.getByRole('alertdialog').getByRole('button', {
      name: 'Cancel',
      exact: true,
    });
    await expect(trash).toBeVisible();
    await trash.focus();
    await pressAndExpectFocus(page, 'Enter', cancel, {
      target: trash,
      step: 'after opening the Task trash dialog before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the Task trash dialog' });

    await returnFromSecondPage(page, { blurActive: true });

    await expect(cancel).toBeFocused();
    await expectUiInvariants(page, { step: 'after restoring focus inside the Task trash dialog' });
  }
);

test(
  'BUG-144.19 closes the navigation drawer and focuses its trigger after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ api, page }) => {
    await api.createTask({ title: 'Tab return navigation drawer' });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/tasks');
    const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    const close = drawer.getByRole('button', { name: 'Close navigation', exact: true });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await pressAndExpectFocus(page, 'Enter', close, {
      target: trigger,
      step: 'after opening the navigation drawer before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the navigation drawer' });

    await returnFromSecondPage(page, { blurActive: true });

    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expectUiInvariants(page, { step: 'after closing the drawer on tab return' });
  }
);

test(
  'BUG-144.19 keeps the native Note leave guard focused inside its dialog after tab return',
  { tag: ['@BUG-144.19'] },
  async ({ owner, page }) => {
    void owner;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/notes/new');
    await page.getByRole('textbox', { name: 'Note title', exact: true }).fill('Unsaved note draft');
    const home = page.getByRole('link', { name: 'Home', exact: true }).first();
    const stay = page
      .getByRole('dialog', { name: 'Your note has unsaved changes' })
      .getByRole('button', {
        name: 'Stay',
        exact: true,
      });
    await home.focus();
    await pressAndExpectFocus(page, 'Enter', stay, {
      target: home,
      step: 'after opening the native Note leave guard before tab return',
    });
    await expectUiInvariants(page, { step: 'after opening the native Note leave guard' });

    await returnFromSecondPage(page, {
      focusDuringCheck: page.locator('dialog[open] button').filter({ hasText: 'Stay' }),
    });

    await expect(stay).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after restoring focus inside the native Note leave guard',
    });
  }
);

test(
  'BUG-144.19 returns an expired session to the Login heading after a real second page return',
  { tag: ['@BUG-144.19'] },
  async ({ api, owner, page, baseURL }) => {
    void owner;
    await api.createTask({ title: 'Task before expired tab return' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const row = page.getByRole('button', { name: /Open .+ TASK-\d+$/ }).first();
    await expect(row).toBeVisible();
    await row.focus();
    await expectUiInvariants(page, { step: 'before expiring the session in another page' });

    await returnFromSecondPage(page, {
      expectedOutcome: 'signed-out',
      whileAway: async () => expireSession(page.context(), baseURL!),
    });

    await expect(page).toHaveURL(/\/login$/);
    const loginHeading = page.getByRole('heading', { name: 'Welcome back', exact: true });
    await expect(loginHeading).toBeFocused();
    await expectUiInvariants(page, { step: 'after the expired session returns to Login' });
  }
);
