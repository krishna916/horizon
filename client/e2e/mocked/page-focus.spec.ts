import { expect, test, type Page } from '@playwright/test';
import type { AttachmentListResponse, NoteDetail, NoteUploadPolicy } from '../../src/note/types';
import { createMockTask, markerKey, MockSession } from '../support/mock-session';
import { pressAndExpectFocus } from '../support/keyboard';

type HeldTaskDetail = {
  readonly started: Promise<void>;
  readonly release: () => void;
};

type MockNote = NoteDetail & { title: string };

type HeldRequest = {
  readonly started: Promise<void>;
  readonly release: () => void;
};

function createMockNote(): MockNote {
  return {
    id: 41,
    title: 'Slow mocked Note title',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [] }] },
    tags: [],
    attachmentCount: 0,
    imageCount: 0,
    version: 1,
    inbox: false,
    archivedAt: null,
    createdAt: '2026-11-01T10:00:00Z',
    updatedAt: '2026-11-01T10:00:00Z',
  };
}

const attachmentPolicy: NoteUploadPolicy = {
  maxFileSizeBytes: 104_857_600,
  supportedFormats: [
    'JPEG',
    'PNG',
    'WEBP',
    'GIF',
    'PDF',
    'DOCX',
    'XLSX',
    'PPTX',
    'TXT',
    'MD',
    'CSV',
    'MERMAID',
  ],
};

const imagePolicy: NoteUploadPolicy = {
  maxFileSizeBytes: 104_857_600,
  supportedFormats: ['JPEG', 'PNG', 'WEBP', 'GIF'],
};

const emptyAttachmentList: AttachmentListResponse = { items: [] };

async function installMockNotes(
  page: Page,
  options: {
    readonly collectionStatus?: 200 | 503;
    readonly detailStatus?: 200 | 503;
    readonly holdCollection?: boolean;
    readonly holdDetail?: boolean;
  } = {}
): Promise<HeldRequest> {
  const session = new MockSession();
  await session.install(page);
  const note = createMockNote();
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let releaseRequest!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });

  await page.route('**/api/v1/notes**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }

    const isCollection = url.pathname === '/api/v1/notes';
    const isDetail = url.pathname === `/api/v1/notes/${note.id}`;
    const isAttachmentPolicy = url.pathname === '/api/v1/notes/files/policy';
    const isAttachmentList = url.pathname === `/api/v1/notes/${note.id}/files`;
    const isImagePolicy = url.pathname === '/api/v1/notes/images/policy';
    if (!isCollection && !isDetail && !isAttachmentPolicy && !isAttachmentList && !isImagePolicy) {
      await route.fallback();
      return;
    }

    if (isAttachmentPolicy || isImagePolicy) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(isImagePolicy ? imagePolicy : attachmentPolicy),
      });
      return;
    }

    if (isAttachmentList) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(emptyAttachmentList),
      });
      return;
    }

    const status = isCollection ? (options.collectionStatus ?? 200) : (options.detailStatus ?? 200);
    const shouldHold = isCollection ? options.holdCollection : options.holdDetail;
    if (shouldHold) {
      markStarted();
      await held;
    }
    if (status === 503) {
      await route.fulfill({ status, contentType: 'application/problem+json', body: '{}' });
      return;
    }

    if (isCollection) {
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [{ ...note, preview: note.content }],
          page: 0,
          size: 20,
          hasNext: false,
          counts: { active: 1, archived: 0 },
        }),
      });
      return;
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(note) });
  });

  return { started, release: releaseRequest };
}

async function tabAwayFromCurrentControl(page: Page) {
  const notesNavigation = page.getByRole('link', { name: 'Notes', exact: true });
  await notesNavigation.focus();
  await page.keyboard.press('Tab');
  await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) {
      throw new Error('Tab did not move focus from the Notes navigation link');
    }
    active.setAttribute('data-test-page-focus-moved', 'true');
  });
  return page.locator('[data-test-page-focus-moved="true"]');
}

