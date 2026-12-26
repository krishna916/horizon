import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

const noteId = 79;
const fileId = 'b7f95247-ae43-4826-961e-25b6a35b8c73';
const secondaryFileIds = [
  'c4e5c7af-822e-4e89-9d16-dacfc2711324',
  '1649f801-828f-4f10-8a65-b4c026f73434',
  '7c26ae01-00b8-47b1-95da-b9b0fa207a85',
  '2a3c93f0-a433-431a-9ef0-3177c90134b1',
  '6d265340-3507-48cc-a11e-27fab41cf764',
];
const attachmentFileId = '5049a506-2708-4b6b-9f83-5bc169e3a8d6';
const tag = { id: 79, name: 'Research' };
const time = '2026-12-05T12:00:00Z';
const thumbnailPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=',
  'base64'
);

function mockTags(selections: unknown) {
  if (!Array.isArray(selections)) return [];
  return selections.flatMap((selection: unknown) => {
    if (typeof selection !== 'object' || selection === null || !('id' in selection)) return [];
    return selection.id === tag.id ? [tag] : [];
  });
}

type RichNode = {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  content?: RichNode[];
};

type NoteDetail = {
  id: number;
  title: string | null;
  content: { type: 'doc'; content: RichNode[] } | null;
  tags: Array<{ id: number; name: string }>;
  attachmentCount: number;
  imageCount: number;
  version: number;
  inbox: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function nonLoopbackIPv4(): string {
  const address = Object.values(networkInterfaces())
    .flatMap((interfaces) => interfaces ?? [])
    .find((candidate) => candidate.family === 'IPv4' && !candidate.internal);
  if (!address) throw new Error('A non-loopback IPv4 address is required for this browser proof.');
  return address.address;
}

function imageNodes(value: unknown): RichNode[] {
  if (Array.isArray(value)) return value.flatMap(imageNodes);
  if (!value || typeof value !== 'object') return [];
  const node = value as RichNode;
  return [
    ...(node.type === 'image' ? [node] : []),
    ...(node.content ? imageNodes(node.content) : []),
  ];
}

function countImages(value: unknown): number {
  return imageNodes(value).length;
}

function textContent(value: unknown): string {
  if (Array.isArray(value)) return value.map(textContent).join('');
  if (!value || typeof value !== 'object') return '';
  const node = value as RichNode;
  return `${node.type === 'text' ? (node.text ?? '') : ''}${textContent(node.content)}`;
}

async function pasteImageReference(
  page: Page,
  reference: { ownerId: number; noteId: string; fileId: string; alt: string }
): Promise<boolean> {
  return page.evaluate((value) => {
    const editor = document.querySelector('.tiptap');
    if (!editor) throw new Error('The rich text editor is missing.');
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'application/x-horizon-note-image+json',
      JSON.stringify({
        version: 1,
        ownerId: value.ownerId,
        noteId: value.noteId,
        slice: {
          content: [{ type: 'image', attrs: { fileId: value.fileId, alt: value.alt } }],
          openStart: 0,
          openEnd: 0,
        },
      })
    );
    const event = new ClipboardEvent('paste', {
      clipboardData,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(event);
    return event.defaultPrevented;
  }, reference);
}

async function dispatchImageClipboardEvent(page: Page, eventType: 'copy' | 'cut') {
  const editor = page.locator('.tiptap').last();
  await editor.click();
  await page.keyboard.press('Control+A');
  await editor.evaluate(
    (element, { clipboardType, type }) => {
      delete element.dataset.internalImageReference;
      delete element.dataset.clipboardPrevented;
      element.addEventListener(
        type,
        (event) => {
          const clipboard = (event as ClipboardEvent).clipboardData;
          element.dataset.internalImageReference = clipboard?.getData(clipboardType) ?? '';
          element.dataset.clipboardPrevented = String(event.defaultPrevented);
        },
        { once: true }
      );
    },
    { clipboardType: 'application/x-horizon-note-image+json', type: eventType }
  );
  await page.keyboard.press(eventType === 'copy' ? 'Control+C' : 'Control+X');
  return editor.evaluate((element) => ({
    prevented: element.dataset.clipboardPrevented === 'true',
    internalReference: element.dataset.internalImageReference ?? '',
    imageCount: element.querySelectorAll('[data-note-image]').length,
  }));
}

async function pasteCopiedImageReference(
  page: Page,
  serializedReference: string
): Promise<boolean> {
  return page.evaluate((reference) => {
    const editor = document.querySelector('.tiptap');
    if (!editor) throw new Error('The rich text editor is missing.');
    const data = new DataTransfer();
    data.setData('application/x-horizon-note-image+json', reference);
    data.setData('text/plain', 'Copied image');
    const event = new ClipboardEvent('paste', {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(event);
    return event.defaultPrevented;
  }, serializedReference);
}

async function pasteImageBytesWithText(page: Page, imageBytes: Buffer): Promise<boolean> {
  return page.evaluate(
    (bytes) => {
      const editor = document.querySelector('.tiptap');
      if (!editor) throw new Error('The rich text editor is missing.');
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(bytes)], 'clipboard-proof.webp', { type: 'image/webp' })
      );
      data.setData('text/plain', 'Clipboard caption');
      const event = new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [...imageBytes]
  );
}

async function dropImageBytes(
  page: Page,
  imageBytes: Buffer
): Promise<{
  defaultPrevented: boolean;
  fileCount: number;
  itemCount: number;
  types: string[];
  placeholderCount: number;
}> {
  return page.evaluate(
    (bytes) => {
      const editor = document.querySelector('.tiptap');
      if (!editor) throw new Error('The rich text editor is missing.');
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(bytes)], 'dropped-proof.webp', { type: 'image/webp' })
      );
      const target = Array.from(editor.querySelectorAll('p')).at(-1);
      if (!target) throw new Error('The rich text editor has no drop target paragraph.');
      const rect = target.getBoundingClientRect();
      const event = new DragEvent('drop', {
        dataTransfer: data,
        clientX: Math.round(rect.left + Math.min(8, rect.width / 2)),
        clientY: Math.round(rect.top + rect.height / 2),
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return {
        defaultPrevented: event.defaultPrevented,
        fileCount: data.files.length,
        itemCount: data.items.length,
        types: Array.from(data.types),
        placeholderCount: editor.querySelectorAll('[data-note-image-placeholder]').length,
      };
    },
    [...imageBytes]
  );
}

async function createNoteWithImage(
  page: Page,
  imageBytes: Buffer,
  filename = 'browser-proof.webp',
  initialText = 'Browser recovery note'
) {
  const api = await installImageApi(page, imageBytes);
  const host = nonLoopbackIPv4();
  const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`http://${host}:${e2ePort}/notes/new`);
  const editor = page.getByLabel('Note content editor');
  if (initialText) {
    await editor.click();
    await page.keyboard.type(initialText);
  }
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.getByLabel('Choose inline images').setInputFiles({
    name: filename,
    mimeType: 'image/webp',
    buffer: imageBytes,
  });
  await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
  await expect(page.locator('[data-note-image]')).toHaveCount(1);
  await expect.poll(() => api.finalizeBodies.length).toBe(1);
  expect(api.patchBodies).toHaveLength(0);
  return api;
}

async function createSavedTextNote(page: Page, imageBytes: Buffer) {
  const api = await installImageApi(page, imageBytes);
  const host = nonLoopbackIPv4();
  const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`http://${host}:${e2ePort}/notes/new`);
  await page.getByRole('textbox', { name: 'Note title' }).fill('Image resource proof');
  await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
  return api;
}

async function readImageContent(page: Page, currentNoteId: number, currentFileId: string) {
  return page.evaluate(
    async ({ noteId: id, fileId }) => {
      const response = await fetch(`/api/v1/notes/${id}/images/${fileId}/content`, {
        cache: 'no-store',
      });
      return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
    },
    { noteId: currentNoteId, fileId: currentFileId }
  );
}

