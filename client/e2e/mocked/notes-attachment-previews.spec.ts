import { Buffer } from 'node:buffer';
import type { Page, Route } from '@playwright/test';
import { expect, test } from '@playwright/test';
import {
  expectMermaidDiagramVisiblySized,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';

const noteId = 808;
const markdownFileId = 'a71234a2-5ec5-4a13-8c84-08dfe707cbaa';
const officeFileId = 'd208823a-5477-4a8c-a746-531695d5ab74';
const markdownFilename = `${'quarterly-attachment-preview-'.repeat(3)}notes.md`;
const officeFilename = 'brief.docx';
const createdAt = '2026-12-14T08:00:00Z';
const updatedAt = '2026-12-14T08:10:00Z';
const markdownSource = [
  '# Read-only attachment proof',
  '',
  '| Heading one | Heading two | Heading three | Heading four | Heading five | Heading six |',
  '| --- | --- | --- | --- | --- | --- |',
  `| ${'wide-cell-content-'.repeat(5)} | ${'second-column-'.repeat(5)} | table | stays | inside | the preview |`,
  '',
  '```text',
  'A long code line remains in its local scroll region: ' + 'code-content-'.repeat(20),
  '```',
  '',
  '```mermaid',
  'flowchart TD',
  '  A[Read only] --> B[Rendered safely]',
  '```',
].join('\n');
const markdownBytes = Buffer.from(markdownSource, 'utf8');
const markdownAttachment = {
  fileId: markdownFileId,
  originalFilename: markdownFilename,
  format: 'MD',
  sizeBytes: markdownBytes.byteLength,
  attachedAt: createdAt,
};
const officeAttachment = {
  fileId: officeFileId,
  originalFilename: officeFilename,
  format: 'DOCX',
  sizeBytes: 4,
  attachedAt: createdAt,
};
const noteContent = {
  type: 'doc',
  content: Array.from({ length: 28 }, (_, index) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: `Existing editor paragraph ${index + 1}.` }],
  })),
};

type PreviewBehavior = 'ready' | 'hold' | '503' | '404' | '422' | 'wrong-type' | 'wrong-length';
type DownloadBehavior = 'ready' | '503' | 'hold';

interface MockAttachmentApi {
  readonly previewRequests: string[];
  readonly downloadRequests: string[];
  readonly noteWrites: string[];
  readonly meRequests: number;
  queuePreview(behavior: PreviewBehavior): void;
  queueDownload(behavior: DownloadBehavior): void;
  changeUser(userId: number): void;
  setPreviewSource(source: string): void;
  holdPreview(): Promise<void>;
  releasePreview(): Promise<void>;
  holdDownload(): Promise<void>;
  releaseDownload(): Promise<void>;
}

