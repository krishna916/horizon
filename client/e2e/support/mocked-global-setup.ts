import { chromium } from '@playwright/test';
import type { FullConfig } from '@playwright/test';
import { MockSession } from './mock-session';

/**
 * Loads the Tasks list with an open Task once, with the API mocked, before any mocked test runs.
 * The dev server compiles modules on first request, so the first page load takes seconds; doing it
 * here keeps that cold start out of the first test's 5 s assertion window. The wait is allowed to
 * be long because only this setup, not a test, depends on it.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('The mocked Playwright config needs a baseURL to warm up.');

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await new MockSession().install(page);
    await page.goto('/tasks?task=41');
    await page
      .getByRole('button', { name: 'Edit task description' })
      .waitFor({ state: 'visible', timeout: 120_000 });
  } finally {
    await browser.close();
  }
}
