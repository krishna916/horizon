import type { Page } from '@playwright/test';
import type { createApi } from '../support/api';
import { PNG_IMAGE } from '../support/files';
import { expect, test } from '../support/fixtures';
import { imageFileIds, requireNote, textDocument, uniqueTitle } from '../support/note-file-helpers';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

type NotesApi = ReturnType<typeof createApi>;

interface ObservedRequest {
  method: string;
  origin: string;
  pathname: string;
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
    await expectUiInvariants(page, {
      step: 'after opening Note for inline image insertion',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, {
      step: 'after inserting inline image',
      allowBodyFocus: true,
    });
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
    await expectUiInvariants(page, {
      step: 'after reloading inserted inline image',
      allowBodyFocus: true,
    });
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
    await expect(page.getByRole('link', { name: title })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after returning to Notes from inline image',
    });
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const card = page
      .locator('article[data-note-row]')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const thumbnail = card.locator('[data-note-image-thumbnail]');
    await expect(thumbnail).toBeVisible();
    await expect(thumbnail.locator('img')).toHaveAttribute('src', /^blob:/);
    await expectUiInvariants(page, { step: 'after showing inline image Card thumbnail' });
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
    await expectUiInvariants(page, {
      step: 'after opening Note with removable inline image',
      allowBodyFocus: true,
    });
    await imageNode.click();
    await pressAndExpectFocus(
      page,
      'Delete',
      page
        .getByRole('alertdialog', { name: 'Remove inline image?' })
        .getByRole('button', { name: 'Cancel', exact: true })
    );
    const confirmation = page.getByRole('alertdialog', { name: 'Remove inline image?' });
    await expect(confirmation).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening inline image removal guard' });
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation).not.toBeVisible();
    await expect(imageNode).toBeVisible();
    await expectUiInvariants(page, { step: 'after cancelling inline image removal' });
    expect(removalRequests()).toEqual([]);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(200);

    await imageNode.click();
    await pressAndExpectFocus(
      page,
      'Delete',
      page
        .getByRole('alertdialog', { name: 'Remove inline image?' })
        .getByRole('button', { name: 'Cancel', exact: true })
    );
    await expect(confirmation).toBeVisible();
    await expectUiInvariants(page, { step: 'after reopening inline image removal guard' });
    const removalResponsePromise = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === removalPath;
    });
    await confirmation.getByRole('button', { name: 'Confirm removal', exact: true }).click();
    const removalResponse = await removalResponsePromise;
    expect(removalResponse.status()).toBe(200);
    expect(removalRequests()).toHaveLength(1);
    await expect(imageNode).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after confirming inline image removal' });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.locator('[data-note-image]')).toHaveCount(0);
    expect((await requireNote(api, noteId)).imageCount).toBe(0);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(404);
    expectRequestsStayOnApp(requests, appOrigin);
    await expectUiInvariants(page, {
      step: 'after reloading removed inline image',
      allowBodyFocus: true,
    });
  }
);