async function expireSessionDuringImageCommit(
  page: Page,
  api: Awaited<ReturnType<typeof installImageApi>>,
  imageBytes: Buffer,
  width: number
) {
  const host = nonLoopbackIPv4();
  const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`http://${host}:${e2ePort}/notes/new`);
  const editor = page.getByLabel('Note content editor');
  await editor.click();
  await page.keyboard.type('Recover my verified image');
  await page.getByRole('button', { name: 'Insert image' }).click();
  api.expireNextFinalize();
  await page.getByLabel('Choose inline images').setInputFiles({
    name: 'recover-after-expiry.webp',
    mimeType: 'image/webp',
    buffer: imageBytes,
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
}

async function signInAndOpenNotes(page: Page, userId: number) {
  await page.getByLabel('Email address').fill(`inline-images-${userId}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('inline-images-test-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
}

async function installImageApi(page: Page, imageBytes: Buffer) {
  const createBodies: Array<Record<string, unknown>> = [];
  const prepareBodies: Array<Record<string, unknown>> = [];
  const transferBodies: Array<Buffer | null> = [];
  const finalizeBodies: Array<Record<string, unknown>> = [];
  const finalizeRequests: Array<{
    key: string;
    expectedVersion: string;
    content: NoteDetail['content'];
  }> = [];
  const patchBodies: Array<Record<string, unknown>> = [];
  const removalBodies: Array<Record<string, unknown>> = [];
  const removalStatuses: number[] = [];
  const thumbnailReads: string[] = [];
  const originalReads: string[] = [];
  const noteReads: NoteDetail[] = [];
  const imageFileByName = new Map<string, string>();
  const failTransferFileNames = new Set<string>();
  const imageLifecycle = new Map<string, 'PREPARED' | 'VERIFIED' | 'CLAIMED'>();
  let nextImageFileId = 0;
  const attachmentBodies: Array<Record<string, unknown>> = [];
  const attachmentTransferBodies: Array<Buffer | null> = [];
  const attachmentFiles: Array<Record<string, unknown>> = [];
  const removalRequests: Array<{
    key: string;
    expectedVersion: string;
    content: NoteDetail['content'];
  }> = [];
  let currentNote: NoteDetail | null = null;
  let trashedNote: NoteDetail | null = null;
  let failTransferOnce = false;
  let failFinalizeResponseOnce = false;
  let failRemovalAs: 'reject' | 'conflict' | 'unknown' | null = null;
  let uncertainRemovalCommitted = false;
  let currentUserId = 79;
  let noteOwnerId: number | null = null;
  let userVerificationCount = 0;
  let sessionExpired = false;
  let expireNextFinalize = false;
  let invalidOriginalReads = 0;
  let invalidThumbnailReads = 0;
  const finalizeReceipts = new Map<
    string,
    {
      readonly content: string;
      readonly expectedVersion: string;
      readonly committedVersion: number;
    }
  >();
  const removalReceipts = new Map<
    string,
    {
      readonly content: string;
      readonly expectedVersion: string;
      readonly committedVersion: number;
    }
  >();
  let holdCreate = false;
  let resolveCreateEntered: (() => void) | null = null;
  let releaseCreateResponse: (() => void) | null = null;
  const createEntered = new Promise<void>((resolve) => {
    resolveCreateEntered = resolve;
  });
  let holdImageTransfer = false;
  let resolveImageTransferEntered: (() => void) | null = null;
  let releaseImageTransferResponse: (() => void) | null = null;
  const imageTransferEntered = new Promise<void>((resolve) => {
    resolveImageTransferEntered = resolve;
  });

  await page.route('**/api/v1/auth/login', async (route: Route) => {
    sessionExpired = false;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: currentUserId,
        email: `inline-images-${currentUserId}@example.test`,
      }),
    });
  });
  await page.route('**/api/v1/users/me', (route) => {
    userVerificationCount += 1;
    if (sessionExpired) {
      return route.fulfill({ status: 401, contentType: 'application/problem+json', body: '{}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: currentUserId,
        email: `inline-images-${currentUserId}@example.test`,
      }),
    });
  });
  await page.route('**/api/v1/tags/suggestions**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [tag] }),
    })
  );
  await page.route(/\/api\/v1\/notes(?:\/.*)?(?:\?.*)?$/, async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;

    if (path === '/api/v1/notes/files/policy' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ maxFileSizeBytes: 20_971_519, supportedFormats: ['PDF'] }),
      });
      return;
    }
    if (path === '/api/v1/notes/images/policy' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          maxFileSizeBytes: 20_971_519,
          supportedFormats: ['JPEG', 'PNG', 'WEBP', 'GIF'],
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/files` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: attachmentFiles }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/files/prepare` && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      attachmentBodies.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId: attachmentFileId,
          lifecycle: 'PREPARED',
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: null,
          removedAt: null,
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/files/${attachmentFileId}/content` && method === 'PUT') {
      attachmentTransferBodies.push(await request.postDataBuffer());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          disposition: 'VERIFIED',
          upload: {
            fileId: attachmentFileId,
            lifecycle: 'VERIFIED',
            expiresAt: '2026-12-05T13:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/files/${attachmentFileId}/upload` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId: attachmentFileId,
          lifecycle: 'VERIFIED',
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: null,
          removedAt: null,
        }),
      });
      return;
    }
    if (
      path === `/api/v1/notes/${noteId}/files/${attachmentFileId}/finalize` &&
      method === 'POST' &&
      currentNote
    ) {
      attachmentFiles.push({
        fileId: attachmentFileId,
        originalFilename: String(attachmentBodies[0]?.originalFilename ?? 'attachment.pdf'),
        format: 'PDF',
        sizeBytes: Number(attachmentBodies[0]?.expectedSize ?? 1),
        attachedAt: time,
      });
      currentNote.attachmentCount = attachmentFiles.length;
      currentNote.version += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/archive` && method === 'POST' && currentNote) {
      currentNote.archivedAt = time;
      currentNote.version += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/restore` && method === 'POST' && currentNote) {
      currentNote.archivedAt = null;
      currentNote.version += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}` && method === 'DELETE' && currentNote) {
      const version = currentNote.version + 1;
      trashedNote = { ...currentNote, version };
      currentNote = null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: noteId, version }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/restore-deleted` && method === 'POST' && trashedNote) {
      currentNote = { ...trashedNote, version: trashedNote.version + 1 };
      trashedNote = null;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes' && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      createBodies.push(body);
      if (holdCreate) {
        resolveCreateEntered?.();
        await new Promise<void>((resolve) => {
          releaseCreateResponse = resolve;
        });
        holdCreate = false;
      }
      currentNote = {
        id: noteId,
        title: typeof body.title === 'string' ? body.title : null,
        content: (body.content as NoteDetail['content']) ?? null,
        tags: mockTags(body.tags),
        attachmentCount: 0,
        imageCount: countImages(body.content),
        version: body.creationIntent === 'FILE_FIRST' ? 0 : 1,
        inbox: false,
        archivedAt: null,
        createdAt: time,
        updatedAt: time,
      };
      noteOwnerId = currentUserId;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes' && method === 'GET') {
      const items =
        currentNote && noteOwnerId === currentUserId
          ? [{ ...currentNote, preview: currentNote.content }]
          : [];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items,
          page: 0,
          size: 20,
          hasNext: false,
          counts: { active: items.length, archived: 0 },
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}` && method === 'GET') {
      if (!currentNote || noteOwnerId !== currentUserId) {
        await route.fulfill({ status: 404, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      noteReads.push(structuredClone(currentNote));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}` && method === 'PATCH' && currentNote) {
      const body = request.postDataJSON() as Record<string, unknown>;
      patchBodies.push(body);
      if (Number(body.expectedVersion) !== currentNote.version) {
        await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if ('title' in body) currentNote.title = body.title as string | null;
      if ('content' in body) currentNote.content = body.content as NoteDetail['content'];
      if ('tags' in body) currentNote.tags = mockTags(body.tags);
      currentNote.imageCount = countImages(currentNote.content);
      currentNote.version += 1;
      currentNote.updatedAt = time;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/prepare` && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      prepareBodies.push(body);
      const filename = String(body.originalFilename ?? '');
      const imageId =
        filename === 'inline-proof.webp'
          ? fileId
          : (secondaryFileIds[nextImageFileId++] ?? secondaryFileIds.at(-1)!);
      imageFileByName.set(filename, imageId);
      imageLifecycle.set(imageId, 'PREPARED');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId: imageId,
          lifecycle: 'PREPARED',
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: null,
          removedAt: null,
        }),
      });
      return;
    }
    const imageContentPath = path.match(
      new RegExp(`^/api/v1/notes/${noteId}/images/([^/]+)/content$`)
    );
    if (imageContentPath && method === 'PUT') {
      const imageId = imageContentPath[1]!;
      transferBodies.push(await request.postDataBuffer());
      if (holdImageTransfer) {
        holdImageTransfer = false;
        resolveImageTransferEntered?.();
        await new Promise<void>((resolve) => {
          releaseImageTransferResponse = resolve;
        });
      }
      const selectedName = [...imageFileByName.entries()].find(([, id]) => id === imageId)?.[0];
      if (failTransferOnce || (selectedName && failTransferFileNames.delete(selectedName))) {
        failTransferOnce = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            disposition: 'RETRYABLE_FAILURE',
            upload: {
              fileId: imageId,
              lifecycle: 'PREPARED',
              expiresAt: '2026-12-05T13:00:00Z',
              attachedAt: null,
              removedAt: null,
            },
          }),
        });
        return;
      }
      imageLifecycle.set(imageId, 'VERIFIED');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          disposition: 'VERIFIED',
          upload: {
            fileId: imageId,
            lifecycle: 'VERIFIED',
            expiresAt: '2026-12-05T13:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        }),
      });
      return;
    }
    const imageUploadPath = path.match(
      new RegExp(`^/api/v1/notes/${noteId}/images/([^/]+)/upload$`)
    );
    if (imageUploadPath && method === 'GET') {
      const imageId = imageUploadPath[1]!;
      const imageState = imageLifecycle.get(imageId) ?? 'PREPARED';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId: imageId,
          lifecycle: imageState,
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: imageState === 'CLAIMED' ? time : null,
          removedAt: null,
        }),
      });
      return;
    }
    const imageFinalizePath = path.match(
      new RegExp(`^/api/v1/notes/${noteId}/images/([^/]+)/finalize$`)
    );
    if (imageFinalizePath && method === 'POST' && currentNote) {
      const imageId = imageFinalizePath[1]!;
      const body = request.postDataJSON() as { content: NoteDetail['content'] };
      finalizeBodies.push(body as Record<string, unknown>);
      const key = request.headers()['idempotency-key'] ?? '';
      const expectedVersion = request.headers()['x-expected-version'] ?? '';
      const fingerprint = JSON.stringify(body.content);
      finalizeRequests.push({ key, expectedVersion, content: body.content });
      if (expireNextFinalize) {
        expireNextFinalize = false;
        sessionExpired = true;
        await route.fulfill({ status: 401, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      const previous = finalizeReceipts.get(key);
      if (previous) {
        if (previous.content !== fingerprint || previous.expectedVersion !== expectedVersion) {
          await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
          return;
        }
      } else {
        if (Number(expectedVersion) !== currentNote.version) {
          await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
          return;
        }
        currentNote.content = body.content;
        currentNote.imageCount = countImages(body.content);
        currentNote.version += 1;
        currentNote.updatedAt = time;
        imageLifecycle.set(imageId, 'CLAIMED');
        finalizeReceipts.set(key, {
          content: fingerprint,
          expectedVersion,
          committedVersion: currentNote.version,
        });
      }
      const committedVersion = finalizeReceipts.get(key)!.committedVersion;
      if (failFinalizeResponseOnce) {
        failFinalizeResponseOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ detail: 'The response was lost after commit.' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ committedVersion, note: currentNote }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/remove` && method === 'POST' && currentNote) {
      const body = request.postDataJSON() as { content: NoteDetail['content'] };
      removalBodies.push(body as Record<string, unknown>);
      const key = request.headers()['idempotency-key'] ?? '';
      const expectedVersion = request.headers()['x-expected-version'] ?? '';
      removalRequests.push({ key, expectedVersion, content: body.content });
      const fingerprint = JSON.stringify(body.content);
      const previous = removalReceipts.get(key);
      if (
        previous &&
        (previous.content !== fingerprint || previous.expectedVersion !== expectedVersion)
      ) {
        await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if (!previous && failRemovalAs === 'reject') {
        failRemovalAs = null;
        removalStatuses.push(422);
        await route.fulfill({ status: 422, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if (!previous && failRemovalAs === 'conflict') {
        failRemovalAs = null;
        removalStatuses.push(409);
        await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if (!previous && Number(expectedVersion) !== currentNote.version) {
        removalStatuses.push(409);
        await route.fulfill({ status: 409, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      if (!previous) {
        currentNote.content = body.content;
        currentNote.imageCount = countImages(body.content);
        currentNote.version += 1;
        currentNote.updatedAt = time;
        const receipt = {
          content: fingerprint,
          expectedVersion,
          committedVersion: currentNote.version,
        };
        removalReceipts.set(key, receipt);
        if (failRemovalAs === 'unknown') {
          failRemovalAs = null;
          uncertainRemovalCommitted = true;
          removalStatuses.push(503);
          await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
          return;
        }
      }
      const committedVersion = removalReceipts.get(key)!.committedVersion;
      removalStatuses.push(200);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ committedVersion, note: currentNote }),
      });
      return;
    }
    const imageReadPath = path.match(
      new RegExp(`^/api/v1/notes/${noteId}/images/([^/]+)/(content|thumbnail)$`)
    );
    if (
      imageReadPath &&
      method === 'GET' &&
      currentNote &&
      imageNodes(currentNote.content).some((node) => node.attrs?.fileId === imageReadPath[1])
    ) {
      const imageId = imageReadPath[1]!;
      const variant = imageReadPath[2]!;
      if (variant === 'content') originalReads.push(imageId);
      else thumbnailReads.push(imageId);
      const isInvalidOriginal = variant === 'content' && invalidOriginalReads > 0;
      const isInvalidThumbnail = variant === 'thumbnail' && invalidThumbnailReads > 0;
      if (isInvalidOriginal) invalidOriginalReads -= 1;
      if (isInvalidThumbnail) invalidThumbnailReads -= 1;
      await route.fulfill({
        status: 200,
        contentType: variant === 'content' ? 'image/webp' : 'image/png',
        headers: {
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
          ...(variant === 'content'
            ? { 'content-disposition': 'inline; filename="server-original.webp"' }
            : {}),
        },
        body:
          isInvalidOriginal || isInvalidThumbnail
            ? Buffer.from('not an image')
            : variant === 'content'
              ? imageBytes
              : thumbnailPng,
      });
      return;
    }

    await route.fulfill({ status: 404, contentType: 'application/problem+json', body: '{}' });
  });

  return {
    createBodies,
    prepareBodies,
    transferBodies,
    finalizeBodies,
    finalizeRequests,
    patchBodies,
    removalBodies,
    removalRequests,
    removalStatuses,
    thumbnailReads,
    originalReads,
    noteReads,
    imageFileByName,
    attachmentBodies,
    attachmentTransferBodies,
    attachmentFiles,
    failTransferOnce: () => (failTransferOnce = true),
    failTransferForFilename: (filename: string) => failTransferFileNames.add(filename),
    failFinalizeResponseOnce: () => (failFinalizeResponseOnce = true),
    failNextRemoval: (failure: 'reject' | 'conflict' | 'unknown') => (failRemovalAs = failure),
    wasUncertainRemovalCommitted: () => uncertainRemovalCommitted,
    failNextOriginalDecode: () => (invalidOriginalReads += 1),
    failNextThumbnailDecode: () => (invalidThumbnailReads += 1),
    expireNextFinalize: () => (expireNextFinalize = true),
    userVerificationCount: () => userVerificationCount,
    holdNextImageTransfer: () => (holdImageTransfer = true),
    waitForImageTransfer: () => imageTransferEntered,
    releaseImageTransferResponse: () => {
      releaseImageTransferResponse?.();
      releaseImageTransferResponse = null;
    },
    changeServerDocument: (content: NoteDetail['content']) => {
      if (!currentNote) throw new Error('The Note must exist before its server document changes.');
      currentNote.content = content;
      currentNote.imageCount = countImages(content);
      currentNote.version += 1;
    },
    setUserId: (userId: number) => (currentUserId = userId),
    holdCreateResponse: () => (holdCreate = true),
    waitForCreateRequest: () => createEntered,
    releaseCreateResponse: () => {
      releaseCreateResponse?.();
      releaseCreateResponse = null;
    },
    currentNote: () => currentNote,
  };
}

for (const width of [1440, 768]) {
  test(`mocked API inline-image editor and card flow at ${width}×900 on insecure HTTP`, async ({
    page,
  }, testInfo) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    const api = await installImageApi(page, imageBytes);
    const viewport = { width, height: 900 };
    await page.setViewportSize(viewport);
    const host = nonLoopbackIPv4();
    const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
    await page.goto(`http://${host}:${e2ePort}/notes/new`);

    const capabilities = await page.evaluate(() => ({
      secureContext: window.isSecureContext,
      subtle: typeof window.crypto.subtle,
      randomUUID: typeof window.crypto.randomUUID,
      getRandomValues: typeof window.crypto.getRandomValues,
    }));
    expect(capabilities).toEqual({
      secureContext: false,
      subtle: 'undefined',
      randomUUID: 'undefined',
      getRandomValues: 'function',
    });

    const tagInput = page.getByRole('combobox', { name: 'Add tags' });
    await tagInput.fill('Res');
    await page.getByRole('option', { name: 'Research' }).click();
    const editor = page.getByLabel('Note content editor');
    await editor.click();
    await page.keyboard.type('Image note body');
    await page.getByRole('button', { name: 'Insert image' }).click();
    const editorBeforeCreation = await editor.elementHandle();

    api.failTransferOnce();
    api.failFinalizeResponseOnce();
    api.holdCreateResponse();
    await page.getByLabel('Choose inline images').setInputFiles({
      name: 'inline-proof.webp',
      mimeType: '',
      buffer: imageBytes,
    });
    await api.waitForCreateRequest();
    await expect(page.locator('[data-note-image-placeholder]')).toHaveCount(1);
    await expect(page.locator('[data-note-image-placeholder]')).toContainText('inline-proof.webp');
    api.releaseCreateResponse();
    const uploads = page.getByRole('region', { name: 'Inline image uploads' });
    const imagePlaceholder = page.locator('[data-note-image-placeholder]');
    await expect(
      imagePlaceholder.getByRole('button', { name: 'Retry image upload' })
    ).toBeVisible();
    await expect(page.locator('[data-note-image-placeholder]')).toHaveCount(1);
    expect(api.transferBodies).toEqual([imageBytes]);
    expect(api.finalizeBodies).toHaveLength(0);

    await imagePlaceholder.getByRole('button', { name: 'Retry image upload' }).click();
    await expect(uploads.getByText('Checking save status')).toBeVisible();
    await imagePlaceholder.getByRole('button', { name: 'Retry image upload' }).click();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    const editorAfterCreation = await page.getByLabel('Note content editor').elementHandle();
    expect(
      await editorAfterCreation?.evaluate(
        (current, previous) => current === previous,
        editorBeforeCreation
      )
    ).toBe(true);
    await expect.poll(() => api.originalReads.length).toBe(1);
    await expect(page.locator('[data-note-image] img')).toBeVisible();
    await expect(page.locator('[data-note-image] img')).toHaveAttribute('src', /blob:/);
    expect(api.createBodies).toHaveLength(1);
    expect(api.createBodies[0]).toMatchObject({
      title: null,
      tags: [{ id: tag.id }],
      creationIntent: 'FILE_FIRST',
    });
    expect(api.prepareBodies[0]).toMatchObject({
      originalFilename: 'inline-proof.webp',
      declaredContentType: 'image/webp',
      expectedSize: imageBytes.byteLength,
      expectedSha256: createHash('sha256').update(imageBytes).digest('hex'),
    });
    expect(api.transferBodies).toEqual([imageBytes, imageBytes]);
    expect(api.finalizeBodies).toHaveLength(2);
    expect(api.finalizeRequests).toHaveLength(2);
    expect(api.finalizeRequests[1]).toEqual(api.finalizeRequests[0]);
    expect(api.finalizeBodies[1]).toEqual(api.finalizeBodies[0]);
    const finalizedImages = imageNodes(api.finalizeBodies[0]!.content);
    expect(finalizedImages).toHaveLength(1);
    expect(finalizedImages[0]).toMatchObject({
      type: 'image',
      attrs: { fileId },
    });
    expect(finalizedImages[0]!.attrs?.alt ?? null).toBeNull();
    expect(JSON.stringify(api.finalizeBodies[0]!.content)).toContain('Image note body');
    expect(api.originalReads).toContain(fileId);

    await page.getByRole('textbox', { name: 'Note title' }).fill('Inline image proof');
    await expect.poll(() => api.patchBodies.length).toBe(1);
    await page.getByText('Edit image description', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Image description' }).fill('Research chart');
    await page.getByRole('button', { name: 'Save description' }).click();
    await expect.poll(() => api.patchBodies.length).toBe(2);
    expect(imageNodes(api.patchBodies[1]!.content)[0]!.attrs).toEqual({
      fileId,
      alt: 'Research chart',
    });
    await page
      .getByLabel('Note content editor')
      .locator('p')
      .last()
      .click({
        position: { x: 4, y: 4 },
      });
    await page.keyboard.press('End');
    expect(
      await pasteImageReference(page, {
        ownerId: 79,
        noteId: String(noteId),
        fileId,
        alt: 'Research chart',
      })
    ).toBe(true);
    await expect.poll(() => api.patchBodies.length).toBe(3);
    expect(imageNodes(api.patchBodies[2]!.content)).toHaveLength(2);
    expect(api.originalReads).toEqual([fileId]);
    await page
      .getByLabel('Note content editor')
      .locator('p')
      .last()
      .click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('End');
    expect(
      await pasteImageReference(page, {
        ownerId: 79,
        noteId: String(noteId),
        fileId,
        alt: 'Research chart',
      })
    ).toBe(true);
    await expect.poll(() => api.patchBodies.length).toBe(4);
    expect(imageNodes(api.patchBodies[3]!.content)).toHaveLength(3);
    expect(
      await pasteImageReference(page, {
        ownerId: 99,
        noteId: String(noteId),
        fileId,
        alt: 'Foreign image',
      })
    ).toBe(false);
    await expect(page.locator('[data-note-image]')).toHaveCount(3);
    expect(api.patchBodies).toHaveLength(4);
    const copied = await dispatchImageClipboardEvent(page, 'copy');
    expect(copied.internalReference, JSON.stringify(copied)).not.toBe('');
    expect(JSON.parse(copied.internalReference)).toMatchObject({
      version: 1,
      ownerId: 79,
      noteId: String(noteId),
    });
    const cut = await dispatchImageClipboardEvent(page, 'cut');
    expect(cut.prevented).toBe(true);
    expect(cut.imageCount).toBe(3);
    await page.screenshot({
      path: testInfo.outputPath(`inline-images-${width}x900-editor.png`),
      animations: 'disabled',
    });

    await page.getByRole('button', { name: 'Back to Notes' }).click();
    await expect(page.getByRole('heading', { name: 'Inline image proof' })).toBeVisible();
    const cardImages = page.locator('article[data-note-row] img[alt="Research chart"]');
    await expect(cardImages).toHaveCount(2);
    await expect(cardImages.first()).toBeVisible();
    await expect(cardImages.nth(1)).toBeVisible();
    await expect(page.getByLabel('3 inline images')).toBeVisible();
    await expect.poll(() => api.thumbnailReads.length).toBe(1);
    await page.screenshot({
      path: testInfo.outputPath(`inline-images-${width}x900-card.png`),
      animations: 'disabled',
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );

    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Notes list' })).toBeVisible();
    await expect.poll(() => api.thumbnailReads.length).toBe(1);

    await page.goto(`http://${host}:${e2ePort}/notes/${noteId}`);
    const removeButtons = page.getByRole('button', {
      name: 'Remove inline image: Research chart',
    });
    await expect(removeButtons).toHaveCount(3);
    await expect(removeButtons.first()).toBeVisible();
    await expect(removeButtons.nth(1)).toBeVisible();
    await removeButtons.first().click();
    const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect(await confirmation.evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect(confirmation.getByRole('button', { name: 'Confirm removal' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`inline-images-${width}x900-remove-dialog.png`),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator('[data-note-image]')).toHaveCount(3);

    await removeButtons.first().click();
    await expect(confirmation).toContainText(
      'The image stays attached to this Note because another occurrence remains.'
    );
    await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
    await expect.poll(() => api.removalBodies.length).toBe(1);
    expect(imageNodes(api.removalBodies[0]!.content)).toHaveLength(2);
    await expect(page.locator('[data-note-image]')).toHaveCount(2);
    expect(api.originalReads).toEqual([fileId, fileId]);

    await removeButtons.first().click();
    await expect(confirmation).toContainText(
      'The image stays attached to this Note because another occurrence remains.'
    );
    await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
    await expect(page.locator('[data-note-image]')).toHaveCount(1);
    expect(imageNodes(api.removalBodies[1]!.content)).toHaveLength(1);

    await removeButtons.first().click();
    await expect(confirmation).toContainText(
      'Removing the last occurrence schedules the image file for cleanup.'
    );
    await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
    await expect(page.locator('[data-note-image]')).toHaveCount(0);
    expect(api.removalBodies).toHaveLength(3);
    expect(imageNodes(api.removalBodies[2]!.content)).toHaveLength(0);
    expect(JSON.stringify(api.currentNote()?.content)).toContain('Image note body');
    expect(api.originalReads).toEqual([fileId, fileId]);
    expect(api.thumbnailReads).toEqual([fileId]);

    await page.getByLabel('Note content editor').click();
    await page.keyboard.press('End');
    expect(await pasteImageBytesWithText(page, imageBytes)).toBe(true);
    await expect(page.locator('[data-note-image-placeholder]')).toContainText(
      'clipboard-proof.webp'
    );
    await expect.poll(() => api.prepareBodies.length).toBe(2);
    await expect.poll(() => api.finalizeBodies.length).toBe(3);
    await expect(page.getByLabel('Note content editor')).toContainText('Clipboard caption');
    expect(JSON.stringify(api.currentNote()?.content)).toContain('Clipboard caption');
    expect(countImages(api.currentNote()?.content)).toBe(1);

    const duplicateImageId = api.imageFileByName.get('clipboard-proof.webp')!;
    const patchCountBeforeDuplicate = api.patchBodies.length;
    await page
      .getByLabel('Note content editor')
      .locator('p')
      .last()
      .click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('End');
    expect(
      await pasteImageReference(page, {
        ownerId: 79,
        noteId: String(noteId),
        fileId: duplicateImageId,
        alt: 'Clipboard image duplicate',
      })
    ).toBe(true);
    await expect(page.locator('[data-note-image]')).toHaveCount(2);
    await expect.poll(() => api.currentNote()?.imageCount).toBe(2);
    expect(imageNodes(api.patchBodies.at(-1)?.content).map((node) => node.attrs?.fileId)).toEqual([
      duplicateImageId,
      duplicateImageId,
    ]);
    expect(api.patchBodies.length).toBeGreaterThan(patchCountBeforeDuplicate);

    await page.getByLabel('Choose note files').setInputFiles({
      name: 'archive-proof.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 archive proof'),
    });
    await expect.poll(() => api.attachmentFiles.length).toBe(1);
    expect(api.currentNote()).toMatchObject({ tags: [tag], attachmentCount: 1, imageCount: 2 });

    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    expect(api.currentNote()?.archivedAt).toBe(time);
    expect(countImages(api.currentNote()?.content)).toBe(2);

    await page.getByRole('button', { name: 'More actions for Inline image proof' }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
    const trashDialog = page.getByRole('alertdialog', { name: 'Move note to Trash?' });
    await trashDialog.getByRole('button', { name: 'Move to Trash' }).click();
    await expect(page).toHaveURL(/\/notes$/);
    await expect(page.getByRole('region', { name: 'Note updates' })).toContainText(
      `Note ${noteId} moved to Trash`
    );
    expect(api.currentNote()).toBeNull();
    expect(await page.locator('img[src^="blob:"]').count()).toBe(0);
    const deniedReads = await page.evaluate(
      async ({ currentNoteId, currentFileId }) => {
        const paths = ['content', 'thumbnail'].map(
          (variant) => `/api/v1/notes/${currentNoteId}/images/${currentFileId}/${variant}`
        );
        const responses = await Promise.all(
          paths.map((path) => fetch(path, { cache: 'no-store' }))
        );
        return responses.map((response) => ({
          status: response.status,
          contentType: response.headers.get('content-type'),
        }));
      },
      { currentNoteId: noteId, currentFileId: duplicateImageId }
    );
    expect(deniedReads).toEqual([
      { status: 404, contentType: 'application/problem+json' },
      { status: 404, contentType: 'application/problem+json' },
    ]);
    expect(api.thumbnailReads).toHaveLength(1);
    await page.getByRole('button', { name: `Undo Note ${noteId} delete` }).click();
    await expect(page.getByRole('link', { name: /^Inline image proof/ })).toBeVisible();
    expect(api.currentNote()?.archivedAt).toBe(time);
    expect(api.currentNote()?.content).not.toBeNull();
    expect(countImages(api.currentNote()?.content)).toBe(2);
    expect(api.currentNote()).toMatchObject({ tags: [tag], attachmentCount: 1, imageCount: 2 });
    expect(imageNodes(api.currentNote()?.content).map((node) => node.attrs?.fileId)).toEqual([
      duplicateImageId,
      duplicateImageId,
    ]);
    await page.getByRole('link', { name: /^Inline image proof/ }).click();
    await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
    await page.getByRole('button', { name: 'Restore from Archive' }).click();
    await expect(page.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
    expect(api.currentNote()?.archivedAt).toBeNull();
    expect(await readImageContent(page, noteId, duplicateImageId)).toEqual({
      status: 200,
      bytes: imageBytes.length,
    });
    expect(api.originalReads.at(-1)).toBe(duplicateImageId);
    await page.getByRole('button', { name: 'Back to Notes' }).click();
    await expect(page.getByRole('link', { name: /^Inline image proof/ })).toBeVisible();
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect.poll(() => api.thumbnailReads.length).toBeGreaterThan(1);
  });
}

async function openMobileNewImageNote(page: Page): Promise<void> {
  const host = nonLoopbackIPv4();
  const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
  await page.goto(`http://${host}:${e2ePort}/notes/new`);
  await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue('');
  await expect(page.getByLabel('Note content editor', { exact: true })).toHaveText('');
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(viewport).toEqual({ width: 390, height: 844 });
}

async function clickEditorAndMoveCaretToEnd(
  page: Page,
  editor: Locator,
  selectedImage?: Locator
): Promise<void> {
  await editor.click();
  if (selectedImage) {
    await expect(
      editor.locator('.node-image.ProseMirror-selectednode').filter({ has: selectedImage })
    ).toHaveCount(1);
  }

  await page.keyboard.press('Control+End');
  await expect(editor.locator('.ProseMirror-selectednode')).toHaveCount(0);
  await expect
    .poll(() =>
      editor.evaluate((element) => {
        const lastParagraph = element.querySelector(':scope > p:last-of-type');
        const selection = window.getSelection();
        return Boolean(
          lastParagraph && selection?.isCollapsed && selection.anchorNode === lastParagraph
        );
      })
    )
    .toBe(true);
}

async function chooseMobileInlineImage(
  page: Page,
  filename: string,
  imageBytes: Buffer,
  interaction: 'keyboard' | 'touch'
): Promise<void> {
  const insertImage = page.getByRole('button', { name: 'Insert image', exact: true });
  await expect(insertImage).toBeVisible();
  const chooserPromise = page.waitForEvent('filechooser');
  if (interaction === 'touch') {
    await insertImage.tap();
  } else {
    await insertImage.focus();
    await expect(insertImage).toBeFocused();
    await page.keyboard.press('Enter');
  }
  const chooser = await chooserPromise;
  expect(await chooser.element().getAttribute('aria-label')).toBe('Choose inline images');
  await chooser.setFiles({ name: filename, mimeType: 'image/webp', buffer: imageBytes });
}

async function expectMobileNoteHasNoHorizontalOverflow(page: Page): Promise<void> {
  const geometry = await page.evaluate(() => {
    const main = document.querySelector('main');
    return {
      viewportWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      mainClientWidth: main?.clientWidth ?? null,
      mainScrollWidth: main?.scrollWidth ?? null,
    };
  });
  expect(geometry.viewportWidth).toBe(390);
  expect(geometry.documentScrollWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  expect(geometry.mainClientWidth).not.toBeNull();
  expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth ?? 0);
}

test.describe('Issue 100 390x844 touch-emulated inline image recovery', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test(
    '390px first-image upload exposes progress and a keyboard cancel action',
    { tag: ['@AC-100.9'] },
    async ({ page }) => {
      const imageBytes = await readFile(
        new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
      );
      const api = await installImageApi(page, imageBytes);
      api.holdNextImageTransfer();
      await openMobileNewImageNote(page);
      await chooseMobileInlineImage(page, 'mobile-progress.webp', imageBytes, 'touch');
      await api.waitForImageTransfer();
      await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));

      const placeholder = page.locator('[data-note-image-placeholder]');
      await expect(placeholder).toHaveAttribute(
        'aria-label',
        'Inline image upload: mobile-progress.webp'
      );
      await expect(placeholder.locator('progress')).toHaveAttribute(
        'aria-label',
        'Uploading mobile-progress.webp'
      );
      await expect(
        placeholder.getByRole('button', { name: 'Cancel image upload', exact: true })
      ).toBeVisible();
      await expectMobileNoteHasNoHorizontalOverflow(page);

      const cancelUpload = placeholder.getByRole('button', {
        name: 'Cancel image upload',
        exact: true,
      });
      await cancelUpload.focus();
      await expect(cancelUpload).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(placeholder).toHaveCount(0);
      api.releaseImageTransferResponse();
      await expect.poll(() => api.finalizeBodies.length).toBe(0);
      expect(api.createBodies).toHaveLength(1);
      expect(api.createBodies[0]).toMatchObject({ title: null, creationIntent: 'FILE_FIRST' });
      expect(api.transferBodies).toEqual([imageBytes]);
    }
  );

  test(
    '390px first-image recovery retries uncertain upload and removal without overflow',
    { tag: ['@AC-100.9'] },
    async ({ page }) => {
      const imageBytes = await readFile(
        new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
      );
      const api = await installImageApi(page, imageBytes);
      api.failTransferOnce();
      api.failFinalizeResponseOnce();
      api.holdCreateResponse();
      await openMobileNewImageNote(page);
      const editor = page.getByLabel('Note content editor', { exact: true });
      const editorBeforeCreation = await editor.elementHandle();
      await chooseMobileInlineImage(page, 'mobile-recovery.webp', imageBytes, 'keyboard');
      await api.waitForCreateRequest();
      await expect(page.locator('[data-note-image-placeholder]')).toContainText(
        'mobile-recovery.webp'
      );
      api.releaseCreateResponse();

      await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
      const uploads = page.getByRole('region', { name: 'Inline image uploads', exact: true });
      const placeholder = page.locator('[data-note-image-placeholder]');
      const retryUpload = placeholder.getByRole('button', {
        name: 'Retry image upload',
        exact: true,
      });
      await expect(retryUpload).toBeVisible();
      await expectMobileNoteHasNoHorizontalOverflow(page);
      await retryUpload.focus();
      await expect(retryUpload).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(placeholder.getByRole('status')).toContainText('Checking image status');
      await expect(uploads.getByText('Checking save status', { exact: true })).toBeVisible();
      await retryUpload.click();

      await expect(page.locator('[data-note-image] img')).toBeVisible();
      const editorAfterCreation = await page
        .getByLabel('Note content editor', { exact: true })
        .elementHandle();
      expect(
        await editorAfterCreation?.evaluate(
          (current, previous) => current === previous,
          editorBeforeCreation
        )
      ).toBe(true);
      expect(api.createBodies).toHaveLength(1);
      expect(api.createBodies[0]).toMatchObject({ title: null, creationIntent: 'FILE_FIRST' });
      expect(api.transferBodies).toEqual([imageBytes, imageBytes]);
      expect(api.finalizeRequests).toHaveLength(2);
      expect(api.finalizeRequests[1]).toEqual(api.finalizeRequests[0]);
      expect(api.finalizeBodies[1]).toEqual(api.finalizeBodies[0]);
      await expectMobileNoteHasNoHorizontalOverflow(page);

      const imageNode = page.locator('[data-note-image]');
      await imageNode.click();
      await page.keyboard.press('Delete');
      const confirmation = page.getByRole('alertdialog', {
        name: 'Remove inline image?',
        exact: true,
      });
      await expect(confirmation).toBeVisible();
      const cancelRemoval = confirmation.getByRole('button', { name: 'Cancel', exact: true });
      await expect(cancelRemoval).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(confirmation).toHaveCount(0);
      await expect(imageNode).toBeVisible();

      api.failNextRemoval('reject');
      await imageNode.click();
      await page.keyboard.press('Delete');
      await expect(confirmation).toBeVisible();
      const confirmRemoval = confirmation.getByRole('button', {
        name: 'Confirm removal',
        exact: true,
      });
      await confirmRemoval.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert')).toContainText('result is unknown');
      const retryRemoval = page.getByRole('button', { name: 'Retry image removal', exact: true });
      await expect(retryRemoval).toBeVisible();
      await expectMobileNoteHasNoHorizontalOverflow(page);
      await retryRemoval.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-note-image]')).toHaveCount(0);
      expect(api.removalRequests).toHaveLength(2);
      expect(api.removalRequests[1]).toEqual(api.removalRequests[0]);
      await expectMobileNoteHasNoHorizontalOverflow(page);
    }
  );
});

test('mocked API archive, trash, and restore preserve an image-only Note', async ({ page }) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes, 'image-only.webp', '');
  const imageOnlyFileId = api.imageFileByName.get('image-only.webp')!;

  await page.getByRole('textbox', { name: 'Note title' }).fill('Image-only proof');
  await expect.poll(() => api.patchBodies.length).toBe(1);
  expect(imageNodes(api.currentNote()?.content)).toHaveLength(1);
  expect(textContent(api.currentNote()?.content)).toBe('');
  expect(api.currentNote()).toMatchObject({ tags: [], attachmentCount: 0, imageCount: 1 });

  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
  expect(api.currentNote()?.archivedAt).toBe(time);
  await page.getByRole('button', { name: 'More actions for Image-only proof' }).click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  const trashDialog = page.getByRole('alertdialog', { name: 'Move note to Trash?' });
  await trashDialog.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  expect(api.currentNote()).toBeNull();
  expect(await page.locator('img[src^="blob:"]').count()).toBe(0);

  const deniedReads = await page.evaluate(
    async ({ currentNoteId, currentFileId }) => {
      const paths = ['content', 'thumbnail'].map(
        (variant) => `/api/v1/notes/${currentNoteId}/images/${currentFileId}/${variant}`
      );
      const responses = await Promise.all(paths.map((path) => fetch(path, { cache: 'no-store' })));
      return responses.map((response) => ({
        status: response.status,
        contentType: response.headers.get('content-type'),
      }));
    },
    { currentNoteId: noteId, currentFileId: imageOnlyFileId }
  );
  expect(deniedReads).toEqual([
    { status: 404, contentType: 'application/problem+json' },
    { status: 404, contentType: 'application/problem+json' },
  ]);

  await page.getByRole('button', { name: `Undo Note ${noteId} delete` }).click();
  await expect(page.getByRole('link', { name: /^Image-only proof/ })).toBeVisible();
  expect(api.currentNote()?.archivedAt).toBe(time);
  expect(api.currentNote()).toMatchObject({ tags: [], attachmentCount: 0, imageCount: 1 });
  expect(imageNodes(api.currentNote()?.content).map((node) => node.attrs?.fileId)).toEqual([
    imageOnlyFileId,
  ]);
  await page.getByRole('link', { name: /^Image-only proof/ }).click();
  await expect(page.getByRole('button', { name: 'Restore from Archive' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore from Archive' }).click();
  expect(api.currentNote()?.archivedAt).toBeNull();
  expect(imageNodes(api.currentNote()?.content)).toHaveLength(1);
  expect(await readImageContent(page, noteId, imageOnlyFileId)).toEqual({
    status: 200,
    bytes: imageBytes.length,
  });
  expect(api.originalReads.at(-1)).toBe(imageOnlyFileId);
});

test(
  'four-image retry releases shared upload permits for a concurrent attachment',
  { tag: ['@AC-79.2'] },
  async ({ page }) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    const api = await createNoteWithImage(page, imageBytes);
    api.failTransferForFilename('image-A.webp');
    const editor = page.getByLabel('Note content editor');
    await clickEditorAndMoveCaretToEnd(page, editor, page.locator('[data-note-image]'));
    await page.getByRole('button', { name: 'Insert image' }).click();
    await page.getByLabel('Choose inline images').setInputFiles(
      ['image-A.webp', 'image-B.webp', 'image-C.webp', 'image-D.webp'].map((name) => ({
        name,
        mimeType: 'image/webp',
        buffer: imageBytes,
      }))
    );

    const placeholders = page.locator('[data-note-image-placeholder]');
    await expect(placeholders).toHaveCount(4);
    const failedA = placeholders.filter({ hasText: 'image-A.webp' });
    await expect(failedA.getByRole('button', { name: 'Retry image upload' })).toBeVisible();
    await expect.poll(() => api.transferBodies.length).toBe(5);
    await page.getByLabel('Choose note files').setInputFiles({
      name: 'concurrent.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 concurrent upload'),
    });
    await expect.poll(() => api.attachmentTransferBodies.length).toBe(1);
    await expect.poll(() => api.attachmentFiles.length).toBe(1);
    expect(api.finalizeBodies).toHaveLength(1);

    await failedA.getByRole('button', { name: 'Retry image upload' }).click();
    await expect.poll(() => api.finalizeBodies.length).toBe(5);
    await expect(placeholders).toHaveCount(0);
    expect(api.transferBodies).toHaveLength(6);
    expect(
      api.finalizeBodies.map((body) => imageNodes(body.content).map((node) => node.attrs?.fileId))
    ).toEqual([
      [api.imageFileByName.get('browser-proof.webp')],
      [api.imageFileByName.get('browser-proof.webp'), api.imageFileByName.get('image-A.webp')],
      [
        api.imageFileByName.get('browser-proof.webp'),
        api.imageFileByName.get('image-A.webp'),
        api.imageFileByName.get('image-B.webp'),
      ],
      [
        api.imageFileByName.get('browser-proof.webp'),
        api.imageFileByName.get('image-A.webp'),
        api.imageFileByName.get('image-B.webp'),
        api.imageFileByName.get('image-C.webp'),
      ],
      [
        api.imageFileByName.get('browser-proof.webp'),
        api.imageFileByName.get('image-A.webp'),
        api.imageFileByName.get('image-B.webp'),
        api.imageFileByName.get('image-C.webp'),
        api.imageFileByName.get('image-D.webp'),
      ],
    ]);
  }
);

test('mapped image upload progress exposes a working Cancel action', async ({ page }) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createSavedTextNote(page, imageBytes);
  api.holdNextImageTransfer();
  await clickEditorAndMoveCaretToEnd(page, page.getByLabel('Note content editor'));
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.getByLabel('Choose inline images').setInputFiles({
    name: 'cancel-upload.webp',
    mimeType: 'image/webp',
    buffer: imageBytes,
  });
  await api.waitForImageTransfer();

  const placeholder = page.locator('[data-note-image-placeholder]');
  await expect(placeholder).toHaveAttribute(
    'aria-label',
    'Inline image upload: cancel-upload.webp'
  );
  await expect(placeholder.locator('progress')).toHaveAttribute(
    'aria-label',
    'Uploading cancel-upload.webp'
  );
  await placeholder.getByRole('button', { name: 'Cancel image upload' }).click();
  await expect(placeholder).toHaveCount(0);
  api.releaseImageTransferResponse();
  await expect.poll(() => api.finalizeBodies.length).toBe(0);
});

