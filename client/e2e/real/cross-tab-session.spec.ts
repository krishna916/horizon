import { randomUUID } from 'node:crypto';
import { request as playwrightRequest, type Page } from '@playwright/test';
import { createApi } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { holdRequest, settleRequests } from '../support/network';
import { nextEmail, registerUser } from '../support/users';
import { expireSession } from '../support/session';
import { expectUiInvariants } from '../support/ui-invariants';

test(
  'registration authenticates the new account; duplicate or invalid sign-up keeps the current identity',
  { tag: ['@AC-43.1'] },
  async ({ page, owner }) => {
    const me = await page.request.get('/api/v1/users/me');
    expect(me.status()).toBe(200);
    expect((await me.json()).email).toBe(owner.email);

    const duplicate = await page.request.post('/api/v1/auth/register', {
      data: { email: owner.email, password: 'Another-pass-1' },
    });
    expect(duplicate.status()).toBe(409);

    const invalid = await page.request.post('/api/v1/auth/register', {
      data: { email: 'not-an-email', password: 'x' },
    });
    expect(invalid.status()).toBe(400);

    const stillMe = await page.request.get('/api/v1/users/me');
    expect((await stillMe.json()).email).toBe(owner.email);

    await page.goto('/tasks');
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByRole('heading', { name: 'Active' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'initial authenticated Tasks page',
      allowBodyFocus: true,
    });
  }
);

test('expireSession invalidates the page session on the server', async ({
  page,
  owner,
  baseURL,
}) => {
  void owner;
  await expireSession(page.context(), baseURL!);
  expect((await page.request.get('/api/v1/users/me')).status()).toBe(401);
});

// AC-43.2 / AC-43.7: two tabs share one browser context (one cookie jar), so an auth change in
// tab B reaches tab A only through the app's own cross-tab session marker, as in a real browser.
async function seedOtherOwner(baseURL: string | undefined, label: string) {
  if (!baseURL) throw new Error('The real e2e baseURL is required to seed another owner');
  const context = await playwrightRequest.newContext({ baseURL });
  try {
    const other = await registerUser(context, { label });
    await createApi(context).createTask({ title: 'B task' });
    return other;
  } finally {
    await context.dispose();
  }
}

