import { defineConfig, devices } from '@playwright/test';

const e2ePort = process.env.PLAYWRIGHT_REAL_PORT ?? '5175';
const readinessUrl = 'http://localhost:8081/actuator/health/readiness';
const isCi = !!process.env.CI;
const localWorkers = Number(process.env.PLAYWRIGHT_WORKERS) || 2;

export default defineConfig({
  testDir: './e2e/real',
  globalSetup: './e2e/support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: isCi,
  // No retries: a retried pass would hide flakiness the required-check promotion relies on.
  retries: 0,
  // Locally, more headless browsers than this exhaust dev-machine memory alongside the app stack;
  // override with PLAYWRIGHT_WORKERS.
  workers: isCi ? 1 : localWorkers,
  // The real backend answers slower than faked routes; slow-but-successful responses are out of scope pre-launch.
  expect: { timeout: 10_000 },
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${e2ePort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    // Locally the developer's stack (./start.sh) must already be running; globalSetup
    // fails fast with a clear message instead of Playwright waiting for a jar launch.
    ...(isCi
      ? [
          {
            command: 'java -Duser.timezone=UTC -jar target/horizon-0.0.1-SNAPSHOT.jar',
            // Run from server/ so relative paths such as ./data/file-staging land there.
            cwd: '../server',
            url: readinessUrl,
            reuseExistingServer: false,
            timeout: 120_000,
          },
        ]
      : []),
    {
      command: `npx vite build && npx vite preview --host 0.0.0.0 --port ${e2ePort} --strictPort`,
      url: `http://localhost:${e2ePort}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