test('a non-conflict image removal error remains uncertain and retries the same operation', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  api.failNextRemoval('reject');
  await page.getByRole('button', { name: /Remove inline image/ }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
  await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(page.getByRole('alert')).toContainText('result is unknown');
  await expect(page.getByRole('button', { name: 'Retry image removal' })).toBeVisible();
  await expect(page.locator('[data-note-image]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Retry image removal' }).click();
  await expect(page.locator('[data-note-image]')).toHaveCount(0);
  expect(api.removalRequests).toHaveLength(2);
  expect(api.removalRequests[1]).toEqual(api.removalRequests[0]);
});

test('an uncertain image removal replays the exact operation before applying it', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  api.failNextRemoval('unknown');
  await page.getByRole('button', { name: /Remove inline image/ }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
  await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(page.getByRole('alert')).toContainText('result is unknown');
  await expect(page.getByRole('button', { name: 'Retry image removal' })).toBeVisible();
  await expect(page.locator('[data-note-image]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Retry image removal' }).click();
  await expect(page.locator('[data-note-image]')).toHaveCount(0);
  expect(api.wasUncertainRemovalCommitted()).toBe(true);
  expect(api.removalRequests).toHaveLength(2);
  expect(api.removalRequests[1]).toEqual(api.removalRequests[0]);
});

