import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import type { ElementHandle, Locator, Page, Route, TestInfo } from '@playwright/test';
import { expect, test } from '@playwright/test';
import {
  expectMermaidDiagramVisiblySized,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';
import { BENIGN_PREVIEW_PDF } from '../support/preview-files';

const noteId = 808;
const markdownFileId = 'a71234a2-5ec5-4a13-8c84-08dfe707cbaa';
const officeFileId = 'd208823a-5477-4a8c-a746-531695d5ab74';
const mermaidFileId = 'dc3ff925-7cb6-48de-8f99-ece6a9034db5';
const pdfFileId = '7c75ba93-b3ee-4670-a1cc-6e38333504de';
const markdownFilename = `${'quarterly-attachment-preview-'.repeat(3)}notes.md`;
const officeFilename = 'brief.docx';
const mermaidFilename = 'keyboard-proof.mmd';
const pdfFilename = 'keyboard-proof.pdf';
const standaloneMermaidSource = 'flowchart TD\n  A[Pointer focus] --> B[Escape closes]';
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
  holdSessionVerification(): Promise<void>;
  cancelSessionVerificationHold(): void;
  releaseSessionVerification(): Promise<void>;
  holdPreview(): Promise<void>;
  releasePreview(): Promise<void>;
  holdDownload(): Promise<void>;
  releaseDownload(): Promise<void>;
}

interface MockAttachmentFixture {
  readonly fileId: string;
  readonly originalFilename: string;
  readonly format: 'MD' | 'MERMAID' | 'PDF';
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly downloadContentType?: string;
}