async function signInAs(page: Page, user: { email: string; password: string }) {
  await page.goto('/login');
  await page.getByLabel('Email address').fill(user.email);
  await page.getByRole('textbox', { name: 'Password' }).fill(user.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  await expectUiInvariants(page, {
    step: 'after signing in on the second tab',
    allowBodyFocus: true,
  });
}

async function registerAs(page: Page, email: string, password: string) {
  await page.goto('/register');
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm Password').fill(password);
  await page.locator('#agreeTerms-checkbox').check();
  await page.getByRole('button', { name: 'Create Account' }).click();
  await expect(page).not.toHaveURL(/\/register$/);
  await expectUiInvariants(page, {
    step: 'after registering on the second tab',
    allowBodyFocus: true,
  });
}

test.describe('cross-tab account switch hides the previous owner', { tag: ['@AC-43.2'] }, () => {
  test(
    'BUG-144.24 hides the old Tasks after an expired session fails verification once',
    {
      tag: ['@BUG-144.24'],
    },
    async ({ page, api, owner, baseURL }) => {
      void owner;
      const task = await api.createTask({ title: 'Expired-session private task' });
      await page.goto('/tasks');
      await expect(page.getByText('Expired-session private task').first()).toBeVisible();
      if (!baseURL) throw new Error('The real e2e baseURL is required to expire a session');
      await expireSession(page.context(), baseURL);
      const heldCheck = await holdRequest(page, '**/api/v1/users/me', 1);
      const firstCheckResponse = page.waitForResponse(
        (candidate) =>
          new URL(candidate.url()).pathname === '/api/v1/users/me' &&
          candidate.request().method() === 'GET'
      );
      try {
        await page
          .getByRole('button', {
            name: `Open Expired-session private task ${task.key}`,
            exact: true,
          })
          .click();
        expect((await firstCheckResponse).status()).toBe(401);
        await heldCheck.seen;
        await expect(page).toHaveURL(/\/login\/?$/);
        await expect(page.getByText('Expired-session private task')).toHaveCount(0);
      } finally {
        heldCheck.released();
      }
    }
  );

  test(
    'BUG-144.23 discards a Create held when another tab confirms a different owner',
    {
      tag: ['@BUG-144.23'],
    },
    async ({ page: tabA, api, baseURL }) => {
      await api.createTask({ title: 'A private task' });
      const other = await seedOtherOwner(baseURL, 'create-owner-change');
      await tabA.goto('/tasks');
      await expect(tabA.getByText('A private task').first()).toBeVisible();
      const createButton = tabA.getByRole('button', {
        name: 'Add a task to Active…',
        exact: true,
      });
      const draft = `Must not create ${randomUUID()}`;
      const createRequests: string[] = [];
      tabA.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/tasks') {
          createRequests.push(request.url());
        }
      });

      const heldCheck = await holdRequest(tabA, '**/api/v1/users/me');
      try {
        await createButton.click();
        await heldCheck.seen;
        const createForm = tabA.getByRole('region', { name: 'Create task', exact: true });
        await expect(createForm).toBeVisible();
        const title = createForm.getByRole('textbox', { name: 'Title', exact: true });
        await title.fill(draft);
        await pressAndExpectFocus(tabA, 'Enter', title, { target: title });
        await expect(
          createForm.getByRole('button', { name: 'Creating…', exact: true })
        ).toBeVisible();

        const changedOwnerCheck = tabA.waitForRequest(
          (request) =>
            new URL(request.url()).pathname === '/api/v1/users/me' && request.method() === 'GET'
        );
        await signInAs(await tabA.context().newPage(), other);
        await changedOwnerCheck;
        await expect(tabA.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
      } finally {
        heldCheck.released();
      }

      await settleRequests(tabA);
      await expect(tabA.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'false');
      await expect(tabA.getByText('B task').first()).toBeVisible();
      await expect(tabA.getByText('A private task')).toHaveCount(0);
      expect(createRequests).toHaveLength(0);
      const tasksForB = await createApi(tabA.context().request).listTasks();
      expect(tasksForB.some((task) => task.title === draft)).toBe(false);
      await expectUiInvariants(tabA, { step: 'after confirming the second owner during Create' });
    }
  );

  test('login in another tab hides A before /users/me resolves, then shows only B', async ({
    page: tabA,
    api,
    baseURL,
  }) => {
    await api.createTask({ title: 'A private task' });
    const other = await seedOtherOwner(baseURL, 'cross-tab-login');
    await tabA.goto('/tasks');
    await expect(tabA.getByText('A private task').first()).toBeVisible();
    await expectUiInvariants(tabA, {
      step: 'initial Tasks page before account switch',
      allowBodyFocus: true,
    });
    const tabB = await tabA.context().newPage();

    const hold = await holdRequest(tabA, '**/api/v1/users/me');
    try {
      await signInAs(tabB, other);
      await hold.seen;
      // While verifying, the app keeps the old tree mounted but hidden (same contract as the faked suite).
      await expect(tabA.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
      await expect(tabA.getByText('A private task').first()).toBeHidden();
      await expectUiInvariants(tabA, {
        step: 'after hiding the previous owner during login verification',
        allowBodyFocus: true,
      });
    } finally {
      hold.released();
    }
    await expect(tabA.getByText('B task').first()).toBeVisible();
    await expect(tabA.getByText('A private task')).toHaveCount(0);
    await expectUiInvariants(tabA, {
      step: 'after showing the new owner after login',
      allowBodyFocus: true,
    });
  });

  test('registration in another tab hides A before /users/me resolves, then shows only the new account', async ({
    page: tabA,
    api,
  }) => {
    await api.createTask({ title: 'A private task' });
    await tabA.goto('/tasks');
    await expect(tabA.getByText('A private task').first()).toBeVisible();
    await expectUiInvariants(tabA, {
      step: 'initial Tasks page before registration switch',
      allowBodyFocus: true,
    });
    const tabB = await tabA.context().newPage();
    const email = nextEmail('cross-tab-register');

    const hold = await holdRequest(tabA, '**/api/v1/users/me');
    try {
      await registerAs(tabB, email, `Pw-${randomUUID()}`);
      await hold.seen;
      // While verifying, the app keeps the old tree mounted but hidden (same contract as the faked suite).
      await expect(tabA.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
      await expect(tabA.getByText('A private task').first()).toBeHidden();
      await expectUiInvariants(tabA, {
        step: 'after hiding the previous owner during registration verification',
        allowBodyFocus: true,
      });
    } finally {
      hold.released();
    }
    await expect(tabA.getByText(email).first()).toBeVisible();
    await expect(tabA.getByText('A private task')).toHaveCount(0);
    await expectUiInvariants(tabA, {
      step: 'after showing the new account after registration',
      allowBodyFocus: true,
    });
  });

  test('logout in another tab hides A and shows Login', async ({ page: tabA, api }) => {
    await api.createTask({ title: 'A private task' });
    await tabA.goto('/tasks');
    await expect(tabA.getByText('A private task').first()).toBeVisible();
    await expectUiInvariants(tabA, {
      step: 'initial Tasks page before cross-tab logout',
      allowBodyFocus: true,
    });
    const tabB = await tabA.context().newPage();
    await tabB.goto('/tasks');
    await expect(tabB.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expectUiInvariants(tabB, {
      step: 'initial Tasks page in logout tab',
      allowBodyFocus: true,
    });

    await tabB.getByRole('button', { name: 'Sign out' }).click();
    await expect(tabA).toHaveURL(/\/login$/);
    await expect(tabA.getByText('A private task')).toHaveCount(0);
  });
});

test.describe('routes after a cross-tab account switch', { tag: ['@AC-43.7'] }, () => {
  for (const shape of ['full-page', 'side-panel'] as const) {
    test(`replaces A's inaccessible ${shape} task route with /tasks once B is verified`, async ({
      page: tabA,
      api,
      baseURL,
    }) => {
      const task = await api.createTask({ title: 'A private task' });
      const other = await seedOtherOwner(baseURL, `cross-tab-${shape}`);
      await tabA.goto(shape === 'full-page' ? `/tasks/${task.id}` : `/tasks?task=${task.id}`);
      await expect(tabA.getByText('A private task').first()).toBeVisible();
      await expectUiInvariants(tabA, {
        step: `initial inaccessible ${shape} Task route`,
        allowBodyFocus: true,
      });

      await signInAs(await tabA.context().newPage(), other);
      await expect(tabA).toHaveURL(/\/tasks$/);
      await expect(tabA.getByText('B task').first()).toBeVisible();
      await expect(tabA.getByText('A private task')).toHaveCount(0);
      await expectUiInvariants(tabA, {
        step: `after switching owner on ${shape} Task route`,
        allowBodyFocus: true,
      });
    });
  }

  test('keeps a route the new owner can access', async ({ page: tabA, owner, baseURL }) => {
    void owner;
    const other = await seedOtherOwner(baseURL, 'cross-tab-valid-route');
    await tabA.goto('/notes');
    await expect(
      tabA.getByRole('main').getByRole('heading', { name: 'Notes', exact: true })
    ).toBeVisible();
    await expectUiInvariants(tabA, {
      step: 'initial Notes route before account switch',
      allowBodyFocus: true,
    });

    const tabB = await tabA.context().newPage();
    await signInAs(tabB, other);
    await expect(tabB.getByText(other.email).first()).toBeVisible();
    await expect(tabA.getByText(other.email).first()).toBeVisible();
    await expect(tabA).toHaveURL(/\/notes$/);
    await expectUiInvariants(tabA, {
      step: 'after switching owner on an accessible Notes route',
      allowBodyFocus: true,
    });
  });

  test(
    'BUG-144.20 does not restore a Note card focused by the previous owner',
    { tag: ['@BUG-144.20'] },
    async ({ page: tabA, api, baseURL }) => {
      const note = await api.createNote({
        title: 'Previous owner focused Note card',
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [] }],
        },
      });
      const other = await seedOtherOwner(baseURL, 'cross-tab-note-focus-owner');
      await tabA.setViewportSize({ width: 1280, height: 900 });
      await tabA.goto('/notes');
      const oldCard = tabA.locator(`[data-note-id="${note.id}"] a[href]`);
      await expect(oldCard).toBeVisible();
      await oldCard.focus();
      await expectUiInvariants(tabA, { step: 'after focusing the first owner Note card' });

      const tabB = await tabA.context().newPage();
      await signInAs(tabB, other);

      const notesHeading = tabA.getByRole('main').getByRole('heading', {
        name: 'Notes',
        level: 1,
        exact: true,
      });
      await expect(tabA).toHaveURL(/\/notes$/);
      await expect(oldCard).toHaveCount(0);
      await expect(notesHeading).toBeFocused();
      await expectUiInvariants(tabA, {
        step: 'after the new owner is verified on the Notes route',
      });
    }
  );
});
