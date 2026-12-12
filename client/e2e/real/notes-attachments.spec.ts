import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createApi, type NoteDetail } from '../support/api';
import { CSV_FILE, TEXT_FILE } from '../support/files';
import { expect, test } from '../support/fixtures';

type NotesApi = ReturnType<typeof createApi>;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fileInput(fixture: { name: string; mimeType: string; buffer: Buffer }) {
  return { name: fixture.name, mimeType: fixture.mimeType, buffer: fixture.buffer };
}

function instantNanoseconds(value: string): bigint {
  const match = /^(.*?)(?:\.(\d+))?Z$/.exec(value);
  if (!match) throw new Error(`Expected an ISO-8601 UTC instant, received ${value}`);
  const milliseconds = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(milliseconds)) throw new Error(`Invalid instant ${value}`);
  return BigInt(milliseconds) * 1_000_000n + BigInt((match[2] ?? '').padEnd(9, '0'));
}

async function requireNote(api: NotesApi, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

test(
  'attaches two selected files and reloads them in attachedAt order',
  { tag: ['@AC-78.1'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Two attached files');
    const created = await api.createNote({ title });
    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);

    await page
      .getByLabel('Choose note files')
      .setInputFiles([fileInput(TEXT_FILE), fileInput(CSV_FILE)]);
    await expect(page.getByRole('heading', { name: 'Files 2' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(2);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Files 2' })).toBeVisible();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(2);

    const attachments = await api.listAttachments(created.id);
    expect(attachments.items.map((item) => item.originalFilename).sort()).toEqual(
      [TEXT_FILE.name, CSV_FILE.name].sort()
    );
    const ordered = [...attachments.items].sort((left, right) => {
      const leftTime = instantNanoseconds(left.attachedAt);
      const rightTime = instantNanoseconds(right.attachedAt);
      if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
      return left.fileId.localeCompare(right.fileId);
    });
    expect(attachments.items.map((item) => item.fileId)).toEqual(
      ordered.map((item) => item.fileId)
    );
    await expect(attachedFiles.getByRole('listitem')).toHaveText(
      attachments.items.map((item) => new RegExp(`^\\s*${escapeRegExp(item.originalFilename)}`))
    );
    expect((await requireNote(api, created.id)).attachmentCount).toBe(2);
  }
);

test(
  'cancels attachment removal without a DELETE, then confirms one persisted removal',
  { tag: ['@AC-78.4'] },
  async ({ api, page }) => {
    const created = await api.createNote({ title: uniqueTitle('Confirmed attachment removal') });
    const attached = await api.uploadAttachment(created.id, TEXT_FILE, created.version);
    const deleteRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'DELETE') {
        deleteRequests.push(new URL(request.url()).pathname);
      }
    });

    await page.goto(`/notes/${created.id}`);
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    const remove = page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
    await remove.click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(remove).toBeVisible();
    expect(deleteRequests).toEqual([]);
    expect((await api.listAttachments(created.id)).items.map((file) => file.fileId)).toEqual([
      attached.fileId,
    ]);

    await remove.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    expect(deleteRequests).toEqual([`/api/v1/notes/${created.id}/files/${attached.fileId}`]);

    const removed = await requireNote(api, created.id);
    expect(removed.version).toBe(attached.note.version + 1);
    expect(removed.attachmentCount).toBe(0);
    expect((await api.listAttachments(created.id)).items).toEqual([]);
    expect((await api.downloadAttachmentRaw(created.id, attached.fileId)).status()).toBe(404);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    const afterReload = await requireNote(api, created.id);
    expect(afterReload.version).toBe(removed.version);
    expect(afterReload.attachmentCount).toBe(0);
  }
);

test(
  'shows attachment indicators in Cards and List and downloads the app-hosted original',
  { tag: ['@AC-78.5'] },
  async ({ api, baseURL, page }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to check download origins');
    const appOrigin = new URL(baseURL).origin;
    const externalRequests: string[] = [];
    const downloadRequests: Array<{ origin: string; pathname: string }> = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== appOrigin) externalRequests.push(url.href);
      if (url.pathname.endsWith('/download')) {
        downloadRequests.push({ origin: url.origin, pathname: url.pathname });
      }
    });

    const title = uniqueTitle('Attachment indicators');
    const created = await api.createNote({ title });
    await page.goto(`/notes/${created.id}`);
    await page.getByLabel('Choose note files').setInputFiles(fileInput(TEXT_FILE));
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(1);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await page.reload();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const cards = page.getByRole('list', { name: 'Notes cards' });
    const cardLink = cards.getByRole('link', { name: title });
    await expect(cardLink.locator('[aria-label="1 attached files"]')).toBeVisible();

    await page.getByRole('button', { name: 'List', exact: true }).click();
    const notesList = page.getByRole('list', { name: 'Notes list' });
    const listLink = notesList.getByRole('link', { name: title });
    await expect(listLink.locator('[aria-label="1 attached files"]')).toBeVisible();
    expect((await requireNote(api, created.id)).attachmentCount).toBe(1);
    const attachedAfterIndicators = await api.listAttachments(created.id);
    expect(attachedAfterIndicators.items).toHaveLength(1);
    const attachedFileId = attachedAfterIndicators.items[0]?.fileId;
    if (!attachedFileId) throw new Error('The uploaded attachment did not have a file ID');

    await listLink.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: `Download ${TEXT_FILE.name}`, exact: true }).click();
    const download = await downloadEvent;
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('The attachment download did not produce a file');
    expect(await readFile(downloadPath)).toEqual(TEXT_FILE.buffer);
    expect(downloadRequests).toEqual([
      {
        origin: appOrigin,
        pathname: `/api/v1/notes/${created.id}/files/${attachedFileId}/download`,
      },
    ]);

    await page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    expect((await requireNote(api, created.id)).attachmentCount).toBe(0);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await page.reload();
    const afterRemovalList = page.getByRole('list', { name: 'Notes list' });
    const afterRemovalLink = afterRemovalList.getByRole('link', { name: title });
    await expect(afterRemovalLink).toBeVisible();
    await expect(afterRemovalLink.locator('[aria-label="1 attached files"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const afterRemovalCards = page.getByRole('list', { name: 'Notes cards' });
    await expect(
      afterRemovalCards
        .getByRole('link', { name: title })
        .locator('[aria-label="1 attached files"]')
    ).toHaveCount(0);
    expect((await api.listAttachments(created.id)).items).toEqual([]);
    expect(externalRequests).toEqual([]);
  }
);

