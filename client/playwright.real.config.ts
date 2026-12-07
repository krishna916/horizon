import { defineConfig, devices } from '@playwright/test';

const e2ePort = process.env.PLAYWRIGHT_REAL_PORT ?? '5175';
const readinessUrl = 'http://localhost:8081/actuator/health/readiness';
const isCi = !!process.env.CI;

export default defineConfig({
  testDir: './e2e/real',
  globalSetup: './e2e/support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: isCi,
  // No retries: a retried pass would hide flakiness the required-check promotion relies on.
  retries: 0,
  workers: isCi ? 1 : undefined,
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
      command: `npm run dev -- --host 0.0.0.0 --port ${e2ePort} --strictPort`,
      url: `http://localhost:${e2ePort}`,
      reuseExistingServer: false,
    },
  ],
});
