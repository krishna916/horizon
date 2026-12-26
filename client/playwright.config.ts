import { defineConfig, devices } from '@playwright/test';

const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
// Locally, cap parallel browsers so full runs don't overload the dev machine; override with PLAYWRIGHT_WORKERS.
const localWorkers = Number(process.env.PLAYWRIGHT_WORKERS) || 2;

export default defineConfig({
  testDir: './e2e/mocked',
  // Warms the dev server's first page load so the first test does not race a cold compile.
  globalSetup: './e2e/support/mocked-global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : localWorkers,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${e2ePort}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 0.0.0.0 --port ${e2ePort} --strictPort`,
    url: `http://localhost:${e2ePort}`,
    reuseExistingServer: false,
  },
});
