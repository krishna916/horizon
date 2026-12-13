import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const port = process.env.PLAYWRIGHT_PORT ?? '5180';

export default defineConfig({
  testDir: fixtureDirectory,
  testMatch: 'notes-attachment-pdf-security.spec.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    channel: 'chrome',
    headless: false,
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  projects: [
    {
      name: 'chrome-headed-native-pdf',
      use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: false },
    },
  ],
  webServer: {
    command: `npx vite --config e2e/fixtures/pdf-native-vite.config.ts --host localhost --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    cwd: resolve(fixtureDirectory, '../..'),
    reuseExistingServer: false,
  },
});
