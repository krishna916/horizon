import { chromium, expect, request } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createApi } from './api';
import { loginUser, registerUser } from './users';

const readinessUrl = 'http://localhost:8081/actuator/health/readiness';
const backendUrl = 'http://localhost:8081';
const e2ePort = process.env.PLAYWRIGHT_REAL_PORT ?? '5175';
const appUrl = `http://localhost:${e2ePort}`;
const warmupTimeoutMs = 120_000;

interface WarmRoute {
  name: string;
  path: string;
  ready: (page: Page, timeout: number) => Promise<void>;
}

/** Fails fast with an actionable message when the local backend stack is not running. */
export default async function globalSetup() {
  try {
    const response = await fetch(readinessUrl, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`readiness returned HTTP ${response.status}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Horizon backend is not running on :8081 — start it with ./start.sh (${readinessUrl}: ${reason})`,
      { cause: error }
    );
  }

  const startedAt = Date.now();
  const deadline = startedAt + warmupTimeoutMs;
  const timeoutRemaining = () => Math.max(1, deadline - Date.now());
  const apiRequest = await request.newContext({
    baseURL: backendUrl,
    timeout: warmupTimeoutMs,
  });

  try {
    const user = await registerUser(apiRequest, { label: 'warmup' });
    const sessionCookie = await loginUser(apiRequest, user.email, user.password);
    const note = await createApi(apiRequest).createNote({ title: 'E2E warm-up note' });

    const browser = await chromium.launch({ timeout: timeoutRemaining() });
    try {
      const context = await browser.newContext({ baseURL: appUrl });
      await context.addCookies([sessionCookie]);
      const page = await context.newPage();

      // Keep route families here so later Tasks and Tags backfill slices can add theirs.
      const routesToWarm: WarmRoute[] = [
        {
          name: 'app shell',
          path: '/',
          ready: (routePage, timeout) =>
            routePage
              .getByRole('link', { name: 'Notes', exact: true })
              .waitFor({ state: 'visible', timeout }),
        },
        {
          name: 'Notes list',
          path: '/notes',
          ready: (routePage, timeout) =>
            routePage
              .getByRole('link', { name: 'New note', exact: true })
              .waitFor({ state: 'visible', timeout }),
        },
        {
          name: 'Note editor',
          path: `/notes/${note.id}`,
          ready: async (routePage, timeout) => {
            await expect(routePage.getByRole('textbox', { name: 'Note title' })).toBeEditable({
              timeout,
            });
          },
        },
      ];

      for (const route of routesToWarm) {
        try {
          const timeout = timeoutRemaining();
          await page.goto(route.path, { waitUntil: 'domcontentloaded', timeout });
          await route.ready(page, timeoutRemaining());
        } catch (error) {
          throw new Error(
            `Real E2E warm-up did not reach the ready state for the ${route.name} route (${route.path}) within ${warmupTimeoutMs}ms.`,
            { cause: error }
          );
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await apiRequest.dispose();
  }

  console.log(`[real E2E warm-up] completed in ${Date.now() - startedAt}ms`);
}
