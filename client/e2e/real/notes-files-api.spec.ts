import { randomUUID } from 'node:crypto';
import type { APIResponse } from '@playwright/test';
import { createApi, type NoteDetail } from '../support/api';
import { CSV_FILE, PNG_IMAGE, SECOND_PNG_IMAGE, TEXT_FILE } from '../support/files';
import { expect, test } from '../support/fixtures';
import { createOtherOwnerContext, uniqueTagName } from '../support/tag-test-helpers';

type NotesApi = ReturnType<typeof createApi>;

interface NoteProblemDetails {
  title?: string;
  status: number;
  detail?: string;
  instance?: string;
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

function imageDocument(fileId: string, occurrences = 1): Record<string, unknown> {
  return {
    type: 'doc',
    content: Array.from({ length: occurrences }, () => ({
      type: 'image',
      attrs: { fileId },
    })),
  };
}

function imageFileIds(document: unknown): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as Record<string, unknown>;
    if (node.type === 'image' && typeof node.attrs === 'object' && node.attrs !== null) {
      const fileId = (node.attrs as Record<string, unknown>).fileId;
      if (typeof fileId === 'string') found.push(fileId);
    }
    visit(node.content);
  };
  visit(document);
  return found;
}

function instantNanoseconds(value: string): bigint {
  const match = /^(.*?)(?:\.(\d+))?Z$/.exec(value);
  if (!match) throw new Error(`Expected an ISO-8601 UTC instant, received ${value}`);
  const milliseconds = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(milliseconds)) throw new Error(`Invalid instant ${value}`);
  const fractionalNanoseconds = BigInt((match[2] ?? '').padEnd(9, '0'));
  return BigInt(milliseconds) * 1_000_000n + fractionalNanoseconds;
}

async function readProblemDetails(
  response: APIResponse,
  expectedStatus: number
): Promise<NoteProblemDetails> {
  expect(response.status()).toBe(expectedStatus);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  const problem = (await response.json()) as NoteProblemDetails;
  expect(problem.status).toBe(expectedStatus);
  return problem;
}