test('a removal conflict loads the authoritative document without another removal prompt', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  const patchesBeforeConflict = api.patchBodies.length;
  const serverContent = {
    type: 'doc' as const,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Server version without image' }] },
    ],
  };
  api.changeServerDocument(serverContent);
  api.failNextRemoval('conflict');

  await page.getByRole('button', { name: /Remove inline image/ }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
  await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
  await expect.poll(() => api.removalStatuses.length).toBe(1);
  expect(api.removalStatuses).toEqual([409]);
  expect(api.currentNote()?.content).toEqual(serverContent);
  expect(api.patchBodies).toHaveLength(patchesBeforeConflict);
  await expect(page.getByRole('region', { name: 'Version conflict' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep my version' })).toBeDisabled();
  await expect(page.getByLabel('Note content editor')).toContainText('Browser recovery note');
  await expect(page.locator('[data-note-image]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Load latest version' }).click();
  const loadConfirmation = page.getByRole('dialog', { name: 'Load the latest version?' });
  const noteReadsBeforeLoad = api.noteReads.length;
  await loadConfirmation.getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => api.noteReads.length).toBe(noteReadsBeforeLoad + 1);
  expect(api.noteReads.at(-1)?.content).toEqual(serverContent);
  await expect(page.getByLabel('Note content editor')).toContainText(
    'Server version without image'
  );
  await expect(page.locator('[data-note-image]')).toHaveCount(0);
  expect(api.removalRequests).toHaveLength(1);
  expect(imageNodes(api.currentNote()?.content)).toHaveLength(0);
});

test('browser copy, image paste, cut fallback, drop, and text history stay truthful', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  const editor = page.getByLabel('Note content editor');
  const textParagraph = editor.locator('p').filter({ hasText: 'Browser recovery note' }).last();
  await textParagraph.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' editable');
  await expect.poll(() => api.patchBodies.length).toBe(1);
  await page.keyboard.press('Control+z');
  await expect(editor).not.toContainText('editable');
  await page.keyboard.press('Control+Shift+z');
  await expect(editor).toContainText('editable');

  const copied = await dispatchImageClipboardEvent(page, 'copy');
  expect(JSON.parse(copied.internalReference)).toMatchObject({
    ownerId: 79,
    noteId: String(noteId),
  });
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      editor.evaluate((element) => {
        const editorInstance = (
          element as HTMLElement & { editor?: { state?: { selection?: { empty?: boolean } } } }
        ).editor;
        return editorInstance?.state?.selection?.empty ?? false;
      })
    )
    .toBe(true);
  expect(await pasteCopiedImageReference(page, copied.internalReference)).toBe(true);
  await expect(page.locator('[data-note-image]')).toHaveCount(2);
  expect((await editor.innerText()).match(/Browser recovery note/g)).toHaveLength(2);
  const cut = await dispatchImageClipboardEvent(page, 'cut');
  expect(cut.prevented).toBe(true);
  await expect(page.getByText(/Inline images cannot be cut/)).toBeVisible();
  await expect(page.locator('[data-note-image]')).toHaveCount(2);

  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  const drop = await dropImageBytes(page, imageBytes);
  expect(drop, `synthetic drop state: ${JSON.stringify(drop)}`).toMatchObject({
    defaultPrevented: true,
    fileCount: 1,
    itemCount: 1,
  });
  await expect.poll(() => api.prepareBodies.length).toBe(2);
  await expect.poll(() => api.finalizeBodies.length).toBe(2);
  await expect(page.locator('[data-note-image]')).toHaveCount(3);
  await page.keyboard.press('Control+z');
  await expect(page.locator('[data-note-image]')).toHaveCount(3);
});

