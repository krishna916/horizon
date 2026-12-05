import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { expect, test, type Page, type Route } from '@playwright/test';

const noteId = 79;
const fileId = 'b7f95247-ae43-4826-961e-25b6a35b8c73';
const tag = { id: 79, name: 'Research' };
const time = '2026-12-05T12:00:00Z';
const thumbnailPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=',
  'base64'
);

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

async function installImageApi(page: Page, imageBytes: Buffer) {
  const createBodies: Array<Record<string, unknown>> = [];
  const prepareBodies: Array<Record<string, unknown>> = [];
  const transferBodies: Buffer[] = [];
  const finalizeBodies: Array<Record<string, unknown>> = [];
  const patchBodies: Array<Record<string, unknown>> = [];
  const removalBodies: Array<Record<string, unknown>> = [];
  const thumbnailReads: string[] = [];
  const originalReads: string[] = [];
  let currentNote: NoteDetail | null = null;
  let lifecycle: 'PREPARED' | 'VERIFIED' | 'CLAIMED' = 'PREPARED';
  let failTransferOnce = false;
  let holdCreate = false;
  let resolveCreateEntered: (() => void) | null = null;
  let releaseCreateResponse: (() => void) | null = null;
  const createEntered = new Promise<void>((resolve) => {
    resolveCreateEntered = resolve;
  });

  await page.route('**/api/v1/users/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 79, email: 'inline-images@example.test' }),
    })
  );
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
        body: JSON.stringify({ items: [] }),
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
        tags: [tag],
        attachmentCount: 0,
        imageCount: countImages(body.content),
        version: body.creationIntent === 'FILE_FIRST' ? 0 : 1,
        inbox: false,
        archivedAt: null,
        createdAt: time,
        updatedAt: time,
      };
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes' && method === 'GET') {
      const items = currentNote ? [{ ...currentNote, preview: currentNote.content }] : [];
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
    if (path === `/api/v1/notes/${noteId}` && method === 'GET' && currentNote) {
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
      if ('title' in body) currentNote.title = body.title as string | null;
      if ('content' in body) currentNote.content = body.content as NoteDetail['content'];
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
      prepareBodies.push(request.postDataJSON() as Record<string, unknown>);
      lifecycle = 'PREPARED';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId,
          lifecycle,
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: null,
          removedAt: null,
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/${fileId}/content` && method === 'PUT') {
      transferBodies.push(await request.postDataBuffer());
      if (failTransferOnce) {
        failTransferOnce = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            disposition: 'RETRYABLE_FAILURE',
            upload: {
              fileId,
              lifecycle: 'PREPARED',
              expiresAt: '2026-12-05T13:00:00Z',
              attachedAt: null,
              removedAt: null,
            },
          }),
        });
        return;
      }
      lifecycle = 'VERIFIED';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          disposition: 'VERIFIED',
          upload: {
            fileId,
            lifecycle,
            expiresAt: '2026-12-05T13:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/${fileId}/upload` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId,
          lifecycle,
          expiresAt: '2026-12-05T13:00:00Z',
          attachedAt: lifecycle === 'CLAIMED' ? time : null,
          removedAt: null,
        }),
      });
      return;
    }
    if (
      path === `/api/v1/notes/${noteId}/images/${fileId}/finalize` &&
      method === 'POST' &&
      currentNote
    ) {
      const body = request.postDataJSON() as { content: NoteDetail['content'] };
      finalizeBodies.push(body as Record<string, unknown>);
      currentNote.content = body.content;
      currentNote.imageCount = countImages(body.content);
      currentNote.version += 1;
      currentNote.updatedAt = time;
      lifecycle = 'CLAIMED';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ committedVersion: currentNote.version, note: currentNote }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/remove` && method === 'POST' && currentNote) {
      const body = request.postDataJSON() as { content: NoteDetail['content'] };
      removalBodies.push(body as Record<string, unknown>);
      currentNote.content = body.content;
      currentNote.imageCount = countImages(body.content);
      currentNote.version += 1;
      currentNote.updatedAt = time;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ committedVersion: currentNote.version, note: currentNote }),
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/${fileId}/content` && method === 'GET') {
      originalReads.push(fileId);
      await route.fulfill({
        status: 200,
        contentType: 'image/webp',
        headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
        body: imageBytes,
      });
      return;
    }
    if (path === `/api/v1/notes/${noteId}/images/${fileId}/thumbnail` && method === 'GET') {
      thumbnailReads.push(fileId);
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
        body: thumbnailPng,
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
    patchBodies,
    removalBodies,
    thumbnailReads,
    originalReads,
    failTransferOnce: () => (failTransferOnce = true),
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
      new URL('../../server/src/test/resources/file/fixtures/static.webp', import.meta.url)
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
    api.holdCreateResponse();
    await page.getByLabel('Choose inline images').setInputFiles({
      name: 'inline-proof.webp',
      mimeType: 'image/webp',
      buffer: imageBytes,
    });
    await api.waitForCreateRequest();
    await expect(page.locator('[data-note-image-placeholder]')).toHaveCount(1);
    api.releaseCreateResponse();
    const uploads = page.getByRole('region', { name: 'Inline image uploads' });
    await expect(uploads.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(page.locator('[data-note-image-placeholder]')).toHaveCount(1);
    expect(api.transferBodies).toEqual([imageBytes]);
    expect(api.finalizeBodies).toHaveLength(0);

    await uploads.getByRole('button', { name: 'Retry' }).click();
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
    expect(api.finalizeBodies).toHaveLength(1);
    const finalizedImages = imageNodes(api.finalizeBodies[0].content);
    expect(finalizedImages).toHaveLength(1);
    expect(finalizedImages[0]).toMatchObject({
      type: 'image',
      attrs: { fileId },
    });
    expect(finalizedImages[0].attrs?.alt ?? null).toBeNull();
    expect(JSON.stringify(api.finalizeBodies[0].content)).toContain('Image note body');
    expect(api.originalReads).toContain(fileId);

    await page.getByRole('textbox', { name: 'Note title' }).fill('Inline image proof');
    await expect.poll(() => api.patchBodies.length).toBe(1);
    await page.getByText('Edit image description', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Image description' }).fill('Research chart');
    await page.getByRole('button', { name: 'Save description' }).click();
    await expect.poll(() => api.patchBodies.length).toBe(2);
    expect(imageNodes(api.patchBodies[1].content)[0].attrs).toEqual({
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
    expect(imageNodes(api.patchBodies[2].content)).toHaveLength(2);
    expect(api.originalReads).toEqual([fileId]);
    expect(
      await pasteImageReference(page, {
        ownerId: 99,
        noteId: String(noteId),
        fileId,
        alt: 'Foreign image',
      })
    ).toBe(false);
    await expect(page.locator('[data-note-image]')).toHaveCount(2);
    expect(api.patchBodies).toHaveLength(3);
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
    await expect(page.getByLabel('2 inline images')).toBeVisible();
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
    await expect(removeButtons).toHaveCount(2);
    await expect(removeButtons.first()).toBeVisible();
    await expect(removeButtons.nth(1)).toBeVisible();
    await removeButtons.first().click();
    const confirmation = page.getByRole('dialog', { name: 'Remove inline image?' });
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator('[data-note-image]')).toHaveCount(2);

    await removeButtons.first().click();
    await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
    await expect.poll(() => api.removalBodies.length).toBe(1);
    expect(imageNodes(api.removalBodies[0].content)).toHaveLength(1);
    await expect(page.locator('[data-note-image]')).toHaveCount(1);
    expect(api.originalReads).toEqual([fileId, fileId]);

    await removeButtons.first().click();
    await confirmation.getByRole('button', { name: 'Confirm removal' }).click();
    await expect(page.locator('[data-note-image]')).toHaveCount(0);
    expect(api.removalBodies).toHaveLength(2);
    expect(imageNodes(api.removalBodies[1].content)).toHaveLength(0);
    expect(JSON.stringify(api.currentNote()?.content)).toContain('Image note body');
    expect(api.originalReads).toEqual([fileId, fileId]);
    expect(api.thumbnailReads).toEqual([fileId]);
  });
}