test(
  'keeps seeded Note content and tags when one selected file fails server validation',
  { tag: ['@AC-78.3'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Partial attachment failure');
    const body = 'This text remains after one selected file is rejected.';
    const tagName = `Notes-${randomUUID().slice(0, 8)}`;
    const created = await api.createNote({
      title,
      content: textDocument(body),
      tags: [{ name: tagName }],
    });
    const spoofedFile = {
      name: 'spoofed-image.png',
      mimeType: 'image/png',
      buffer: Buffer.from('these are not PNG bytes', 'utf8'),
    };
    const transferStatuses: number[] = [];
    page.on('response', (response) => {
      const request = response.request();
      if (
        request.method() === 'PUT' &&
        new URL(response.url()).pathname.endsWith('/content') &&
        new URL(response.url()).pathname.includes('/files/')
      ) {
        transferStatuses.push(response.status());
      }
    });

    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await page.getByLabel('Choose note files').setInputFiles([fileInput(TEXT_FILE), spoofedFile]);

    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByText(TEXT_FILE.name, { exact: true })).toBeVisible();
    const uploads = page.getByRole('list', { name: 'Uploads in progress' });
    const failedImage = uploads.getByRole('listitem').filter({ hasText: spoofedFile.name });
    await expect(failedImage).toBeVisible();
    await expect(failedImage.getByRole('alert')).toBeVisible();
    await expect
      .poll(() => [...transferStatuses].sort((left, right) => left - right))
      .toEqual([200, 400]);

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Uploads in progress' })).toHaveCount(0);

    const persisted = await requireNote(api, created.id);
    expect(persisted.title).toBe(title);
    expect(persisted.content).toEqual(textDocument(body));
    expect(persisted.tags.map((tag) => tag.name)).toEqual([tagName]);
    expect(persisted.attachmentCount).toBe(1);
    const attachments = await api.listAttachments(created.id);
    expect(attachments.items.map((file) => file.originalFilename)).toEqual([TEXT_FILE.name]);
  }
);

test(
  'creates a file-first Note before the first attachment prepare request',
  { tag: ['@AC-78.3'] },
  async ({ api, page }) => {
    const noteFileRequests: Array<{
      method: string;
      pathname: string;
      body: unknown;
    }> = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (
        (request.method() === 'POST' && url.pathname === '/api/v1/notes') ||
        (request.method() === 'POST' && /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(url.pathname))
      ) {
        let body: unknown;
        try {
          body = request.postDataJSON();
        } catch {
          body = undefined;
        }
        noteFileRequests.push({ method: request.method(), pathname: url.pathname, body });
      }
    });

    await page.goto('/notes/new');
    await expect(page.getByRole('button', { name: 'Attach file', exact: true })).toBeEnabled();
    await page.getByLabel('Choose note files').setInputFiles(fileInput(TEXT_FILE));

    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    const createIndex = noteFileRequests.findIndex(
      (request) => request.method === 'POST' && request.pathname === '/api/v1/notes'
    );
    const prepareIndex = noteFileRequests.findIndex((request) =>
      /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(request.pathname)
    );
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(prepareIndex).toBeGreaterThan(createIndex);
    expect(noteFileRequests[createIndex]?.body).toMatchObject({ creationIntent: 'FILE_FIRST' });

    const match = /\/notes\/(\d+)$/.exec(new URL(page.url()).pathname);
    if (!match) throw new Error('The file-first Note route did not contain its new ID');
    const noteId = Number(match[1]);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
    await expect(attachedFiles.getByText(TEXT_FILE.name, { exact: true })).toBeVisible();

    expect((await requireNote(api, noteId)).attachmentCount).toBe(1);
    expect((await api.listAttachments(noteId)).items.map((file) => file.originalFilename)).toEqual([
      TEXT_FILE.name,
    ]);
  }
);