test('a decode failure exposes a retry and the safe server filename remains the alt fallback', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createSavedTextNote(page, imageBytes);
  api.failNextOriginalDecode();
  const editor = page.getByLabel('Note content editor');
  await editor.click();
  await page.getByRole('button', { name: 'Insert image' }).click();
  await page.getByLabel('Choose inline images').setInputFiles({
    name: 'safe-fallback.webp',
    mimeType: 'image/webp',
    buffer: imageBytes,
  });
  await expect(page.locator('[data-note-image]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Retry image' })).toBeVisible();
  await expect(page.locator('[data-note-image]')).toContainText('This image is unavailable.');
  await page.getByRole('button', { name: 'Retry image' }).click();
  await expect(page.locator('[data-note-image] img')).toBeVisible();
  await expect(page.locator('[data-note-image] img')).toHaveAttribute(
    'alt',
    'server-original.webp'
  );
  expect(api.originalReads).toHaveLength(2);
});

test('a malformed thumbnail response falls back without fetching the original image', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  const originalImage = page.locator('[data-note-image] img').first();
  await expect(originalImage).toBeVisible();
  await expect
    .poll(() =>
      originalImage.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
    )
    .toBe(true);
  const originalReadCount = api.originalReads.length;
  api.failNextThumbnailDecode();

  await page.getByRole('button', { name: 'Back to Notes' }).click();
  const thumbnail = page.locator('[data-note-image-thumbnail]').first();
  await expect.poll(() => api.thumbnailReads.length).toBe(1);
  await expect(thumbnail).toContainText('Image preview unavailable');
  await expect(thumbnail.locator('img')).toHaveCount(0);
  await expect(thumbnail.locator('button, a')).toHaveCount(0);
  expect(api.originalReads).toHaveLength(originalReadCount);
});