async function installMockAttachmentApi(
  page: Page,
  attachmentFixture?: MockAttachmentFixture
): Promise<MockAttachmentApi> {
  const previewRequests: string[] = [];
  const downloadRequests: string[] = [];
  const noteWrites: string[] = [];
  const previewBehaviors: PreviewBehavior[] = [];
  const downloadBehaviors: DownloadBehavior[] = [];
  let userId = 80;
  let meRequests = 0;
  let previewSource = markdownBytes;
  let nextHeldSessionVerification: {
    entered: () => void;
    released: Promise<void>;
    release: () => void;
  } | null = null;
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
  let currentSessionVerificationHold: Promise<void> = Promise.resolve();
  let currentSessionVerificationRelease: (() => void) | null = null;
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
      if (nextHeldSessionVerification) {
        const held = nextHeldSessionVerification;
        nextHeldSessionVerification = null;
        held.entered();
        currentSessionVerificationHold = held.released;
        currentSessionVerificationRelease = held.release;
        await held.released;
        currentSessionVerificationRelease = null;
        if (request.failure()) return;
      }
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
          attachmentCount: attachmentFixture ? 1 : 2,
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
          items: attachmentFixture
            ? [
                {
                  fileId: attachmentFixture.fileId,
                  originalFilename: attachmentFixture.originalFilename,
                  format: attachmentFixture.format,
                  sizeBytes: attachmentFixture.bytes.byteLength,
                  attachedAt: createdAt,
                },
              ]
            : [{ ...markdownAttachment, sizeBytes: previewSource.byteLength }, officeAttachment],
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
      const matchingFixture =
        attachmentFixture?.fileId === previewMatch[1] ? attachmentFixture : undefined;
      const originalBytes = matchingFixture?.bytes ?? previewSource;
      const bytes =
        behavior === 'wrong-length'
          ? Buffer.concat([originalBytes, Buffer.from('extra', 'utf8')])
          : originalBytes;
      const contentType = matchingFixture?.contentType ?? 'text/plain; charset=UTF-8';
      await route.fulfill({
        status: 200,
        contentType,
        headers: { 'content-length': String(bytes.byteLength) },
        body: bytes,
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
      const bytes =
        attachmentFixture?.fileId === requestedFileId
          ? attachmentFixture.bytes
          : requestedFileId === officeFileId
            ? Buffer.from('DOCX')
            : previewSource;
      const filename =
        attachmentFixture?.fileId === requestedFileId
          ? attachmentFixture.originalFilename
          : requestedFileId === officeFileId
            ? officeFilename
            : markdownFilename;
      const contentType =
        attachmentFixture?.fileId === requestedFileId
          ? (attachmentFixture.downloadContentType ?? attachmentFixture.contentType)
          : requestedFileId === officeFileId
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
    holdSessionVerification() {
      let entered!: () => void;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      nextHeldSessionVerification = { entered, released, release };
      return started;
    },
    cancelSessionVerificationHold() {
      const pending = nextHeldSessionVerification;
      nextHeldSessionVerification = null;
      pending?.release();
    },
    async releaseSessionVerification() {
      currentSessionVerificationRelease?.();
      await currentSessionVerificationHold;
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

async function openMockEditor(page: Page, expectedFileCount = 2): Promise<void> {
  await page.goto(`/notes/${noteId}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Attachment preview acceptance note'
  );
  await expect(
    page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
  ).toHaveCount(expectedFileCount);
}

interface PointerFocusSession {
  readonly api: MockAttachmentApi;
  readonly dialog: Locator;
  readonly editor: Locator;
  readonly editorHandle: ElementHandle<HTMLElement | SVGElement>;
  readonly editorText: string;
  readonly filename: string;
  readonly main: Locator;
  readonly mainScrollTop: number;
  readonly windowScrollY: number;
  readonly trigger: Locator;
}

async function openPointerFocusSession(
  page: Page,
  attachment: MockAttachmentFixture
): Promise<PointerFocusSession> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  const api = await installMockAttachmentApi(page, attachment);
  await installMermaidDimensionProbe(page);
  await openMockEditor(page, 1);
  const editor = page.locator('.tiptap[contenteditable="true"]');
  await expect(editor).toBeVisible();
  const editorHandle = await editor.elementHandle();
  if (!editorHandle) throw new Error('The Notes editor was not mounted.');
  const editorText = await editor.innerText();
  const main = page.getByRole('main');
  await main.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const mainScrollTop = await main.evaluate((element) => element.scrollTop);
  const windowScrollY = await page.evaluate(() => window.scrollY);
  const trigger = page.getByRole('button', {
    name: `Preview ${attachment.originalFilename}`,
    exact: true,
  });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: attachment.originalFilename, exact: true });
  await expect(dialog).toBeVisible();
  return {
    api,
    dialog,
    editor,
    editorHandle,
    editorText,
    filename: attachment.originalFilename,
    main,
    mainScrollTop,
    windowScrollY,
    trigger,
  };
}

interface FocusDescriptor {
  readonly tag: string;
  readonly role: string | null;
  readonly name: string;
  readonly insideDialog: boolean;
  readonly viewer: boolean;
}

async function describeParentFocus(page: Page): Promise<FocusDescriptor> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) {
      return { tag: 'none', role: null, name: '', insideDialog: false, viewer: false };
    }
    const role = element.getAttribute('role') ?? (element.tagName === 'BUTTON' ? 'button' : null);
    const name =
      element.getAttribute('aria-label') ??
      element.getAttribute('title') ??
      element.innerText?.trim().replace(/\s+/g, ' ') ??
      '';
    return {
      tag: element.tagName.toLowerCase(),
      role,
      name,
      insideDialog: Boolean(element.closest('dialog[open]')),
      viewer:
        (element instanceof HTMLIFrameElement && element.title === 'Mermaid diagram preview') ||
        (element instanceof HTMLEmbedElement && element.title.startsWith('PDF preview:')),
    };
  });
}

async function capturePointerFocusTabSequence(
  page: Page,
  steps = 5
): Promise<{ readonly forward: FocusDescriptor[]; readonly backward: FocusDescriptor[] }> {
  const forward = [await describeParentFocus(page)];
  for (let index = 0; index < steps; index += 1) {
    await page.keyboard.press('Tab');
    forward.push(await describeParentFocus(page));
  }
  const backward = [forward[forward.length - 1]!];
  for (let index = 0; index < steps; index += 1) {
    await page.keyboard.press('Shift+Tab');
    backward.push(await describeParentFocus(page));
  }
  return { forward, backward };
}

function openPreviewDialogDom(page: Page, filename: string): Locator {
  return page.getByTestId('private-content').locator('dialog[open]').filter({ hasText: filename });
}

function previewTriggerDom(page: Page, filename: string): Locator {
  return page
    .getByTestId('private-content')
    .locator('button[aria-label]')
    .filter({ hasText: filename });
}

async function waitForNativePdfMarker(page: Page, viewer: Locator): Promise<number> {
  const deadline = Date.now() + 10_000;
  let redPixels: number;
  do {
    await page.waitForTimeout(250);
    const screenshot = await viewer.screenshot();
    redPixels = await page.evaluate(async (base64Png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64Png}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Canvas pixel inspection is unavailable.');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        const red = pixels[offset] ?? 0;
        const green = pixels[offset + 1] ?? 0;
        const blue = pixels[offset + 2] ?? 0;
        const alpha = pixels[offset + 3] ?? 0;
        if (red > 180 && green < 100 && blue < 100 && alpha > 240) count += 1;
      }
      return count;
    }, screenshot.toString('base64'));
  } while (redPixels <= 300 && Date.now() < deadline);
  return redPixels;
}

async function verifyNativePdfPointerFocusModalBehavior(
  page: Page,
  testInfo: TestInfo,
  session: PointerFocusSession,
  viewer: Locator,
  clickViewer: () => Promise<void>,
  ready: () => Promise<void>
): Promise<void> {
  const privateContent = page.getByTestId('private-content');
  const openDialog = openPreviewDialogDom(page, session.filename);
  const previewTrigger = previewTriggerDom(page, session.filename);
  const verificationOverlay = page.getByText('Verifying session…');

  await ready();
  const meRequestsBeforeFrameReturn = session.api.meRequests;
  const embedBeforeFrameReturn = await viewer.elementHandle();
  if (!embedBeforeFrameReturn) throw new Error('Cannot capture the native PDF embed element.');
  await clickViewer();
  await expect
    .poll(() => viewer.evaluate((element) => document.activeElement === element))
    .toBe(true);
  const afterPointerFocus = await describeParentFocus(page);
  const dialogChrome = session.dialog.getByRole('heading', { name: session.filename });
  const chromeBox = await dialogChrome.boundingBox();
  if (!chromeBox) throw new Error('The preview title has no visible bounding box.');
  const silentRevalidation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/users/me' &&
      response.request().method() === 'GET'
  );
  await page.mouse.click(chromeBox.x + chromeBox.width / 2, chromeBox.y + chromeBox.height / 2);
  await silentRevalidation;
  await expect.poll(() => session.api.meRequests).toBeGreaterThan(meRequestsBeforeFrameReturn);
  await expect(verificationOverlay).toBeHidden();
  const embedStayedMountedAfterFrameReturn = await embedBeforeFrameReturn.evaluate(
    (element) => element.isConnected && element === document.querySelector('dialog[open] embed')
  );
  const meRequestsAfterFrameReturn = session.api.meRequests;
  const overlayVisibleAfterFrameReturn = await verificationOverlay.isVisible();
  const pageFocusedAfterFrameReturn = await page.evaluate(() => document.hasFocus());
  await expect(privateContent).not.toHaveAttribute('aria-hidden', 'true');
  await expect(privateContent).not.toHaveAttribute('inert', '');
  expect(meRequestsAfterFrameReturn).toBeGreaterThan(meRequestsBeforeFrameReturn);
  expect(overlayVisibleAfterFrameReturn).toBe(false);
  expect(pageFocusedAfterFrameReturn).toBe(true);
  expect(embedStayedMountedAfterFrameReturn).toBe(true);
  await expect(session.dialog).toBeVisible();
  await expect(viewer).toBeVisible();

  // Escape is consumed by Chrome's PDF viewer. Observe the parent document and dialog directly.
  await clickViewer();
  await expect
    .poll(() => viewer.evaluate((element) => document.activeElement === element))
    .toBe(true);
  const meRequestsBeforeEscape = session.api.meRequests;
  const dialogBeforeEscape = await openDialog.elementHandle();
  if (!dialogBeforeEscape) throw new Error('Cannot observe Escape without an open preview dialog.');
  await page.evaluate((filename) => {
    const dialog = Array.from(document.querySelectorAll('dialog[open]')).find((element) =>
      element.textContent?.includes(filename)
    );
    if (!(dialog instanceof HTMLDialogElement)) {
      throw new Error('Cannot observe Escape without an open preview dialog.');
    }
    const trace = { documentEscapeKeydowns: 0, dialogCancels: 0, dialogCloses: 0 };
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') trace.documentEscapeKeydowns += 1;
      },
      true
    );
    dialog.addEventListener('cancel', () => {
      trace.dialogCancels += 1;
    });
    dialog.addEventListener('close', () => {
      trace.dialogCloses += 1;
    });
    Reflect.set(window, '__nativePdfEscapeTrace', trace);
  }, session.filename);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1_500);
  const escapeEventTrace = await page.evaluate(
    () =>
      Reflect.get(window, '__nativePdfEscapeTrace') as {
        readonly documentEscapeKeydowns: number;
        readonly dialogCancels: number;
        readonly dialogCloses: number;
      }
  );
  const dialogStayedOpenAfterEscape = await openDialog.evaluate(
    (element) => element instanceof HTMLDialogElement && element.isConnected && element.open
  );
  const escapeTriggeredVerification = session.api.meRequests > meRequestsBeforeEscape;
  const embedStayedMountedAfterEscape = await embedBeforeFrameReturn.evaluate(
    (element) => element.isConnected && element === document.querySelector('dialog[open] embed')
  );
  const overlayVisibleAfterEscape = await verificationOverlay.isVisible();
  await testInfo.attach('native-pdf-escape-consumption-evidence', {
    body: JSON.stringify(
      {
        afterPointerFocus,
        meRequestsBeforeEscape,
        meRequestsAfterEscape: session.api.meRequests,
        escapeTriggeredVerification,
        escapeEventTrace,
        dialogStayedOpenAfterEscape,
        embedStayedMountedAfterEscape,
        overlayVisibleAfterEscape,
        embedPresentAfterEscape: await openDialog.locator('embed').count(),
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
  expect(escapeEventTrace).toEqual({
    documentEscapeKeydowns: 0,
    dialogCancels: 0,
    dialogCloses: 0,
  });
  expect(dialogStayedOpenAfterEscape).toBe(true);
  await expect(verificationOverlay).toBeHidden();
  expect(overlayVisibleAfterEscape).toBe(false);
  expect(session.api.meRequests).toBeGreaterThanOrEqual(meRequestsBeforeEscape);
  expect(embedStayedMountedAfterEscape).toBe(true);
  await expect(session.dialog).toBeVisible();
  await expect(openDialog).toHaveCount(1);
  await expect(viewer).toBeVisible();
  const dialogStayedOpenAfterEscapeReload = await dialogBeforeEscape.evaluate(
    (element) => element instanceof HTMLDialogElement && element.isConnected && element.open
  );
  expect(dialogStayedOpenAfterEscapeReload).toBe(true);

  await session.dialog.getByRole('button', { name: 'Close', exact: true }).focus();
  // Chrome's native PDF viewer exposes its own toolbar Tab stops between Close and Download.
  const tabSequence = await capturePointerFocusTabSequence(page, 20);
  const traversedStops = [...tabSequence.forward, ...tabSequence.backward];
  const reachedControl = (sequence: readonly FocusDescriptor[], name: string) =>
    sequence.some((item) => item.role === 'button' && item.name === name);
  const keyboardEvidence = {
    afterPointerFocus,
    meRequestsBeforeFrameReturn,
    meRequestsAfterFrameReturn,
    overlayVisibleAfterFrameReturn,
    pageFocusedAfterFrameReturn,
    embedStayedMountedAfterFrameReturn,
    escapeEventTrace,
    escapeTriggeredVerification,
    dialogStayedOpenAfterEscape,
    embedStayedMountedAfterEscape,
    dialogStayedOpenAfterEscapeReload,
    tabSequence,
    forwardReachedClose: reachedControl(tabSequence.forward, 'Close'),
    forwardReachedDownload: reachedControl(tabSequence.forward, 'Download original'),
    backwardReachedClose: reachedControl(tabSequence.backward, 'Close'),
    backwardReachedDownload: reachedControl(tabSequence.backward, 'Download original'),
    stayedInsideDialog: traversedStops.every((item) => item.insideDialog),
  };

  // A click at the modal's Close button works from the native viewer even though actionability
  // checks on the browser-owned embed itself do not.
  await clickViewer();
  await expect
    .poll(() => viewer.evaluate((element) => document.activeElement === element))
    .toBe(true);
  const meRequestsBeforeMouseClose = session.api.meRequests;
  const closeButton = session.dialog.getByRole('button', { name: 'Close', exact: true });
  const mouseCloseBox = await closeButton.boundingBox();
  if (!mouseCloseBox) throw new Error('The modal Close button has no visible bounding box.');
  await page.mouse.click(
    mouseCloseBox.x + mouseCloseBox.width / 2,
    mouseCloseBox.y + mouseCloseBox.height / 2
  );
  await expect(openDialog).toHaveCount(0);
  await expect(previewTrigger).toHaveCount(1);
  await expect
    .poll(() => previewTrigger.evaluate((element) => document.activeElement === element))
    .toBe(true);
  const mouseCloseReturnedFocus = await previewTrigger.evaluate(
    (element) => document.activeElement === element
  );
  const editorPreservedAfterMouseClose = await session.editorHandle.evaluate(
    (element) =>
      element.isConnected && element === document.querySelector('.tiptap[contenteditable="true"]')
  );
  const editorTextAfterMouseClose = await session.editor.innerText();
  const mainScrollAfterMouseClose = await session.main.evaluate((element) => element.scrollTop);
  const windowScrollAfterMouseClose = await page.evaluate(() => window.scrollY);
  await page.waitForTimeout(1_500);
  const meRequestsAfterMouseClose = session.api.meRequests;
  const mouseCloseTriggeredVerification = meRequestsAfterMouseClose > meRequestsBeforeMouseClose;
  await expect(verificationOverlay).toBeHidden();
  await expect(privateContent).not.toHaveAttribute('aria-hidden', 'true');
  await expect(privateContent).not.toHaveAttribute('inert', '');

  await session.trigger.click();
  await expect(session.dialog).toBeVisible();
  await ready();
  await expect(openDialog).toHaveCount(1);
  const keyboardCloseButton = session.dialog.getByRole('button', {
    name: 'Close',
    exact: true,
  });
  await keyboardCloseButton.focus();
  const meRequestsBeforeKeyboardClose = session.api.meRequests;
  await page.keyboard.press('Enter');
  await expect(openDialog).toHaveCount(0);
  await expect
    .poll(() => previewTrigger.evaluate((element) => document.activeElement === element))
    .toBe(true);
  const keyboardCloseReturnedFocus = await previewTrigger.evaluate(
    (element) => document.activeElement === element
  );
  await page.waitForTimeout(1_500);
  const meRequestsAfterKeyboardClose = session.api.meRequests;
  const keyboardCloseTriggeredVerification =
    meRequestsAfterKeyboardClose > meRequestsBeforeKeyboardClose;
  await expect(verificationOverlay).toBeHidden();
  await expect(privateContent).not.toHaveAttribute('aria-hidden', 'true');
  await expect(privateContent).not.toHaveAttribute('inert', '');

  const editorPreserved = await session.editorHandle.evaluate(
    (element) =>
      element.isConnected && element === document.querySelector('.tiptap[contenteditable="true"]')
  );
  const evidence = {
    attachment: session.filename,
    ...keyboardEvidence,
    mouseCloseReturnedFocus,
    mouseCloseTriggeredVerification,
    meRequestsBeforeMouseClose,
    meRequestsAfterMouseClose,
    keyboardCloseReturnedFocus,
    keyboardCloseTriggeredVerification,
    editorPreserved,
    editorTextUnchanged: (await session.editor.innerText()) === session.editorText,
    editorPreservedAfterMouseClose,
    editorTextAfterMouseClose,
    mainScrollAfterMouseClose,
    windowScrollAfterMouseClose,
    mainScrollTopBefore: session.mainScrollTop,
    mainScrollTopAfter: await session.main.evaluate((element) => element.scrollTop),
    windowScrollYBefore: session.windowScrollY,
    windowScrollYAfter: await page.evaluate(() => window.scrollY),
    noteWrites: session.api.noteWrites,
  };
  await testInfo.attach('native-pdf-pointer-modal-keyboard-evidence', {
    body: JSON.stringify(evidence, null, 2),
    contentType: 'application/json',
  });

  expect(
    keyboardEvidence.forwardReachedClose &&
      keyboardEvidence.forwardReachedDownload &&
      keyboardEvidence.backwardReachedClose &&
      keyboardEvidence.backwardReachedDownload &&
      keyboardEvidence.stayedInsideDialog,
    `Keyboard controls were not reachable within the modal: ${JSON.stringify(keyboardEvidence, null, 2)}`
  ).toBe(true);
  expect(dialogStayedOpenAfterEscape, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(dialogStayedOpenAfterEscapeReload, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(mouseCloseReturnedFocus, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(editorPreservedAfterMouseClose, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(editorTextAfterMouseClose, JSON.stringify(evidence, null, 2)).toBe(session.editorText);
  expect(mainScrollAfterMouseClose, JSON.stringify(evidence, null, 2)).toBe(session.mainScrollTop);
  expect(windowScrollAfterMouseClose, JSON.stringify(evidence, null, 2)).toBe(
    session.windowScrollY
  );
  expect(keyboardCloseReturnedFocus, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(editorPreserved, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(evidence.editorTextUnchanged, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(evidence.mainScrollTopAfter, JSON.stringify(evidence, null, 2)).toBe(
    session.mainScrollTop
  );
  expect(evidence.windowScrollYAfter, JSON.stringify(evidence, null, 2)).toBe(
    session.windowScrollY
  );
  expect(session.api.noteWrites).toEqual([]);
}
async function verifyMermaidPointerModalBehavior(
  page: Page,
  testInfo: TestInfo,
  session: PointerFocusSession,
  viewer: Locator,
  diagram: Locator,
  ready: () => Promise<void>
): Promise<void> {
  await ready();
  // The iframe exists only once the lazily loaded preview chunk resolves; on a cold dev server
  // that chunk waits for the Mermaid sandbox build, which can exceed the default expect timeout.
  await expect(viewer).toHaveAttribute('tabindex', '-1');
  const diagramBox = await diagram.boundingBox();
  if (!diagramBox) throw new Error('The rendered Mermaid diagram has no bounding box.');
  const meRequestsBefore = session.api.meRequests;
  await page.mouse.click(diagramBox.x + diagramBox.width / 2, diagramBox.y + diagramBox.height / 2);
  await page.waitForTimeout(250);

  const focusAfterClick = await describeParentFocus(page);
  const viewerFocusedAfterClick = await viewer.evaluate(
    (element) => document.activeElement === element
  );
  const meRequestsAfterClick = session.api.meRequests;
  const windowFocusedAfterClick = await page.evaluate(() => document.hasFocus());
  expect(viewerFocusedAfterClick).toBe(false);
  expect(focusAfterClick.insideDialog).toBe(true);
  expect(meRequestsAfterClick).toBe(meRequestsBefore);
  expect(windowFocusedAfterClick).toBe(true);

  const tabSequence = await capturePointerFocusTabSequence(page);
  const traversedStops = [...tabSequence.forward, ...tabSequence.backward];
  const reachedControl = (sequence: readonly FocusDescriptor[], name: string) =>
    sequence.some((item) => item.role === 'button' && item.name === name);
  const tabEvidence = {
    focusAfterClick,
    viewerFocusedAfterClick,
    meRequestsBefore,
    meRequestsAfterClick,
    windowFocusedAfterClick,
    tabSequence,
    forwardReachedClose: reachedControl(tabSequence.forward, 'Close'),
    forwardReachedCopySource: reachedControl(tabSequence.forward, 'Copy source'),
    forwardReachedDownload: reachedControl(tabSequence.forward, 'Download original'),
    backwardReachedClose: reachedControl(tabSequence.backward, 'Close'),
    backwardReachedCopySource: reachedControl(tabSequence.backward, 'Copy source'),
    backwardReachedDownload: reachedControl(tabSequence.backward, 'Download original'),
    stayedInsideDialog: traversedStops.every((item) => item.insideDialog),
  };

  await page.keyboard.press('Escape');
  await expect(openPreviewDialogDom(page, session.filename)).toHaveCount(0, { timeout: 1_000 });
  await expect(session.trigger).toBeFocused();
  await page.waitForTimeout(250);
  const meRequestsAfterEscape = session.api.meRequests;
  const editorPreserved = await session.editorHandle.evaluate(
    (element) =>
      element.isConnected && element === document.querySelector('.tiptap[contenteditable="true"]')
  );
  const evidence = {
    attachment: session.filename,
    ...tabEvidence,
    escapeClosed: true,
    focusReturnedToOpener: await session.trigger.evaluate(
      (element) => document.activeElement === element
    ),
    meRequestsAfterEscape,
    editorPreserved,
    editorTextUnchanged: (await session.editor.innerText()) === session.editorText,
    mainScrollTopBefore: session.mainScrollTop,
    mainScrollTopAfter: await session.main.evaluate((element) => element.scrollTop),
    windowScrollYBefore: session.windowScrollY,
    windowScrollYAfter: await page.evaluate(() => window.scrollY),
    noteWrites: session.api.noteWrites,
  };
  await testInfo.attach('mermaid-pointer-modal-keyboard-evidence', {
    body: JSON.stringify(evidence, null, 2),
    contentType: 'application/json',
  });

  expect(
    tabEvidence.forwardReachedClose &&
      tabEvidence.forwardReachedCopySource &&
      tabEvidence.forwardReachedDownload &&
      tabEvidence.backwardReachedClose &&
      tabEvidence.backwardReachedCopySource &&
      tabEvidence.backwardReachedDownload &&
      tabEvidence.stayedInsideDialog,
    `Keyboard controls were not reachable within the modal: ${JSON.stringify(tabEvidence, null, 2)}`
  ).toBe(true);
  expect(meRequestsAfterEscape, JSON.stringify(evidence, null, 2)).toBe(meRequestsBefore);
  expect(evidence.focusReturnedToOpener, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(editorPreserved, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(evidence.editorTextUnchanged, JSON.stringify(evidence, null, 2)).toBe(true);
  expect(evidence.mainScrollTopAfter, JSON.stringify(evidence, null, 2)).toBe(
    session.mainScrollTop
  );
  expect(evidence.windowScrollYAfter, JSON.stringify(evidence, null, 2)).toBe(
    session.windowScrollY
  );
  expect(session.api.noteWrites).toEqual([]);
}

test(
  'pointer focus attempt on a standalone Mermaid diagram stays in the modal and Escape closes',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const attachment: MockAttachmentFixture = {
      fileId: mermaidFileId,
      originalFilename: mermaidFilename,
      format: 'MERMAID',
      bytes: Buffer.from(standaloneMermaidSource, 'utf8'),
      contentType: 'text/plain; charset=UTF-8',
    };
    const session = await openPointerFocusSession(page, attachment);
    const viewer = session.dialog.locator('iframe[title="Mermaid diagram preview"]');
    const svg = session.dialog.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
    const ready = async () => {
      await expect(session.dialog.locator('[data-state="ready"]')).toBeVisible({
        timeout: 60_000,
      });
      await expectMermaidDiagramVisiblySized(page, viewer, svg, 'light');
    };
    await expect(session.dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    await verifyMermaidPointerModalBehavior(page, testInfo, session, viewer, svg, ready);
  }
);

test(
  'pointer focus attempt on embedded Mermaid stays in the modal and Escape closes',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const attachment: MockAttachmentFixture = {
      fileId: markdownFileId,
      originalFilename: markdownFilename,
      format: 'MD',
      bytes: markdownBytes,
      contentType: 'text/plain; charset=UTF-8',
    };
    const session = await openPointerFocusSession(page, attachment);
    const slot = session.dialog.getByTestId('markdown-mermaid-slot-0');
    const viewer = slot.locator('iframe[title="Mermaid diagram preview"]');
    const svg = slot.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
    const ready = async () => {
      await expect(
        session.dialog.getByRole('heading', { name: 'Read-only attachment proof' })
      ).toBeVisible();
      await expect(slot.locator('[data-state="ready"]')).toBeVisible({ timeout: 60_000 });
      await expectMermaidDiagramVisiblySized(page, viewer, svg, 'light');
      await expect(session.dialog.locator('[data-markdown-preview] table')).toBeVisible();
      await expect(session.dialog.locator('[data-markdown-preview] pre code')).toContainText(
        'code-content'
      );
    };
    await expect(session.dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    await verifyMermaidPointerModalBehavior(page, testInfo, session, viewer, svg, ready);
  }
);

test(
  'headed native PDF Escape stays in the viewer and Close works by mouse and keyboard',
  { tag: ['@AC-80.3', '@AC-80.11'] },
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.use.headless !== false || testInfo.project.use.channel !== 'chrome',
      'The native PDF proof requires headed Google Chrome; headless PDF presence is not evidence.'
    );
    test.setTimeout(120_000);
    const attachment: MockAttachmentFixture = {
      fileId: pdfFileId,
      originalFilename: pdfFilename,
      format: 'PDF',
      bytes: BENIGN_PREVIEW_PDF.buffer,
      contentType: 'application/pdf',
    };
    const session = await openPointerFocusSession(page, attachment);
    const viewer = session.dialog.locator(`embed[title="PDF preview: ${pdfFilename}"]`);
    const ready = async () => {
      await expect(viewer).toBeVisible();
      await expect
        .poll(() => page.frames().some((frame) => frame.url().startsWith('chrome-extension://')), {
          timeout: 30_000,
        })
        .toBe(true);
      expect(await waitForNativePdfMarker(page, viewer)).toBeGreaterThan(300);
    };
    const clickViewer = async () => {
      await expect(viewer).toBeVisible({ timeout: 5_000 });
      const box = await viewer.boundingBox();
      if (!box) throw new Error('The native PDF viewer has no visible bounding box.');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };

    await expect(session.dialog.getByRole('button', { name: 'Download original' })).toBeEnabled();
    await verifyNativePdfPointerFocusModalBehavior(
      page,
      testInfo,
      session,
      viewer,
      clickViewer,
      ready
    );
  }
);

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
    const openDialog = openPreviewDialogDom(page, markdownFilename);
    const heldPreviewStarted = api.holdPreview();
    await trigger.click();
    await heldPreviewStarted;

    api.changeUser(81);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => api.meRequests).toBeGreaterThan(1);
    await expect(openDialog).toHaveCount(0);
    await api.releasePreview();
    await expect(openDialog).toHaveCount(0);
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

test.describe('integrated attachment preview on mobile', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test(
    '390px editor keeps long preview actions, loading recovery, touch and focus usable',
    { tag: ['@AC-100.11'] },
    async ({ page }, testInfo) => {
      const mobileFilename = `${'quarterly-preview-mobile-'.repeat(4)}notes.md`;
      const mobileFileId = 'f68494b2-7cc8-4821-8921-97ecb96ab078';
      const mobileBytes = Buffer.from(
        '# Mobile integrated preview\n\nThe original attachment remains downloadable.',
        'utf8'
      );
      const fixture: MockAttachmentFixture = {
        fileId: mobileFileId,
        originalFilename: mobileFilename,
        format: 'MD',
        bytes: mobileBytes,
        contentType: 'text/plain; charset=UTF-8',
        downloadContentType: 'text/markdown; charset=UTF-8',
      };
      const api = await installMockAttachmentApi(page, fixture);
      await openMockEditor(page, 1);
      const editor = page.locator('.tiptap[contenteditable="true"]');
      await expect(editor).toBeVisible();
      const editorTextBefore = await editor.innerText();
      const routeBefore = page.url();
      const main = page.getByRole('main');
      const trigger = page.getByRole('button', {
        name: `Preview ${mobileFilename}`,
        exact: true,
      });
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toBeVisible();
      const mainScrollBefore = await main.evaluate((element) => element.scrollTop);

      const assertEditorContext = async () => {
        expect(page.url()).toBe(routeBefore);
        expect(await editor.innerText()).toBe(editorTextBefore);
        await expect
          .poll(() => main.evaluate((element) => element.scrollTop))
          .toBe(mainScrollBefore);
        const metrics = await page.evaluate(() => ({
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth,
        }));
        expect(metrics.viewportWidth).toBe(390);
        expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
      };

      const assertDialogBounds = async (dialog: Locator) => {
        const dialogBounds = await dialog.boundingBox();
        if (!dialogBounds) throw new Error('The integrated preview dialog has no visible bounds.');
        expect(dialogBounds.x).toBeGreaterThanOrEqual(0);
        expect(dialogBounds.y).toBeGreaterThanOrEqual(0);
        expect(dialogBounds.x + dialogBounds.width).toBeLessThanOrEqual(391);
        expect(dialogBounds.y + dialogBounds.height).toBeLessThanOrEqual(845);
        for (const name of ['Close', 'Download original']) {
          const control = dialog.getByRole('button', { name, exact: true });
          await expect(control).toBeVisible();
          const bounds = await control.boundingBox();
          if (!bounds) throw new Error(`The ${name} control has no visible bounds.`);
          expect(bounds.x).toBeGreaterThanOrEqual(dialogBounds.x - 1);
          expect(bounds.y).toBeGreaterThanOrEqual(dialogBounds.y - 1);
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(
            dialogBounds.x + dialogBounds.width + 1
          );
          expect(bounds.y + bounds.height).toBeLessThanOrEqual(
            dialogBounds.y + dialogBounds.height + 1
          );
        }
      };

      const dialog = page.getByRole('dialog', { name: mobileFilename, exact: true });
      const loadingStarted = api.holdPreview();
      await trigger.tap();
      await loadingStarted;
      await expect(dialog.getByRole('status')).toContainText('Loading preview…');
      await assertDialogBounds(dialog);
      await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await api.releasePreview();
      await assertEditorContext();

      api.queuePreview('503');
      await trigger.tap();
      await expect(dialog.getByRole('status')).toContainText(
        'Preview is temporarily unavailable. Try again.'
      );
      await assertDialogBounds(dialog);
      await expect(
        dialog.getByRole('button', { name: 'Retry preview', exact: true })
      ).toBeEnabled();
      await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await assertEditorContext();

      api.queuePreview('503');
      api.queuePreview('ready');
      await trigger.tap();
      await expect(dialog.getByRole('status')).toContainText(
        'Preview is temporarily unavailable. Try again.'
      );
      await dialog.getByRole('button', { name: 'Retry preview', exact: true }).tap();
      await expect(
        dialog.getByRole('heading', { name: 'Mobile integrated preview', exact: true })
      ).toBeVisible();
      await assertDialogBounds(dialog);
      await testInfo.attach('issue-100-mobile-integrated-preview.png', {
        body: await dialog.screenshot(),
        contentType: 'image/png',
      });

      const modalDownload = page.waitForEvent('download');
      await dialog.getByRole('button', { name: 'Download original', exact: true }).tap();
      const downloadedFromModal = await modalDownload;
      expect(downloadedFromModal.suggestedFilename()).toBe(mobileFilename);
      const modalDownloadPath = await downloadedFromModal.path();
      if (!modalDownloadPath) throw new Error('The modal download did not produce a file.');
      expect(await readFile(modalDownloadPath)).toEqual(mobileBytes);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await assertEditorContext();

      const rowDownloadButton = page.getByRole('button', {
        name: `Download ${mobileFilename}`,
        exact: true,
      });
      await expect(rowDownloadButton).toBeVisible();
      const rowDownload = page.waitForEvent('download');
      await rowDownloadButton.tap();
      const downloadedFromRow = await rowDownload;
      expect(downloadedFromRow.suggestedFilename()).toBe(mobileFilename);
      const rowDownloadPath = await downloadedFromRow.path();
      if (!rowDownloadPath) throw new Error('The row download did not produce a file.');
      expect(await readFile(rowDownloadPath)).toEqual(mobileBytes);
      expect(api.downloadRequests).toEqual([mobileFileId, mobileFileId]);
      expect(api.noteWrites).toEqual([]);
      await assertEditorContext();

      await testInfo.attach('issue-100-mobile-integrated-preview.json', {
        body: JSON.stringify(
          {
            viewport: { width: 390, height: 844 },
            filename: mobileFilename,
            previewRequests: api.previewRequests,
            downloadRequests: api.downloadRequests,
            canonicalUrl: routeBefore,
            noteWrites: api.noteWrites,
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
    }
  );
});
