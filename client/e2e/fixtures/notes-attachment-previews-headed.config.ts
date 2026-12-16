import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const clientDirectory = resolve(fixtureDirectory, '../..');
const port = process.env.PLAYWRIGHT_PORT ?? '5181';

export default defineConfig({
  testDir: resolve(fixtureDirectory, '../mocked'),
  testMatch: 'notes-attachment-previews.spec.ts',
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
      name: 'chrome-headed-attachment-preview-pdf',
      use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: false },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 0.0.0.0 --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    cwd: clientDirectory,
  },
});
