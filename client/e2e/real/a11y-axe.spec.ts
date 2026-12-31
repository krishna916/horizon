import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { TEXT_FILE } from '../support/files';
import { expect, test } from '../support/fixtures';
import type { AxeExclusion } from '../support/axe';
import { expectNoAxeViolations } from '../support/axe';
import { expectUiInvariants } from '../support/ui-invariants';
import { taskOpenerName } from '../support/task-visibility';

type AxeApi = ReturnType<typeof createApi>;

interface AxeContext {
  readonly api: AxeApi;
  readonly page: Page;
}

interface AxeState {
  readonly name: string;
  readonly setup: (context: AxeContext) => Promise<void>;
  readonly allowBodyFocus?: true;
  readonly exclusions?: readonly AxeExclusion[];
}

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

const COLOR_CONTRAST = ['color-contrast'] as const;

const AUTH_PAGE_EXCLUSIONS: readonly AxeExclusion[] = [
  {
    selector: 'div:has(> a[href="/help"]) > a[href="/privacy"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
  {
    selector: 'div:has(> a[href="/help"]) > a[href="/terms"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
  {
    selector: 'div:has(> a[href="/help"]) > a[href="/help"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
  {
    selector: 'span[class~="text-zinc-500"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
  {
    selector: 'ul > li > span:last-child',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
  {
    selector: 'div[class~="mt-auto"] > span[class~="text-muted-foreground/60"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
];

const REGISTER_PAGE_EXCLUSIONS: readonly AxeExclusion[] = [
  ...AUTH_PAGE_EXCLUSIONS,
  {
    selector: 'div[class~="relative"] > span[class~="text-muted-foreground/60"]',
    rules: COLOR_CONTRAST,
    issue: 147,
  },
];

const PROFILE_LABEL_EXCLUSION: AxeExclusion = {
  selector: 'span[class~="text-[10px]"][class~="text-muted-foreground"]:has(+ span[title])',
  rules: COLOR_CONTRAST,
  issue: 148,
};

const SELECTED_TASK_KEY_EXCLUSION: AxeExclusion = {
  selector: 'button[aria-pressed="true"] > div > div > span:first-child',
  rules: COLOR_CONTRAST,
  issue: 148,
};

const DESTRUCTIVE_BUTTON_SELECTOR = '[data-slot="button"][data-variant="destructive"]';

const DESTRUCTIVE_BUTTON_EXCLUSION: AxeExclusion = {
  selector: DESTRUCTIVE_BUTTON_SELECTOR,
  rules: COLOR_CONTRAST,
  issue: 149,
};

const SHELL_EXCLUSIONS: readonly AxeExclusion[] = [PROFILE_LABEL_EXCLUSION];

function nameStartingWith(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}\\b`);
}

const STATES: readonly AxeState[] = [
  {
    name: 'login',
    allowBodyFocus: true,
    exclusions: AUTH_PAGE_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.context().clearCookies();
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible();
    },
  },
  {
    name: 'register',
    allowBodyFocus: true,
    exclusions: REGISTER_PAGE_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.context().clearCookies();
      await page.goto('/register');
      await expect(
        page.getByRole('heading', { name: 'Create your account', exact: true })
      ).toBeVisible();
    },
  },
  {
    name: 'Home',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.goto('/');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Home', exact: true })
      ).toBeVisible();
    },
  },
  {
    name: 'Notes Cards',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Notes Cards');
      await api.createNote({ title, content: textDocument('Cards view content.') });
      await page.goto('/notes');
      const cards = page.getByRole('list', { name: 'Notes cards', exact: true });
      await expect(cards).toBeVisible();
      await expect(cards.getByRole('link', { name: nameStartingWith(title) })).toBeVisible();
    },
  },
  {
    name: 'Notes List',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Notes List');
      await api.createNote({ title, content: textDocument('List view content.') });
      await page.goto('/notes');
      const cards = page.getByRole('list', { name: 'Notes cards', exact: true });
      await expect(cards).toBeVisible();
      await expect(cards.getByRole('link', { name: nameStartingWith(title) })).toBeVisible();
      await page.getByRole('button', { name: 'List', exact: true }).click();
      const notesList = page.getByRole('list', { name: 'Notes list', exact: true });
      await expect(notesList).toBeVisible();
      await expect(notesList.getByRole('link', { name: nameStartingWith(title) })).toBeVisible();
    },
  },
  {
    name: 'Note editor empty',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.goto('/notes/new');
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toBeVisible();
      await expect(page.locator('[contenteditable="true"]').last()).toBeVisible();
    },
  },
  {
    name: 'Note editor with content',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Note editor');
      const note = await api.createNote({
        title,
        content: textDocument('Content in the Note editor.'),
      });
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      await expect(page.locator('[contenteditable="true"]').last()).toBeVisible();
    },
  },
  {
    name: 'Note guard',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Note guard');
      const note = await api.createNote({
        title,
        content: textDocument('Saved Note content for guard setup.'),
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/notes/${note.id}`);
      const noteTitle = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(noteTitle).toHaveValue(title);
      await noteTitle.fill(`${title} draft`);
      await expect(noteTitle).toHaveValue(`${title} draft`);
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await drawer.getByRole('link', { name: 'Tasks', exact: true }).click();
      await expect(page.locator('dialog[open][aria-labelledby="note-leave-title"]')).toBeVisible();
    },
  },
  {
    name: 'failed page-change session check',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/tasks');
      await page.route('**/api/v1/users/me', async (route) => {
        if (route.request().method() !== 'GET') {
          await route.fallback();
          return;
        }
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: '{}',
        });
      });
      await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
      await expect(page).toHaveURL(/\/notes\/?$/);
      const retry = page.getByRole('button', {
        name: 'Retry session verification',
        exact: true,
      });
      await expect(retry).toBeVisible();
      await expect(retry).toBeFocused();
    },
  },
  {
    name: 'Note sign-out guard',
    exclusions: [...SHELL_EXCLUSIONS, DESTRUCTIVE_BUTTON_EXCLUSION],
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Note sign-out guard');
      const note = await api.createNote({ title });
      await page.goto(`/notes/${note.id}`);
      const noteTitle = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(noteTitle).toHaveValue(title);

      await page.clock.install();
      await noteTitle.fill(`${title} draft`);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      const signOutGuard = page.getByRole('dialog');
      await expect(signOutGuard).toContainText('Sign out with an unsaved note');
      await expect(
        signOutGuard.getByRole('button', {
          name: 'Discard unsent changes and sign out',
          exact: true,
        })
      ).toBeVisible();

      await page.clock.resume();
      await expect(signOutGuard.locator(DESTRUCTIVE_BUTTON_SELECTOR).first()).toBeVisible();
    },
  },
  {
    name: 'Note conflict confirm',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Note conflict confirm');
      const note = await api.createNote({ title });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/notes/${note.id}`);
      const noteTitle = page.getByRole('textbox', { name: 'Note title', exact: true });
      await expect(noteTitle).toHaveValue(title);

      const remoteUpdate = await api.updateNote(note.id, {
        title: `${title} remote`,
        expectedVersion: note.version,
      });
      expect(remoteUpdate.status).toBe(200);
      const conflictResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/notes/${note.id}` &&
          response.request().method() === 'PATCH'
      );
      await noteTitle.fill(`${title} local`);
      expect((await conflictResponse).status()).toBe(409);
      const keepMyVersion = page.getByRole('button', { name: 'Keep my version', exact: true });
      await expect(keepMyVersion).toBeVisible();
      await keepMyVersion.click();
      const confirmation = page.getByRole('dialog');
      await expect(confirmation).toContainText('Keep your version?');
      await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    },
  },
  {
    name: 'attachment preview dialog',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe attachment preview');
      const note = await api.createNote({ title, content: textDocument('Preview setup.') });
      await api.uploadAttachment(note.id, TEXT_FILE, note.version);
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      const preview = page.getByRole('button', {
        name: `Preview ${TEXT_FILE.name}`,
        exact: true,
      });
      await expect(preview).toBeVisible();
      await preview.click();
      await expect(page.getByRole('dialog', { name: TEXT_FILE.name, exact: true })).toBeVisible();
    },
  },
  {
    name: 'link popup',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe link popup');
      const note = await api.createNote({
        title,
        content: textDocument('Select this link text.'),
      });
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      const editor = page.locator('[contenteditable="true"]').last();
      await expect(editor).toBeVisible();
      await editor.evaluate((element) => {
        const selection = window.getSelection();
        if (!selection) throw new Error('The Note editor selection is unavailable');
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.getByRole('button', { name: 'Link', exact: true }).click();
      const popup = page.locator('dialog[open][aria-label="Edit link"]');
      await expect(popup).toBeVisible();
      await expect(popup.getByRole('textbox', { name: 'Link URL', exact: true })).toBeFocused();
    },
  },
  {
    name: 'Tasks list',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Tasks list');
      const task = await api.createTask({ title });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: taskOpenerName(task) })).toBeVisible();
    },
  },
  {
    name: 'Task split at 1280px',
    allowBodyFocus: true,
    exclusions: [...SHELL_EXCLUSIONS, SELECTED_TASK_KEY_EXCLUSION],
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Task split');
      const task = await api.createTask({ title });
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    },
  },
  {
    name: 'Task overlay at 800px',
    allowBodyFocus: true,
    exclusions: [...SHELL_EXCLUSIONS, SELECTED_TASK_KEY_EXCLUSION],
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Task overlay');
      const task = await api.createTask({ title });
      await page.setViewportSize({ width: 800, height: 844 });
      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(page.locator('[role="dialog"][aria-label="Task details"]')).toBeVisible();
    },
  },
  {
    name: 'Task guard',
    exclusions: [...SHELL_EXCLUSIONS, SELECTED_TASK_KEY_EXCLUSION, DESTRUCTIVE_BUTTON_EXCLUSION],
    setup: async ({ api, page }) => {
      const title = uniqueTitle('axe Task guard');
      const task = await api.createTask({ title });
      await page.setViewportSize({ width: 900, height: 844 });
      await page.goto('/tasks');
      await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await page.goto(`/tasks?task=${task.id}`);
      const taskTitleButton = page.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      });
      await expect(taskTitleButton).toBeVisible();
      await taskTitleButton.dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await expect(titleInput).toBeVisible();
      await titleInput.fill(`${title} draft`);
      await expect(titleInput).toHaveValue(`${title} draft`);
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await drawer.getByRole('link', { name: 'Notes', exact: true }).click();
      await expect(
        page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
      ).toBeVisible();
      await page.setViewportSize({ width: 800, height: 844 });
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      await expect(
        page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
      ).toBeVisible();
    },
  },
  {
    name: 'mobile navigation drawer at 390px',
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Home', exact: true })
      ).toBeVisible();
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
    },
  },
  {
    name: 'Settings',
    allowBodyFocus: true,
    exclusions: SHELL_EXCLUSIONS,
    setup: async ({ page }) => {
      await page.goto('/settings');
      await expect(
        page.getByRole('main').getByRole('heading', { name: 'Settings', level: 2 })
      ).toBeVisible();
    },
  },
];

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`axe accessibility scans in ${colorScheme} color scheme`, () => {
    test.use({ colorScheme });

    for (const state of STATES) {
      test(`has no untracked axe violations on ${state.name}`, async ({ api, page }) => {
        await state.setup({ api, page });
        await expectUiInvariants(page, {
          step: `after setting up ${state.name}`,
          ...(state.allowBodyFocus ? { allowBodyFocus: true } : {}),
        });
        await expectNoAxeViolations(page, {
          step: `${state.name} (${colorScheme})`,
          exclusions: state.exclusions,
        });
      });
    }
  });
}