async function installMockAttachmentApi(page: Page): Promise<MockAttachmentApi> {
  const previewRequests: string[] = [];
  const downloadRequests: string[] = [];
  const noteWrites: string[] = [];
  const previewBehaviors: PreviewBehavior[] = [];
  const downloadBehaviors: DownloadBehavior[] = [];
  let userId = 80;
  let meRequests = 0;
  let previewSource = markdownBytes;
  let nextHeldPreview: {
    entered: () => void;
    released: Promise<void>;
    release: () => void;
  } | null = null;
  let nextHeldDownload: {
    entered: () => void;
    released: Promise<void>;
    release: () => void;
  } | null = null;
  let currentPreviewHold: Promise<void> = Promise.resolve();
  let currentPreviewRelease: (() => void) | null = null;
  let currentDownloadHold: Promise<void> = Promise.resolve();
  let currentDownloadRelease: (() => void) | null = null;

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;

    if (pathname === '/api/v1/users/me' && method === 'GET') {
      meRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: userId, email: `preview-owner-${userId}@example.test` }),
      });
      return;
    }
    if (pathname === '/api/v1/tags/suggestions' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
      return;
    }
    if (pathname === '/api/v1/notes/files/policy' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          maxFileSizeBytes: 20_971_520,
          supportedFormats: ['JPEG', 'PNG', 'WEBP', 'GIF', 'PDF', 'MD', 'MERMAID', 'DOCX'],
        }),
      });
      return;
    }
    if (pathname === '/api/v1/notes' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [],
          page: 0,
          size: 20,
          hasNext: false,
          counts: { active: 0, archived: 0 },
        }),
      });
      return;
    }
    if (pathname === `/api/v1/notes/${noteId}` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: noteId,
          title: 'Attachment preview acceptance note',
          content: noteContent,
          tags: [],
          attachmentCount: 2,
          version: 12,
          inbox: false,
          archivedAt: null,
          createdAt,
          updatedAt,
        }),
      });
      return;
    }
    if (pathname === `/api/v1/notes/${noteId}/files` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [{ ...markdownAttachment, sizeBytes: previewSource.byteLength }, officeAttachment],
        }),
      });
      return;
    }
    const previewPath = new RegExp(`/api/v1/notes/${noteId}/files/([^/]+)/preview$`);
    const previewMatch = pathname.match(previewPath);
    if (previewMatch && method === 'GET') {
      previewRequests.push(previewMatch[1] ?? '');
      const behavior = previewBehaviors.shift() ?? 'ready';
      if (behavior === 'hold') {
        const held = nextHeldPreview;
        nextHeldPreview = null;
        if (!held) throw new Error('The held preview response was not armed.');
        held.entered();
        currentPreviewHold = held.released;
        currentPreviewRelease = held.release;
        await held.released;
        currentPreviewRelease = null;
        if (request.failure()) return;
      }
      if (behavior === '503') {
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ status: 503, detail: 'private storage diagnostic' }),
        });
        return;
      }
      if (behavior === '404') {
        await route.fulfill({
          status: 404,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            status: 404,
            detail: `Missing ${markdownFilename} ${markdownFileId}`,
          }),
        });
        return;
      }
      if (behavior === '422') {
        await route.fulfill({
          status: 422,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            status: 422,
            code: 'PREVIEW_SIZE_LIMIT_EXCEEDED',
            detail: 'Attachment preview unavailable.',
          }),
        });
        return;
      }
      if (behavior === 'wrong-type') {
        await route.fulfill({ status: 200, contentType: 'text/html', body: markdownBytes });
        return;
      }
      const responseBytes =
        behavior === 'wrong-length'
          ? Buffer.concat([previewSource, Buffer.from('extra', 'utf8')])
          : previewSource;
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=UTF-8',
        headers: { 'content-length': String(responseBytes.byteLength) },
        body: responseBytes,
      });
      return;
    }
    const downloadPath = new RegExp(`/api/v1/notes/${noteId}/files/([^/]+)/download$`);
    const downloadMatch = pathname.match(downloadPath);
    if (downloadMatch && method === 'GET') {
      const requestedFileId = downloadMatch[1] ?? '';
      downloadRequests.push(requestedFileId);
      const behavior = downloadBehaviors.shift() ?? 'ready';
      if (behavior === 'hold') {
        const held = nextHeldDownload;
        nextHeldDownload = null;
        if (!held) throw new Error('The held download response was not armed.');
        held.entered();
        currentDownloadHold = held.released;
        currentDownloadRelease = held.release;
        await held.released;
        currentDownloadRelease = null;
      }
      if (behavior === '503') {
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ status: 503 }),
        });
        return;
      }
      const bytes = requestedFileId === officeFileId ? Buffer.from('DOCX') : previewSource;
      const filename = requestedFileId === officeFileId ? officeFilename : markdownFilename;
      const contentType =
        requestedFileId === officeFileId
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'text/markdown; charset=UTF-8';
      await route.fulfill({
        status: 200,
        contentType,
        headers: {
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
          'content-length': String(bytes.byteLength),
          'cache-control': 'private, no-store',
        },
        body: bytes,
      });
      return;
    }
    if (pathname.startsWith(`/api/v1/notes/${noteId}`) && method !== 'GET') {
      noteWrites.push(`${method} ${pathname}`);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/problem+json', body: '{}' });
  });

  return {
    previewRequests,
    downloadRequests,
    noteWrites,
    get meRequests() {
      return meRequests;
    },
    queuePreview(behavior) {
      previewBehaviors.push(behavior);
    },
    queueDownload(behavior) {
      downloadBehaviors.push(behavior);
    },
    changeUser(nextUserId) {
      userId = nextUserId;
    },
    setPreviewSource(source) {
      previewSource = Buffer.from(source, 'utf8');
    },
    holdPreview() {
      let entered!: () => void;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      nextHeldPreview = { entered, released, release };
      previewBehaviors.push('hold');
      return started;
    },
    async releasePreview() {
      currentPreviewRelease?.();
      await currentPreviewHold;
    },
    holdDownload() {
      let entered!: () => void;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      nextHeldDownload = { entered, released, release };
      downloadBehaviors.push('hold');
      return started;
    },
    async releaseDownload() {
      currentDownloadRelease?.();
      await currentDownloadHold;
    },
  };
}

