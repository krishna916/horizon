import { expect, test } from '@playwright/test';
import {
  expectMermaidDiagramVisiblySized,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';

const appOrigin = `http://localhost:${process.env.PLAYWRIGHT_PORT ?? '5174'}`;
const componentHarnessPath =
  process.env.MERMAID_COMPONENT_HARNESS_PATH ?? '/e2e/fixtures/mermaid-component-harness.html';

test('production MermaidPreview renders only inside its opaque frame in both themes', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) externalRequests.push(request.url());
  });

  await installMermaidDimensionProbe(page);
  await page.goto(componentHarnessPath);

  const previewStatus = page.locator('[data-state]');
  const previewFrame = page.getByTitle('Mermaid diagram preview');
  const frameSvg = page.frameLocator('[title="Mermaid diagram preview"]').locator('svg');

  await expect(page.getByLabel('Theme')).toBeVisible({ timeout: 30_000 });
  for (const theme of ['light', 'dark'] as const) {
    await page.getByLabel('Theme').selectOption(theme);
    await expect(previewStatus).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await expect(frameSvg).toContainText('Alpha');
    await expect(frameSvg).toContainText('Beta');
    await expectMermaidDiagramVisiblySized(page, previewFrame, frameSvg, theme);
    await expect(previewFrame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(previewFrame).not.toHaveAttribute('sandbox', /allow-same-origin/);
    expect(await page.locator('body').evaluate((body) => body.querySelector('svg'))).toBeNull();
  }

  expect(externalRequests).toEqual([]);
});

test('the production component rejects forbidden source without a retry or sandbox render', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) externalRequests.push(request.url());
  });

  await page.goto(componentHarnessPath);
  await expect(page.getByLabel('Diagram source')).toBeVisible({ timeout: 30_000 });
  await page
    .getByLabel('Diagram source')
    .fill('flowchart TD\nA --> B\nclick A "https://preview-attack.invalid/"');
  await page.getByRole('button', { name: 'Update diagram' }).click();

  await expect(page.getByRole('alert')).toContainText(/download the original/i);
  await expect(page.getByRole('button', { name: /retry preview/i })).toHaveCount(0);
  await expect(page.getByTitle('Mermaid diagram preview')).toHaveCount(0);
  expect(externalRequests).toEqual([]);
});