test.describe('Issue 100 390x844 touch-emulated inline images', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test(
    '390px first inline image creates note and survives reload until confirmed removal',
    { tag: ['@AC-100.8'] },
    async ({ api, page }) => {
      const title = uniqueTitle('Issue 100 mobile first inline image');
      const requestSequence: Array<{
        method: string;
        pathname: string;
        body?: unknown;
        expectedVersion?: string;
      }> = [];
      const removalRequests: Array<{
        expectedVersion?: string;
        body: unknown;
      }> = [];
      const removalPath = (noteId: number) => `/api/v1/notes/${noteId}/images/remove`;

      page.on('request', (request) => {
        const pathname = new URL(request.url()).pathname;
        const method = request.method();
        if (
          (method === 'POST' && pathname === '/api/v1/notes') ||
          (method === 'POST' && /\/api\/v1\/notes\/\d+\/images\/prepare$/.test(pathname)) ||
          (method === 'PUT' && /\/api\/v1\/notes\/\d+\/images\/[^/]+\/content$/.test(pathname)) ||
          (method === 'POST' && /\/api\/v1\/notes\/\d+\/images\/[^/]+\/finalize$/.test(pathname))
        ) {
          requestSequence.push({
            method,
            pathname,
            ...(method === 'POST' ? { body: request.postDataJSON() } : {}),
          });
        }
        if (method === 'POST' && /\/api\/v1\/notes\/\d+\/images\/remove$/.test(pathname)) {
          removalRequests.push({
            expectedVersion: request.headers()['x-expected-version'],
            body: request.postDataJSON(),
          });
        }
      });

      await page.goto('/notes/new');
      const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
      const editor = page.getByLabel('Note content editor', { exact: true });
      await expect(titleInput).toHaveValue('');
      await expect(editor).toHaveText('');
      await expectUiInvariants(page, {
        step: 'after opening new Note for inline image',
        allowBodyFocus: true,
      });
      const titleBeforeSelection = await titleInput.elementHandle();
      const editorBeforeSelection = await editor.elementHandle();
      if (!titleBeforeSelection || !editorBeforeSelection) {
        throw new Error('The new Note controls were not available before choosing an image');
      }

      const insertImage = page.getByRole('button', { name: 'Insert image', exact: true });
      await expect(insertImage).toBeVisible();
      await expect(insertImage).toBeEnabled();
      const chooserPromise = page.waitForEvent('filechooser');
      await insertImage.focus();
      await expect(insertImage).toBeFocused();
      await expectUiInvariants(page, { step: 'after focusing inline image toolbar button' });
      await pressAndExpectFocus(
        page,
        'Enter',
        page.getByRole('button', { name: 'Insert image', exact: true })
      );
      const chooser = await chooserPromise;
      expect(await chooser.element().getAttribute('aria-label')).toBe('Choose inline images');
      await expectUiInvariants(page, { step: 'after opening inline image file chooser' });
      const createResponsePromise = page.waitForResponse((response) => {
        return (
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/v1/notes'
        );
      });
      const finalizeResponsePromise = page.waitForResponse((response) => {
        const pathname = new URL(response.url()).pathname;
        return (
          response.request().method() === 'POST' &&
          /\/api\/v1\/notes\/\d+\/images\/[^/]+\/finalize$/.test(pathname)
        );
      });
      await chooser.setFiles({
        name: PNG_IMAGE.name,
        mimeType: PNG_IMAGE.mimeType,
        buffer: PNG_IMAGE.buffer,
      });

      const createResponse = await createResponsePromise;
      expect(createResponse.status()).toBe(201);
      const finalizeResponse = await finalizeResponsePromise;
      expect(finalizeResponse.status()).toBe(200);
      const noteMatch = /\/notes\/(\d+)$/.exec(new URL(page.url()).pathname);
      if (!noteMatch) throw new Error('The first-image Note route did not contain a new ID');
      const noteId = Number(noteMatch[1]);
      const fileIdMatch = /\/images\/([^/]+)\/finalize$/.exec(
        new URL(finalizeResponse.url()).pathname
      );
      if (!fileIdMatch) throw new Error('The image finalize request did not contain a file ID');
      const fileId = fileIdMatch[1]!;

      await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
      expect(
        await titleBeforeSelection.evaluate((original) => {
          return original === document.querySelector('input[aria-label="Note title"]');
        })
      ).toBe(true);
      expect(
        await editorBeforeSelection.evaluate((original) => {
          return (
            original ===
            document.querySelector('[contenteditable="true"][aria-label="Note content editor"]')
          );
        })
      ).toBe(true);
      await expectUiInvariants(page, {
        step: 'after first inline image promotes the Note route',
        allowBodyFocus: true,
      });

      const createIndex = requestSequence.findIndex(
        ({ method, pathname }) => method === 'POST' && pathname === '/api/v1/notes'
      );
      const prepareIndex = requestSequence.findIndex(
        ({ method, pathname }) => method === 'POST' && /\/images\/prepare$/.test(pathname)
      );
      const transferIndex = requestSequence.findIndex(
        ({ method, pathname }) => method === 'PUT' && /\/images\/[^/]+\/content$/.test(pathname)
      );
      const finalizeIndex = requestSequence.findIndex(
        ({ method, pathname }) => method === 'POST' && /\/images\/[^/]+\/finalize$/.test(pathname)
      );
      expect(
        requestSequence.filter(
          ({ method, pathname }) => method === 'POST' && pathname === '/api/v1/notes'
        )
      ).toHaveLength(1);
      expect(createIndex).toBeGreaterThanOrEqual(0);
      expect(prepareIndex).toBeGreaterThan(createIndex);
      expect(transferIndex).toBeGreaterThan(prepareIndex);
      expect(finalizeIndex).toBeGreaterThan(transferIndex);
      expect(requestSequence[createIndex]?.body).toMatchObject({
        title: null,
        creationIntent: 'FILE_FIRST',
      });

      await titleInput.fill(title);
      await expect.poll(async () => (await api.getNote(noteId)).note?.title).toBe(title);
      const editorImage = page.locator('[data-note-image] img');
      await expect(editorImage).toBeVisible();
      await expect(editorImage).toHaveAttribute('src', /^blob:/);
      await expect
        .poll(() => editorImage.evaluate((image) => (image as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      await expectUiInvariants(page, { step: 'after setting first inline image Note title' });

      const firstPersisted = await requireNote(api, noteId);
      expect(firstPersisted.imageCount).toBe(1);
      expect(imageFileIds(firstPersisted.content)).toEqual([fileId]);
      const firstList = await api.listNotes({ size: 100 });
      expect(firstList.counts.active).toBe(1);
      expect(firstList.items.map((note) => note.id)).toEqual([noteId]);
      const originalImage = await api.getImageContentRaw(noteId, fileId);
      expect(originalImage.status()).toBe(200);
      expect(await originalImage.body()).toEqual(PNG_IMAGE.buffer);

      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      const reloadedEditorImage = page.locator('[data-note-image] img');
      await expect(reloadedEditorImage).toBeVisible();
      await expect
        .poll(() =>
          reloadedEditorImage.evaluate((image) => (image as HTMLImageElement).naturalWidth)
        )
        .toBeGreaterThan(0);
      await expectUiInvariants(page, {
        step: 'after reloading first inline image Note',
        allowBodyFocus: true,
      });

      await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(page.getByRole('link', { name: title })).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after returning from first inline image Note',
      });
      await page.getByRole('button', { name: 'Cards', exact: true }).click();
      const card = page
        .locator('article[data-note-row]')
        .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      const thumbnail = card.locator('[data-note-image-thumbnail] img');
      await expect(thumbnail).toBeVisible();
      await expect(thumbnail).toHaveAttribute('src', /^blob:/);
      await expect
        .poll(() => thumbnail.evaluate((image) => (image as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      await expectUiInvariants(page, { step: 'after showing first inline image Card thumbnail' });
      expect((await api.getImageThumbnailRaw(noteId, fileId)).status()).toBe(200);

      await card.getByRole('heading', { name: title, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
      const imageNode = page.locator('[data-note-image]');
      await expect(imageNode).toBeVisible();
      await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after opening first inline image Note from its Card',
      });
      await imageNode.click();
      await pressAndExpectFocus(
        page,
        'Delete',
        page
          .getByRole('alertdialog', { name: 'Remove inline image?' })
          .getByRole('button', { name: 'Cancel', exact: true })
      );
      const confirmation = page.getByRole('alertdialog', {
        name: 'Remove inline image?',
        exact: true,
      });
      await expect(confirmation).toBeVisible();
      await expectUiInvariants(page, { step: 'after opening first inline image removal guard' });
      const dialogBounds = await confirmation.boundingBox();
      expect(dialogBounds).not.toBeNull();
      expect(dialogBounds!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBounds!.y).toBeGreaterThanOrEqual(0);
      expect(dialogBounds!.x + dialogBounds!.width).toBeLessThanOrEqual(390);
      expect(dialogBounds!.y + dialogBounds!.height).toBeLessThanOrEqual(844);
      await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(confirmation).not.toBeVisible();
      await expect(imageNode).toBeVisible();
      await expectUiInvariants(page, { step: 'after cancelling first inline image removal' });
      expect(removalRequests).toEqual([]);
      const unchanged = await requireNote(api, noteId);
      expect(unchanged.version).toBe(firstPersisted.version);
      expect(unchanged.imageCount).toBe(1);
      expect(imageFileIds(unchanged.content)).toEqual([fileId]);
      const stillAttachedImage = await api.getImageContentRaw(noteId, fileId);
      expect(stillAttachedImage.status()).toBe(200);
      expect(await stillAttachedImage.body()).toEqual(PNG_IMAGE.buffer);

      await imageNode.click();
      await pressAndExpectFocus(
        page,
        'Delete',
        page
          .getByRole('alertdialog', { name: 'Remove inline image?' })
          .getByRole('button', { name: 'Cancel', exact: true })
      );
      await expect(confirmation).toBeVisible();
      await expectUiInvariants(page, { step: 'after reopening first inline image removal guard' });
      const noteAtRemoval = await requireNote(api, noteId);
      expect(noteAtRemoval.imageCount).toBe(1);
      expect(imageFileIds(noteAtRemoval.content)).toEqual([fileId]);
      const expectedVersion = noteAtRemoval.version;
      const removalResponsePromise = page.waitForResponse((response) => {
        return (
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === removalPath(noteId)
        );
      });
      await confirmation.getByRole('button', { name: 'Confirm removal', exact: true }).click();
      const removalResponse = await removalResponsePromise;
      expect(removalResponse.status()).toBe(200);
      const removalReceipt = (await removalResponse.json()) as {
        committedVersion: number;
        note: { content: unknown; imageCount: number; version: number };
      };
      expect(removalRequests).toHaveLength(1);
      expect(removalRequests[0]?.expectedVersion).toBe(String(expectedVersion));
      expect(removalReceipt.committedVersion).toBeGreaterThan(expectedVersion);
      expect(removalReceipt.note.version).toBe(removalReceipt.committedVersion);
      expect(removalReceipt.note.imageCount).toBe(0);
      expect(imageFileIds(removalReceipt.note.content)).toEqual([]);
      await expect(page.locator('[data-note-image]')).toHaveCount(0);
      await expectUiInvariants(page, { step: 'after confirming first inline image removal' });

      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
        title
      );
      await expect(page.locator('[data-note-image]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after reloading Note with removed first inline image',
        allowBodyFocus: true,
      });
      const detached = await requireNote(api, noteId);
      expect(detached.version).toBe(removalReceipt.committedVersion);
      expect(detached.imageCount).toBe(0);
      expect(imageFileIds(detached.content)).toEqual([]);
      const detachedList = await api.listNotes({ size: 100 });
      expect(detachedList.counts.active).toBe(1);
      expect(detachedList.items.map((note) => note.id)).toEqual([noteId]);
      expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(404);
      expect((await api.getImageThumbnailRaw(noteId, fileId)).status()).toBe(404);

      await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
      await expect(page).toHaveURL(/\/notes\/?$/);
      await expect(page.getByRole('link', { name: title })).toBeFocused();
      await expectUiInvariants(page, {
        step: 'after returning from first inline image Note',
      });
      await page.reload();
      await page.getByRole('button', { name: 'Cards', exact: true }).click();
      const updatedCard = page
        .locator('article[data-note-row]')
        .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      await expect(updatedCard).toBeVisible();
      await expect(updatedCard.locator('[data-note-image-thumbnail]')).toHaveCount(0);
      await expectUiInvariants(page, {
        step: 'after verifying first inline image removal in Cards',
      });
    }
  );
});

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
    await expectUiInvariants(page, { step: 'after opening inline image Note Card list' });
    await page.getByRole('button', { name: `More actions for ${title}` }).click();
    await page.getByRole('menuitem', { name: 'Move to Trash', exact: true }).click();
    const trashDialog = page.getByRole('alertdialog', {
      name: `Move ${title} to Trash?`,
      exact: true,
    });
    await expect(trashDialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening inline image Note trash guard' });
    await trashDialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    const activeCollectionButton = page.getByRole('button', { name: 'Active 0', exact: true });
    await expect(activeCollectionButton).toBeVisible();
    await expect(activeCollectionButton).toBeFocused();
    await expectUiInvariants(page, { step: 'after moving inline image Note to Trash' });
    expect((await api.getNote(noteId)).status).toBe(404);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(404);
    await page.getByRole('button', { name: `Undo Note ${noteId} delete` }).click();

    const restoredHeading = page.getByRole('heading', { name: title, exact: true });
    await expect(restoredHeading).toBeVisible();
    // known defect #144: Undo can leave focus on body after restoring the Note.
    await expectUiInvariants(page, {
      step: 'after restoring inline image Note from Trash',
      allowBodyFocus: true,
    });
    await restoredHeading.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(page.getByRole('button', { name: 'Back to Notes', exact: true })).toBeFocused();
    await expectUiInvariants(page, {
      step: 'after reopening restored inline image Note',
    });
    const readsBeforeReload = requests.filter(
      (request) => request.method === 'GET' && request.pathname === contentPath
    ).length;
    await page.reload();
    const image = page.locator('[data-note-image] img');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(
        () =>
          requests.filter((request) => request.method === 'GET' && request.pathname === contentPath)
            .length
      )
      .toBeGreaterThan(readsBeforeReload);
    await expectUiInvariants(page, {
      step: 'after reloading restored inline image Note',
      allowBodyFocus: true,
    });

    const persisted = await requireNote(api, noteId);
    expect(persisted.imageCount).toBe(1);
    expect(imageFileIds(persisted.content)).toEqual([fileId]);
    expect((await api.getImageContentRaw(noteId, fileId)).status()).toBe(200);
    expectRequestsStayOnApp(requests, appOrigin);
  }
);
