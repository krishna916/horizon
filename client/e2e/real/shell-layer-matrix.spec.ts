import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { taskOpenerName } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

type ShellApi = ReturnType<typeof createApi>;
type Layer =
  | 'navigation drawer'
  | 'Task overlay'
  | 'Task guard'
  | 'Note guard'
  | 'link popup'
  | 'Task overlay + open drawer'
  | 'in-flow mode change';
type Action = 'resize across 845px' | 'Escape' | 'backdrop click' | 'keyboard activation';

interface LayerContext {
  readonly api: ShellApi;
  readonly page: Page;
  readonly title?: string;
  readonly taskId?: number;
  readonly taskRow?: Locator;
  readonly taskDialog?: Locator;
  readonly taskTitleButton?: Locator;
  readonly titleInput?: Locator;
  readonly taskGuard?: Locator;
  readonly drawer?: Locator;
  readonly navigationTrigger?: Locator;
  readonly navigationLink?: Locator;
  readonly signOutButton?: Locator;
  readonly noteGuard?: Locator;
  readonly noteTitleInput?: Locator;
  readonly noteDraftTitle?: string;
  readonly stayButton?: Locator;
  readonly editor?: Locator;
  readonly linkPopup?: Locator;
  readonly linkInput?: Locator;
}

interface LayerCase {
  readonly layer: Layer;
  readonly action: Action;
  readonly key?: 'Enter' | 'Space';
  readonly knownDefect?: { readonly issue: number };
  readonly setup: (ctx: LayerContext) => Promise<void>;
  readonly act: (ctx: LayerContext) => Promise<void>;
  readonly expectAfter: (ctx: LayerContext) => Promise<void>;
  readonly allowBodyAfterSetup?: boolean;
  readonly reProvesAc1006?: true;
}

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function requireValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing ${label} in layer matrix context`);
  return value;
}

function getTaskRow(page: Page, task: { key: string; title: string }): Locator {
  return page.getByRole('button', { name: taskOpenerName(task) });
}

function getTaskDialog(page: Page): Locator {
  return page.locator('[role="dialog"][aria-label="Task details"]');
}

async function createTaskList(ctx: LayerContext, openPanel: boolean): Promise<void> {
  const title = uniqueTitle('Shell matrix Task');
  const task = await ctx.api.createTask({ title });
  const { page } = ctx;

  await page.setViewportSize({ width: 900, height: 844 });
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
  const hideSidebar = page.getByRole('button', { name: 'Hide sidebar', exact: true });
  await hideSidebar.click();
  await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);

  const taskRow = getTaskRow(page, task);
  await expect(taskRow).toBeVisible();
  Object.assign(ctx, { title, taskId: task.id, taskRow });

  if (openPanel) {
    await taskRow.click();
    await expect(page).toHaveURL(new RegExp(`[?&]task=${task.id}(?:&|$)`));
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    Object.assign(ctx, {
      taskDialog: getTaskDialog(page),
      taskTitleButton: page.getByRole('button', {
        name: `Task title: ${title}`,
        exact: true,
      }),
    });
  }
}

async function openNavigationDrawer(ctx: LayerContext): Promise<void> {
  const { page } = ctx;
  const navigationTrigger = page.getByRole('button', { name: 'Open navigation', exact: true });
  await navigationTrigger.click();
  const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
  await expect(drawer).toBeVisible();
  Object.assign(ctx, { navigationTrigger, drawer });
}

async function setupTaskOverlayFromUrl(ctx: LayerContext): Promise<void> {
  await createTaskList(ctx, false);
  const { page } = ctx;
  const title = requireValue(ctx.title, 'Task title');
  const taskId = requireValue(ctx.taskId, 'Task id');
  await page.goto(`/tasks?task=${taskId}`);
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await page.setViewportSize({ width: 844, height: 844 });
  const taskDialog = getTaskDialog(page);
  await expect(taskDialog).toBeVisible();
  Object.assign(ctx, {
    taskDialog,
    taskTitleButton: page.getByRole('button', { name: `Task title: ${title}`, exact: true }),
  });
}

async function setupTaskGuard(ctx: LayerContext): Promise<void> {
  await createTaskList(ctx, true);
  const { page } = ctx;
  const title = requireValue(ctx.title, 'Task title');
  const taskId = requireValue(ctx.taskId, 'Task id');
  const taskTitleButton = requireValue(ctx.taskTitleButton, 'Task title button');
  await taskTitleButton.dblclick();
  const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
  await expect(titleInput).toBeVisible();
  const draftTitle = `${title} kept in draft`;
  await titleInput.fill(draftTitle);
  await expect(titleInput).toHaveValue(draftTitle);
  Object.assign(ctx, { titleInput });

  await openNavigationDrawer(ctx);
  const navigationLink = requireValue(ctx.drawer, 'Navigation drawer').getByRole('link', {
    name: 'Notes',
    exact: true,
  });
  await navigationLink.click();
  const taskGuard = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
  await expect(taskGuard).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]task=${taskId}(?:&|$)`));
  Object.assign(ctx, { taskGuard, navigationLink });
}

