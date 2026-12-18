import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const port = process.env.PLAYWRIGHT_PORT ?? '4175';

export default defineConfig({
  testDir: resolve(fixtureDirectory, '../mocked'),
  testMatch: [
    'notes-attachment-preview-security.spec.ts',
    'notes-attachment-preview-component.spec.ts',
  ],
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium-production-preview',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
