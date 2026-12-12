import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createApi, type NoteDetail } from '../support/api';
import { PNG_IMAGE } from '../support/files';
import { expect, test } from '../support/fixtures';

type NotesApi = ReturnType<typeof createApi>;

interface ObservedRequest {
  method: string;
  origin: string;
  pathname: string;
}

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function documentWithImage(fileId: string, text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text }] },
      { type: 'image', attrs: { fileId, alt: 'Notes inline image fixture' } },
    ],
  };
}

function imageFileIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(imageFileIds);
  if (typeof value !== 'object' || value === null) return [];
  const node = value as { type?: unknown; attrs?: unknown; content?: unknown };
  const attributes =
    typeof node.attrs === 'object' && node.attrs !== null
      ? (node.attrs as Record<string, unknown>)
      : null;
  return [
    ...(node.type === 'image' && typeof attributes?.fileId === 'string' ? [attributes.fileId] : []),
    ...imageFileIds(node.content),
  ];
}

function observeRequests(page: Page): ObservedRequest[] {
  const requests: ObservedRequest[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    requests.push({ method: request.method(), origin: url.origin, pathname: url.pathname });
  });
  return requests;
}

function expectRequestsStayOnApp(requests: ObservedRequest[], appOrigin: string): void {
  expect(requests.filter((request) => request.origin !== appOrigin)).toEqual([]);
}

