import { expect, test, type Page } from '@playwright/test';
import { createMockTask, MockSession } from '../support/mock-session';
import { pressAndExpectFocus } from '../support/keyboard';

type HeldTaskDetail = {
  readonly started: Promise<void>;
  readonly release: () => void;
};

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
