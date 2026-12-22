import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import type { APIResponse, Locator, Page } from '@playwright/test';
import type { FileFixture } from '../support/files';
import { createApi } from '../support/api';
import { expect, test } from '../support/fixtures';
import { expireSession } from '../support/session';
import { createOtherOwnerContext } from '../support/tag-test-helpers';
import { createIssue80AttachmentFixtures } from '../support/preview-files';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import {
  expectMermaidDiagramVisiblySized,
  expectMermaidNodeLabels,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';
import { imageFileIds, requireNote, textDocument, uniqueTitle } from '../support/note-file-helpers';

interface SeededAttachment {
  readonly fixture: FileFixture;
  readonly fileId: string;
}

interface ObservedRequest {
  readonly method: string;
  readonly origin: string;
  readonly pathname: string;
}

interface PreviewProblem {
  readonly status: number;
  readonly title: string;
  readonly code: string;
  readonly detail: string;
  readonly instance: string;
}

interface FileHttpResponse {
  url(): string;
  status(): number;
  headers(): Record<string, string>;
  body(): Promise<Buffer>;
  json(): Promise<unknown>;
}

type NotesApi = ReturnType<typeof createApi>;

function longEditorDocument(): Record<string, unknown> {
  return textDocument(
    Array.from({ length: 48 }, (_, index) =>
      `Editor context ${index + 1}: previewing an attachment must leave this existing Note content unchanged. `.repeat(
        2
      )
    ).join('\n\n')
  );
}

function observeRequests(page: Page): ObservedRequest[] {
  const requests: ObservedRequest[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    requests.push({ method: request.method(), origin: url.origin, pathname: url.pathname });
  });
  return requests;
}

function pathFor(noteId: number, fileId: string, operation: 'preview' | 'download'): string {
  return `/api/v1/notes/${noteId}/files/${fileId}/${operation}`;
}

async function expectVerifiedFileResponse(
  response: FileHttpResponse,
  fixture: FileFixture,
  expectedType: string,
  disposition: 'inline' | 'attachment',
  expectedOrigin: string
): Promise<void> {
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).origin).toBe(expectedOrigin);
  const headers = response.headers();
  expect(headers['content-type']).toContain(expectedType);
  expect(headers['content-length']).toBe(String(fixture.buffer.byteLength));
  expect(headers['content-disposition']).toContain(disposition);
  expect(headers['content-disposition']).toContain(
    `filename*=UTF-8''${encodeURIComponent(fixture.name)}`
  );
  expect(headers['content-disposition']).not.toMatch(/[\r\n]/);
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['cache-control']).toContain('private');
  expect(headers['cache-control']).toContain('no-store');
  expect(Buffer.from(await response.body())).toEqual(fixture.buffer);
}

async function expectMobilePreviewControlsWithinBounds(
  dialog: Locator,
  viewport: { readonly width: number; readonly height: number }
): Promise<{
  viewport: { width: number; height: number };
  colorScheme: 'dark' | 'light';
  dialog: { left: number; top: number; right: number; bottom: number };
  controls: Array<{
    name: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }>;
}> {
  const dialogBounds = await dialog.boundingBox();
  if (!dialogBounds) throw new Error('The attachment preview dialog has no visible bounds.');
  expect(dialogBounds.x).toBeGreaterThanOrEqual(0);
  expect(dialogBounds.y).toBeGreaterThanOrEqual(0);
  expect(dialogBounds.x + dialogBounds.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(dialogBounds.y + dialogBounds.height).toBeLessThanOrEqual(viewport.height + 1);

  const controls: Array<{
    name: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
  }> = [];
  for (const name of ['Close', 'Download original']) {
    const control = dialog.getByRole('button', { name, exact: true });
    await expect(control).toBeVisible();
    const bounds = await control.boundingBox();
    if (!bounds) throw new Error(`The ${name} control has no visible bounds.`);
    expect(bounds.x).toBeGreaterThanOrEqual(dialogBounds.x - 1);
    expect(bounds.y).toBeGreaterThanOrEqual(dialogBounds.y - 1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(dialogBounds.x + dialogBounds.width + 1);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(dialogBounds.y + dialogBounds.height + 1);
    controls.push({
      name,
      left: bounds.x,
      top: bounds.y,
      right: bounds.x + bounds.width,
      bottom: bounds.y + bounds.height,
    });
  }

  return {
    viewport,
    colorScheme: await dialog.evaluate(() =>
      window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    ),
    dialog: {
      left: dialogBounds.x,
      top: dialogBounds.y,
      right: dialogBounds.x + dialogBounds.width,
      bottom: dialogBounds.y + dialogBounds.height,
    },
    controls,
  };
}

async function expectMobileDocumentFits(page: Page, viewportWidth: number): Promise<void> {
  const metrics = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
  }));
  expect(metrics.viewportWidth).toBe(viewportWidth);
  expect(metrics.documentWidth).toBeLessThanOrEqual(viewportWidth);
}