async function installHeldTaskDetail(page: Page, status: 200 | 503): Promise<HeldTaskDetail> {
  const session = new MockSession();
  const task = createMockTask(41, 'Slow mocked Task title', 'Detail response held for focus test');
  session.tasksByUser.set(1, [task]);
  await session.install(page);

  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let releaseRequest!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  await page.route('**/api/v1/tasks/41', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    markStarted();
    await held;
    if (status === 503) {
      await route.fulfill({ status, contentType: 'application/problem+json', body: '{}' });
      return;
    }
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(task),
    });
  });
  return { started, release: releaseRequest };
}

async function openFullPageWhileDetailIsHeld(page: Page, heldDetail: HeldTaskDetail) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/tasks?task=41');
  await heldDetail.started;
  const openFullPage = page.getByRole('button', { name: 'Open full page', exact: true });
  await expect(openFullPage).toBeVisible();
  await openFullPage.focus();
  await pressAndExpectFocus(page, 'Enter', page.locator('body'), {
    target: openFullPage,
    step: 'after opening the full Task page while details are pending',
  });
  const back = page.getByRole('button', { name: 'Back to Tasks', exact: true });
  await expect(back).toBeVisible();
  return { back, openFullPage };
}

async function tabUntilFocused(page: Page, target: ReturnType<Page['getByRole']>) {
  let reached = false;
  for (let tabStop = 0; tabStop < 80 && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
  }
  expect(reached, 'Tab reaches Back to Tasks while the detail request is held').toBe(true);
  await expect(target).toBeFocused();
}

test(
  'focuses a slow Task title when its details become ready',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldDetail = await installHeldTaskDetail(page, 200);
    await openFullPageWhileDetailIsHeld(page, heldDetail);
    const title = page.getByRole('button', {
      name: 'Task title: Slow mocked Task title',
      exact: true,
    });
    await expect(title).toHaveCount(0);

    heldDetail.release();

    await expect(title).toBeFocused();
  }
);

test(
  'does not steal focus when the user tabs away before a slow Task finishes loading',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldDetail = await installHeldTaskDetail(page, 200);
    const { back } = await openFullPageWhileDetailIsHeld(page, heldDetail);
    await tabUntilFocused(page, back);

    heldDetail.release();

    await expect(
      page.getByRole('button', { name: 'Task title: Slow mocked Task title', exact: true })
    ).toBeVisible();
    await expect(back).toBeFocused();
  }
);

test(
  'focuses Back to Tasks when a Task detail request fails',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldDetail = await installHeldTaskDetail(page, 503);
    const { back } = await openFullPageWhileDetailIsHeld(page, heldDetail);

    heldDetail.release();

    await expect(
      page.getByRole('button', { name: 'Retry task details', exact: true })
    ).toBeVisible();
    await expect(back).toBeFocused();
  }
);

test(
  'focuses Back to Notes when a slow Note detail becomes ready',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldNote = await installMockNotes(page, { holdDetail: true });
    await page.goto('/notes');
    const noteLink = page
      .getByRole('list', { name: 'Notes cards' })
      .locator('[data-note-id="41"] a[href]');
    await noteLink.press('Enter');
    await heldNote.started;
    await expect(page.getByText('Loading note…')).toBeVisible();

    heldNote.release();

    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
      'Slow mocked Note title'
    );
    await expect(back).toBeFocused();
  }
);

test(
  'focuses Back to Notes when a Note detail request fails',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    await installMockNotes(page, { detailStatus: 503 });
    await page.goto('/notes');
    const noteLink = page
      .getByRole('list', { name: 'Notes cards' })
      .locator('[data-note-id="41"] a[href]');
    await noteLink.press('Enter');

    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
  }
);

test(
  'does not steal focus when a failed Note load resolves after the user tabs away',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldNote = await installMockNotes(page, { detailStatus: 503, holdDetail: true });
    await page.goto('/notes');
    const noteLink = page
      .getByRole('list', { name: 'Notes cards' })
      .locator('[data-note-id="41"] a[href]');
    await noteLink.press('Enter');
    await heldNote.started;
    const movedTarget = await tabAwayFromCurrentControl(page);

    heldNote.release();

    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(movedTarget).toBeFocused();
  }
);

