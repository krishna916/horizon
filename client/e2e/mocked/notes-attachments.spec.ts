import { expect, test, type Page, type Route } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import {
  expectMermaidDiagramVisiblySized,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';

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
  let failNextTransfer = false;
  let unknownRemoval = false;
  let removalFailureResponses = 0;
  let unknownFinalization = false;
  const createBodies: Array<Record<string, unknown>> = [];
  const uploads: Array<{ method: string; path: string; headers: Record<string, string> }> = [];
  const prepareBodies: Array<Record<string, unknown>> = [];
  const transferredBodies: Array<Buffer | null> = [];
  const downloadedFileIds: string[] = [];

  await page.route('**/api/v1/users/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: 12, email: 'notes@example.test' }),
    })
  );

  await page.route(/\/api\/v1\/notes(?:\/.*)?(?:\?.*)?$/, async (route: Route) => {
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
      const body = request.postDataJSON() as Record<string, unknown>;
      createBodies.push(body);
      currentNote = { ...note(0, 0), tags: (body.tags as NoteDetail['tags']) ?? [] };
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
      if (failNextTransfer) {
        failNextTransfer = false;
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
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
    if (path === `/api/v1/notes/42/files/${fileId}/upload` && method === 'GET') {
      if (unknownFinalization) {
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fileId,
          lifecycle: attached ? 'CLAIMED' : 'PREPARED',
          expiresAt: '2026-11-29T11:00:00Z',
          attachedAt: attached ? time : null,
          removedAt: null,
        }),
      });
      return;
    }
    if (path === `/api/v1/notes/42/files/${fileId}/finalize` && method === 'POST') {
      if (unknownFinalization) {
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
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
      downloadedFileIds.push(fileId);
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
      if (unknownRemoval) {
        removalFailureResponses += 1;
        await route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' });
        return;
      }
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

  return {
    createBodies,
    uploads,
    prepareBodies,
    transferredBodies,
    downloadedFileIds,
    getRemovalFailureResponses: () => removalFailureResponses,
    failTransferOnce: () => (failNextTransfer = true),
    setUnknownRemoval: (unknown: boolean) => (unknownRemoval = unknown),
    setUnknownFinalization: (unknown: boolean) => (unknownFinalization = unknown),
  };
}

async function choosePdfThroughVisiblePicker(page: Page): Promise<void> {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach file', exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'agenda.pdf',
    mimeType: 'application/pdf',
    buffer: fileBytes,
  });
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
  const downloaded = await download;
  expect(downloaded.suggestedFilename()).toBe('agenda.pdf');
  expect(await readFile((await downloaded.path())!)).toEqual(fileBytes);
  expect(api.downloadedFileIds).toEqual([fileId]);

  const removeFile = page.getByRole('button', { name: 'Remove agenda.pdf' });
  await removeFile.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alertdialog', { name: 'Remove this file?' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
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

