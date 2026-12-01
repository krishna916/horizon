import { expect, test, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';

const time = '2026-11-29T10:00:00Z';
const fileId = '6d506b42-dc62-4fdb-9134-6eaef25db369';
const fileBytes = Buffer.from('%PDF-1.4\nattachment proof\n');

function nonLoopbackIPv4(): string {
  const address = Object.values(networkInterfaces())
    .flatMap((interfaces) => interfaces ?? [])
    .find((candidate) => candidate.family === 'IPv4' && !candidate.internal);
  if (!address) throw new Error('A non-loopback IPv4 address is required for this browser proof.');
  return address.address;
}

type NoteDetail = {
  id: number;
  title: string | null;
  content: Record<string, unknown> | null;
  tags: Array<{ id: number; name: string }>;
  tags: Array<{ id: number; name: string }>;
  attachmentCount: number;
  version: number;
  inbox: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function note(attachmentCount = 0, version = 0): NoteDetail {
  return {
    id: 42,
    title: null,
    content: null,
    tags: [],
    tags: [],
    attachmentCount,
    version,
    inbox: false,
    archivedAt: null,
    createdAt: time,
    updatedAt: time,
  };
}

async function installAttachmentApi(page: Page) {
  let currentNote = note();
  let attached = false;
  let deleted = false;
  const createBodies: Array<Record<string, unknown>> = [];
  const uploads: Array<{ method: string; path: string; headers: Record<string, string> }> = [];
  const prepareBodies: Array<Record<string, unknown>> = [];
  const transferredBodies: Buffer[] = [];

  await page.route('**/api/v1/users/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 12, email: 'notes@example.test' }),
    })
  );

  await page.route(/\/api\/v1\/notes(?:\/.*)?$/, async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname;
    uploads.push({ method, path, headers: request.headers() });

    if (path === '/api/v1/notes/files/policy' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ maxFileSizeBytes: 20_971_519, supportedFormats: ['PDF'] }),
      });
      return;
    }
    if (path === '/api/v1/notes' && method === 'POST') {
      createBodies.push(request.postDataJSON() as Record<string, unknown>);
      currentNote = note(0, 0);
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes' && method === 'GET') {
      const items = deleted ? [] : [{ ...currentNote, preview: currentNote.content }];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items,
          page: 0,
          size: 20,
          hasNext: false,
          counts: {
            active: deleted || currentNote.archivedAt ? 0 : 1,
            archived: currentNote.archivedAt ? 1 : 0,
          },
        }),
      });
      return;
    }
    if (path === '/api/v1/notes/42' && method === 'GET') {
      if (deleted) {
        await route.fulfill({ status: 404, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (
      (path === '/api/v1/notes/42/archive' || path === '/api/v1/notes/42/restore') &&
      method === 'POST'
    ) {
      currentNote = {
        ...currentNote,
        archivedAt: path.endsWith('/archive') ? time : null,
        version: currentNote.version + 1,
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes/42' && method === 'DELETE') {
      deleted = true;
      currentNote = { ...currentNote, version: currentNote.version + 1 };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: currentNote.id, version: currentNote.version }),
      });
      return;
    }
    if (path === '/api/v1/notes/42/restore-deleted' && method === 'POST') {
      deleted = false;
      currentNote = { ...currentNote, version: currentNote.version + 1 };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === '/api/v1/notes/42/files' && method === 'GET') {
      const items = attached
        ? [
            {
              fileId,
              originalFilename: 'agenda.pdf',
              format: 'PDF',
              sizeBytes: fileBytes.byteLength,
              attachedAt: time,
            },
          ]
        : [];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items }),
      });
      return;
    }
    if (path === '/api/v1/notes/42/files/prepare' && method === 'POST') {
      prepareBodies.push(request.postDataJSON() as Record<string, unknown>);
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId,
          lifecycle: 'PREPARED',
          expiresAt: '2026-11-29T11:00:00Z',
          attachedAt: null,
          removedAt: null,
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/42/files/${fileId}/content` && method === 'PUT') {
      transferredBodies.push(await request.postDataBuffer());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          disposition: 'VERIFIED',
          upload: {
            fileId,
            lifecycle: 'VERIFIED',
            expiresAt: '2026-11-29T11:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/42/files/${fileId}/finalize` && method === 'POST') {
      currentNote = note(1, 1);
      attached = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }
    if (path === `/api/v1/notes/42/files/${fileId}/download` && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'content-disposition': 'attachment; filename="agenda.pdf"',
          'content-length': String(fileBytes.byteLength),
          'cache-control': 'private, no-store',
        },
        body: fileBytes,
      });
      return;
    }
    if (path === `/api/v1/notes/42/files/${fileId}` && method === 'DELETE') {
      currentNote = note(0, 2);
      attached = false;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentNote),
      });
      return;
    }

    await route.fulfill({ status: 404, contentType: 'application/problem+json', body: '{}' });
  });

  return { createBodies, uploads, prepareBodies, transferredBodies };
}