async function requireNote(api: NotesApi, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

function expectPrivateBody(body: string): void {
  expect(body).not.toMatch(/https?:\/\/|:8333|X-Amz/i);
}

test(
  'lists three finalized attachments in attachedAt order and reports their count',
  { tag: ['@AC-78.1'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Three Note attachments') });
    const first = await api.uploadAttachment(created.id, TEXT_FILE, created.version);
    const second = await api.uploadAttachment(created.id, CSV_FILE, first.note.version);
    const third = await api.uploadAttachment(created.id, TEXT_FILE, second.note.version);

    const attachments = await api.listAttachments(created.id);
    expect(attachments.items).toHaveLength(3);
    expect(new Set(attachments.items.map((item) => item.fileId)).size).toBe(3);
    const sorted = [...attachments.items].sort((left, right) => {
      const leftTime = instantNanoseconds(left.attachedAt);
      const rightTime = instantNanoseconds(right.attachedAt);
      if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
      return left.fileId.localeCompare(right.fileId);
    });
    expect(attachments.items.map((item) => item.fileId)).toEqual(sorted.map((item) => item.fileId));
    expect(attachments.items.map((item) => item.fileId)).toEqual(
      expect.arrayContaining([first.fileId, second.fileId, third.fileId])
    );
    expect((await requireNote(api, created.id)).attachmentCount).toBe(3);
    expect(third.note.attachmentCount).toBe(3);
  }
);

test(
  'hides attachment routes across owners and Notes without changing the owning Note',
  { tag: ['@AC-78.2'] },
  async ({ api, browser, baseURL }) => {
    const created = await api.createNote({
      title: uniqueTitle('Private Note attachment'),
      content: textDocument('Private body survives unauthorized file operations'),
      tags: [{ name: uniqueTagName() }],
    });
    const attached = await api.uploadAttachment(created.id, TEXT_FILE, created.version);
    const noteTwo = await api.createNote({ title: uniqueTitle('Unrelated Note') });
    const originalList = await api.listAttachments(created.id);
    const originalNote = await requireNote(api, created.id);

    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const crossOwnerResponses = [
        await otherApi.listAttachmentsRaw(created.id),
        await otherApi.downloadAttachmentRaw(created.id, attached.fileId),
        await otherApi.inspectAttachmentUploadRaw(created.id, attached.fileId),
        await otherApi.prepareAttachmentRaw(created.id, TEXT_FILE),
        await otherApi.finalizeAttachmentRaw(created.id, attached.fileId, attached.note.version),
        await otherApi.removeAttachmentRaw(created.id, attached.fileId, attached.note.version),
      ];
      for (const response of crossOwnerResponses) {
        expect(response.status()).toBe(404);
        const body = await response.text();
        expect(body).not.toContain(attached.fileId);
        expect(body).not.toContain(TEXT_FILE.name);
      }
    } finally {
      await otherContext.close();
    }

    const sameOwnerWrongNoteResponses = [
      await api.downloadAttachmentRaw(noteTwo.id, attached.fileId),
      await api.removeAttachmentRaw(noteTwo.id, attached.fileId, noteTwo.version),
      await api.inspectAttachmentUploadRaw(noteTwo.id, attached.fileId),
    ];
    for (const response of sameOwnerWrongNoteResponses) {
      expect(response.status()).toBe(404);
      const body = await response.text();
      expect(body).not.toContain(attached.fileId);
      expect(body).not.toContain(TEXT_FILE.name);
    }

    const unchanged = await requireNote(api, created.id);
    expect(unchanged.version).toBe(originalNote.version);
    expect(unchanged.attachmentCount).toBe(originalNote.attachmentCount);
    expect(await api.listAttachments(created.id)).toEqual(originalList);
    expect((await api.downloadAttachmentRaw(created.id, attached.fileId)).status()).toBe(200);
  }
);

test(
  'requires an attachment version, preserves stale files, and replays removal without another version',
  { tag: ['@AC-78.4'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Remove Note attachment') });
    const attached = await api.uploadAttachment(created.id, TEXT_FILE, created.version);

    await readProblemDetails(await api.removeAttachmentRaw(created.id, attached.fileId), 400);
    await readProblemDetails(
      await api.removeAttachmentRaw(created.id, attached.fileId, created.version),
      409
    );
    expect((await api.downloadAttachmentRaw(created.id, attached.fileId)).status()).toBe(200);

    const removed = await api.removeAttachment(created.id, attached.fileId, attached.note.version);
    expect(removed.version).toBe(attached.note.version + 1);
    expect(removed.attachmentCount).toBe(0);
    expect((await api.listAttachments(created.id)).items).toEqual([]);
    await readProblemDetails(await api.downloadAttachmentRaw(created.id, attached.fileId), 404);

    const replay = await api.removeAttachmentRaw(
      created.id,
      attached.fileId,
      attached.note.version
    );
    expect(replay.status()).toBe(200);
    expect((await replay.json()) as NoteDetail).toEqual(removed);
    expect((await requireNote(api, created.id)).version).toBe(removed.version);
  }
);

test(
  'serves attachments with private download headers and no storage URLs in Note responses',
  { tag: ['@AC-78.5'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Private attachment headers') });
    const prepared = await api.prepareAttachmentRaw(created.id, TEXT_FILE);
    expect(prepared.status()).toBe(200);
    const { fileId } = (await prepared.json()) as { fileId: string };
    const transfer = await api.transferAttachmentRaw(created.id, fileId, TEXT_FILE);
    expect(transfer.status()).toBe(200);
    const finalized = await api.finalizeAttachmentRaw(created.id, fileId, created.version);
    expect(finalized.status()).toBe(200);

    const download = await api.downloadAttachmentRaw(created.id, fileId);
    expect(download.status()).toBe(200);
    const downloadHeaders = download.headers();
    expect(downloadHeaders['content-disposition']).toContain('attachment');
    expect(downloadHeaders['cache-control']).toContain('private');
    expect(downloadHeaders['cache-control']).toContain('no-store');
    expect(downloadHeaders['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(await download.body())).toEqual(TEXT_FILE.buffer);

    const listResponse = await api.listAttachmentsRaw(created.id);
    const detailResponse = await api.getNoteRaw(created.id);
    expect(listResponse.status()).toBe(200);
    expect(detailResponse.status()).toBe(200);
    for (const response of [finalized, listResponse, detailResponse]) {
      expectPrivateBody(await response.text());
    }
  }
);

test(
  'returns inline image bytes and a private thumbnail after image finalization',
  { tag: ['@AC-79.1'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Inline image bytes') });
    const inserted = await api.insertImage(created.id, PNG_IMAGE, {
      version: created.version,
      contentBuilder: (fileId) => imageDocument(fileId),
    });
    expect(inserted.receipt.committedVersion).toBe(created.version + 1);
    expect(inserted.receipt.note.imageCount).toBe(1);
    expect(imageFileIds(inserted.receipt.note.content)).toEqual([inserted.fileId]);

    const persisted = await requireNote(api, created.id);
    expect(persisted.imageCount).toBe(1);
    expect(imageFileIds(persisted.content)).toEqual([inserted.fileId]);

    const original = await api.getImageContentRaw(created.id, inserted.fileId);
    const thumbnail = await api.getImageThumbnailRaw(created.id, inserted.fileId);
    for (const response of [original, thumbnail]) {
      expect(response.status()).toBe(200);
      const headers = response.headers();
      expect(headers['content-type']).toContain('image/');
      expect(headers['cache-control']).toContain('private');
      expect(headers['cache-control']).toContain('no-store');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['content-disposition']).toContain('inline');
    }
    expect(original.headers()['content-type']).toContain('image/png');
    expect(Buffer.from(await original.body())).toEqual(PNG_IMAGE.buffer);
    expect(Buffer.from(await thumbnail.body()).length).toBeGreaterThan(0);
  }
);

test(
  'requires the image removal endpoint and preserves a file while another occurrence remains',
  { tag: ['@AC-79.3'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Inline image removal') });
    const inserted = await api.insertImage(created.id, SECOND_PNG_IMAGE, {
      version: created.version,
      contentBuilder: (fileId) => imageDocument(fileId),
    });

    // validatePatch rejects dropping a live occurrence; NoteExceptionHandler maps that conflict to 409.
    const ordinaryPatch = await api.updateNoteRaw(created.id, {
      expectedVersion: inserted.receipt.note.version,
      content: textDocument('The image is still live'),
    });
    await readProblemDetails(ordinaryPatch, 409);
    expect((await api.getImageContentRaw(created.id, inserted.fileId)).status()).toBe(200);

    const staleRemoval = await api.removeImagesRaw(
      created.id,
      created.version,
      textDocument('Stale removal does not commit')
    );
    await readProblemDetails(staleRemoval, 409);
    expect((await api.getImageContentRaw(created.id, inserted.fileId)).status()).toBe(200);

    const duplicatedContent = imageDocument(inserted.fileId, 2);
    const duplicatedResponse = await api.updateNoteRaw(created.id, {
      expectedVersion: inserted.receipt.note.version,
      content: duplicatedContent,
    });
    expect(duplicatedResponse.status()).toBe(200);
    const duplicated = (await duplicatedResponse.json()) as NoteDetail;
    expect(duplicated.imageCount).toBe(2);

    const removedOne = await api.removeImages(
      created.id,
      duplicated.version,
      imageDocument(inserted.fileId)
    );
    expect(removedOne.committedVersion).toBe(duplicated.version + 1);
    expect(removedOne.note.imageCount).toBe(1);
    expect(imageFileIds(removedOne.note.content)).toEqual([inserted.fileId]);
    expect((await api.getImageContentRaw(created.id, inserted.fileId)).status()).toBe(200);
  }
);

test(
  'scopes inline images by owner and Note and preserves image bytes through archive and trash restore',
  { tag: ['@AC-79.4'] },
  async ({ api, browser, baseURL }) => {
    const created = await api.createNote({ title: uniqueTitle('Scoped inline image') });
    const inserted = await api.insertImage(created.id, PNG_IMAGE, {
      version: created.version,
      contentBuilder: (fileId) => imageDocument(fileId),
    });
    const noteTwo = await api.createNote({ title: uniqueTitle('Other Note image scope') });
    const noteTwoBefore = await requireNote(api, noteTwo.id);

    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const crossOwnerResponses = [
        await otherApi.getImageContentRaw(created.id, inserted.fileId),
        await otherApi.getImageThumbnailRaw(created.id, inserted.fileId),
        await otherApi.inspectImageUploadRaw(created.id, inserted.fileId),
        await otherApi.removeImagesRaw(
          created.id,
          inserted.receipt.note.version,
          textDocument('Foreign owner cannot remove images')
        ),
      ];
      for (const response of crossOwnerResponses) {
        expect(response.status()).toBe(404);
        expect(await response.text()).not.toContain(inserted.fileId);
      }
    } finally {
      await otherContext.close();
    }

    const foreignReferencePatch = await api.updateNoteRaw(noteTwo.id, {
      expectedVersion: noteTwoBefore.version,
      content: imageDocument(inserted.fileId),
    });
    await readProblemDetails(foreignReferencePatch, 409);
    expect(await requireNote(api, noteTwo.id)).toEqual(noteTwoBefore);
    await readProblemDetails(await api.getImageContentRaw(noteTwo.id, inserted.fileId), 404);

    const archived = await api.archiveNote(created.id, inserted.receipt.note.version);
    expect(archived.status()).toBe(200);
    expect((await api.getImageContentRaw(created.id, inserted.fileId)).status()).toBe(200);

    const deleted = await api.deleteNote(created.id, inserted.receipt.note.version + 1);
    expect(deleted.status()).toBe(200);
    const deletion = (await deleted.json()) as { id: number; version: number };
    await readProblemDetails(await api.getImageContentRaw(created.id, inserted.fileId), 404);
    await readProblemDetails(await api.getImageThumbnailRaw(created.id, inserted.fileId), 404);

    const restored = await api.restoreDeletedNote(created.id, deletion.version);
    expect(restored.status()).toBe(200);
    const restoredNote = (await restored.json()) as NoteDetail;
    expect(restoredNote.imageCount).toBe(1);
    const restoredContent = await api.getImageContentRaw(created.id, inserted.fileId);
    expect(restoredContent.status()).toBe(200);
    expect(Buffer.from(await restoredContent.body())).toEqual(PNG_IMAGE.buffer);
  }
);
