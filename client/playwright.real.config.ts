import { defineConfig, devices } from '@playwright/test';

const e2ePort = process.env.PLAYWRIGHT_REAL_PORT ?? '5175';
const readinessUrl = 'http://localhost:8081/actuator/health/readiness';
const isCi = !!process.env.CI;

export default defineConfig({
  testDir: './e2e/real',
  globalSetup: './e2e/support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: isCi,
  retries: isCi ? 2 : 0,
  workers: isCi ? 1 : undefined,
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : 'list',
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
  webServer: [
    // Locally the developer's stack (./start.sh) must already be running; globalSetup
    // fails fast with a clear message instead of Playwright waiting for a jar launch.
    ...(isCi
      ? [
          {
            command: 'java -Duser.timezone=UTC -jar ../server/target/horizon-0.0.1-SNAPSHOT.jar',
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