test('creates a Note with its first file, downloads the original, and confirms versioned detach', async ({
  page,
}) => {
  const api = await installAttachmentApi(page);
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/notes/new');

  await expect(page.getByRole('button', { name: 'Attach file', exact: true })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
  await page.getByLabel('Choose note files').setInputFiles({
    name: 'agenda.pdf',
    mimeType: 'text/plain',
    buffer: fileBytes,
  });

  await expect(page).toHaveURL(/\/notes\/42$/);
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  await expect(page.getByText('agenda.pdf')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
  expect(api.createBodies).toHaveLength(1);
  expect(api.prepareBodies[0]).toMatchObject({
    originalFilename: 'agenda.pdf',
    declaredContentType: 'application/pdf',
    expectedSize: fileBytes.byteLength,
    expectedSha256: createHash('sha256').update(fileBytes).digest('hex'),
  });
  expect(api.createBodies[0]).toMatchObject({
    title: null,
    content: null,
    creationIntent: 'FILE_FIRST',
  });
  expect(
    api.uploads.find((request) => request.path.endsWith('/files/prepare'))?.headers
  ).toMatchObject({
    'idempotency-key': expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  expect(
    api.uploads.find((request) => request.method === 'POST' && request.path.endsWith('/finalize'))
      ?.headers['x-expected-version']
  ).toBe('0');
  expect(api.transferredBodies).toEqual([fileBytes]);
  expect(
    api.uploads.find(({ method, path }) => method === 'PUT' && path.endsWith('/content'))?.headers[
      'content-type'
    ]
  ).toBe('application/octet-stream');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download agenda.pdf' }).click();
  expect((await download).suggestedFilename()).toBe('agenda.pdf');

  const removeFile = page.getByRole('button', { name: 'Remove agenda.pdf' });
  await removeFile.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alertdialog', { name: 'Remove this file?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog', { name: 'Remove this file?' })).not.toBeVisible();
  await expect(removeFile).toBeFocused();
  await removeFile.click();
  await expect(page.getByRole('alertdialog', { name: 'Remove this file?' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove file' }).click();
  await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
  expect(
    api.uploads.find(
      (request) => request.method === 'DELETE' && request.path.endsWith(`/${fileId}`)
    )?.headers['x-expected-version']
  ).toBe('1');
  expect(api.createBodies).toHaveLength(1);
});

test('keeps the same attachment through Archive, Trash, and restore', async ({ page }) => {
  const api = await installAttachmentApi(page);
  await page.goto('/notes/new');
  await page.getByLabel('Choose note files').setInputFiles({
    name: 'agenda.pdf',
    mimeType: 'application/pdf',
    buffer: fileBytes,
  });
  await expect(page).toHaveURL(/\/notes\/42$/);
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByText(/^Archived · Updated/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  await expect(page.getByText('agenda.pdf')).toBeVisible();

  await page.getByRole('button', { name: 'Restore from Archive' }).click();
  await expect(page.getByText(/^Note · Updated/)).toBeVisible();
  await expect(page.getByText('agenda.pdf')).toBeVisible();

  await page.getByRole('button', { name: 'More actions for Untitled note' }).click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  const deleteDialog = page.getByRole('alertdialog', { name: 'Move note to Trash?' });
  await deleteDialog.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(page.getByRole('status')).toContainText('Note 42 moved to Trash');
  await page.getByRole('button', { name: 'Undo Note 42 delete' }).click();

  await page.goto('/notes/42');
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  await expect(page.getByText('agenda.pdf')).toBeVisible();
  expect(
    api.uploads.filter(({ method, path }) => method === 'DELETE' && path.includes('/files/'))
  ).toHaveLength(0);
  expect(
    api.uploads.map(({ method, path, headers }) => ({
      method,
      path,
      version: headers['x-expected-version'],
    }))
  ).toContainEqual({
    method: 'POST',
    path: '/api/v1/notes/42/archive',
    version: '1',
  });
  expect(
    api.uploads.map(({ method, path, headers }) => ({
      method,
      path,
      version: headers['x-expected-version'],
    }))
  ).toContainEqual({
    method: 'POST',
    path: '/api/v1/notes/42/restore',
    version: '2',
  });
  expect(
    api.uploads.map(({ method, path, headers }) => ({
      method,
      path,
      version: headers['x-expected-version'],
    }))
  ).toContainEqual({ method: 'DELETE', path: '/api/v1/notes/42', version: '3' });
  expect(
    api.uploads.map(({ method, path, headers }) => ({
      method,
      path,
      version: headers['x-expected-version'],
    }))
  ).toContainEqual({
    method: 'POST',
    path: '/api/v1/notes/42/restore-deleted',
    version: '4',
  });
});

test('hashes and uploads a file from a genuinely insecure HTTP origin', async ({ page }) => {
  const api = await installAttachmentApi(page);
  const host = nonLoopbackIPv4();
  await page.goto(`http://${host}:5173/notes/new`);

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

  await page.getByLabel('Choose note files').setInputFiles({
    name: 'agenda.pdf',
    mimeType: 'application/pdf',
    buffer: fileBytes,
  });
  await expect(page).toHaveURL(/\/notes\/42$/);
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  expect(api.createBodies).toHaveLength(1);
  expect(api.prepareBodies[0]).toMatchObject({
    expectedSha256: createHash('sha256').update(fileBytes).digest('hex'),
  });
  expect(
    api.uploads.find((request) => request.path.endsWith('/files/prepare'))?.headers[
      'idempotency-key'
    ]
  ).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(api.transferredBodies).toEqual([fileBytes]);
});