async function openMockEditor(page: Page): Promise<void> {
  await page.goto(`/notes/${noteId}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Attachment preview acceptance note'
  );
  await expect(
    page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
  ).toHaveCount(2);
}

test(
  'read-only Markdown recovery keeps loading, retry and download feedback accessible',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const api = await installMockAttachmentApi(page);
    await installMermaidDimensionProbe(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMockEditor(page);
    const editor = page.locator('.tiptap[contenteditable="true"]');
    await expect(editor).toBeVisible();
    const editorTextBefore = await editor.innerText();
    const main = page.getByRole('main');
    await main.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const scrollBeforeOpen = await main.evaluate((element) => element.scrollTop);
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    api.queueDownload('503');
    const heldPreviewStarted = api.holdPreview();
    await trigger.click();
    await heldPreviewStarted;
    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const backgroundFocusWasBlocked = await editor.evaluate((element) => {
      element.focus();
      return document.activeElement !== element;
    });
    expect(backgroundFocusWasBlocked).toBe(true);
    await expect(dialog).toContainText('Close');
    await expect(dialog.getByRole('status')).toContainText('Loading preview');
    await expect(dialog.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    const loadingPulse = dialog.locator('[aria-hidden="true"].animate-pulse').first();
    await expect(loadingPulse).toBeVisible();
    expect(await loadingPulse.evaluate((element) => getComputedStyle(element).animationName)).toBe(
      'none'
    );
    await expect(dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Download original' }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      `We couldn’t download ${markdownFilename}.`
    );
    await expect(dialog.getByRole('status')).toContainText('Loading preview');
    await testInfo.attach('task14-desktop-light-loading-with-download-error', {
      body: await dialog.screenshot(),
      contentType: 'image/png',
    });

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(scrollBeforeOpen);
    await api.releasePreview();
    expect(api.previewRequests).toEqual([markdownFileId]);

    api.queuePreview('503');
    await trigger.click();
    await expect(dialog.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    const retry = dialog.getByRole('button', { name: 'Retry preview' });
    await expect(retry).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    await testInfo.attach('task14-desktop-light-retryable-failure', {
      body: await dialog.screenshot(),
      contentType: 'image/png',
    });
    const download = dialog.getByRole('button', { name: 'Download original' });
    await page.keyboard.press('Shift+Tab');
    await expect(download).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('heading', { name: 'Read-only attachment proof' })).toBeVisible();
    await expect(dialog.locator('[data-markdown-preview] table')).toBeVisible();
    await expect(dialog.locator('[data-markdown-preview] pre code')).toContainText('code-content');
    await expect(
      dialog.locator('[data-testid="markdown-mermaid-slot-0"] [data-state="ready"]')
    ).toBeVisible({ timeout: 60_000 });
    const desktopMermaidFrame = dialog.getByTitle('Mermaid diagram preview');
    const desktopMermaidSvg = dialog
      .frameLocator('[title="Mermaid diagram preview"]')
      .locator('svg');
    await expectMermaidDiagramVisiblySized(page, desktopMermaidFrame, desktopMermaidSvg, 'light');
    await expect(dialog.locator('[contenteditable="true"]')).toHaveCount(0);
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    expect(api.noteWrites).toEqual([]);
    expect(await editor.innerText()).toBe(editorTextBefore);
    await testInfo.attach('task14-desktop-light-markdown-ready', {
      body: await dialog.screenshot(),
      contentType: 'image/png',
    });

    await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.setViewportSize({ width: 768, height: 900 });
    await trigger.click();
    await expect(dialog.locator('[data-markdown-preview] table')).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Read-only attachment proof' })).toBeVisible();
    await expect(
      dialog.locator('[data-testid="markdown-mermaid-slot-0"] [data-state="ready"]')
    ).toBeVisible({ timeout: 60_000 });
    const tabletMermaidFrame = dialog.getByTitle('Mermaid diagram preview');
    const tabletMermaidSvg = dialog
      .frameLocator('[title="Mermaid diagram preview"]')
      .locator('svg');
    await expectMermaidDiagramVisiblySized(page, tabletMermaidFrame, tabletMermaidSvg, 'dark');
    await testInfo.attach('task14-tablet-dark-markdown-ready', {
      body: await dialog.screenshot(),
      contentType: 'image/png',
    });
    expect(api.noteWrites).toEqual([]);
    const mermaidFrame = dialog.getByTitle('Mermaid diagram preview');
    await expect(mermaidFrame).toHaveAttribute('tabindex', '-1');
    const closeButton = dialog.getByRole('button', { name: 'Close', exact: true });
    const tabStops: Array<{
      readonly tag: string;
      readonly role: string | null;
      readonly accessibleName: string | null;
      readonly testId: string | null;
      readonly className: string | null;
      readonly insideDialog: boolean;
      readonly mermaidFrame: boolean;
      readonly scrollable: boolean;
      readonly overflowX: string;
      readonly overflowY: string;
      readonly clientWidth: number;
      readonly scrollWidth: number;
      readonly clientHeight: number;
      readonly scrollHeight: number;
    }> = [];
    const recordActiveElement = async () => {
      const activeElement = page.locator(':focus');
      const descriptor = await activeElement.evaluate((element) => {
        const style = getComputedStyle(element);
        const scrollable =
          (['auto', 'scroll'].includes(style.overflowX) &&
            element.scrollWidth > element.clientWidth) ||
          (['auto', 'scroll'].includes(style.overflowY) &&
            element.scrollHeight > element.clientHeight);
        return {
          tag: element.tagName.toLowerCase(),
          declaredRole: element.getAttribute('role'),
          testId: element.getAttribute('data-testid'),
          className: element.getAttribute('class'),
          insideDialog: Boolean(element.closest('dialog[open]')),
          mermaidFrame:
            element instanceof HTMLIFrameElement && element.title === 'Mermaid diagram preview',
          scrollable,
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          clientHeight: element.clientHeight,
          scrollHeight: element.scrollHeight,
        };
      });
      const ariaRoot = (await activeElement.ariaSnapshot()).trim().split('\n', 1)[0] ?? '';
      const accessibleNode = ariaRoot.match(/^- ([^\s]+)(?: "((?:\\.|[^"])*)")?/);
      tabStops.push({
        tag: descriptor.tag,
        role: descriptor.declaredRole ?? accessibleNode?.[1] ?? null,
        accessibleName: accessibleNode?.[2]?.replace(/\\"/g, '"') ?? null,
        testId: descriptor.testId,
        className: descriptor.className,
        insideDialog: descriptor.insideDialog,
        mermaidFrame: descriptor.mermaidFrame,
        scrollable: descriptor.scrollable,
        overflowX: descriptor.overflowX,
        overflowY: descriptor.overflowY,
        clientWidth: descriptor.clientWidth,
        scrollWidth: descriptor.scrollWidth,
        clientHeight: descriptor.clientHeight,
        scrollHeight: descriptor.scrollHeight,
      });
    };
    await closeButton.focus();
    await recordActiveElement();
    let wrappedToClose = false;
    for (let index = 0; index < 20; index += 1) {
      await page.keyboard.press('Tab');
      await recordActiveElement();
      if (await closeButton.evaluate((element) => document.activeElement === element)) {
        wrappedToClose = true;
        break;
      }
    }
    const focusSequence = JSON.stringify(tabStops, null, 2);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    expect(wrappedToClose, `Tab did not wrap to Close. Focus sequence:\n${focusSequence}`).toBe(
      true
    );
    expect(
      tabStops.every((stop) => stop.insideDialog),
      `Focus escaped the dialog. Focus sequence:\n${focusSequence}`
    ).toBe(true);
    expect(
      tabStops.some((stop) => stop.mermaidFrame),
      `The Mermaid frame was reached by Tab. Focus sequence:\n${focusSequence}`
    ).toBe(false);
    expect(
      tabStops.filter((stop) => stop.role === 'button').map((stop) => stop.accessibleName),
      `Dialog controls were not all reachable in order. Focus sequence:\n${focusSequence}`
    ).toEqual(['Close', 'Copy source', 'Download original', 'Close']);
    const nonControlStops = tabStops.filter((stop) => stop.role !== 'button');
    expect(
      nonControlStops,
      `Expected only the long-code keyboard-scroll region as a non-button Tab stop. Focus sequence:\n${focusSequence}`
    ).toHaveLength(1);
    const codeScrollStop = nonControlStops[0];
    expect(
      codeScrollStop,
      `The non-button Tab stop must be the overflowing code block inside the dialog. Focus sequence:\n${focusSequence}`
    ).toMatchObject({
      tag: 'pre',
      insideDialog: true,
      scrollable: true,
      overflowX: 'auto',
    });
    expect(codeScrollStop?.scrollWidth).toBeGreaterThan(codeScrollStop?.clientWidth ?? 0);
    expect(codeScrollStop?.accessibleName).toContain(
      'A long code line remains in its local scroll region:'
    );
    expect(
      tabStops.map((stop) => (stop.tag === 'pre' ? 'scrollable code block' : stop.accessibleName)),
      `Focus order changed. Focus sequence:\n${focusSequence}`
    ).toEqual(['Close', 'scrollable code block', 'Copy source', 'Download original', 'Close']);

    await trigger.click();
    await expect(
      dialog.locator('[data-testid="markdown-mermaid-slot-0"] [data-state="ready"]')
    ).toBeVisible({ timeout: 60_000 });
    await expect(mermaidFrame).not.toBeFocused();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
);

test(
  'dialog contains a rejected Markdown renderer chunk without disturbing the editor',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }) => {
    test.setTimeout(90_000);
    const api = await installMockAttachmentApi(page);
    let markdownChunkRequests = 0;
    await page.route('**/src/note/attachments/preview/MarkdownPreview.tsx*', async (route) => {
      markdownChunkRequests += 1;
      if (markdownChunkRequests === 1) {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await openMockEditor(page);
    const editor = page.locator('.tiptap[contenteditable="true"]');
    const editorTextBefore = await editor.innerText();
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    await trigger.click();

    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    await expect(dialog.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    const downloadButton = dialog.getByRole('button', { name: 'Download original' });
    await expect(downloadButton).toBeEnabled();
    expect(markdownChunkRequests).toBe(1);
    expect(await editor.innerText()).toBe(editorTextBefore);
    expect(api.noteWrites).toEqual([]);

    const downloadStarted = page.waitForEvent('download');
    await downloadButton.click();
    expect((await downloadStarted).suggestedFilename()).toBe(markdownFilename);
    await expect(dialog.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );

    await dialog.getByRole('button', { name: 'Retry preview' }).click();
    await expect(dialog.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await expect(downloadButton).toBeEnabled();
    expect(await editor.innerText()).toBe(editorTextBefore);
    expect(api.noteWrites).toEqual([]);

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await editor.innerText()).toBe(editorTextBefore);
  }
);

test(
  'embedded Mermaid renderer chunk failures stay local and release the queue after retry',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }) => {
    test.setTimeout(90_000);
    const api = await installMockAttachmentApi(page);
    api.setPreviewSource(
      [
        '# Renderer import recovery',
        '',
        'Markdown before the diagram remains visible.',
        '',
        '```mermaid',
        'flowchart TD',
        '  A[First diagram] --> B',
        '```',
        '',
        'Markdown between diagrams remains visible.',
        '',
        '```mermaid',
        'flowchart TD',
        '  C[Later diagram] --> D',
        '```',
        '',
        'Markdown after the diagrams remains visible.',
      ].join('\n')
    );
    let mermaidChunkRequests = 0;
    await page.route('**/src/note/attachments/preview/MermaidPreview.tsx*', async (route) => {
      mermaidChunkRequests += 1;
      if (mermaidChunkRequests === 1) {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await openMockEditor(page);
    const editor = page.locator('.tiptap[contenteditable="true"]');
    const editorTextBefore = await editor.innerText();
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    await trigger.click();

    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    await expect(dialog.getByRole('heading', { name: 'Renderer import recovery' })).toBeVisible();
    const failedSlot = dialog.getByTestId('markdown-mermaid-slot-0');
    await expect(failedSlot.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    const laterSlot = dialog.getByTestId('markdown-mermaid-slot-1');
    await expect(laterSlot.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.',
      { timeout: 30_000 }
    );
    await expect(laterSlot.getByRole('button', { name: 'Retry preview' })).toBeEnabled();
    await expect(dialog.getByText('Waiting to render diagram.')).toHaveCount(0);
    await expect(dialog.getByText('Loading diagram preview…')).toHaveCount(0);
    await expect(dialog.getByText('Markdown before the diagram remains visible.')).toBeVisible();
    await expect(dialog.getByText('Markdown between diagrams remains visible.')).toBeVisible();
    await expect(dialog.getByText('Markdown after the diagrams remains visible.')).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    expect(mermaidChunkRequests).toBeGreaterThanOrEqual(1);
    expect(await editor.innerText()).toBe(editorTextBefore);
    expect(api.noteWrites).toEqual([]);

    const downloadStarted = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download original' }).click();
    expect((await downloadStarted).suggestedFilename()).toBe(markdownFilename);

    await failedSlot.getByRole('button', { name: 'Retry preview' }).click();
    await expect(failedSlot.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    await expect(laterSlot.getByRole('status')).toContainText(
      'Preview is temporarily unavailable. Try again.'
    );
    await expect(laterSlot.getByRole('button', { name: 'Retry preview' })).toBeEnabled();
    await expect(dialog.getByText('Waiting to render diagram.')).toHaveCount(0);
    await expect(dialog.getByText('Loading diagram preview…')).toHaveCount(0);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    expect(await editor.innerText()).toBe(editorTextBefore);
    expect(api.noteWrites).toEqual([]);

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await editor.innerText()).toBe(editorTextBefore);
  }
);

test(
  'missing, restricted and malformed previews stay generic and leave original download available',
  { tag: ['@AC-80.11'] },
  async ({ page }, testInfo) => {
    const api = await installMockAttachmentApi(page);
    await page.setViewportSize({ width: 768, height: 900 });
    await openMockEditor(page);
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    const cases: Array<{
      readonly behavior: PreviewBehavior;
      readonly message: string;
      readonly retry: boolean;
    }> = [
      { behavior: '404', message: 'This attachment is unavailable.', retry: false },
      {
        behavior: '422',
        message: 'This file is too large to preview. Download the original to open it.',
        retry: false,
      },
      { behavior: 'wrong-type', message: 'This attachment could not be previewed.', retry: false },
      {
        behavior: 'wrong-length',
        message: 'This attachment could not be previewed.',
        retry: false,
      },
    ];

    for (const [index, item] of cases.entries()) {
      api.queuePreview(item.behavior);
      await trigger.click();
      await expect(dialog.getByRole('alert')).toContainText(item.message);
      await expect(dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
      await expect(dialog.getByRole('button', { name: 'Retry preview' })).toHaveCount(
        item.retry ? 1 : 0
      );
      expect(await dialog.locator('section[role="alert"]').innerText()).not.toContain(
        markdownFileId
      );
      if (index === 0) {
        expect(await dialog.locator('section[role="alert"]').innerText()).not.toMatch(
          /file exists|already exists/i
        );
        await testInfo.attach('task14-tablet-light-generic-404', {
          body: await dialog.screenshot(),
          contentType: 'image/png',
        });
      }
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }

    await page.getByRole('button', { name: `Preview ${officeFilename}`, exact: true }).click();
    const infoDialog = page.getByRole('dialog', { name: officeFilename, exact: true });
    await expect(infoDialog.getByRole('heading', { name: 'Download to open' })).toBeVisible();
    await expect(infoDialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    await expect(infoDialog.getByRole('button', { name: 'Retry preview' })).toHaveCount(0);
    expect(api.previewRequests.at(-1)).toBe(markdownFileId);
    await infoDialog.getByRole('button', { name: 'Close', exact: true }).click();
    expect(api.noteWrites).toEqual([]);
  }
);

test(
  'a failed preview leaves one original download available and prevents duplicate requests',
  { tag: ['@AC-80.11'] },
  async ({ page }) => {
    const api = await installMockAttachmentApi(page);
    await openMockEditor(page);
    api.queuePreview('404');
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    await expect(dialog.getByRole('alert')).toContainText('This attachment is unavailable.');
    const downloadButton = dialog.getByRole('button', { name: 'Download original' });
    const heldDownloadStarted = api.holdDownload();
    const downloadEvent = page.waitForEvent('download');
    await downloadButton.click();
    await heldDownloadStarted;
    await expect(downloadButton).toBeDisabled();
    await expect(dialog.getByRole('status')).toContainText('Preparing original download');
    await downloadButton.dispatchEvent('click');
    expect(api.downloadRequests).toEqual([markdownFileId]);
    await api.releaseDownload();
    const downloaded = await downloadEvent;
    expect(downloaded.suggestedFilename()).toBe(markdownFilename);
    await expect(downloadButton).toBeEnabled();
    expect(api.downloadRequests).toEqual([markdownFileId]);
  }
);

test(
  'session changes and back-forward restoration do not retain stale private preview bytes',
  { tag: ['@AC-80.11'] },
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const api = await installMockAttachmentApi(page);
    await page.addInitScript(() => {
      window.addEventListener('pageshow', (event) => {
        window.name = `task14-pageshow:${String((event as PageTransitionEvent).persisted)}`;
      });
    });
    await openMockEditor(page);
    const trigger = page.getByRole('button', { name: `Preview ${markdownFilename}`, exact: true });
    const dialog = page.getByRole('dialog', { name: markdownFilename, exact: true });
    const heldPreviewStarted = api.holdPreview();
    await trigger.click();
    await heldPreviewStarted;

    api.changeUser(81);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => api.meRequests).toBeGreaterThan(1);
    await expect(dialog).toHaveCount(0);
    await api.releasePreview();
    await expect(dialog).toHaveCount(0);
    expect(api.previewRequests).toEqual([markdownFileId]);

    api.changeUser(80);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => api.meRequests).toBeGreaterThan(2);

    await trigger.click();
    await expect(dialog.locator('[data-markdown-preview]')).toBeVisible();
    const refreshedMarkdownSource = markdownSource.replace(
      '# Read-only attachment proof',
      '# Safe-only attachment proof'
    );
    expect(Buffer.byteLength(refreshedMarkdownSource, 'utf8')).toBe(markdownBytes.byteLength);
    api.setPreviewSource(refreshedMarkdownSource);
    const previewRequestsBeforeHistory = api.previewRequests.length;
    await page.goto('/notes');
    await page.goBack();
    const persisted = await page.evaluate(() => window.name === 'task14-pageshow:true');
    await testInfo.attach('task14-bfcache-observation', {
      body: JSON.stringify({ nativeBackForwardCacheUsed: persisted }),
      contentType: 'application/json',
    });
    if (!persisted) {
      await openMockEditor(page);
      const beforeSyntheticRestore = api.previewRequests.length;
      await trigger.click();
      await expect(
        dialog.getByRole('heading', { name: 'Safe-only attachment proof' })
      ).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Read-only attachment proof' })).toHaveCount(
        0
      );
      const afterOpen = api.previewRequests.length;
      expect(afterOpen).toBe(beforeSyntheticRestore + 1);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await expect.poll(() => api.previewRequests.length).toBe(afterOpen + 1);
      await expect(
        dialog.getByRole('heading', { name: 'Safe-only attachment proof' })
      ).toBeVisible();
    } else {
      await expect.poll(() => api.previewRequests.length).toBe(previewRequestsBeforeHistory + 1);
      await expect(
        dialog.getByRole('heading', { name: 'Safe-only attachment proof' })
      ).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Read-only attachment proof' })).toHaveCount(
        0
      );
    }
    expect(api.noteWrites).toEqual([]);
  }
);

