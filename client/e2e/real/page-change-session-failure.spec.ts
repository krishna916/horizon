import { randomUUID } from 'node:crypto';
import type { BrowserContext, Locator, Page, Request, Route } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import type { CreatedNote, CreatedTask } from '../support/api';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectNotesUiInvariants } from '../support/notes-focus';
import {
  expireSession,
  observePrivateHeadingNeverExposed,
  signOutThroughUi,
} from '../support/session';
import { registerUser, type RegisteredUser } from '../support/users';
import { createApi } from '../support/api';
import { expectUiInvariants } from '../support/ui-invariants';

const PRIVATE_NOTE_TITLE = `Private destination Note ${randomUUID()}`;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function noteDocument(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function isCurrentUserCheck(request: Request): boolean {
  return new URL(request.url()).pathname === '/api/v1/users/me' && request.method() === 'GET';
}

function isTaskDetailRequest(request: Request, taskId: number): boolean {
  return (
    new URL(request.url()).pathname === `/api/v1/tasks/${taskId}` && request.method() === 'GET'
  );
}

async function holdTaskDetailResponses(
  page: Page,
  taskId: number
): Promise<{ readonly release: () => Promise<void> }> {
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const pattern = `**/api/v1/tasks/${taskId}`;
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await gate;
    await route.continue().catch(() => undefined);
  };
  await page.route(pattern, handler);

  return {
    release: async () => {
      await page.unroute(pattern, handler).catch(() => undefined);
      releaseGate();
    },
  };
}

const TASK_ERROR_OBSERVER_KEY = '__horizonTaskSessionErrorObserver';

async function observeTaskPageErrorNeverExposed(page: Page): Promise<() => Promise<void>> {
  await page.evaluate((observerKey) => {
    const state: {
      exposed: boolean;
      inspect: () => void;
      observer: MutationObserver;
    } = {
      exposed: false,
      inspect: () => {},
      observer: new MutationObserver(() => {}),
    };
    state.inspect = () => {
      state.exposed ||= Array.from(
        document.querySelectorAll<HTMLElement>('main [role="alert"]')
      ).some((alert) => alert.textContent?.includes('Please try again'));
    };
    state.inspect();
    state.observer = new MutationObserver(state.inspect);
    state.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    (window as unknown as Record<string, unknown>)[observerKey] = state;
  }, TASK_ERROR_OBSERVER_KEY);

  return async () => {
    const exposed = await page.evaluate((observerKey) => {
      const host = window as unknown as Record<string, unknown>;
      const state = host[observerKey] as
        | {
            readonly exposed: boolean;
            readonly inspect: () => void;
            readonly observer: MutationObserver;
          }
        | undefined;
      state?.inspect();
      state?.observer.disconnect();
      delete host[observerKey];
      return state?.exposed ?? false;
    }, TASK_ERROR_OBSERVER_KEY);
    expect(exposed).toBe(false);
  };
}

async function keepSessionChecksFailing(page: Page): Promise<() => Promise<void>> {
  let active = true;
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      body: '{}',
    });
  };
  await page.route('**/api/v1/users/me', handler);

  return async () => {
    if (!active) return;
    active = false;
    await page.unroute('**/api/v1/users/me', handler).catch(() => undefined);
  };
}

async function holdFirstSessionFailure(page: Page): Promise<{
  readonly firstCheckStarted: Promise<void>;
  readonly failFirstCheck: () => void;
  readonly checkCount: () => number;
  readonly release: () => Promise<void>;
}> {
  let markFirstCheckStarted!: () => void;
  let releaseFirstCheck!: () => void;
  let isFirstCheck = true;
  let checkCount = 0;
  const firstCheckStarted = new Promise<void>((resolve) => {
    markFirstCheckStarted = resolve;
  });
  const firstCheckGate = new Promise<void>((resolve) => {
    releaseFirstCheck = resolve;
  });
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    checkCount += 1;
    if (isFirstCheck) {
      isFirstCheck = false;
      markFirstCheckStarted();
      await firstCheckGate;
    }
    await route.fulfill({
      status: 503,
      contentType: 'application/problem+json',
      body: '{}',
    });
  };
  await page.route('**/api/v1/users/me', handler);

  return {
    firstCheckStarted,
    failFirstCheck: releaseFirstCheck,
    checkCount: () => checkCount,
    release: async () => {
      releaseFirstCheck();
      await page.unroute('**/api/v1/users/me', handler).catch(() => undefined);
    },
  };
}

async function holdNoteUpdate(
  page: Page,
  noteId?: number
): Promise<{
  readonly updateStarted: Promise<void>;
  readonly release: () => Promise<void>;
}> {
  let markUpdateStarted!: () => void;
  let releaseUpdate!: () => void;
  const updateStarted = new Promise<void>((resolve) => {
    markUpdateStarted = resolve;
  });
  const updateGate = new Promise<void>((resolve) => {
    releaseUpdate = resolve;
  });
  const pattern = noteId === undefined ? '**/api/v1/notes/*' : `**/api/v1/notes/${noteId}`;
  const handler = async (route: Route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    markUpdateStarted();
    await updateGate;
    await route.continue().catch(() => undefined);
  };
  await page.route(pattern, handler);

  return {
    updateStarted,
    release: async () => {
      releaseUpdate();
      await page.unroute(pattern, handler).catch(() => undefined);
    },
  };
}