test('keeps the same attachment through Archive, Trash, and Undo back to Archived', async ({
  page,
}) => {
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

  await page.getByRole('button', { name: 'More actions for Untitled note' }).click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  const deleteDialog = page.getByRole('alertdialog', { name: 'Move note to Trash?' });
  await deleteDialog.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(page.getByRole('status')).toContainText('Note 42 moved to Trash');
  expect(await page.evaluate(async () => (await fetch('/api/v1/notes/42')).status)).toBe(404);
  await page.getByRole('button', { name: 'Undo Note 42 delete' }).click();

  await page.goto('/notes/42');
  await expect(page.getByText(/^Archived · Updated/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  await expect(page.getByText('agenda.pdf')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download agenda.pdf' }).click();
  const downloaded = await download;
  expect(await readFile((await downloaded.path())!)).toEqual(fileBytes);
  expect(api.downloadedFileIds).toEqual([fileId]);
  expect(api.prepareBodies).toHaveLength(1);
  expect(api.transferredBodies).toEqual([fileBytes]);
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
  ).toContainEqual({ method: 'DELETE', path: '/api/v1/notes/42', version: '2' });
  expect(
    api.uploads.map(({ method, path, headers }) => ({
      method,
      path,
      version: headers['x-expected-version'],
    }))
  ).toContainEqual({
    method: 'POST',
    path: '/api/v1/notes/42/restore-deleted',
    version: '3',
  });
});

test(
  'retries one valid sibling while retaining an invalid selected file',
  { tag: ['@AC-78.6'] },
  async ({ page }) => {
    const api = await installAttachmentApi(page);
    api.failTransferOnce();
    await page.goto('/notes/new');
    await page.getByLabel('Choose note files').setInputFiles([
      { name: 'agenda.pdf', mimeType: 'application/pdf', buffer: fileBytes },
      { name: 'unsupported.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('bad') },
    ]);

    await expect(page).toHaveURL(/\/notes\/42$/);
    await expect(page.getByRole('button', { name: 'Retry upload agenda.pdf' })).toBeVisible();
    await expect(
      page.getByRole('alert').filter({ hasText: 'This file format is not supported.' })
    ).toBeVisible();
    expect(api.prepareBodies).toHaveLength(1);

    await page.getByRole('button', { name: 'Retry upload agenda.pdf' }).click();
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(page.getByText('unsupported.exe')).toBeVisible();
    expect(api.transferredBodies).toEqual([fileBytes]);
    expect(api.prepareBodies).toHaveLength(1);
    expect(
      api.uploads.filter(({ method, path }) => method === 'POST' && path.endsWith('/finalize'))
    ).toHaveLength(1);
  }
);

test(
  'keeps attachment retry reachable after a local scroll at 390px',
  { tag: ['@AC-100.2', '@AC-100.4'] },
  async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const api = await installAttachmentApi(page);
    api.failTransferOnce();
    await page.goto('/notes/new');
    await page.getByLabel('Choose note files').setInputFiles({
      name: 'agenda.pdf',
      mimeType: 'application/pdf',
      buffer: fileBytes,
    });

    await expect(page).toHaveURL(/\/notes\/42$/);
    const retry = page.getByRole('button', { name: 'Retry upload agenda.pdf', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toBeEnabled();
    const main = page.locator('main');
    await main.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await retry.scrollIntoViewIfNeeded();
    await retry.focus();
    await expect(retry).toBeFocused();

    const geometry = await retry.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const mainElement = element.closest('main');
      const mainRect = mainElement?.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        mainClientWidth: mainElement?.clientWidth ?? 0,
        mainScrollWidth: mainElement?.scrollWidth ?? 0,
        left: rect.left,
        right: rect.right,
        withinMain:
          mainRect !== undefined && rect.left >= mainRect.left && rect.right <= mainRect.right,
        accessibleName: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
      };
    });
    expect(geometry.viewportWidth).toBe(390);
    expect(geometry.documentScrollWidth).toBeLessThanOrEqual(390);
    expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(390);
    expect(geometry.withinMain).toBe(true);
    expect(geometry.accessibleName).toBe('Retry upload agenda.pdf');
    await testInfo.attach('issue-100-mobile-upload-retry-geometry.json', {
      body: JSON.stringify(geometry, null, 2),
      contentType: 'application/json',
    });
    await testInfo.attach('issue-100-mobile-upload-retry-390x844.png', {
      body: await page.screenshot({
        mask: [page.getByText('notes@example.test', { exact: true })],
      }),
      contentType: 'image/png',
    });

    await retry.click();
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    expect(api.transferredBodies).toEqual([fileBytes]);
  }
);

test(
  'keeps 390px upload-status recovery keyboard accessible after transfer failure',
  { tag: ['@AC-100.4'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const api = await installAttachmentApi(page);
    api.failTransferOnce();
    api.setUnknownFinalization(true);
    const uploadStatusResponses: number[] = [];
    page.on('response', (response) => {
      const request = response.request();
      if (request.method() === 'GET' && new URL(response.url()).pathname.endsWith('/upload')) {
        uploadStatusResponses.push(response.status());
      }
    });
    await page.goto('/notes/new');
    await choosePdfThroughVisiblePicker(page);

    await expect(page).toHaveURL(/\/notes\/42$/);
    const retry = page.getByRole('button', { name: 'Retry upload agenda.pdf', exact: true });
    const dismiss = page.getByRole('button', { name: 'Dismiss upload agenda.pdf', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(page.getByText('Checking upload status')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Upload status could not be confirmed.');
    await expect(dismiss).toHaveCount(0);
    expect(api.transferredBodies).toEqual([]);

    const retryStatusResponse = page.waitForResponse((response) => {
      return (
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname.endsWith('/upload')
      );
    });
    await retry.focus();
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await retryStatusResponse).status()).toBe(503);
    await expect(page.getByText('Checking upload status')).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(dismiss).toHaveCount(0);
    expect(uploadStatusResponses).toContain(503);
    expect(api.createBodies).toHaveLength(1);
    expect(api.createBodies[0]).toMatchObject({
      title: null,
      content: null,
      creationIntent: 'FILE_FIRST',
    });
    expect(api.prepareBodies).toHaveLength(1);
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(0);
    const geometry = await page.evaluate(() => ({
      documentScrollWidth: document.documentElement.scrollWidth,
      mainClientWidth: document.querySelector('main')?.clientWidth ?? 0,
      mainScrollWidth: document.querySelector('main')?.scrollWidth ?? 0,
    }));
    expect(geometry.documentScrollWidth).toBeLessThanOrEqual(390);
    expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
  }
);

test(
  'keeps unknown finalization visible and offers an explicit status retry',
  { tag: ['@AC-78.6'] },
  async ({ page }) => {
    const api = await installAttachmentApi(page);
    api.setUnknownFinalization(true);
    await page.goto('/notes/new');
    await page.getByLabel('Choose note files').setInputFiles({
      name: 'agenda.pdf',
      mimeType: 'application/pdf',
      buffer: fileBytes,
    });

    await expect(page).toHaveURL(/\/notes\/42$/);
    await expect(page.getByText('Checking upload status')).toBeVisible();
    const retry = page.getByRole('button', { name: 'Retry upload agenda.pdf' });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(page.getByText('Checking upload status')).toBeVisible();
    expect(
      api.uploads.filter(({ method, path }) => method === 'POST' && path.endsWith('/finalize'))
    ).toHaveLength(3);
    expect(
      api.uploads.filter(({ method, path }) => method === 'GET' && path.endsWith('/upload'))
    ).toHaveLength(2);
    await expect(retry).toBeEnabled();
  }
);

test('retains an attached file row when removal has an unknown outcome', async ({ page }) => {
  const api = await installAttachmentApi(page);
  await page.goto('/notes/new');
  await page.getByLabel('Choose note files').setInputFiles({
    name: 'agenda.pdf',
    mimeType: 'application/pdf',
    buffer: fileBytes,
  });
  await expect(page).toHaveURL(/\/notes\/42$/);
  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();

  api.setUnknownRemoval(true);
  await page.getByRole('button', { name: 'Remove agenda.pdf' }).click();
  await page
    .getByRole('alertdialog', { name: 'Remove this file?' })
    .getByRole('button', { name: 'Remove file' })
    .click();
  await expect(page.getByRole('alertdialog').getByText(/still attached to the note/)).toBeVisible();
  expect(api.getRemovalFailureResponses()).toBe(2);
  await expect(page.getByRole('button', { name: 'Download agenda.pdf' })).toBeVisible();
  expect(
    api.uploads.filter(({ method, path }) => method === 'DELETE' && path.endsWith(`/${fileId}`))
  ).toHaveLength(2);
  expect(api.createBodies).toHaveLength(1);
});

test(
  'recovers from unknown attachment removal with mobile keyboard and bounded dialog controls',
  { tag: ['@AC-100.4'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const api = await installAttachmentApi(page);
    await page.goto('/notes/new');
    await choosePdfThroughVisiblePicker(page);
    await expect(page).toHaveURL(/\/notes\/42$/);
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();

    const remove = page.getByRole('button', { name: 'Remove agenda.pdf', exact: true });
    await remove.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    const dialogBounds = await dialog.evaluate((element) => {
      const dialogRect = element.getBoundingClientRect();
      const buttons = Array.from(element.querySelectorAll('button')).map((button) => {
        const rect = button.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      });
      return {
        left: dialogRect.left,
        right: dialogRect.right,
        top: dialogRect.top,
        bottom: dialogRect.bottom,
        buttons,
      };
    });
    expect(dialogBounds.left).toBeGreaterThanOrEqual(0);
    expect(dialogBounds.right).toBeLessThanOrEqual(390);
    for (const button of dialogBounds.buttons) {
      expect(button.left).toBeGreaterThanOrEqual(dialogBounds.left);
      expect(button.right).toBeLessThanOrEqual(dialogBounds.right);
      expect(button.top).toBeGreaterThanOrEqual(dialogBounds.top);
      expect(button.bottom).toBeLessThanOrEqual(dialogBounds.bottom);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(remove).toBeFocused();
    expect(
      api.uploads.filter(({ method, path }) => method === 'DELETE' && path.endsWith(`/${fileId}`))
    ).toHaveLength(0);

    api.setUnknownRemoval(true);
    await remove.click();
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(dialog.getByText(/still attached to the note/)).toBeVisible();
    expect(api.getRemovalFailureResponses()).toBe(2);
    await expect(page.getByRole('button', { name: 'Download agenda.pdf' })).toBeVisible();
    await expect(remove).toBeVisible();

    api.setUnknownRemoval(false);
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(0);
    expect(
      api.uploads.filter(({ method, path }) => method === 'DELETE' && path.endsWith(`/${fileId}`))
    ).toHaveLength(3);
    expect(api.createBodies).toHaveLength(1);
    const geometry = await page.evaluate(() => ({
      documentScrollWidth: document.documentElement.scrollWidth,
      mainClientWidth: document.querySelector('main')?.clientWidth ?? 0,
      mainScrollWidth: document.querySelector('main')?.scrollWidth ?? 0,
    }));
    expect(geometry.documentScrollWidth).toBeLessThanOrEqual(390);
    expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
  }
);

test('keeps staged tags and replaces the file-first route history entry', async ({ page }) => {
  const api = await installAttachmentApi(page);
  await page.route('**/api/v1/tags/suggestions**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [{ id: 12, name: 'Research' }] }),
    })
  );
  await page.goto('/notes/new');
  const tagInput = page.getByRole('combobox', { name: 'Add tags' });
  await tagInput.fill('Res');
  await page.getByRole('option', { name: 'Research' }).click();
  await page.getByLabel('Choose note files').setInputFiles({
    name: 'agenda.pdf',
    mimeType: 'application/pdf',
    buffer: fileBytes,
  });

  await expect(page).toHaveURL(/\/notes\/42$/);
  expect(api.createBodies[0]).toMatchObject({
    creationIntent: 'FILE_FIRST',
    tags: [{ id: 12 }],
  });
  await page.goBack();
  await expect(page).not.toHaveURL(/\/notes\/new$/);
});

test('hashes and uploads a file from a genuinely insecure HTTP origin', async ({ page }) => {
  const api = await installAttachmentApi(page);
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

test('renders standalone and embedded Mermaid from a genuinely insecure HTTP origin', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const host = nonLoopbackIPv4();
  const e2ePort = process.env.PLAYWRIGHT_PORT ?? '5174';
  const origin = `http://${host}:${e2ePort}`;
  const assertInsecureCrypto = async () => {
    const capabilities = await page.evaluate(() => ({
      secureContext: window.isSecureContext,
      subtle: typeof window.crypto.subtle,
    }));
    expect(capabilities).toEqual({ secureContext: false, subtle: 'undefined' });
  };

  await installMermaidDimensionProbe(page);
  await page.goto(`${origin}/e2e/fixtures/mermaid-component-harness.html`);
  await assertInsecureCrypto();

  const standaloneFrame = page.getByTitle('Mermaid diagram preview');
  const standaloneSvg = page.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
  await expect(page.getByLabel('Theme')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-state]')).toHaveAttribute('data-state', 'ready', {
    timeout: 30_000,
  });
  await expect(standaloneSvg).toContainText('Alpha');
  await expect(standaloneSvg).toContainText('Beta');
  await expectMermaidDiagramVisiblySized(page, standaloneFrame, standaloneSvg, 'light');

  await page.goto(`${origin}/e2e/fixtures/production/integrated-preview.html`);
  await assertInsecureCrypto();

  const dialog = page.getByRole('dialog', { name: 'preview.md' });
  const embeddedSlot = dialog.getByTestId('markdown-mermaid-slot-0');
  await expect(dialog).toBeVisible();
  await expect(embeddedSlot.locator('[data-state="ready"]')).toBeVisible({ timeout: 30_000 });
  const embeddedFrame = dialog.getByTitle('Mermaid diagram preview');
  const embeddedSvg = dialog.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
  await expect(embeddedSvg).toContainText('Start');
  await expect(embeddedSvg).toContainText('Finish');
  await expectMermaidDiagramVisiblySized(page, embeddedFrame, embeddedSvg, 'light');
});