test(
  '390x844 modal-only touch proof keeps preview content and actions within the viewport',
  { tag: ['@AC-80.11'] },
  async ({ browser, baseURL }, testInfo) => {
    test.setTimeout(120_000);
    if (!baseURL) throw new Error('The mocked e2e baseURL is required for the modal proof.');
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    try {
      await page.goto(new URL('/e2e/fixtures/production/integrated-preview.html', baseURL).href);
      const dialog = page.getByRole('dialog', { name: 'preview.md' });
      await expect(dialog).toBeVisible();
      await page.evaluate((source) => {
        const api = (
          window as Window & {
            __horizonAttachmentPreviewHarness?: { setMarkdown(source: string): void };
          }
        ).__horizonAttachmentPreviewHarness;
        api?.setMarkdown(source);
      }, markdownSource);
      await expect(dialog.getByRole('table')).toBeVisible();
      await expect(
        dialog.locator('[data-testid="markdown-mermaid-slot-0"] [data-state="ready"]')
      ).toBeVisible({ timeout: 60_000 });
      const mobileMarkdownSource = [
        '# Mobile attachment preview',
        ...Array.from(
          { length: 24 },
          (_, index) =>
            `Paragraph ${index + 1}: the document body scrolls independently from the modal actions.`
        ),
        markdownSource,
      ].join('\n\n');
      await page.evaluate((source) => {
        const api = (
          window as Window & {
            __horizonAttachmentPreviewHarness?: { setMarkdown(source: string): void };
          }
        ).__horizonAttachmentPreviewHarness;
        api?.setMarkdown(source);
      }, mobileMarkdownSource);
      await expect(
        dialog.getByRole('heading', { name: 'Mobile attachment preview' })
      ).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.getByLabel('Theme').selectOption(theme);
        const metrics = await dialog.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const header = element.querySelector('header')?.getBoundingClientRect();
          const body = element.querySelector<HTMLElement>('[data-preview-scroll-container]');
          const footer = element.querySelector('footer')?.getBoundingClientRect();
          const bodyMetrics = body
            ? {
                clientHeight: body.clientHeight,
                scrollHeight: body.scrollHeight,
                clientWidth: body.clientWidth,
                scrollWidth: body.scrollWidth,
                overflowY: getComputedStyle(body).overflowY,
              }
            : null;
          const tableScroller = element.querySelector<HTMLElement>(
            '[data-markdown-preview] div.overflow-x-auto'
          );
          return {
            dialog: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
            documentScrollWidth: document.documentElement.scrollWidth,
            viewportWidth: window.innerWidth,
            header: header ? { top: header.top, bottom: header.bottom } : null,
            footer: footer ? { top: footer.top, bottom: footer.bottom } : null,
            body: bodyMetrics,
            tableOverflowX: tableScroller ? getComputedStyle(tableScroller).overflowX : null,
          };
        });
        expect(metrics.dialog.left).toBeGreaterThanOrEqual(0);
        expect(metrics.dialog.top).toBeGreaterThanOrEqual(0);
        expect(metrics.dialog.right, JSON.stringify(metrics)).toBeLessThanOrEqual(391);
        expect(metrics.dialog.bottom).toBeLessThanOrEqual(845);
        expect(metrics.documentScrollWidth, JSON.stringify(metrics)).toBeLessThanOrEqual(
          metrics.viewportWidth
        );
        expect(metrics.header?.top).toBeGreaterThanOrEqual(0);
        expect(metrics.footer?.bottom).toBeLessThanOrEqual(844);
        expect(metrics.body?.overflowY).toBe('auto');
        expect(metrics.body?.scrollHeight).toBeGreaterThan(metrics.body?.clientHeight ?? 0);
        expect(metrics.tableOverflowX).toBe('auto');
        await testInfo.attach(`task14-390x844-modal-only-${theme}`, {
          body: await dialog.screenshot(),
          contentType: 'image/png',
        });
        await dialog.locator('[data-preview-scroll-container]').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await expect(dialog.getByRole('button', { name: 'Download original' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
      }

      await dialog.getByRole('button', { name: 'Download original' }).tap();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
);