async function waitForFailedScreen(
  page: Page,
  step: string,
  clockControlled = false
): Promise<Locator> {
  const retry = page.getByRole('button', {
    name: 'Retry session verification',
    exact: true,
  });
  const sessionAlert = page
    .getByRole('alert')
    .filter({ hasText: "We couldn't verify your session. Your private content is hidden." });
  await expect(sessionAlert).toBeVisible();
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();
  await expect(page.getByText('Something went wrong', { exact: true })).toHaveCount(0);
  await expectUiInvariants(page, { step, clockControlled });
  return retry;
}

async function releaseAndRetry(
  page: Page,
  retry: Locator,
  releaseFailure: () => Promise<void>,
  target: Locator,
  step: string,
  expectedStatus: 200 | 401 = 200,
  clockControlled = false,
  afterRetry?: () => Promise<void>
): Promise<void> {
  await releaseFailure();
  const checkResponse = page.waitForResponse((response) => isCurrentUserCheck(response.request()));
  await pressAndExpectFocus(page, 'Enter', target, { target: retry, step });
  expect((await checkResponse).status()).toBe(expectedStatus);
  if (afterRetry) {
    await afterRetry();
  } else {
    await expectUiInvariants(page, {
      step: `${step}: final UI invariants`,
      clockControlled,
    });
  }
}

async function failActWaitReleaseAndRetry(
  page: Page,
  action: () => Promise<void>,
  target: Locator,
  options: {
    readonly step: string;
    readonly beforeAction?: () => Promise<void>;
    readonly onScreen?: (retry: Locator) => Promise<void>;
    readonly expectedStatus?: 200 | 401;
    readonly clockControlled?: boolean;
    readonly afterRetry?: () => Promise<void>;
  }
): Promise<void> {
  const releaseFailure = await keepSessionChecksFailing(page);
  try {
    await options.beforeAction?.();
    await action();
    const retry = await waitForFailedScreen(page, options.step, options.clockControlled ?? false);
    await options.onScreen?.(retry);
    await releaseAndRetry(
      page,
      retry,
      releaseFailure,
      target,
      `${options.step}: Retry`,
      options.expectedStatus ?? 200,
      options.clockControlled ?? false,
      options.afterRetry
    );
  } finally {
    await releaseFailure();
  }
}

async function navigateFromShell(page: Page, name: 'Notes' | 'Tasks'): Promise<void> {
  const link = page.getByRole('link', { name, exact: true }).first();
  if (await link.isVisible().catch(() => false)) {
    await link.click();
    return;
  }

  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('link', { name, exact: true }).click();
}

function notesHeading(page: Page): Locator {
  return page.locator('main').getByRole('heading', { name: 'Notes', level: 1, exact: true });
}

function tasksHeading(page: Page): Locator {
  return page.locator('main').getByRole('heading', { name: 'All Tasks', level: 1, exact: true });
}

function taskOpener(page: Page, taskId: number): Locator {
  return page.locator(`[data-task-row="${taskId}"] [data-task-open]`);
}

function taskTitleRead(page: Page, title: string): Locator {
  return page.getByRole('button', { name: `Task title: ${title}`, exact: true });
}

function collectPrivateApiRequests(page: Page): { requests: string[]; stop: () => void } {
  const requests: string[] = [];
  const listener = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/v1\/(tasks|notes|tags)(\/|$)/.test(path)) {
      requests.push(`${request.method()} ${path}`);
    }
  };
  page.on('request', listener);
  return { requests, stop: () => page.off('request', listener) };
}

async function expectFullyInsideViewport(locator: Locator, width: number, height: number) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}

async function triggerTabReturn(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
}

const VIEWPORTS = [
  { width: 390, height: 800 },
  { width: 768, height: 600 },
  { width: 1280, height: 360 },
  { width: 1280, height: 900 },
] as const;

for (const viewport of VIEWPORTS) {
  test(
    `BUG-163.1 page change failure hides Notes and keeps Retry inside ${viewport.width}x${viewport.height}`,
    { tag: ['@BUG-163.1'] },
    async ({ api, page }) => {
      await api.createNote({
        title: PRIVATE_NOTE_TITLE,
        content: noteDocument('Private content.'),
      });
      await page.setViewportSize(viewport);
      await page.goto('/tasks');
      await expect(tasksHeading(page)).toBeVisible();

      let finishExposure!: () => Promise<void>;
      let privateRequests: ReturnType<typeof collectPrivateApiRequests> | undefined;
      await failActWaitReleaseAndRetry(
        page,
        () => navigateFromShell(page, 'Notes'),
        notesHeading(page),
        {
          step: `page change to Notes at ${viewport.width}x${viewport.height}`,
          beforeAction: async () => {
            finishExposure = await observePrivateHeadingNeverExposed(
              page,
              'Notes',
              PRIVATE_NOTE_TITLE
            );
            privateRequests = collectPrivateApiRequests(page);
          },
          onScreen: async (retry) => {
            try {
              await finishExposure();
              expect(privateRequests?.requests).toEqual([]);
              await expectFullyInsideViewport(
                page.getByRole('alert'),
                viewport.width,
                viewport.height
              );
              await expectFullyInsideViewport(retry, viewport.width, viewport.height);
            } finally {
              privateRequests?.stop();
            }
          },
          afterRetry: () =>
            expectNotesUiInvariants(
              page,
              `Notes page after Retry at ${viewport.width}x${viewport.height}`
            ),
        }
      );
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(notesHeading(page)).toBeFocused();
    }
  );
}