test('Backspace and Delete confirm all affected image references before removing a selection', async ({
  page,
}) => {
  const imageBytes = await readFile(
    new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
  );
  const api = await createNoteWithImage(page, imageBytes);
  await page
    .getByLabel('Note content editor')
    .locator('p')
    .last()
    .click({ position: { x: 4, y: 4 } });
  await page.keyboard.press('End');
  expect(
    await pasteImageReference(page, {
      ownerId: 79,
      noteId: String(noteId),
      fileId: api.imageFileByName.get('browser-proof.webp')!,
      alt: 'Browser proof',
    })
  ).toBe(true);
  await expect(page.locator('[data-note-image]')).toHaveCount(2);
  const editor = page.getByLabel('Note content editor');
  await editor.locator('p').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  const confirmation = page.getByRole('alertdialog', { name: 'Remove inline images?' });
  await expect(confirmation).toContainText('This change removes 2 image occurrences');
  await expect(confirmation).toContainText('Selected text will also be removed.');
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('[data-note-image]')).toHaveCount(2);

  await editor.locator('p').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(page.locator('[data-note-image]')).toHaveCount(0);
  expect(api.removalBodies).toHaveLength(1);
  expect(imageNodes(api.removalBodies[0]!.content)).toHaveLength(0);
});

for (const width of [1440, 768]) {
  test(`same-user session resume replays the exact image operation at ${width}×900`, async ({
    page,
  }) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    const api = await installImageApi(page, imageBytes);
    await expireSessionDuringImageCommit(page, api, imageBytes, width);
    const firstRequest = api.finalizeRequests[0];
    const firstBody = api.finalizeBodies[0];
    await signInAndOpenNotes(page, 79);
    await page.getByRole('link', { name: 'Resume unsaved note' }).click();

    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(page.locator('[data-note-image]')).toHaveCount(1);
    await expect.poll(() => api.finalizeRequests.length).toBe(2);
    expect(api.finalizeRequests[1]).toEqual(firstRequest);
    expect(api.finalizeBodies[1]).toEqual(firstBody);
    expect(imageNodes(api.currentNote()?.content)).toHaveLength(1);
  });

  test(`a different verified owner cannot resume image recovery at ${width}×900`, async ({
    page,
  }) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    const api = await installImageApi(page, imageBytes);
    await expireSessionDuringImageCommit(page, api, imageBytes, width);
    api.setUserId(80);

    await signInAndOpenNotes(page, 80);
    await expect(page.getByRole('link', { name: 'Resume unsaved note' })).toHaveCount(0);
    await page.goto(
      `http://${nonLoopbackIPv4()}:${process.env.PLAYWRIGHT_PORT ?? '5174'}/notes/${noteId}`
    );

    await expect(page.getByRole('heading', { name: 'Note unavailable' })).toBeVisible();
    await expect(page.locator('[data-note-image]')).toHaveCount(0);
    expect(api.finalizeRequests).toHaveLength(1);
    expect(api.originalReads).toHaveLength(0);
  });

  test(`in-app navigation guard keeps unsaved note text at ${width}×900`, async ({ page }) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    await createSavedTextNote(page, imageBytes);
    await page.setViewportSize({ width, height: 900 });
    const editor = page.getByLabel('Note content editor');
    await editor.click();
    await page.keyboard.type('Keep this unsaved browser text');

    await page.getByRole('button', { name: 'Back to Notes' }).click();
    const guard = page.getByRole('dialog');
    await expect(guard).toContainText('Your note has unsaved changes');
    await guard.getByRole('button', { name: 'Stay' }).click();

    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(editor).toContainText('Keep this unsaved browser text');
  });

  test(`beforeunload guard keeps the editor open at ${width}×900`, async ({ page }) => {
    const imageBytes = await readFile(
      new URL('../../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
    );
    await createSavedTextNote(page, imageBytes);
    await page.setViewportSize({ width, height: 900 });
    const editor = page.getByLabel('Note content editor');
    await editor.click();
    await page.keyboard.type('Unsaved unload protection text');
    await expect(editor).toContainText('Unsaved unload protection text');

    const dialogPromise = page.waitForEvent('dialog');
    await page.evaluate(() => window.setTimeout(() => window.location.reload(), 0));
    const dialog = await dialogPromise;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();

    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(editor).toContainText('Unsaved unload protection text');
  });
}