async function requireNote(api: NotesApi, noteId: number): Promise<NoteDetail> {
  const result = await api.getNote(noteId);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${noteId} was not returned`);
  return result.note;
}

async function seedImageNote(
  api: NotesApi,
  title: string
): Promise<{ noteId: number; fileId: string }> {
  const created = await api.createNote({
    title,
    content: textDocument('Image persists through this Note lifecycle.'),
  });
  const inserted = await api.insertImage(created.id, PNG_IMAGE, {
    version: created.version,
    contentBuilder: (fileId) =>
      documentWithImage(fileId, 'Image persists through this Note lifecycle.'),
  });
  expect(inserted.receipt.note.imageCount).toBe(1);
  return { noteId: created.id, fileId: inserted.fileId };
}

test(
  'inserts a PNG through the toolbar and reloads the app-hosted image and Card thumbnail',
  { tag: ['@AC-79.1'] },
  async ({ api, baseURL, page }) => {
    if (!baseURL)
      throw new Error('The real e2e baseURL is required to check image request origins');
    const appOrigin = new URL(baseURL).origin;
    const requests = observeRequests(page);
    const title = uniqueTitle('Inline image insertion');
    const created = await api.createNote({
      title,
      content: textDocument('This note receives its image through the editor.'),
    });

    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    const finalizeResponsePromise = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'POST' &&
        url.pathname.startsWith(`/api/v1/notes/${created.id}/images/`) &&
        url.pathname.endsWith('/finalize')
      );
    });
    await page.getByRole('button', { name: 'Insert image', exact: true }).click();
    await page.getByLabel('Choose inline images').setInputFiles({
      name: PNG_IMAGE.name,
      mimeType: PNG_IMAGE.mimeType,
      buffer: PNG_IMAGE.buffer,
    });

    const finalizeResponse = await finalizeResponsePromise;
    expect(finalizeResponse.status()).toBe(200);
    const finalizePath = new URL(finalizeResponse.url()).pathname;
    const fileId = /\/images\/([^/]+)\/finalize$/.exec(finalizePath)?.[1];
    if (!fileId) throw new Error(`Could not read the finalized image ID from ${finalizePath}`);

    const editorImage = page.locator('[data-note-image] img');
    await expect(editorImage).toBeVisible();
    await expect(editorImage).toHaveAttribute('src', /^blob:/);
    const contentPath = `/api/v1/notes/${created.id}/images/${fileId}/content`;
    await expect
      .poll(
        () =>
          requests.filter((request) => request.method === 'GET' && request.pathname === contentPath)
            .length
      )
      .toBeGreaterThan(0);

    const readsBeforeReload = requests.filter(
      (request) => request.method === 'GET' && request.pathname === contentPath
    ).length;
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(editorImage).toBeVisible();
    await expect(editorImage).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(
        () =>
          requests.filter((request) => request.method === 'GET' && request.pathname === contentPath)
            .length
      )
      .toBeGreaterThan(readsBeforeReload);

    const persisted = await requireNote(api, created.id);
    expect(persisted.imageCount).toBe(1);
    expect(imageFileIds(persisted.content)).toEqual([fileId]);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const card = page
      .locator('article[data-note-row]')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const thumbnail = card.locator('[data-note-image-thumbnail]');
    await expect(thumbnail).toBeVisible();
    await expect(thumbnail.locator('img')).toHaveAttribute('src', /^blob:/);
    const thumbnailPath = `/api/v1/notes/${created.id}/images/${fileId}/thumbnail`;
    await expect
      .poll(() =>
        requests.some((request) => request.method === 'GET' && request.pathname === thumbnailPath)
      )
      .toBe(true);
    expectRequestsStayOnApp(requests, appOrigin);
  }
);

test(
  'cancels inline image removal, then confirms removal and verifies it after reload',
  { tag: ['@AC-79.3'] },
  async ({ api, baseURL, page }) => {
    if (!baseURL)
      throw new Error('The real e2e baseURL is required to check image request origins');
    const appOrigin = new URL(baseURL).origin;
    const requests = observeRequests(page);
    const title = uniqueTitle('Confirmed inline image removal');
    const { noteId, fileId } = await seedImageNote(api, title);
    const removalPath = `/api/v1/notes/${noteId}/images/remove`;
    const removalRequests = () =>
      requests.filter((request) => request.method === 'POST' && request.pathname === removalPath);

    await page.goto(`/notes/${noteId}`);
    const imageNode = page.locator('[data-note-image]');
    await expect(imageNode).toBeVisible();
    await imageNode.click();
    await page.keyboard.press('Delete');
    const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation).not.toBeVisible();
    await expect(imageNode).toBeVisible();
    expect(removalRequests()).toEqual([]);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(200);

    await imageNode.click();
    await page.keyboard.press('Delete');
    await expect(confirmation).toBeVisible();
    const removalResponsePromise = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === removalPath;
    });
    await confirmation.getByRole('button', { name: 'Confirm removal', exact: true }).click();
    const removalResponse = await removalResponsePromise;
    expect(removalResponse.status()).toBe(200);
    expect(removalRequests()).toHaveLength(1);
    await expect(imageNode).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.locator('[data-note-image]')).toHaveCount(0);
    expect((await requireNote(api, noteId)).imageCount).toBe(0);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(404);
    expectRequestsStayOnApp(requests, appOrigin);
  }
);

test(
  'restores a trashed Note with its inline image through Undo and reload',
  { tag: ['@AC-79.4'] },
  async ({ api, baseURL, page }) => {
    if (!baseURL)
      throw new Error('The real e2e baseURL is required to check image request origins');
    const appOrigin = new URL(baseURL).origin;
    const requests = observeRequests(page);
    const title = uniqueTitle('Undo restores inline image');
    const { noteId, fileId } = await seedImageNote(api, title);
    const contentPath = `/api/v1/notes/${noteId}/images/${fileId}/content`;

    await page.goto('/notes');
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: `More actions for ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
    const trashDialog = page.getByRole('alertdialog', {
      name: `Move ${title} to Trash?`,
      exact: true,
    });
    await expect(trashDialog).toBeVisible();
    await trashDialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await page.getByRole('button', { name: `Undo Note ${noteId} delete` }).click();

    const restoredHeading = page.getByRole('heading', { name: title, exact: true });
    await expect(restoredHeading).toBeVisible();
    await restoredHeading.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await page.reload();
    const image = page.locator('[data-note-image] img');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(() =>
        requests.some((request) => request.method === 'GET' && request.pathname === contentPath)
      )
      .toBe(true);

    const persisted = await requireNote(api, noteId);
    expect(persisted.imageCount).toBe(1);
    expect(imageFileIds(persisted.content)).toEqual([fileId]);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(200);
    expectRequestsStayOnApp(requests, appOrigin);
  }
);