test(
  'BUG-163.1 Today to Tasks keeps private queries paused until Retry',
  { tag: ['@BUG-163.1'] },
  async ({ owner, api, page }) => {
    void owner;
    const task = await api.createTask({ title: uniqueTitle('Task loaded after Retry') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/today');
    await expect(
      page.locator('main').getByRole('heading', { name: 'Today', exact: true })
    ).toBeVisible();

    const privateRequests = collectPrivateApiRequests(page);
    try {
      await failActWaitReleaseAndRetry(
        page,
        () => navigateFromShell(page, 'Tasks'),
        tasksHeading(page),
        {
          step: 'Today to Tasks pauses private requests during session failure',
          beforeAction: async () => {
            privateRequests.requests.length = 0;
          },
          onScreen: async () => {
            expect(privateRequests.requests).toEqual([]);
          },
        }
      );

      await expect(taskOpener(page, task.id)).toBeVisible();
      expect(privateRequests.requests).toContain('GET /api/v1/tasks');
      await expectUiInvariants(page, { step: 'Tasks list loads after session Retry from Today' });
    } finally {
      privateRequests.stop();
    }
  }
);

test(
  'BUG-163.2 Retry opens Notes with many Tasks seeded and restores Back and Forward destinations',
  { tag: ['@BUG-163.2'] },
  async ({ api, page }) => {
    for (let index = 0; index < 41; index += 1) {
      await api.createTask({ title: uniqueTitle(`History Task ${index + 1}`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    await expect(page.locator('[data-task-section="Active"] [data-task-row]')).toHaveCount(41);

    await failActWaitReleaseAndRetry(
      page,
      () => navigateFromShell(page, 'Notes'),
      notesHeading(page),
      {
        step: 'failed page change to Notes with forty-one Tasks',
      }
    );
    await expect(notesHeading(page)).toBeFocused();

    await failActWaitReleaseAndRetry(
      page,
      async () => {
        await page.goBack();
      },
      tasksHeading(page),
      { step: 'Back while returning from failed Notes navigation' }
    );
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(tasksHeading(page)).toBeFocused();

    await failActWaitReleaseAndRetry(
      page,
      async () => {
        await page.goForward();
      },
      notesHeading(page),
      { step: 'Forward while returning from failed Tasks navigation' }
    );
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(notesHeading(page)).toBeFocused();

    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeVisible();
    await failActWaitReleaseAndRetry(
      page,
      async () => {
        await page.goBack();
      },
      tasksHeading(page),
      { step: 'Back while the mobile navigation drawer is open' }
    );
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(tasksHeading(page)).toBeFocused();
  }
);

test(
  'BUG-163.2 delayed Notes route code still receives focus after immediate Retry',
  { tag: ['@BUG-163.2'] },
  async ({ owner, page }) => {
    void owner;
    await page.goto('/tasks');
    await expect(tasksHeading(page)).toBeVisible();
    const releaseFailure = await keepSessionChecksFailing(page);
    let releaseModule!: () => void;
    let markModuleStarted!: () => void;
    const moduleGate = new Promise<void>((resolve) => {
      releaseModule = resolve;
    });
    const moduleStarted = new Promise<void>((resolve) => {
      markModuleStarted = resolve;
    });
    await page.route('**/assets/notes.index-*.js', async (route) => {
      markModuleStarted();
      await moduleGate;
      await route.continue();
    });

    try {
      await navigateFromShell(page, 'Notes');
      const retry = await waitForFailedScreen(
        page,
        'failed Notes navigation with delayed route code'
      );
      await releaseFailure();
      const destinationHeading = notesHeading(page);
      await pressAndExpectFocus(page, 'Enter', page.locator('body'), {
        target: retry,
        step: 'Retry while Notes route code is delayed',
      });
      await expect(page.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
      await expect(destinationHeading).toHaveCount(0);
      await moduleStarted;
      releaseModule();
      await expect(destinationHeading).toBeFocused();
      await expectUiInvariants(page, { step: 'after delayed Notes route code loaded' });
    } finally {
      releaseModule();
      await releaseFailure();
    }
  }
);

test(
  'BUG-163.3 New Note first save promotion preserves the title caret through failed session verification',
  { tag: ['@BUG-163.3'] },
  async ({ api, page }) => {
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    const firstPart = uniqueTitle('First saved title');
    await expect(title).toBeVisible();
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await title.fill(firstPart);
    await title.evaluate((input: HTMLInputElement) => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });

    let releaseCreate!: () => void;
    let markCreateStarted!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createStarted = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });
    await page.route('**/api/v1/notes', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      markCreateStarted();
      await createGate;
      await route.continue();
    });

    try {
      const createResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/notes' &&
          response.request().method() === 'POST'
      );
      await page.clock.fastForward(1_000);
      await createStarted;
      await page.clock.resume();
      await failActWaitReleaseAndRetry(page, async () => triggerTabReturn(page), title, {
        step: 'failed session check while the first New Note save is held',
        clockControlled: true,
        onScreen: async () => {
          releaseCreate();
          expect((await createResponse).status()).toBe(201);
        },
      });
      await expect(page).toHaveURL(/\/notes\/[1-9]\d*$/);
      await expect(title).toBeFocused();
      await expect(title).toHaveValue(firstPart);
      expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(
        firstPart.length
      );

      await page.keyboard.type(' continued');
      await expect(title).toHaveValue(`${firstPart} continued`);
      const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
      await page.clock.fastForward(1_100);
      await expect
        .poll(async () => (await api.getNote(noteId)).note?.title)
        .toBe(`${firstPart} continued`);
      await expectUiInvariants(page, {
        step: 'after continuing to type following the first-save Retry',
        clockControlled: true,
      });
    } finally {
      releaseCreate();
      await page.unroute('**/api/v1/notes').catch(() => undefined);
    }
  }
);

test(
  'BUG-163.3 first-save promotion keeps typing entered while the page-change check is pending',
  { tag: ['@BUG-163.3'] },
  async ({ owner, api, page }) => {
    void owner;
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toBeVisible();
    const titleElement = await title.elementHandle();
    if (!titleElement) throw new Error('The New Note title field did not mount.');
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));

    const firstPart = uniqueTitle('Held promotion title');
    await title.fill(firstPart);
    await title.evaluate((input: HTMLInputElement) => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });

    let releaseCreate!: () => void;
    let markCreateStarted!: () => void;
    let createRequestTitle: string | undefined;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createStarted = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });
    await page.route('**/api/v1/notes', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      createRequestTitle = (route.request().postDataJSON() as { title?: string }).title;
      markCreateStarted();
      await createGate;
      await route.continue();
    });

    const noteUpdate = await holdNoteUpdate(page);
    const sessionFailure = await holdFirstSessionFailure(page);
    try {
      const createResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/notes' &&
          response.request().method() === 'POST'
      );
      await page.clock.fastForward(1_000);
      await createStarted;
      expect(createRequestTitle).toBe(firstPart);

      releaseCreate();
      const response = await createResponse;
      expect(response.status()).toBe(201);
      const createdNote = (await response.json()) as CreatedNote;
      await sessionFailure.firstCheckStarted;

      await title.focus();
      const fullTitle = `${firstPart} continued`;
      await title.fill(fullTitle);
      await expect(title).toHaveValue(fullTitle);
      expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(
        fullTitle.length
      );

      await page.clock.fastForward(900);
      await noteUpdate.updateStarted;
      expect(sessionFailure.checkCount()).toBe(1);
      sessionFailure.failFirstCheck();
      await expect
        .poll(
          async () => {
            await page.clock.runFor(100);
            return sessionFailure.checkCount();
          },
          {
            message: 'The current-user retry should start after the first check fails.',
            intervals: [100],
          }
        )
        .toBeGreaterThan(1);

      const retry = await waitForFailedScreen(
        page,
        'failed check during first-save Note promotion',
        true
      );
      const noteBeforeRetry = await api.getNote(createdNote.id);
      expect(noteBeforeRetry.note?.title).toBe(firstPart);

      await sessionFailure.release();
      const checkResponse = page.waitForResponse((candidate) =>
        isCurrentUserCheck(candidate.request())
      );
      await pressAndExpectFocus(page, 'Enter', title, {
        target: retry,
        step: 'Retry after first-save promotion failure',
      });
      expect((await checkResponse).status()).toBe(200);
      await expect(page).toHaveURL(new RegExp(`/notes/${createdNote.id}$`));
      await expect(title).toHaveValue(fullTitle);
      await expect(title).toBeFocused();
      expect(
        await titleElement.evaluate(
          (element) => element.isConnected && element === document.activeElement
        )
      ).toBe(true);
      expect(await title.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(
        fullTitle.length
      );

      await noteUpdate.release();
      await expect
        .poll(async () => (await api.getNote(createdNote.id)).note?.title)
        .toBe(fullTitle);
      await expectUiInvariants(page, {
        step: 'after first-save promotion Retry keeps the complete title',
        clockControlled: true,
      });
    } finally {
      releaseCreate();
      await noteUpdate.release();
      await sessionFailure.release();
      await page.unroute('**/api/v1/notes').catch(() => undefined);
    }
  }
);