async function expectUiOriginalDownload(
  page: Page,
  button: Locator,
  fixture: FileFixture,
  noteId: number,
  fileId: string,
  expectedOrigin: string
): Promise<void> {
  const downloadPromise = page.waitForEvent('download');
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === pathFor(noteId, fileId, 'download')
  );
  await button.click();
  const [download, response] = await Promise.all([downloadPromise, responsePromise]);
  const expectedType =
    fixture.mimeType === 'text/vnd.mermaid' ? 'text/plain;charset=UTF-8' : fixture.mimeType;
  await expectVerifiedFileResponse(response, fixture, expectedType, 'attachment', expectedOrigin);
  const downloadedPath = await download.path();
  if (!downloadedPath) throw new Error(`The ${fixture.name} download did not produce a file.`);
  expect(await readFile(downloadedPath)).toEqual(fixture.buffer);
  // known defect #144: disabling Download can leave focus on body.
  await expectUiInvariants(page, {
    step: `after downloading ${fixture.name}`,
    allowBodyFocus: true,
  });
}

async function expectHiddenFileResponse(
  responses: readonly APIResponse[],
  fileId: string,
  filename: string,
  status: 401 | 404
): Promise<void> {
  for (const response of responses) {
    expect(response.status()).toBe(status);
    expect(response.headers()['content-disposition']).toBeUndefined();
    const body = await response.text();
    expect(body).not.toContain(fileId);
    expect(body).not.toContain(filename);
  }
}

async function expectHidden(
  api: NotesApi,
  noteId: number,
  fileId: string,
  filename: string,
  status: 401 | 404 = 404
): Promise<void> {
  await expectHiddenFileResponse(
    [
      await api.previewAttachmentRaw(noteId, fileId),
      await api.downloadAttachmentRaw(noteId, fileId),
    ],
    fileId,
    filename,
    status
  );
}

async function expectUnsupportedPreview(response: FileHttpResponse): Promise<void> {
  expect(response.status()).toBe(422);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  expect((await response.json()) as PreviewProblem).toMatchObject({
    status: 422,
    title: 'Attachment Preview Unavailable',
    code: 'PREVIEW_FORMAT_UNSUPPORTED',
    detail: 'Attachment preview unavailable.',
    instance: '/api/v1/notes',
  });
  expect(response.headers()['content-disposition']).toBeUndefined();
}

async function expectSizeLimitedPreview(response: FileHttpResponse): Promise<void> {
  expect(response.status()).toBe(422);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  expect((await response.json()) as PreviewProblem).toMatchObject({
    status: 422,
    title: 'Attachment Preview Unavailable',
    code: 'PREVIEW_SIZE_LIMIT_EXCEEDED',
    detail: 'Attachment preview unavailable.',
    instance: '/api/v1/notes',
  });
}