async function setupNoteGuard(ctx: LayerContext): Promise<void> {
  const { page } = ctx;
  const title = uniqueTitle('Shell matrix Note');
  const note = await ctx.api.createNote({
    title,
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note guard draft.' }] }],
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/notes/${note.id}`);
  const noteTitleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
  await expect(noteTitleInput).toHaveValue(title);
  const noteDraftTitle = `${title} kept in draft`;
  await noteTitleInput.fill(noteDraftTitle);
  await expect(noteTitleInput).toHaveValue(noteDraftTitle);
  Object.assign(ctx, { title, noteTitleInput, noteDraftTitle });

  await openNavigationDrawer(ctx);
  const navigationLink = requireValue(ctx.drawer, 'Navigation drawer').getByRole('link', {
    name: 'Tasks',
    exact: true,
  });
  await navigationLink.click();
  const noteGuard = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
  await expect(noteGuard).toBeVisible();
  const stayButton = noteGuard.getByRole('button', { name: 'Stay', exact: true });
  await expect(stayButton).toBeVisible();
  Object.assign(ctx, { noteGuard, stayButton, navigationLink });
}

async function setupNoteDrawerSignOutGuard(ctx: LayerContext): Promise<void> {
  const { page } = ctx;
  const title = uniqueTitle('Shell matrix drawer sign-out Note');
  const note = await ctx.api.createNote({ title });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/notes/${note.id}`);
  const noteTitleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
  await expect(noteTitleInput).toHaveValue(title);
  await noteTitleInput.fill(`${title} kept in draft`);
  await expect(noteTitleInput).toHaveValue(`${title} kept in draft`);

  await openNavigationDrawer(ctx);
  const drawer = requireValue(ctx.drawer, 'Navigation drawer');
  const signOutButton = drawer.getByRole('button', { name: 'Sign out', exact: true });
  await signOutButton.click();
  const noteGuard = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
  await expect(noteGuard).toBeVisible();
  const stayButton = noteGuard.getByRole('button', { name: 'Stay', exact: true });
  await expect(stayButton).toBeFocused();
  Object.assign(ctx, { noteGuard, signOutButton, stayButton, noteTitleInput });
}

async function setupLinkPopup(ctx: LayerContext): Promise<void> {
  const { page } = ctx;
  const title = uniqueTitle('Shell matrix link popup');
  const note = await ctx.api.createNote({
    title,
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Select this link text.' }] }],
    },
  });
  await page.setViewportSize({ width: 900, height: 844 });
  await page.goto(`/notes/${note.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(title);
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
  const linkPopup = page.locator('dialog[open][aria-label="Edit link"]');
  const linkInput = linkPopup.getByRole('textbox', { name: 'Link URL', exact: true });
  await expect(linkPopup).toBeVisible();
  await expect(linkPopup).not.toHaveAttribute('aria-modal', 'true');
  await expect(linkInput).toBeFocused();
  Object.assign(ctx, { title, editor, linkPopup, linkInput });
}

const CASES: readonly LayerCase[] = [
  {
    layer: 'navigation drawer',
    action: 'resize across 845px',
    reProvesAc1006: true,
    setup: async (ctx) => {
      await createTaskList(ctx, true);
      await openNavigationDrawer(ctx);
    },
    act: async ({ page }) => {
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(getTaskDialog(page)).toBeVisible();
    },
    expectAfter: async ({ drawer, page }) => {
      const openDrawer = requireValue(drawer, 'Navigation drawer');
      await expect(openDrawer).toBeVisible();
      await expect(getTaskDialog(page)).toBeVisible();
      expect(await openDrawer.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
    },
  },
  {
    layer: 'navigation drawer',
    action: 'Escape',
    reProvesAc1006: true,
    setup: async (ctx) => {
      const { page } = ctx;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', exact: true })
      ).toBeVisible();
      await openNavigationDrawer(ctx);
    },
    act: async ({ navigationTrigger, page }) => {
      await pressAndExpectFocus(
        page,
        'Escape',
        requireValue(navigationTrigger, 'Navigation trigger'),
        { step: 'close navigation drawer with Escape' }
      );
    },
    expectAfter: async ({ drawer, navigationTrigger }) => {
      await expect(requireValue(drawer, 'Navigation drawer')).toHaveCount(0);
      await expect(requireValue(navigationTrigger, 'Navigation trigger')).toBeFocused();
    },
  },
  {
    layer: 'navigation drawer',
    action: 'backdrop click',
    reProvesAc1006: true,
    setup: async (ctx) => {
      const { page } = ctx;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', exact: true })
      ).toBeVisible();
      await openNavigationDrawer(ctx);
    },
    act: async ({ page }) => {
      await page.getByTestId('navigation-drawer-backdrop').click({ position: { x: 350, y: 180 } });
    },
    expectAfter: async ({ drawer, navigationTrigger }) => {
      await expect(requireValue(drawer, 'Navigation drawer')).toHaveCount(0);
      await expect(requireValue(navigationTrigger, 'Navigation trigger')).toBeFocused();
    },
  },
  {
    layer: 'navigation drawer',
    action: 'keyboard activation',
    reProvesAc1006: true,
    setup: async (ctx) => {
      const { page } = ctx;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', exact: true })
      ).toBeVisible();
      await openNavigationDrawer(ctx);
      Object.assign(ctx, {
        navigationLink: requireValue(ctx.drawer, 'Navigation drawer').getByRole('link', {
          name: 'Notes',
          exact: true,
        }),
      });
    },
    act: async ({ navigationLink, page }) => {
      await pressAndExpectFocus(
        page,
        'Enter',
        page.getByRole('button', { name: 'Open navigation', exact: true }),
        {
          target: requireValue(navigationLink, 'Notes navigation link'),
        }
      );
      await expect(page).toHaveURL(/\/notes\/?$/);
    },
    expectAfter: async ({ drawer, navigationTrigger }) => {
      await expect(requireValue(drawer, 'Navigation drawer')).toHaveCount(0);
      await expect(requireValue(navigationTrigger, 'Navigation trigger')).toBeFocused();
    },
  },
  {
    layer: 'Task overlay',
    action: 'resize across 845px',
    reProvesAc1006: true,
    setup: async (ctx) => {
      await createTaskList(ctx, true);
      const { page } = ctx;
      const title = requireValue(ctx.title, 'Task title');
      const taskTitleButton = requireValue(ctx.taskTitleButton, 'Task title button');
      await taskTitleButton.dblclick();
      const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
      await expect(titleInput).toBeVisible();
      const draftTitle = `${title} transition draft`;
      await titleInput.fill(draftTitle);
      await expect(titleInput).toHaveValue(draftTitle);
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(requireValue(ctx.taskDialog, 'Task overlay')).toBeVisible();
      await titleInput.evaluate((element) => {
        const input = element as HTMLTextAreaElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      Object.assign(ctx, { titleInput });
    },
    act: async ({ page }) => {
      await page.setViewportSize({ width: 845, height: 844 });
      await expect(getTaskDialog(page)).toHaveCount(0);
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(getTaskDialog(page)).toBeVisible();
    },
    expectAfter: async ({ page, titleInput, title }) => {
      const input = requireValue(titleInput, 'Task title input');
      const value = `${requireValue(title, 'Task title')} transition draft`;
      await expect(input).toHaveValue(value);
      expect(
        await input.evaluate((element) => ({
          active: document.activeElement === element,
          caret: (element as HTMLTextAreaElement).selectionStart,
        }))
      ).toEqual({ active: true, caret: value.length });
      await expect(getTaskDialog(page)).toBeVisible();
    },
  },
  {
    layer: 'Task overlay',
    action: 'Escape',
    reProvesAc1006: true,
    setup: setupTaskOverlayFromUrl,
    act: async ({ page, taskRow }) => {
      const row = requireValue(taskRow, 'Task row');
      await pressAndExpectFocus(page, 'Escape', row);
      await expect(getTaskDialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/tasks\/?$/);
      await expect(row).toBeFocused();
    },
    expectAfter: async ({ page, taskRow }) => {
      const row = requireValue(taskRow, 'Task row');
      await expect(getTaskDialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/tasks\/?$/);
      await expect(row).toBeFocused();
    },
  },
  {
    layer: 'Task overlay',
    action: 'backdrop click',
    reProvesAc1006: true,
    setup: setupTaskOverlayFromUrl,
    act: async ({ page, taskRow }) => {
      const row = requireValue(taskRow, 'Task row');
      await page.getByTestId('task-overlay-backdrop').click({ position: { x: 8, y: 8 } });
      await expect(getTaskDialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/tasks\/?$/);
      await expect(row).toBeFocused();
    },
    expectAfter: async ({ page, taskRow }) => {
      const row = requireValue(taskRow, 'Task row');
      await expect(getTaskDialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/tasks\/?$/);
      await expect(row).toBeFocused();
    },
  },
  {
    layer: 'Task overlay',
    action: 'keyboard activation',
    reProvesAc1006: true,
    setup: async (ctx) => {
      await createTaskList(ctx, false);
      await ctx.page.setViewportSize({ width: 844, height: 844 });
    },
    act: async ({ page, taskId, taskRow, title }) => {
      const taskTitleButton = page.getByRole('button', {
        name: `Task title: ${requireValue(title, 'Task title')}`,
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', taskTitleButton, {
        target: requireValue(taskRow, 'Task row'),
      });
      await expect(getTaskDialog(page)).toBeVisible();
      await expect(page).toHaveURL(
        new RegExp(`[?&]task=${requireValue(taskId, 'Task id')}(?:&|$)`)
      );
    },
    expectAfter: async ({ page, title }) => {
      await expect(getTaskDialog(page)).toBeVisible();
      await expect(
        page.getByRole('button', {
          name: `Task title: ${requireValue(title, 'Task title')}`,
          exact: true,
        })
      ).toBeFocused();
    },
  },
  {
    layer: 'Task guard',
    action: 'resize across 845px',
    reProvesAc1006: true,
    setup: setupTaskGuard,
    act: async ({ page, taskGuard }) => {
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(requireValue(taskGuard, 'Task guard')).toBeVisible();
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      expect(
        await requireValue(taskGuard, 'Task guard').evaluate((element) =>
          element.contains(document.activeElement)
        )
      ).toBe(true);
    },
    expectAfter: async ({ taskGuard, page }) => {
      await expect(requireValue(taskGuard, 'Task guard')).toBeVisible();
      expect(
        await requireValue(taskGuard, 'Task guard').evaluate((element) =>
          element.contains(document.activeElement)
        )
      ).toBe(true);
      await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
    },
  },
  {
    layer: 'Task guard',
    action: 'Escape',
    reProvesAc1006: true,
    setup: setupTaskGuard,
    act: async ({ page, titleInput }) => {
      await pressAndExpectFocus(page, 'Escape', requireValue(titleInput, 'Task title input'));
    },
    expectAfter: async ({ page, taskGuard, titleInput, title }) => {
      await expect(requireValue(taskGuard, 'Task guard')).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]task=\d+(?:&|$)/);
      await expect(requireValue(titleInput, 'Task title input')).toHaveValue(
        `${requireValue(title, 'Task title')} kept in draft`
      );
      await expect(requireValue(titleInput, 'Task title input')).toBeFocused();
    },
  },
  {
    layer: 'Task guard',
    action: 'backdrop click',
    setup: async (ctx) => {
      await setupTaskGuard(ctx);
      await expect(ctx.page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'split');
    },
    act: async ({ page }) => {
      await page.getByTestId('task-draft-navigation-backdrop').click({
        position: { x: 8, y: 8 },
      });
    },
    expectAfter: async ({ page, taskGuard, title }) => {
      const guard = requireValue(taskGuard, 'Task guard');
      await expect(guard).toBeVisible();
      await expect(page).toHaveURL(/[?&]task=\d+(?:&|$)/);
      await expect(page.locator('textarea[aria-label="Title"]')).toHaveValue(
        `${requireValue(title, 'Task title')} kept in draft`
      );
      await expect(guard.getByRole('button', { name: 'Keep editing', exact: true })).toBeFocused();
    },
  },
  ...(['Enter', 'Space'] as const).map((key): LayerCase => ({
    layer: 'Task guard',
    action: 'keyboard activation',
    key,
    reProvesAc1006: true,
    setup: setupTaskGuard,
    act: async ({ page, taskGuard, titleInput }) => {
      await pressAndExpectFocus(page, key, requireValue(titleInput, 'Task title input'), {
        target: requireValue(taskGuard, 'Task guard').getByRole('button', {
          name: 'Keep editing',
          exact: true,
        }),
      });
    },
    expectAfter: async ({ page, taskGuard, titleInput, title }) => {
      await expect(requireValue(taskGuard, 'Task guard')).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]task=\d+(?:&|$)/);
      await expect(requireValue(titleInput, 'Task title input')).toHaveValue(
        `${requireValue(title, 'Task title')} kept in draft`
      );
      await expect(requireValue(titleInput, 'Task title input')).toBeFocused();
    },
  })),
  {
    layer: 'Note guard',
    action: 'resize across 845px',
    reProvesAc1006: true,
    setup: setupNoteGuard,
    act: async ({ page, noteGuard }) => {
      await page.setViewportSize({ width: 844, height: 844 });
      await expect(requireValue(noteGuard, 'Note guard')).toBeVisible();
    },
    expectAfter: async ({ page, noteGuard }) => {
      const guard = requireValue(noteGuard, 'Note guard');
      await expect(guard).toBeVisible();
      expect(await guard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await expect(page.locator('dialog[open][aria-labelledby="note-leave-title"]')).toHaveCount(1);
    },
  },
  {
    layer: 'Note guard',
    action: 'Escape',
    reProvesAc1006: true,
    setup: setupNoteGuard,
    act: async ({ page, navigationTrigger }) => {
      await pressAndExpectFocus(
        page,
        'Escape',
        requireValue(navigationTrigger, 'Navigation trigger')
      );
    },
    expectAfter: async ({ page, noteGuard, noteTitleInput, noteDraftTitle, navigationTrigger }) => {
      await expect(requireValue(noteGuard, 'Note guard')).toHaveCount(0);
      await expect(page).toHaveURL(/\/notes\/\d+\/?$/);
      await expect(requireValue(noteTitleInput, 'Note title input')).toHaveValue(
        requireValue(noteDraftTitle, 'Note draft title')
      );
      await expect(requireValue(navigationTrigger, 'Navigation trigger')).toBeFocused();
    },
  },
  {
    layer: 'Note guard',
    action: 'backdrop click',
    reProvesAc1006: true,
    setup: setupNoteGuard,
    act: async ({ page }) => {
      await page.mouse.click(8, 8);
    },
    expectAfter: async ({ page, noteGuard, noteTitleInput, noteDraftTitle }) => {
      const guard = requireValue(noteGuard, 'Note guard');
      await expect(guard).toBeVisible();
      expect(await guard.evaluate((element) => element.contains(document.activeElement))).toBe(
        true
      );
      await expect(page).toHaveURL(/\/notes\/\d+\/?$/);
      await expect(requireValue(noteTitleInput, 'Note title input')).toHaveValue(
        requireValue(noteDraftTitle, 'Note draft title')
      );
    },
  },
  ...(['Enter', 'Space'] as const).map((key): LayerCase => ({
    layer: 'Note guard',
    action: 'keyboard activation',
    key,
    reProvesAc1006: true,
    setup: setupNoteGuard,
    act: async ({ page, navigationTrigger, noteGuard, stayButton }) => {
      await pressAndExpectFocus(page, key, requireValue(navigationTrigger, 'Navigation trigger'), {
        target: requireValue(stayButton, 'Stay button'),
      });
      await expect(requireValue(noteGuard, 'Note guard')).toHaveCount(0);
    },
    expectAfter: async ({ page, noteTitleInput, noteDraftTitle, navigationTrigger }) => {
      await expect(page).toHaveURL(/\/notes\/\d+\/?$/);
      await expect(requireValue(noteTitleInput, 'Note title input')).toHaveValue(
        requireValue(noteDraftTitle, 'Note draft title')
      );
      await expect(requireValue(navigationTrigger, 'Navigation trigger')).toBeFocused();
    },
  })),
  {
    layer: 'link popup',
    action: 'resize across 845px',
    setup: setupLinkPopup,
    act: async ({ page }) => {
      await page.setViewportSize({ width: 844, height: 844 });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(844);
    },
    expectAfter: async ({ page, linkPopup, linkInput }) => {
      const popup = requireValue(linkPopup, 'Link popup');
      const input = requireValue(linkInput, 'Link URL input');
      await expect(popup).toBeVisible();
      const bounds = await popup.boundingBox();
      const viewportWidth = await page.evaluate(() => window.innerWidth);
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewportWidth);
      await expect(input).toBeFocused();
    },
  },
  {
    // Known defect #142: Escape does not return focus from the link popup to the Note editor.
    layer: 'link popup',
    action: 'Escape',
    knownDefect: { issue: 142 },
    setup: setupLinkPopup,
    act: async ({ page }) => {
      // The final assertion owns the exact focus check.
      // g4-exempt: known defect #142
      await page.keyboard.press('Escape');
    },
    expectAfter: async ({ editor, linkPopup }) => {
      const popupClosed = (await requireValue(linkPopup, 'Link popup').count()) === 0;
      const editorFocused = await requireValue(editor, 'Note editor').evaluate(
        (element) => document.activeElement === element
      );
      expect({ popupClosed, editorFocused }).toEqual({ popupClosed: true, editorFocused: true });
    },
  },
  {
    layer: 'link popup',
    action: 'keyboard activation',
    setup: async (ctx) => {
      await setupLinkPopup(ctx);
      await requireValue(ctx.linkInput, 'Link URL input').fill('https://example.com/horizon-136');
    },
    act: async ({ editor, linkInput, page }) => {
      await pressAndExpectFocus(page, 'Enter', requireValue(editor, 'Note editor'), {
        target: requireValue(linkInput, 'Link URL input'),
      });
    },
    expectAfter: async ({ editor, linkPopup }) => {
      await expect(requireValue(linkPopup, 'Link popup')).toHaveCount(0);
      await expect(requireValue(editor, 'Note editor').locator('a')).toHaveAttribute(
        'href',
        'https://example.com/horizon-136'
      );
    },
  },
  {
    layer: 'Task overlay + open drawer',
    action: 'Escape',
    reProvesAc1006: true,
    setup: async (ctx) => {
      await createTaskList(ctx, true);
      await openNavigationDrawer(ctx);
      await ctx.page.setViewportSize({ width: 844, height: 844 });
      await expect(getTaskDialog(ctx.page)).toBeVisible();
    },
    act: async ({ page, taskTitleButton }) => {
      await pressAndExpectFocus(
        page,
        'Escape',
        requireValue(taskTitleButton, 'Task title button'),
        { step: 'close the drawer over a Task overlay and focus the Task title' }
      );
    },
    expectAfter: async ({ drawer, page, taskTitleButton }) => {
      await expect(requireValue(drawer, 'Navigation drawer')).toHaveCount(0);
      await expect(getTaskDialog(page)).toBeVisible();
      await expect(requireValue(taskTitleButton, 'Task title button')).toBeFocused();
    },
  },
  {
    layer: 'in-flow mode change',
    action: 'keyboard activation',
    allowBodyAfterSetup: true,
    reProvesAc1006: true,
    setup: async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 844 });
      await page.goto('/today');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Today', exact: true })
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Hide sidebar', exact: true })).toBeVisible();
    },
    act: async ({ page }) => {
      const hideSidebar = page.getByRole('button', { name: 'Hide sidebar', exact: true });
      const navigationTrigger = page.getByRole('button', {
        name: 'Open navigation',
        exact: true,
      });
      await pressAndExpectFocus(page, 'Enter', navigationTrigger, { target: hideSidebar });
    },
    expectAfter: async ({ page }) => {
      await expect(page.locator('aside[aria-label="Navigation sidebar"]')).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Open navigation', exact: true })
      ).toBeFocused();
    },
  },
];

// Not applicable: link popup × backdrop click. The link popup is non-modal and has no backdrop;
// G1 must leave it out of the exposed-modal stack.
// Not applicable: Note guard has no Task 845px split, so its resize cell is exercised only while
// the guard is open over the shell drawer.

function isOnlyFocusInvariantFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /focus on body:|focus outside topmost modal:/.test(message) &&
    !/document overflow:|no topmost modal:|overlap:|unreachable:/.test(message)
  );
}

async function expectAfterActInvariants(
  page: Page,
  step: string,
  knownDefect: LayerCase['knownDefect']
): Promise<void> {
  try {
    await expectUiInvariants(page, { step });
  } catch (error) {
    // The known defects are focus-only. Keep G1 in the path, but report their contract failure at
    // expectAfter's final focus assertion so each test.fail fails only at that assertion.
    if (knownDefect && isOnlyFocusInvariantFailure(error)) return;
    throw error;
  }
}

function cellName(layerCase: LayerCase): string {
  const keySuffix = layerCase.key ? ` (${layerCase.key})` : '';
  return `${layerCase.layer} × ${layerCase.action}${keySuffix}`;
}

function runLayerCase(layerCase: LayerCase) {
  const cell = cellName(layerCase);
  return async ({ api, page }: { api: ShellApi; page: Page }) => {
    const ctx: LayerContext = { api, page };
    await layerCase.setup(ctx);
    await expectUiInvariants(page, {
      step: `${cell} after setup`,
      ...(layerCase.allowBodyAfterSetup ? { allowBodyFocus: true } : {}),
    });
    await layerCase.act(ctx);
    await expectAfterActInvariants(page, `${cell} after act`, layerCase.knownDefect);
    await layerCase.expectAfter(ctx);
  };
}

test.describe('Shell layer matrix re-proving AC-100.6', { tag: ['@AC-100.6'] }, () => {
  for (const layerCase of CASES.filter((candidate) => candidate.reProvesAc1006)) {
    if (layerCase.layer === 'Task guard' && layerCase.action !== 'resize across 845px') {
      test(cellName(layerCase), { tag: ['@BUG-144.61'] }, async ({ api, page }) => {
        await runLayerCase(layerCase)({ api, page });
      });
    } else {
      test(cellName(layerCase), async ({ api, page }) => {
        await runLayerCase(layerCase)({ api, page });
      });
    }
  }
});

test.describe('Task prompt backdrop focus', { tag: ['@BUG-143.1'] }, () => {
  const backdrop = CASES.find(
    (candidate) => candidate.layer === 'Task guard' && candidate.action === 'backdrop click'
  );
  if (!backdrop) throw new Error('Task guard backdrop scenario is missing from the layer matrix');
  test(cellName(backdrop), async ({ api, page }) => {
    await runLayerCase(backdrop)({ api, page });
  });
});

test(
  'keeps the Task overlay inside a 360px-high viewport',
  { tag: ['@AC-152.2'] },
  async ({ api, page }) => {
    const ctx: LayerContext = { api, page };
    await setupTaskOverlayFromUrl(ctx);
    await page.setViewportSize({ width: 800, height: 360 });
    await expect(getTaskDialog(page)).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after resizing the Task overlay to 800×360',
      allowBodyFocus: true,
    });
  }
);

test(
  'Escape closes the Note sign-out guard from the 390px drawer and restores Open navigation focus',
  { tag: ['@BUG-145.5', '@AC-152.2'] },
  async ({ api, page }) => {
    const ctx: LayerContext = { api, page };
    await setupNoteDrawerSignOutGuard(ctx);
    const noteGuard = requireValue(ctx.noteGuard, 'Note sign-out guard');
    const drawer = requireValue(ctx.drawer, 'Navigation drawer');
    const navigationTrigger = requireValue(ctx.navigationTrigger, 'Navigation trigger');

    await expectUiInvariants(page, { step: 'after opening Sign out from the 390px drawer' });
    await expect(drawer).toHaveCount(0);
    await pressAndExpectFocus(page, 'Escape', navigationTrigger, {
      step: 'close the Note sign-out guard from the navigation drawer',
    });
    await expect(noteGuard).toHaveCount(0);
    await expect(drawer).toHaveCount(0);
    await expect(navigationTrigger).toBeFocused();
    await expect(page).toHaveURL(/\/notes\/\d+\/?$/);
    await expectUiInvariants(page, {
      step: 'after closing the Note guard from the phone drawer',
    });
  }
);

test.describe('Additional shell layer matrix cells', () => {
  for (const layerCase of CASES.filter(
    (candidate) =>
      !candidate.reProvesAc1006 &&
      !(candidate.layer === 'Task guard' && candidate.action === 'backdrop click')
  )) {
    const cell = cellName(layerCase);
    if (layerCase.knownDefect) {
      test.fail(cell, async ({ api, page }) => {
        await runLayerCase(layerCase)({ api, page });
      });
    } else {
      test(cell, async ({ api, page }) => {
        await runLayerCase(layerCase)({ api, page });
      });
    }
  }
});