test(
  'BUG-163.3 Back from the failed screen returns to the saved Note with its latest text',
  { tag: ['@BUG-163.3'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: uniqueTitle('Back from session screen Note'),
      content: noteDocument('Initial content.'),
    });
    await page.goto(`/notes/${note.id}`);
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    const editor = page.getByLabel('Note content editor', { exact: true });
    const typedTitle = uniqueTitle('Typed title before failed Back');
    const typedContent = uniqueTitle('Typed content before failed Back');
    await expect(title).toHaveValue(note.title ?? '');
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await title.fill(typedTitle);
    await editor.fill(typedContent);
    const saveResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/notes/${note.id}` &&
        response.request().method() === 'PATCH'
    );
    await page.clock.fastForward(1_100);
    expect((await saveResponse).status()).toBe(200);
    await page.clock.resume();
    await expect(title).toHaveValue(typedTitle);
    await expect(editor).toContainText(typedContent);
    const savedBeforeNavigation = await api.getNote(note.id);
    expect(savedBeforeNavigation.note?.title).toBe(typedTitle);
    expect(JSON.stringify(savedBeforeNavigation.note?.content)).toContain(typedContent);

    const noteBack = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await failActWaitReleaseAndRetry(page, () => navigateFromShell(page, 'Tasks'), noteBack, {
      step: 'page change away from a saved Note',
      onScreen: async () => {
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
        await expect(page.getByRole('alert')).toBeVisible();
      },
      clockControlled: true,
    });

    await expect(title).toHaveValue(typedTitle);
    await expect(editor).toContainText(typedContent);
    const saved = await api.getNote(note.id);
    expect(saved.status).toBe(200);
    expect(saved.note?.title).toBe(typedTitle);
    expect(JSON.stringify(saved.note?.content)).toContain(typedContent);
    await expectUiInvariants(page, {
      step: 'after Back and Retry return to the saved Note',
      clockControlled: true,
    });
  }
);

test(
  'BUG-163.3 unsaved New Note text still raises beforeunload under the failed screen',
  { tag: ['@BUG-163.3'] },
  async ({ owner, page }) => {
    void owner;
    await page.goto('/notes/new');
    const title = page.getByRole('textbox', { name: 'Note title', exact: true });
    await expect(title).toBeVisible();
    const draft = uniqueTitle('Unsaved unload draft');
    await title.fill(draft);
    await failActWaitReleaseAndRetry(page, () => triggerTabReturn(page), title, {
      step: 'failed check over an unsaved New Note',
      onScreen: async () => {
        const dialogPromise = page.waitForEvent('dialog');
        await page.evaluate(() => window.setTimeout(() => window.location.reload(), 0));
        const dialog = await dialogPromise;
        expect(dialog.type()).toBe('beforeunload');
        await dialog.dismiss();
      },
    });
    await expect(title).toHaveValue(draft);
    await expectUiInvariants(page, { step: 'after dismissing beforeunload and retrying' });
  }
);

test(
  'BUG-163.4 split Task activation Retry focuses the Task row',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Split session Task') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const opener = taskOpener(page, task.id);
    await expect(opener).toBeVisible();
    let finishTaskErrorObservation!: () => Promise<void>;
    await failActWaitReleaseAndRetry(page, () => opener.click(), opener, {
      step: 'failed Task activation in split view',
      beforeAction: async () => {
        finishTaskErrorObservation = await observeTaskPageErrorNeverExposed(page);
      },
      onScreen: async () => finishTaskErrorObservation(),
    });
    await expect(page.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'split');
    await expect(taskTitleRead(page, task.title)).toBeVisible();
    await expect(opener).toBeFocused();
  }
);

test(
  'BUG-163.4 overlay Task activation Retry focuses the loaded Task title',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Overlay session Task') });
    await page.setViewportSize({ width: 800, height: 844 });
    await page.goto('/tasks');
    const opener = taskOpener(page, task.id);
    await expect(opener).toBeVisible();
    const title = taskTitleRead(page, task.title);
    let finishTaskErrorObservation!: () => Promise<void>;
    await failActWaitReleaseAndRetry(page, () => opener.click(), title, {
      step: 'failed Task activation in overlay view',
      beforeAction: async () => {
        finishTaskErrorObservation = await observeTaskPageErrorNeverExposed(page);
      },
      onScreen: async () => finishTaskErrorObservation(),
    });
    await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
    await expect(title).toBeFocused();
  }
);

test(
  'BUG-163.4 a Create held by a failed page check keeps its draft until submitted again',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const createOpener = page.getByRole('button', {
      name: 'Add a task to Active…',
      exact: true,
    });
    await expect(createOpener).toBeVisible();
    await expectUiInvariants(page, {
      step: 'Tasks before holding the Create page-change check',
      allowBodyFocus: true,
    });

    const taskTitle = uniqueTitle('Held page-check Create');
    const dueDate = '2027-01-15';
    const createRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
        createRequests.push(request.url());
      }
    });
    const sessionFailure = await holdFirstSessionFailure(page);
    try {
      await createOpener.click();
      await expect(page).toHaveURL(/\/tasks\?create=true$/);
      await sessionFailure.firstCheckStarted;
      const form = page.getByRole('region', { name: 'Create task', exact: true });
      await expect(form).toBeVisible();
      const title = form.getByRole('textbox', { name: 'Title', exact: true });
      const dueDateField = form.getByLabel('Due date (optional)', { exact: true });
      await title.fill(taskTitle);
      await dueDateField.fill(dueDate);
      await expectUiInvariants(page, { step: 'after filling the held Create form' });
      await pressAndExpectFocus(page, 'Enter', title, {
        target: title,
        step: 'submit the Create while its page check is held',
      });
      await expect(form.getByRole('button', { name: 'Creating…', exact: true })).toBeVisible();
      expect(createRequests).toHaveLength(0);
      await expectUiInvariants(page, { step: 'Create held by the page-change check' });

      sessionFailure.failFirstCheck();
      const retry = await waitForFailedScreen(page, 'held Create page-check failure');
      expect(createRequests).toHaveLength(0);
      await expect(retry).toBeFocused();
      await expectUiInvariants(page, { step: 'failed page check with a held Create draft' });

      await sessionFailure.release();
      await pressAndExpectFocus(page, 'Enter', title, {
        target: retry,
        step: 'Retry the failed page check over Create',
      });
      await expect(form).toBeVisible();
      await expect(title).toHaveValue(taskTitle);
      await expect(dueDateField).toHaveValue(dueDate);
      await expect(title).toBeFocused();
      expect(createRequests).toHaveLength(0);
      await expectUiInvariants(page, { step: 'Create draft restored after Retry' });

      await form.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
      expect(createRequests).toHaveLength(1);
      const tasks = await api.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ title: taskTitle, dueDate });
      await expectUiInvariants(page, { step: 'after explicitly resubmitting the retained Create' });
    } finally {
      await sessionFailure.release();
    }
  }
);

test(
  'BUG-163.4 a Create draft is discarded when Retry verifies another owner',
  { tag: ['@BUG-163.4'] },
  async ({ api, browser, page, baseURL }) => {
    const firstTask = await api.createTask({ title: uniqueTitle('First owner before Create') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    const createOpener = page.getByRole('button', {
      name: 'Add a task to Active…',
      exact: true,
    });
    await expect(page.getByText(firstTask.title, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'initial Tasks page before another-owner Create',
      allowBodyFocus: true,
    });
    if (!baseURL) throw new Error('The real E2E base URL is required to seed a second owner.');

    const draftTitle = uniqueTitle('First owner unsent Create draft');
    const createRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
        createRequests.push(request.url());
      }
    });
    const sessionFailure = await holdFirstSessionFailure(page);
    let otherContext: BrowserContext | undefined;
    try {
      await createOpener.click();
      await expect(page).toHaveURL(/\/tasks\?create=true$/);
      await sessionFailure.firstCheckStarted;
      const form = page.getByRole('region', { name: 'Create task', exact: true });
      const title = form.getByRole('textbox', { name: 'Title', exact: true });
      await expect(form).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening Create before changing owners' });
      await title.fill(draftTitle);
      await expectUiInvariants(page, { step: 'after entering the unsent Task draft' });
      await pressAndExpectFocus(page, 'Enter', title, {
        target: title,
        step: 'submit the Create before changing owners',
      });
      await expect(form.getByRole('button', { name: 'Creating…', exact: true })).toBeVisible();
      expect(createRequests).toHaveLength(0);
      await expectUiInvariants(page, { step: 'Create held before changing owners' });

      sessionFailure.failFirstCheck();
      await waitForFailedScreen(page, 'failed check with another-owner Create draft');
      expect(createRequests).toHaveLength(0);
      await expectUiInvariants(page, { step: 'failed check with the other-owner draft pending' });

      otherContext = await browser.newContext({ baseURL });
      const otherOwner = await registerUser(otherContext.request);
      const secondApi = createApi(otherContext.request);
      const secondTask = await secondApi.createTask({ title: uniqueTitle('Second owner Task') });

      await page.context().addCookies([otherOwner.sessionCookie]);
      await expectUiInvariants(page, { step: 'after replacing the session cookie under Retry' });
      await sessionFailure.release();
      const retry = page.getByRole('button', {
        name: 'Retry session verification',
        exact: true,
      });
      await retry.click();
      await expect(page.getByText(secondTask.title, { exact: true })).toBeVisible();
      await expect(page.getByText(firstTask.title, { exact: true })).toHaveCount(0);
      await expect(page.getByText(draftTitle, { exact: true })).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('');
      await expect(page.locator('body')).not.toContainText(draftTitle);
      expect(createRequests).toHaveLength(0);
      await expectUiInvariants(page, { step: 'after owner change discards the held Create draft' });
    } finally {
      await sessionFailure.release();
      await otherContext?.close();
    }
  }
);

test(
  'BUG-163.4 overlay activation refetches a held Task detail and focuses its title after Retry',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Held overlay session Task') });
    await page.setViewportSize({ width: 800, height: 844 });
    await page.goto('/tasks');
    const opener = taskOpener(page, task.id);
    await expect(opener).toBeVisible();
    const dialog = page.getByRole('dialog', { name: 'Task details', exact: true });
    const title = taskTitleRead(page, task.title);
    const heldDetail = await holdTaskDetailResponses(page, task.id);
    let initialDetailRequest!: Promise<Request>;
    let retriedDetailRequest!: Promise<Request>;
    let finishTaskErrorObservation!: () => Promise<void>;

    try {
      await failActWaitReleaseAndRetry(page, () => opener.click(), dialog, {
        step: 'failed overlay Task activation with held detail response',
        beforeAction: async () => {
          initialDetailRequest = page.waitForRequest((request) =>
            isTaskDetailRequest(request, task.id)
          );
          finishTaskErrorObservation = await observeTaskPageErrorNeverExposed(page);
        },
        onScreen: async () => {
          await initialDetailRequest;
          await finishTaskErrorObservation();
          retriedDetailRequest = page.waitForRequest((request) =>
            isTaskDetailRequest(request, task.id)
          );
        },
        afterRetry: async () => {
          await retriedDetailRequest;
          await heldDetail.release();
          await expect(title).toBeVisible();
          await expect(title).toBeFocused();
          await expectUiInvariants(page, {
            step: 'overlay Task detail loads after session Retry',
          });
        },
      });
    } finally {
      await heldDetail.release();
    }
  }
);

test(
  'BUG-163.4 tab return refetches a held overlay Task detail and focuses its title',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const task = await api.createTask({ title: uniqueTitle('Held tab return Task') });
    await page.setViewportSize({ width: 800, height: 844 });
    await page.goto('/tasks');
    const opener = taskOpener(page, task.id);
    await expect(opener).toBeVisible();
    const heldDetail = await holdTaskDetailResponses(page, task.id);
    const initialDetailRequest = page.waitForRequest((request) =>
      isTaskDetailRequest(request, task.id)
    );
    try {
      await opener.click();
      await initialDetailRequest;
      const dialog = page.getByRole('dialog', { name: 'Task details', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog).toBeFocused();
      const retriedDetailRequest = page.waitForRequest((request) =>
        isTaskDetailRequest(request, task.id)
      );
      const title = taskTitleRead(page, task.title);
      await failActWaitReleaseAndRetry(page, () => triggerTabReturn(page), dialog, {
        step: 'failed tab return with a held overlay Task detail',
        afterRetry: async () => {
          await retriedDetailRequest;
          await heldDetail.release();
          await expect(title).toBeVisible();
          await expect(title).toBeFocused();
          await expectUiInvariants(page, {
            step: 'overlay Task detail loads after tab return Retry',
          });
        },
      });
    } finally {
      await heldDetail.release();
    }
  }
);

test(
  'BUG-163.4 opening a second Task during failure keeps the split panel and list scroll position',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const tasks = [];
    for (let index = 0; index < 28; index += 1) {
      tasks.push(await api.createTask({ title: uniqueTitle(`Split scroll Task ${index + 1}`) }));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/tasks');
    await expect(page.locator('[data-task-section="Active"] [data-task-row]')).toHaveCount(28);
    const listPane = page.getByTestId('task-list-pane');
    await listPane.evaluate((pane) => {
      pane.scrollTop = Math.floor((pane.scrollHeight - pane.clientHeight) / 2);
    });
    const first = tasks[14];
    const second = tasks[15];
    if (!first || !second) throw new Error('The split-view test needs two seeded Tasks.');
    const firstOpener = taskOpener(page, first.id);
    const secondOpener = taskOpener(page, second.id);
    await firstOpener.scrollIntoViewIfNeeded();
    await firstOpener.click();
    await expect(taskTitleRead(page, first.title)).toBeVisible();
    await secondOpener.scrollIntoViewIfNeeded();
    const scrollTop = await listPane.evaluate((pane) => pane.scrollTop);

    await failActWaitReleaseAndRetry(page, () => secondOpener.click(), secondOpener, {
      step: 'failed opening a second Task in split view',
    });
    await expect(taskTitleRead(page, second.title)).toBeVisible();
    await expect(secondOpener).toBeFocused();
    expect(await listPane.evaluate((pane) => pane.scrollTop)).toBe(scrollTop);
    await expectUiInvariants(page, { step: 'after opening the second Task in split view' });
  }
);

test(
  'BUG-163.4 Keep editing preserves a dirty Task draft before a later Discard retries navigation',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const selected = await api.createTask({ title: uniqueTitle('Keep edit selected Task') });
    const destination = await api.createTask({ title: uniqueTitle('Keep edit destination Task') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${selected.id}`);
    const titleRead = taskTitleRead(page, selected.title);
    await expect(titleRead).toBeVisible();
    await titleRead.dblclick();
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    const draft = `${selected.title} preserved draft`;
    await titleInput.fill(draft);
    const destinationOpener = taskOpener(page, destination.id);
    await expect(destinationOpener).toBeVisible();
    const releaseFailure = await keepSessionChecksFailing(page);
    try {
      await destinationOpener.click();
      const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Keep editing', exact: true }).click();
      await expect(prompt).toHaveCount(0);
      await expect(titleInput).toHaveValue(draft);
      await expect(titleInput).toBeFocused();
      await expectUiInvariants(page, { step: 'after Keep editing on a dirty Task draft' });

      await destinationOpener.click();
      const secondPrompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      await expect(secondPrompt).toBeVisible();
      await secondPrompt.getByRole('button', { name: 'Discard and continue', exact: true }).click();
      const retry = await waitForFailedScreen(
        page,
        'Discard and continue then failed session check'
      );
      await expect(secondPrompt).toHaveCount(0);
      await releaseAndRetry(
        page,
        retry,
        releaseFailure,
        destinationOpener,
        'Retry after discarding a dirty Task draft'
      );
      await expect(taskTitleRead(page, destination.title)).toBeVisible();
      await expect(
        page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
      ).toHaveCount(0);
      expect((await api.getTask(selected.id)).task?.title).toBe(selected.title);
    } finally {
      await releaseFailure();
    }
  }
);