test(
  'owned previews render actual formats and preserve editor context',
  {
    tag: ['@AC-80.1', '@AC-80.3', '@AC-80.6', '@AC-80.8', '@AC-80.12', '@AC-80.13', '@AC-100.10'],
  },
  async ({ api, baseURL, page }, testInfo) => {
    test.setTimeout(240_000);
    if (!baseURL) throw new Error('The real e2e baseURL is required for attachment preview proof');
    const appOrigin = new URL(baseURL).origin;
    const files = createIssue80AttachmentFixtures();
    const created = await api.createNote({
      title: uniqueTitle('Owned attachment previews'),
      content: longEditorDocument(),
    });
    let version = created.version;
    const seeded = new Map<string, SeededAttachment>();
    for (const fixture of files.previewable) {
      const uploaded = await api.uploadAttachment(created.id, fixture, version);
      version = uploaded.note.version;
      seeded.set(fixture.name, { fixture, fileId: uploaded.fileId });
    }
    const beforePreview = await requireNote(api, created.id);
    expect(beforePreview.attachmentCount).toBe(files.previewable.length);

    const requests = observeRequests(page);
    await installMermaidDimensionProbe(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
      created.title ?? ''
    );
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening the attachment preview Note',
      allowBodyFocus: true,
    });
    const editorTextBefore = await editor.innerText();
    const main = page.getByRole('main');
    const fileList = page.getByRole('list', { name: 'Attached files' });
    await expect(fileList.getByRole('listitem')).toHaveCount(files.previewable.length);
    const editorUrlBeforePreview = page.url();
    expect(requests.filter((request) => request.pathname.endsWith('/preview'))).toEqual([]);

    for (const [viewportIndex, viewport] of [
      { width: 1440, height: 900 },
      { width: 768, height: 900 },
    ].entries()) {
      const theme = viewportIndex === 0 ? 'light' : 'dark';
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
      await page.setViewportSize(viewport);
      await expect(fileList.getByRole('listitem')).toHaveCount(files.previewable.length);
      await expectUiInvariants(page, {
        step: `after setting the ${viewport.width}px preview viewport`,
        allowBodyFocus: true,
      });
      await main.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

      for (const fixture of files.previewable) {
        const entry = seeded.get(fixture.name);
        if (!entry) throw new Error(`The uploaded ${fixture.name} attachment was not recorded`);
        const trigger = page.getByRole('button', {
          name: `Preview ${fixture.name}`,
          exact: true,
        });
        const requestPath = pathFor(created.id, entry.fileId, 'preview');
        const responsePromise = page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname === requestPath
        );
        await trigger.click();
        const response = await responsePromise;
        const dialog = page.getByRole('dialog', { name: fixture.name, exact: true });
        await expect(dialog).toBeVisible();
        await expectUiInvariants(page, { step: `after opening the ${fixture.name} preview` });
        const dialogBounds = await dialog.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        });
        expect(dialogBounds.left).toBeGreaterThanOrEqual(0);
        expect(dialogBounds.top).toBeGreaterThanOrEqual(0);
        expect(dialogBounds.right).toBeLessThanOrEqual(viewport.width + 1);
        expect(dialogBounds.bottom).toBeLessThanOrEqual(viewport.height + 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          viewport.width
        );
        const imageFormat = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(
          fixture.mimeType
        );
        const textFormat =
          fixture.mimeType === 'text/markdown' || fixture.mimeType === 'text/vnd.mermaid';
        await expectVerifiedFileResponse(
          response,
          fixture,
          imageFormat || fixture.mimeType === 'application/pdf' ? fixture.mimeType : 'text/plain',
          textFormat ? 'attachment' : 'inline',
          appOrigin
        );

        if (imageFormat) {
          const image = dialog.getByRole('img', { name: fixture.name, exact: true });
          await expect(image).toBeVisible();
          await expect
            .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
            .toBeGreaterThan(0);
          await expect
            .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalHeight))
            .toBeGreaterThan(0);
          const imageBounds = await image.evaluate((element) => {
            const imageRect = element.getBoundingClientRect();
            const container = element.closest<HTMLElement>('[data-preview-scroll-container]');
            if (!container) throw new Error('The image must be inside the preview scroll region.');
            return {
              imageWidth: imageRect.width,
              scrollWidth: container.clientWidth,
              imageRight: imageRect.right,
              scrollRight: container.getBoundingClientRect().right,
            };
          });
          expect(imageBounds.imageWidth).toBeLessThanOrEqual(imageBounds.scrollWidth);
          expect(imageBounds.imageRight).toBeLessThanOrEqual(imageBounds.scrollRight + 1);
        } else if (fixture.mimeType === 'application/pdf') {
          const pdfViewerEnabled = await page.evaluate(
            () => (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled
          );
          if (pdfViewerEnabled === false) {
            await expect(dialog.getByText(/cannot display a PDF preview/i)).toBeVisible();
          } else {
            const embed = dialog.getByTitle(`PDF preview: ${fixture.name}`);
            await expect(embed).toBeVisible();
            await expect(embed).toHaveAttribute('type', 'application/pdf');
            await expect(embed).toHaveAttribute('src', /^blob:/);
          }
        } else if (fixture.mimeType === 'text/markdown') {
          const markdown = dialog.locator('[data-markdown-preview]');
          await expect(
            markdown.getByRole('heading', { name: 'Attachment Markdown proof' })
          ).toBeVisible();
          await expect(markdown.getByRole('table')).toContainText('Markdown');
          await expect(markdown.locator('pre code')).toContainText('ordinary source code');
          const checkbox = markdown.getByRole('checkbox');
          await expect(checkbox).toBeDisabled();
          const diagram = dialog.locator('[data-testid="markdown-mermaid-slot-0"]');
          await expect(diagram.locator('[data-state="ready"]')).toBeVisible({ timeout: 60_000 });
          const frame = dialog.getByTitle('Mermaid diagram preview');
          const svg = dialog.frameLocator('iframe[title="Mermaid diagram preview"]').locator('svg');
          const mermaidLabelLines = await expectMermaidNodeLabels(
            svg,
            ['Markdown start', 'Markdown rendered'],
            60_000
          );
          await testInfo.attach(`mermaid-label-tspans-${viewport.width}-${theme}-markdown`, {
            body: JSON.stringify(
              {
                expectedLabels: ['Markdown start', 'Markdown rendered'],
                tspanLines: mermaidLabelLines,
              },
              null,
              2
            ),
            contentType: 'application/json',
          });
          await expectMermaidDiagramVisiblySized(page, frame, svg, theme);
        } else {
          const frame = dialog.getByTitle('Mermaid diagram preview');
          const svg = dialog.frameLocator('iframe[title="Mermaid diagram preview"]').locator('svg');
          const mermaidLabelLines = await expectMermaidNodeLabels(
            svg,
            ['Standalone start', 'Standalone rendered'],
            60_000
          );
          await testInfo.attach(`mermaid-label-tspans-${viewport.width}-${theme}-standalone`, {
            body: JSON.stringify(
              {
                expectedLabels: ['Standalone start', 'Standalone rendered'],
                tspanLines: mermaidLabelLines,
              },
              null,
              2
            ),
            contentType: 'application/json',
          });
          await expectMermaidDiagramVisiblySized(page, frame, svg, theme);
        }

        await testInfo.attach(`preview-${viewport.width}-${theme}-${fixture.name}`, {
          body: await dialog.screenshot(),
          contentType: 'image/png',
        });

        await expect(dialog.locator('[contenteditable="true"]')).toHaveCount(0);
        await expect(dialog.getByRole('textbox')).toHaveCount(0);
        const scrollAtOpen = await main.evaluate((element) => element.scrollTop);
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        await expectUiInvariants(page, { step: `after closing the ${fixture.name} preview` });
        await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(scrollAtOpen);
        expect(page.url()).toBe(editorUrlBeforePreview);
        expect(await editor.innerText()).toBe(editorTextBefore);

        if (fixture.mimeType === 'text/markdown' && viewport.width === 1440) {
          const previousPreviewCount = requests.filter(
            (request) => request.method === 'GET' && request.pathname === requestPath
          ).length;
          const reopenedResponse = page.waitForResponse(
            (candidate) =>
              candidate.request().method() === 'GET' &&
              new URL(candidate.url()).pathname === requestPath
          );
          await trigger.click();
          expect((await reopenedResponse).status()).toBe(200);
          await expect
            .poll(
              () =>
                requests.filter(
                  (request) => request.method === 'GET' && request.pathname === requestPath
                ).length
            )
            .toBe(previousPreviewCount + 1);
          await expectUiInvariants(page, { step: `after reopening the ${fixture.name} preview` });
          await page
            .getByRole('dialog', { name: fixture.name })
            .getByRole('button', { name: 'Close' })
            .click();
          await expect(page.getByRole('dialog')).toHaveCount(0);
          await expect(trigger).toBeFocused();
          await expectUiInvariants(page, {
            step: `after closing the reopened ${fixture.name} preview`,
          });
        }
      }
    }

    const mobileImage = files.previewable.find((fixture) => fixture.mimeType === 'image/png');
    const mobilePdf = files.previewable.find((fixture) => fixture.mimeType === 'application/pdf');
    const mobileMarkdown = files.previewable.find(
      (fixture) => fixture.mimeType === 'text/markdown'
    );
    const mobileMermaid = files.previewable.find(
      (fixture) => fixture.name === 'diagram.mmd' && fixture.mimeType === 'text/vnd.mermaid'
    );
    if (!mobileImage || !mobilePdf || !mobileMarkdown || !mobileMermaid) {
      throw new Error('The Issue 80 mobile preview fixtures are incomplete.');
    }
    const mobileCases = [
      { kind: 'image', fixture: mobileImage },
      { kind: 'pdf', fixture: mobilePdf },
      { kind: 'markdown', fixture: mobileMarkdown },
      { kind: 'mermaid', fixture: mobileMermaid },
    ] as const;
    const mobileViewport = { width: 390, height: 844 };
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(mobileViewport);
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await expectUiInvariants(page, {
      step: 'after setting the mobile preview viewport',
      allowBodyFocus: true,
    });
    const mobileEditorHandle = await editor.elementHandle();
    if (!mobileEditorHandle) throw new Error('The canonical Note editor is not mounted.');

    for (const [index, item] of mobileCases.entries()) {
      const { fixture } = item;
      const entry = seeded.get(fixture.name);
      if (!entry) throw new Error(`The uploaded ${fixture.name} attachment was not recorded`);
      const trigger = page.getByRole('button', {
        name: `Preview ${fixture.name}`,
        exact: true,
      });
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toBeVisible();
      const requestPath = pathFor(created.id, entry.fileId, 'preview');
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && new URL(response.url()).pathname === requestPath
      );
      await trigger.click();
      const response = await responsePromise;
      const dialog = page.getByRole('dialog', { name: fixture.name, exact: true });
      await expect(dialog).toBeVisible();
      await expectUiInvariants(page, { step: `after opening the mobile ${fixture.name} preview` });
      const mobileDialogGeometry = await expectMobilePreviewControlsWithinBounds(
        dialog,
        mobileViewport
      );
      await expectMobileDocumentFits(page, mobileViewport.width);

      if (item.kind === 'image') {
        await expectVerifiedFileResponse(response, fixture, fixture.mimeType, 'inline', appOrigin);
        const image = dialog.getByRole('img', { name: fixture.name, exact: true });
        await expect(image).toBeVisible();
        await expect
          .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
          .toBeGreaterThan(0);
        await expect
          .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalHeight))
          .toBeGreaterThan(0);
      } else if (item.kind === 'pdf') {
        await expectVerifiedFileResponse(response, fixture, fixture.mimeType, 'inline', appOrigin);
        const pdfEmbed = dialog.getByTitle(`PDF preview: ${fixture.name}`, { exact: true });
        const fallbackHeading = dialog
          .getByRole('alert')
          .getByRole('heading', { name: 'Preview unavailable', exact: true });
        const fallbackMessage = dialog
          .getByRole('alert')
          .getByText(
            'This browser cannot display a PDF preview. Download the original to open it.',
            { exact: true }
          );
        await expect
          .poll(async () => (await pdfEmbed.count()) + (await fallbackHeading.count()))
          .toBe(1);
        const presentation =
          (await pdfEmbed.count()) === 1 ? 'native-browser-embed' : 'existing-browser-fallback';
        if (presentation === 'native-browser-embed') {
          await expect(pdfEmbed).toBeVisible();
          await expect(pdfEmbed).toHaveAttribute('type', 'application/pdf');
        } else {
          await expect(fallbackHeading).toBeVisible();
          await expect(fallbackMessage).toBeVisible();
        }
        await testInfo.attach('issue-100-mobile-pdf-presentation.json', {
          body: JSON.stringify({ filename: fixture.name, presentation }, null, 2),
          contentType: 'application/json',
        });
      } else if (item.kind === 'markdown') {
        await expectVerifiedFileResponse(response, fixture, 'text/plain', 'attachment', appOrigin);
        const markdown = dialog.locator('[data-markdown-preview]');
        await expect(
          markdown.getByRole('heading', { name: 'Attachment Markdown proof' })
        ).toBeVisible();
        await expect(markdown.getByRole('table')).toContainText('Markdown');
        await expect(markdown.locator('pre code')).toContainText('ordinary source code');
        const diagram = dialog.locator('[data-testid="markdown-mermaid-slot-0"]');
        await expect(diagram.locator('[data-state="ready"]')).toBeVisible({ timeout: 60_000 });
        const frame = dialog.getByTitle('Mermaid diagram preview');
        const svg = dialog.frameLocator('iframe[title="Mermaid diagram preview"]').locator('svg');
        await expectMermaidNodeLabels(svg, ['Markdown start', 'Markdown rendered'], 60_000);
        await expectMermaidDiagramVisiblySized(page, frame, svg, 'light');
      } else {
        await expectVerifiedFileResponse(response, fixture, 'text/plain', 'attachment', appOrigin);
        const frame = dialog.getByTitle('Mermaid diagram preview');
        const svg = dialog.frameLocator('iframe[title="Mermaid diagram preview"]').locator('svg');
        await expectMermaidNodeLabels(svg, ['Standalone start', 'Standalone rendered'], 60_000);
        await expectMermaidDiagramVisiblySized(page, frame, svg, 'light');
      }

      const mainScrollAtOpen = await main.evaluate((element) => element.scrollTop);
      const scrollGeometry = await page.evaluate(() => {
        const mainElement = document.querySelector('main');
        return {
          document: {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            scrollTop: document.scrollingElement?.scrollTop ?? 0,
          },
          main: mainElement
            ? {
                clientWidth: mainElement.clientWidth,
                scrollWidth: mainElement.scrollWidth,
                clientHeight: mainElement.clientHeight,
                scrollHeight: mainElement.scrollHeight,
                scrollTop: mainElement.scrollTop,
              }
            : null,
        };
      });
      await testInfo.attach(`issue-100-after-mobile-preview-${item.kind}.json`, {
        body: JSON.stringify(
          { filename: fixture.name, ...mobileDialogGeometry, scrollGeometry },
          null,
          2
        ),
        contentType: 'application/json',
      });
      await testInfo.attach(`issue-100-after-mobile-preview-${item.kind}.png`, {
        body: await dialog.screenshot(),
        contentType: 'image/png',
      });
      await expectUiOriginalDownload(
        page,
        dialog.getByRole('button', { name: 'Download original', exact: true }),
        fixture,
        created.id,
        entry.fileId,
        appOrigin
      );
      if (item.kind === 'pdf' || index % 2 === 0) {
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      } else {
        await pressAndExpectFocus(page, 'Escape', trigger);
      }
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(mainScrollAtOpen);
      expect(page.url()).toBe(editorUrlBeforePreview);
      expect(await editor.innerText()).toBe(editorTextBefore);
      expect(await mobileEditorHandle.evaluate((element) => element.isConnected)).toBe(true);
      await expectMobileDocumentFits(page, mobileViewport.width);
      await expectUiInvariants(page, { step: `after closing the mobile ${fixture.name} preview` });
      await testInfo.attach(`issue-100-mobile-preview-${item.kind}`, {
        body: JSON.stringify(
          {
            filename: fixture.name,
            viewport: mobileViewport,
            canonicalUrl: page.url(),
            mainScrollTop: mainScrollAtOpen,
            closeMethod: item.kind === 'pdf' || index % 2 === 0 ? 'Close button' : 'Escape',
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
    }

    const afterPreview = await requireNote(api, created.id);
    expect(afterPreview.version).toBe(beforePreview.version);
    expect(afterPreview.updatedAt).toBe(beforePreview.updatedAt);
    expect(afterPreview.content).toEqual(beforePreview.content);
    expect(requests.filter((request) => request.origin !== appOrigin)).toEqual([]);
    expect(
      requests
        .filter((request) => request.method === 'GET' && request.pathname.endsWith('/preview'))
        .every((request) => request.origin === appOrigin)
    ).toBe(true);
  }
);

test(
  'originals download unchanged through row and modal',
  {
    tag: ['@AC-80.2', '@AC-80.6', '@AC-80.8', '@AC-80.12', '@AC-80.13', '@AC-100.10'],
  },
  async ({ api, baseURL, page }, testInfo) => {
    test.setTimeout(240_000);
    if (!baseURL) throw new Error('The real e2e baseURL is required for attachment download proof');
    const appOrigin = new URL(baseURL).origin;
    const files = createIssue80AttachmentFixtures();
    const allFixtures = [...files.previewable, ...files.downloadOnly, files.oversizedMarkdown];
    const created = await api.createNote({ title: uniqueTitle('Original attachment bytes') });
    let version = created.version;
    const seeded = new Map<string, SeededAttachment>();
    for (const fixture of allFixtures) {
      const uploaded = await api.uploadAttachment(created.id, fixture, version);
      version = uploaded.note.version;
      seeded.set(fixture.name, { fixture, fileId: uploaded.fileId });
    }

    for (const fixture of allFixtures) {
      const entry = seeded.get(fixture.name);
      if (!entry) throw new Error(`The uploaded ${fixture.name} attachment was not recorded`);
      const downloaded = await api.downloadAttachmentRaw(created.id, entry.fileId);
      const originalContentType =
        fixture.mimeType === 'text/vnd.mermaid' ? 'text/plain;charset=UTF-8' : fixture.mimeType;
      await expectVerifiedFileResponse(
        downloaded,
        fixture,
        originalContentType,
        'attachment',
        appOrigin
      );
      if (fixture.mimeType === 'text/vnd.mermaid') {
        expect(downloaded.headers()['content-type']).toBe('text/plain;charset=UTF-8');
      }
    }

    for (const fixture of files.downloadOnly) {
      const entry = seeded.get(fixture.name);
      if (!entry) throw new Error(`The uploaded ${fixture.name} attachment was not recorded`);
      await expectUnsupportedPreview(await api.previewAttachmentRaw(created.id, entry.fileId));
    }
    const oversizedEntry = seeded.get(files.oversizedMarkdown.name);
    if (!oversizedEntry) throw new Error('The oversized Markdown original was not recorded');
    await expectSizeLimitedPreview(
      await api.previewAttachmentRaw(created.id, oversizedEntry.fileId)
    );

    const requests = observeRequests(page);
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const evidenceWindow = window as Window & { __issue80DownloadNames?: string[] };
      evidenceWindow.__issue80DownloadNames = [];
      const originalClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.href.startsWith('blob:')) {
          evidenceWindow.__issue80DownloadNames?.push(this.download);
        }
        originalClick.call(this);
      };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/notes/${created.id}`);
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(allFixtures.length);
    await expectUiInvariants(page, {
      step: 'after opening the attachment download Note',
      allowBodyFocus: true,
    });
    expect(requests.filter((request) => request.pathname.endsWith('/preview'))).toEqual([]);

    const unicodeFixture = files.previewable.find((fixture) => fixture.name.includes('café'));
    if (!unicodeFixture) throw new Error('The Unicode filename fixture was not created');
    const unicodeEntry = seeded.get(unicodeFixture.name);
    if (!unicodeEntry) throw new Error('The Unicode filename attachment was not recorded');
    const unicodeDownload = page.waitForEvent('download');
    const unicodeDownloadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === pathFor(created.id, unicodeEntry.fileId, 'download')
    );
    await page
      .getByRole('button', { name: `Download ${unicodeFixture.name}`, exact: true })
      .click();
    const [rowDownload, rowResponse] = await Promise.all([
      unicodeDownload,
      unicodeDownloadResponse,
    ]);
    // Chromium sanitizes quotes in the saved filename; the original is asserted on anchor.download and filename* below.
    expect(rowDownload.suggestedFilename()).toBe('café _chart_.png');
    await expectVerifiedFileResponse(
      rowResponse,
      unicodeFixture,
      'image/png',
      'attachment',
      appOrigin
    );
    expect(
      await page.evaluate(
        () => (window as Window & { __issue80DownloadNames?: string[] }).__issue80DownloadNames
      )
    ).toEqual([unicodeFixture.name]);
    const rowDownloadPath = await rowDownload.path();
    if (!rowDownloadPath) throw new Error('The row download did not produce a file');
    expect(await readFile(rowDownloadPath)).toEqual(unicodeFixture.buffer);
    // known defect #144: disabling Download can leave focus on body.
    await expectUiInvariants(page, {
      step: `after downloading ${unicodeFixture.name} from its row`,
      allowBodyFocus: true,
    });

    const officeFixture = files.downloadOnly.find((fixture) => fixture.name.endsWith('.docx'));
    if (!officeFixture) throw new Error('The DOCX fixture was not created');
    const officeEntry = seeded.get(officeFixture.name);
    if (!officeEntry) throw new Error('The DOCX attachment was not recorded');
    await page.getByRole('button', { name: `Preview ${officeFixture.name}`, exact: true }).click();
    const officeDialog = page.getByRole('dialog', { name: officeFixture.name, exact: true });
    await expect(officeDialog.getByRole('heading', { name: 'Download to open' })).toBeVisible();
    await expectUiInvariants(page, { step: `after opening the ${officeFixture.name} preview` });
    expect(
      requests.filter(
        (request) =>
          request.method === 'GET' &&
          request.pathname === pathFor(created.id, officeEntry.fileId, 'preview')
      )
    ).toEqual([]);
    const modalDownload = page.waitForEvent('download');
    const modalDownloadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === pathFor(created.id, officeEntry.fileId, 'download')
    );
    await officeDialog.getByRole('button', { name: 'Download original', exact: true }).click();
    const [originalFromModal, modalResponse] = await Promise.all([
      modalDownload,
      modalDownloadResponse,
    ]);
    await expectVerifiedFileResponse(
      modalResponse,
      officeFixture,
      officeFixture.mimeType,
      'attachment',
      appOrigin
    );
    expect(originalFromModal.suggestedFilename()).toBe(officeFixture.name);
    const modalDownloadPath = await originalFromModal.path();
    if (!modalDownloadPath) throw new Error('The modal download did not produce a file');
    expect(await readFile(modalDownloadPath)).toEqual(officeFixture.buffer);
    // known defect #144: disabling Download can leave focus on body.
    await expectUiInvariants(page, {
      step: `after downloading ${officeFixture.name} from its preview`,
      allowBodyFocus: true,
    });
    await officeDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: `Preview ${officeFixture.name}`, exact: true })
    ).toBeFocused();
    await expectUiInvariants(page, { step: `after closing the ${officeFixture.name} preview` });

    const expectedFileRequests = [
      pathFor(created.id, unicodeEntry.fileId, 'download'),
      pathFor(created.id, officeEntry.fileId, 'download'),
    ];
    const mobileViewport = { width: 390, height: 844 };
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(mobileViewport);
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after setting the mobile attachment viewport',
      allowBodyFocus: true,
    });
    const editorTextBeforeMobileActions = await editor.innerText();
    const editorHandle = await editor.elementHandle();
    if (!editorHandle) throw new Error('The canonical Note editor is not mounted.');
    const editorUrlBeforeMobileActions = page.url();
    const main = page.getByRole('main');

    for (const [index, fixture] of files.downloadOnly.entries()) {
      const entry = seeded.get(fixture.name);
      if (!entry) throw new Error(`The uploaded ${fixture.name} attachment was not recorded`);
      const previewTrigger = page.getByRole('button', {
        name: `Preview ${fixture.name}`,
        exact: true,
      });
      await previewTrigger.scrollIntoViewIfNeeded();
      const mainScrollBeforePreview = await main.evaluate((element) => element.scrollTop);
      const previewPath = pathFor(created.id, entry.fileId, 'preview');
      const previewCountBefore = requests.filter(
        (request) => request.method === 'GET' && request.pathname === previewPath
      ).length;
      await previewTrigger.click();
      const dialog = page.getByRole('dialog', { name: fixture.name, exact: true });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole('heading', { name: 'Download to open', exact: true })
      ).toBeVisible();
      await expectUiInvariants(page, { step: `after opening the mobile ${fixture.name} preview` });
      const mobileDialogGeometry = await expectMobilePreviewControlsWithinBounds(
        dialog,
        mobileViewport
      );
      await expectMobileDocumentFits(page, mobileViewport.width);
      expect(
        requests.filter((request) => request.method === 'GET' && request.pathname === previewPath)
      ).toHaveLength(previewCountBefore);
      await expect(
        dialog.locator(
          '[data-markdown-preview], iframe[title="Mermaid diagram preview"], embed, img'
        )
      ).toHaveCount(0);
      const scrollGeometry = await page.evaluate(() => {
        const mainElement = document.querySelector('main');
        return {
          document: {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            scrollTop: document.scrollingElement?.scrollTop ?? 0,
          },
          main: mainElement
            ? {
                clientWidth: mainElement.clientWidth,
                scrollWidth: mainElement.scrollWidth,
                clientHeight: mainElement.clientHeight,
                scrollHeight: mainElement.scrollHeight,
                scrollTop: mainElement.scrollTop,
              }
            : null,
        };
      });
      await testInfo.attach(`issue-100-after-mobile-download-to-open-${fixture.name}.json`, {
        body: JSON.stringify(
          { filename: fixture.name, ...mobileDialogGeometry, scrollGeometry },
          null,
          2
        ),
        contentType: 'application/json',
      });
      await testInfo.attach(`issue-100-after-mobile-download-to-open-${fixture.name}.png`, {
        body: await dialog.screenshot(),
        contentType: 'image/png',
      });

      const downloadPath = pathFor(created.id, entry.fileId, 'download');
      await expectUiOriginalDownload(
        page,
        dialog.getByRole('button', { name: 'Download original', exact: true }),
        fixture,
        created.id,
        entry.fileId,
        appOrigin
      );
      expectedFileRequests.push(downloadPath);
      if (index % 2 === 0) {
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      } else {
        await pressAndExpectFocus(page, 'Escape', previewTrigger);
      }
      await expect(dialog).toHaveCount(0);
      await expect(previewTrigger).toBeFocused();
      expect(page.url()).toBe(editorUrlBeforeMobileActions);
      expect(await editor.innerText()).toBe(editorTextBeforeMobileActions);
      expect(await editorHandle.evaluate((element) => element.isConnected)).toBe(true);
      await expect
        .poll(() => main.evaluate((element) => element.scrollTop))
        .toBe(mainScrollBeforePreview);
      await expectMobileDocumentFits(page, mobileViewport.width);
      await expectUiInvariants(page, { step: `after closing the mobile ${fixture.name} preview` });

      const rowDownloadButton = page.getByRole('button', {
        name: `Download ${fixture.name}`,
        exact: true,
      });
      await rowDownloadButton.scrollIntoViewIfNeeded();
      await expectUiOriginalDownload(
        page,
        rowDownloadButton,
        fixture,
        created.id,
        entry.fileId,
        appOrigin
      );
      expectedFileRequests.push(downloadPath);
      await expectMobileDocumentFits(page, mobileViewport.width);
      expect(page.url()).toBe(editorUrlBeforeMobileActions);
      expect(await editor.innerText()).toBe(editorTextBeforeMobileActions);
    }

    const fileRequests = requests.filter(
      (request) => request.pathname.endsWith('/preview') || request.pathname.endsWith('/download')
    );
    expect(fileRequests.map((request) => request.pathname)).toEqual(expectedFileRequests);
    expect(fileRequests.every((request) => request.origin === appOrigin)).toBe(true);
    expect(requests.filter((request) => request.origin !== appOrigin)).toEqual([]);
  }
);

test(
  'real unauthorized and lifecycle reads fail closed',
  { tag: ['@AC-80.4', '@AC-80.7', '@AC-80.13'] },
  async ({ api, baseURL, browser, page }) => {
    test.setTimeout(180_000);
    if (!baseURL) throw new Error('The real e2e baseURL is required for authorization proof');
    const appOrigin = new URL(baseURL).origin;
    const files = createIssue80AttachmentFixtures();
    const imageFixture = files.previewable.find((fixture) => fixture.mimeType === 'image/png');
    const webpFixture = files.previewable.find((fixture) => fixture.mimeType === 'image/webp');
    const textFixture = files.downloadOnly.find((fixture) => fixture.mimeType === 'text/plain');
    if (!imageFixture || !webpFixture || !textFixture)
      throw new Error('The real authorization fixtures are incomplete');

    const note = await api.createNote({ title: uniqueTitle('Private attachment lifecycle') });
    const owned = await api.uploadAttachment(note.id, imageFixture, note.version);
    const wrongNote = await api.createNote({ title: uniqueTitle('Unrelated Note') });
    for (const operation of ['preview', 'download'] as const) {
      const response =
        operation === 'preview'
          ? await api.previewAttachmentRaw(note.id, owned.fileId)
          : await api.downloadAttachmentRaw(note.id, owned.fileId);
      await expectVerifiedFileResponse(
        response,
        imageFixture,
        'image/png',
        operation === 'preview' ? 'inline' : 'attachment',
        appOrigin
      );
    }
    await expectHidden(api, wrongNote.id, owned.fileId, imageFixture.name);

    const foreignContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const foreignApi = createApi(foreignContext.request);
      await expectHidden(foreignApi, note.id, owned.fileId, imageFixture.name);
    } finally {
      await foreignContext.close();
    }

    const pendingNote = await api.createNote({ title: uniqueTitle('Pending attachment') });
    const pendingResponse = await api.prepareAttachmentRaw(pendingNote.id, textFixture);
    expect(pendingResponse.status()).toBe(200);
    const pendingFileId = ((await pendingResponse.json()) as { fileId: string }).fileId;
    await expectHidden(api, pendingNote.id, pendingFileId, textFixture.name);

    const removedNote = await api.createNote({ title: uniqueTitle('Removed attachment') });
    const removed = await api.uploadAttachment(removedNote.id, textFixture, removedNote.version);
    await api.removeAttachment(removedNote.id, removed.fileId, removed.note.version);
    await expectHidden(api, removedNote.id, removed.fileId, textFixture.name);

    const trashedNote = await api.createNote({ title: uniqueTitle('Trashed attachment') });
    const trashed = await api.uploadAttachment(trashedNote.id, textFixture, trashedNote.version);
    expect((await api.deleteNote(trashedNote.id, trashed.note.version)).status()).toBe(200);
    await expectHidden(api, trashedNote.id, trashed.fileId, textFixture.name);

    const archivedNote = await api.createNote({ title: uniqueTitle('Archived attachment') });
    const archived = await api.uploadAttachment(
      archivedNote.id,
      imageFixture,
      archivedNote.version
    );
    expect((await api.archiveNote(archivedNote.id, archived.note.version)).status()).toBe(200);
    for (const operation of ['preview', 'download'] as const) {
      const response =
        operation === 'preview'
          ? await api.previewAttachmentRaw(archivedNote.id, archived.fileId)
          : await api.downloadAttachmentRaw(archivedNote.id, archived.fileId);
      await expectVerifiedFileResponse(
        response,
        imageFixture,
        'image/png',
        operation === 'preview' ? 'inline' : 'attachment',
        appOrigin
      );
    }
    const archivedState = await requireNote(api, archivedNote.id);
    expect(archivedState.archivedAt).not.toBeNull();
    expect((await api.restoreArchivedNote(archivedNote.id, archivedState.version)).status()).toBe(
      200
    );
    expect((await api.previewAttachmentRaw(archivedNote.id, archived.fileId)).status()).toBe(200);
    expect((await api.downloadAttachmentRaw(archivedNote.id, archived.fileId)).status()).toBe(200);

    const inlineImageNote = await api.createNote({
      title: uniqueTitle('Inline image role'),
      content: textDocument('Inline image role must not become an attachment.'),
    });
    const inlineImage = await api.insertImage(inlineImageNote.id, imageFixture, {
      version: inlineImageNote.version,
      contentBuilder: (fileId) => ({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Inline image role.' }] },
          { type: 'image', attrs: { fileId, alt: 'Role-scoped image' } },
        ],
      }),
    });
    expect(inlineImage.receipt.note.imageCount).toBe(1);
    expect(imageFileIds(inlineImage.receipt.note.content)).toEqual([inlineImage.fileId]);
    await expectHidden(api, inlineImageNote.id, inlineImage.fileId, imageFixture.name);

    const mismatchNote = await api.createNote({ title: uniqueTitle('Mismatched media bytes') });
    const mismatch: FileFixture = {
      name: 'spoofed.png',
      mimeType: 'image/png',
      buffer: webpFixture.buffer,
      sha256Hex: webpFixture.sha256Hex,
    };
    const mismatchPrepare = await api.prepareAttachmentRaw(mismatchNote.id, mismatch);
    expect(mismatchPrepare.status()).toBe(200);
    const mismatchId = ((await mismatchPrepare.json()) as { fileId: string }).fileId;
    expect((await api.transferAttachmentRaw(mismatchNote.id, mismatchId, mismatch)).status()).toBe(
      400
    );
    await expectHidden(api, mismatchNote.id, mismatchId, mismatch.name);

    const anonymousContext = await browser.newContext({ baseURL });
    try {
      const anonymousApi = createApi(anonymousContext.request);
      await expectHidden(anonymousApi, note.id, owned.fileId, imageFixture.name, 401);
    } finally {
      await anonymousContext.close();
    }

    await expireSession(page.context(), baseURL);
    await expectHidden(api, note.id, owned.fileId, imageFixture.name, 401);
  }
);