test(
  'focuses the returned Note after a slow collection load completes',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldCollection = await installMockNotes(page, { holdCollection: true });
    await page.goto('/notes/41');
    const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await back.press('Enter');
    await heldCollection.started;
    await expect(page.getByRole('status')).toBeVisible();

    heldCollection.release();

    await expect(page.locator('[data-note-id="41"] a[href]')).toBeFocused();
  }
);

test(
  'focuses the Notes heading after a collection request fails',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    await installMockNotes(page, { collectionStatus: 503 });
    await page.goto('/notes/41');
    await page.getByRole('button', { name: 'Back to Notes', exact: true }).press('Enter');

    await expect(page.getByRole('alert')).toContainText(/couldn.t load your notes/i);
    await expect(page.getByRole('heading', { name: 'Notes', level: 1 })).toBeFocused();
  }
);

test(
  'does not steal focus when a slow collection load finishes after the user tabs away',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const heldCollection = await installMockNotes(page, { holdCollection: true });
    await page.goto('/notes/41');
    await page.getByRole('button', { name: 'Back to Notes', exact: true }).press('Enter');
    await heldCollection.started;
    const movedTarget = await tabAwayFromCurrentControl(page);

    heldCollection.release();

    await expect(page.locator('[data-note-id="41"] a[href]')).toBeVisible();
    await expect(movedTarget).toBeFocused();
  }
);

test(
  'BUG-144.21 keeps a page-change arrival ahead of a held tab-return verification',
  { tag: ['@BUG-144.21'] },
  async ({ page }) => {
    const session = new MockSession();
    await session.install(page);
    await page.goto('/today');
    const todayHeading = page.getByRole('main').getByRole('heading', {
      name: 'Today',
      level: 2,
      exact: true,
    });
    await expect(todayHeading).toBeVisible();
    const tasksLink = page.getByRole('link', { name: 'Tasks', exact: true }).first();
    const row = page.getByRole('button', {
      name: 'Open Account A private task TASK-41',
      exact: true,
    });
    await tasksLink.focus();
    await pressAndExpectFocus(page, 'Enter', tasksLink, {
      target: tasksLink,
      step: 'after navigating from Today to Tasks in-app before tab return',
    });
    await expect(row).toBeVisible();
    await row.focus();
    await expect(row).toBeFocused();

    const heldCheck = session.pauseNextMe();
    session.queueMeResponse(page, 'deferred');
    await page.evaluate((key) => {
      localStorage.setItem(key, 'marker-change-during-back');
      window.dispatchEvent(
        new StorageEvent('storage', { key, newValue: 'marker-change-during-back' })
      );
    }, markerKey);
    await heldCheck.started;
    await expect(page.getByTestId('private-content')).toHaveAttribute('inert');

    await page.goBack();
    await expect(page).toHaveURL(/\/today$/);
    session.releaseDeferredMe();

    await expect(row).toHaveCount(0);
    await expect(todayHeading).toBeVisible();
    await expect(todayHeading).toBeFocused();
  }
);

test(
  'BUG-144.21 focuses Retry session verification after a 5xx and restores the Task row after retry',
  { tag: ['@BUG-144.21', '@BUG-144.66'] },
  async ({ page }) => {
    const session = new MockSession();
    await session.install(page);
    await page.goto('/tasks');
    const row = page.getByRole('button', {
      name: 'Open Account A private task TASK-41',
      exact: true,
    });
    await expect(row).toBeVisible();
    await row.focus();
    let markStarted!: () => void;
    let releaseCheck!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    const failHeldCheck = async (route: import('@playwright/test').Route) => {
      markStarted();
      await held;
      await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
    };
    await page.route('**/api/v1/users/me', failHeldCheck);

    // Mocked Chromium event: start one tab-return verification without a real second page.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await started;
    releaseCheck();
    const retry = page.getByRole('button', {
      name: 'Retry session verification',
      exact: true,
    });
    await expect(retry).toBeFocused();
    await page.unroute('**/api/v1/users/me', failHeldCheck);
    await pressAndExpectFocus(page, 'Enter', row, {
      target: retry,
      step: 'after retrying session verification',
    });
  }
);
