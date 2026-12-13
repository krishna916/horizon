import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const port = process.env.PLAYWRIGHT_PORT ?? '4176';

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
      name: 'chrome-headed-native-pdf-production',
      use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: false },
    },
  ],
});
