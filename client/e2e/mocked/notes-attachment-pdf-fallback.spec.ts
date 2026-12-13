import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import { BENIGN_PREVIEW_PDF, TRUNCATED_PREVIEW_PDF } from '../support/preview-files';

const appOrigin = `http://localhost:${process.env.PLAYWRIGHT_PORT ?? '5174'}`;
const pdfHarnessPath = '/e2e/fixtures/native-pdf-preview-harness.html';
const previewPathPattern = /^\/api\/v1\/notes\/80\/files\/[0-9a-f-]+\/preview$/;

test('native PDF unsupported, fetch, MIME and truncated responses fail separately', async ({
  page,
}) => {
  const scenarios = [
    {
      mode: 'unsupported',
      status: 200,
      contentType: 'application/pdf',
      body: BENIGN_PREVIEW_PDF.buffer,
      expectedRequests: 0,
      expectedState: 'fallback',
    },
    {
      mode: 'failed-fetch',
      status: 503,
      contentType: 'application/problem+json',
      body: Buffer.from('{}'),
      expectedRequests: 1,
      expectedState: 'error',
    },
    {
      mode: 'wrong-mime',
      status: 200,
      contentType: 'text/plain',
      body: BENIGN_PREVIEW_PDF.buffer,
      expectedRequests: 1,
      expectedState: 'error',
    },
    {
      mode: 'truncated',
      status: 200,
      contentType: 'application/pdf',
      body: TRUNCATED_PREVIEW_PDF.buffer,
      expectedRequests: 1,
      expectedState: 'error',
    },
  ];

  let previewRequests = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === appOrigin && previewPathPattern.test(url.pathname)) previewRequests++;
  });

  for (const scenario of scenarios) {
    const before = previewRequests;
    await page.route('**/api/v1/notes/80/files/*/preview', async (route) => {
      await route.fulfill({
        status: scenario.status,
        contentType: scenario.contentType,
        body: scenario.body,
      });
    });
    await page.goto(`${pdfHarnessPath}?mode=${scenario.mode}`);
    await expect(page.getByTestId('pdf-preview-state')).toHaveAttribute(
      'data-state',
      scenario.expectedState
    );
    await expect(page.getByTestId('download-original')).toBeVisible();
    expect(previewRequests - before).toBe(scenario.expectedRequests);
    await page.unroute('**/api/v1/notes/80/files/*/preview');
  }
});