test(
  'BUG-163.4 Save and continue persists a dirty Task draft before Retry reaches the destination',
  { tag: ['@BUG-163.4'] },
  async ({ api, page }) => {
    const selected = await api.createTask({ title: uniqueTitle('Save selected Task') });
    const destination = await api.createTask({ title: uniqueTitle('Save destination Task') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tasks?task=${selected.id}`);
    const titleRead = taskTitleRead(page, selected.title);
    await expect(titleRead).toBeVisible();
    await titleRead.dblclick();
    const titleInput = page.getByRole('textbox', { name: 'Title', exact: true });
    const draft = `${selected.title} saved draft`;
    await titleInput.fill(draft);
    const destinationOpener = taskOpener(page, destination.id);
    await expect(destinationOpener).toBeVisible();
    const releaseFailure = await keepSessionChecksFailing(page);
    try {
      await destinationOpener.click();
      const prompt = page.getByRole('alertdialog', { name: 'Discard draft?', exact: true });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Save and continue', exact: true }).click();
      const retry = await waitForFailedScreen(page, 'Save and continue then failed session check');
      await expect(prompt).toHaveCount(0);
      await expect.poll(async () => (await api.getTask(selected.id)).task?.title).toBe(draft);
      await releaseAndRetry(
        page,
        retry,
        releaseFailure,
        destinationOpener,
        'Retry after saving a dirty Task draft'
      );
      await expect(taskTitleRead(page, destination.title)).toBeVisible();
      await expect(
        page.getByRole('alertdialog', { name: 'Discard draft?', exact: true })
      ).toHaveCount(0);
    } finally {
      await releaseFailure();
    }
  }
);

test(
  'BUG-163.5 first-load Retry focuses the Tasks heading',
  { tag: ['@BUG-163.5'] },
  async ({ owner, page }) => {
    void owner;
    await failActWaitReleaseAndRetry(
      page,
      async () => {
        await page.goto('/tasks');
      },
      tasksHeading(page),
      { step: 'failed fresh load of Tasks' }
    );
    await expect(page).toHaveURL(/\/tasks\/?$/);
    await expect(tasksHeading(page)).toBeFocused();
  }
);

test(
  'BUG-163.5 deep-link Retry focuses the Note editor page target',
  { tag: ['@BUG-163.5'] },
  async ({ api, page }) => {
    const note = await api.createNote({
      title: uniqueTitle('Deep-link Note'),
      content: noteDocument('Deep-link content.'),
    });
    const noteBack = page.getByRole('button', { name: 'Back to Notes', exact: true });
    await failActWaitReleaseAndRetry(
      page,
      async () => {
        await page.goto(`/notes/${note.id}`);
      },
      noteBack,
      { step: 'failed deep link to an existing Note' }
    );
    await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
    await expect(noteBack).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
      note.title ?? ''
    );
  }
);

test(
  'BUG-163.7 Retry after server session expiry goes to Login',
  { tag: ['@BUG-163.7'] },
  async ({ owner, page, baseURL }) => {
    void owner;
    await page.goto('/tasks');
    await expect(tasksHeading(page)).toBeVisible();
    await failActWaitReleaseAndRetry(
      page,
      () => navigateFromShell(page, 'Notes'),
      page.getByRole('heading', { name: 'Welcome back', exact: true }),
      {
        step: 'failed page change before server session expiry',
        expectedStatus: 401,
        onScreen: async () => {
          if (!baseURL) throw new Error('The real E2E base URL is required to expire the session.');
          await expireSession(page.context(), baseURL);
        },
      }
    );
    await expect(page).toHaveURL(/\/login\/?$/);
    await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
  }
);

test(
  'BUG-163.7 Retry after the cookie changes shows only the second owner data',
  { tag: ['@BUG-163.7'] },
  async ({ api, browser, owner, page, baseURL }) => {
    const firstTask = await api.createTask({ title: uniqueTitle('First owner private Task') });
    const firstNote = await api.createNote({ title: uniqueTitle('First owner private Note') });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/tasks');
    await expect(page.getByText(firstTask.title, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
    await expect(drawer.getByText(owner.email, { exact: true })).toBeVisible();
    if (!baseURL) throw new Error('The real E2E base URL is required to seed a second owner.');
    const otherContext = await browser.newContext({ baseURL });
    let otherOwner: RegisteredUser | undefined;
    let secondTask: CreatedTask | undefined;
    let secondNote: CreatedNote | undefined;
    try {
      otherOwner = await registerUser(otherContext.request);
      const secondApi = createApi(otherContext.request);
      secondTask = await secondApi.createTask({ title: uniqueTitle('Second owner Task') });
      secondNote = await secondApi.createNote({ title: uniqueTitle('Second owner Note') });
    } finally {
      await otherContext.close();
    }
    if (!otherOwner || !secondTask || !secondNote) {
      throw new Error('The second owner session and private data were not created.');
    }

    await failActWaitReleaseAndRetry(
      page,
      () => navigateFromShell(page, 'Notes'),
      notesHeading(page),
      {
        step: 'failed page change before switching to another owner',
        onScreen: async () => {
          await page.context().addCookies([otherOwner.sessionCookie]);
        },
      }
    );
    await expect(page.getByText(secondNote.title ?? '', { exact: true })).toBeVisible();
    await expect(page.getByText(firstNote.title ?? '', { exact: true })).toHaveCount(0);
    await expect(page.getByText(firstTask.title, { exact: true })).toHaveCount(0);

    await navigateFromShell(page, 'Tasks');
    await expect(page.getByText(secondTask.title, { exact: true })).toBeVisible();
    await expect(page.getByText(firstTask.title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(firstNote.title ?? '', { exact: true })).toHaveCount(0);
  }
);

test(
  'BUG-163.7 sign-out in a second tab while the failed screen is up goes to Login',
  { tag: ['@BUG-163.7'] },
  async ({ owner, page }) => {
    void owner;
    await page.goto('/tasks');
    await expect(tasksHeading(page)).toBeVisible();
    const releaseFailure = await keepSessionChecksFailing(page);
    let secondPage: Page | undefined;
    try {
      await navigateFromShell(page, 'Notes');
      await waitForFailedScreen(page, 'failed page change before sign-out from a second tab');
      secondPage = await page.context().newPage();
      await secondPage.goto('/tasks');
      await expect(tasksHeading(secondPage)).toBeVisible();
      await releaseFailure();
      await signOutThroughUi(secondPage);
      await expect(page).toHaveURL(/\/login\/?$/);
      await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeFocused();
      await expectUiInvariants(page, { step: 'after second-tab sign-out reaches Login' });
    } finally {
      await releaseFailure();
      await secondPage?.close().catch(() => undefined);
    }
  }
);
