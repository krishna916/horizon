import type { APIRequestContext, APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { FileFixture } from './files';

export interface CreateTaskInput {
  title: string;
  priority?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  dueDate?: string;
  description?: unknown;
  checklist?: { title: string; dueDate?: string | null }[];
  tags?: TaskTagInput[];
}

export type TaskTagInput = { name: string } | { id: number };

export interface TaskTag {
  id: number;
  name: string;
}

export interface CreatedTask {
  id: number;
  key: string;
  title: string;
}

export interface ChecklistItemResponse {
  id: number;
  title: string;
  dueDate: string | null;
  completedAt: string | null;
  position: number;
}

export interface TaskDetail {
  id: number;
  key: string;
  title: string;
  priority: string | null;
  dueDate: string | null;
  inbox: boolean;
  description: unknown;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  checklist: ChecklistItemResponse[];
  tags: TaskTag[];
}

export type UpdateTaskInput = Partial<
  Pick<TaskDetail, 'title' | 'priority' | 'dueDate' | 'description'>
> & { tags?: TaskTagInput[] };

export type ChecklistItemPatch = { title: string } | { dueDate: string | null };

export interface TaskSummary {
  id: number;
  key: string;
  title: string;
  priority: string | null;
  dueDate: string | null;
  inbox: boolean;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: TaskTag[];
}

export interface CreatedNote {
  id: number;
  title: string | null;
  version: number;
}

export interface NoteDetail {
  id: number;
  title: string | null;
  version: number;
  content: unknown;
  attachmentCount: number;
  imageCount: number;
  inbox: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: TaskTag[];
}

export interface NoteSummary {
  id: number;
  title: string | null;
  preview: unknown;
  version: number;
  attachmentCount: number;
  imageCount: number;
  inbox: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tags: TaskTag[];
}

export interface NoteListCounts {
  active: number;
  archived: number;
}

export interface NoteListResponse {
  items: NoteSummary[];
  page: number;
  size: number;
  hasNext: boolean;
  counts: NoteListCounts;
}

export interface NoteListParams {
  collection?: 'active' | 'archived';
  page?: number;
  size?: number;
  sort?: 'updated_desc' | 'updated_asc' | 'title_asc';
}

export type NoteListRawParams = {
  collection?: string;
  page?: number;
  size?: number;
  sort?: string;
};

export interface CreateNoteInput {
  title?: string | null;
  content?: unknown;
  tags?: TaskTagInput[];
}

export interface UpdateNoteInput {
  title?: string | null;
  content?: unknown;
  tags?: TaskTagInput[];
  expectedVersion: number;
}

export interface NoteAttachment {
  fileId: string;
  originalFilename: string;
  format: string;
  sizeBytes: number;
  attachedAt: string;
}

export interface NoteAttachmentList {
  items: NoteAttachment[];
}

export interface NoteUploadSnapshot {
  fileId: string;
  lifecycle: string;
  expiresAt: string;
  attachedAt: string | null;
  removedAt: string | null;
}

export type NoteTransferDisposition =
  'VERIFIED' | 'ALREADY_VERIFIED' | 'RETRYABLE_FAILURE' | 'OUTCOME_UNKNOWN';

export interface NoteTransferResponse {
  disposition: NoteTransferDisposition;
  upload: NoteUploadSnapshot;
}

export interface NoteImageMutationResponse {
  committedVersion: number;
  note: NoteDetail;
}

export interface InsertedNoteImage {
  fileId: string;
  receipt: NoteImageMutationResponse;
}

/** Seeds data through the real HTTP API as the user owning `request`'s session. */
export function createApi(request: APIRequestContext) {
  const createNoteRaw = (
    input: CreateNoteInput | string,
    idempotencyKey: string | null = randomUUID()
  ): Promise<APIResponse> =>
    request.post('/api/v1/notes', {
      data: input,
      headers: {
        'Content-Type': 'application/json',
        ...(idempotencyKey === null ? {} : { 'Idempotency-Key': idempotencyKey }),
      },
    });
  const updateNoteRaw = (id: number, patch: UpdateNoteInput | string): Promise<APIResponse> =>
    request.patch(`/api/v1/notes/${id}`, {
      data: patch,
      headers: { 'Content-Type': 'application/json' },
    });
  const getNoteRaw = (id: number): Promise<APIResponse> => request.get(`/api/v1/notes/${id}`);
  const archiveNote = (id: number, expectedVersion: number): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${id}/archive`, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
    });
  const restoreArchivedNote = (id: number, expectedVersion: number): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${id}/restore`, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
    });
  const deleteNote = (id: number, expectedVersion: number): Promise<APIResponse> =>
    request.delete(`/api/v1/notes/${id}`, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
    });
  const restoreDeletedNote = (id: number, expectedVersion: number): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${id}/restore-deleted`, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
    });
  const listNotesRaw = (params: NoteListRawParams): Promise<APIResponse> =>
    request.get('/api/v1/notes', { params });

  const fileDescriptor = (fixture: FileFixture) => ({
    originalFilename: fixture.name,
    declaredContentType: fixture.mimeType,
    expectedSize: fixture.buffer.length,
    expectedSha256: fixture.sha256Hex(),
  });
  const prepareAttachmentRaw = (
    noteId: number,
    fixture: FileFixture,
    idempotencyKey: string = randomUUID()
  ): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${noteId}/files/prepare`, {
      data: fileDescriptor(fixture),
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  const transferAttachmentRaw = (
    noteId: number,
    fileId: string,
    fixture: FileFixture
  ): Promise<APIResponse> =>
    request.put(`/api/v1/notes/${noteId}/files/${fileId}/content`, {
      data: fixture.buffer,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  const inspectAttachmentUploadRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/files/${fileId}/upload`);
  const listAttachmentsRaw = (noteId: number): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/files`);
  const downloadAttachmentRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/files/${fileId}/download`);
  const previewAttachmentRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/files/${fileId}/preview`);
  const finalizeAttachmentRaw = (
    noteId: number,
    fileId: string,
    expectedVersion: number
  ): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${noteId}/files/${fileId}/finalize`, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
    });
  const removeAttachmentRaw = (
    noteId: number,
    fileId: string,
    expectedVersion?: number
  ): Promise<APIResponse> =>
    request.delete(`/api/v1/notes/${noteId}/files/${fileId}`, {
      headers:
        expectedVersion === undefined ? {} : { 'X-Expected-Version': String(expectedVersion) },
    });
  const prepareImageRaw = (
    noteId: number,
    fixture: FileFixture,
    idempotencyKey: string = randomUUID()
  ): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${noteId}/images/prepare`, {
      data: fileDescriptor(fixture),
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  const transferImageRaw = (
    noteId: number,
    fileId: string,
    fixture: FileFixture
  ): Promise<APIResponse> =>
    request.put(`/api/v1/notes/${noteId}/images/${fileId}/content`, {
      data: fixture.buffer,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  const inspectImageUploadRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/images/${fileId}/upload`);
  const finalizeImageRaw = (
    noteId: number,
    fileId: string,
    expectedVersion: number,
    content: unknown,
    idempotencyKey: string = randomUUID()
  ): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${noteId}/images/${fileId}/finalize`, {
      data: { content },
      headers: {
        'Idempotency-Key': idempotencyKey,
        'X-Expected-Version': String(expectedVersion),
      },
    });
  const removeImagesRaw = (
    noteId: number,
    expectedVersion: number,
    content: unknown,
    idempotencyKey: string = randomUUID()
  ): Promise<APIResponse> =>
    request.post(`/api/v1/notes/${noteId}/images/remove`, {
      data: { content },
      headers: {
        'Idempotency-Key': idempotencyKey,
        'X-Expected-Version': String(expectedVersion),
      },
    });
  const getImageContentRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/images/${fileId}/content`);
  const getImageThumbnailRaw = (noteId: number, fileId: string): Promise<APIResponse> =>
    request.get(`/api/v1/notes/${noteId}/images/${fileId}/thumbnail`);

  const expectStatus = async (
    response: APIResponse,
    expectedStatus: number,
    action: string
  ): Promise<void> => {
    if (response.status() !== expectedStatus) {
      throw new Error(`${action} failed: HTTP ${response.status()} ${await response.text()}`);
    }
  };

  return {
    async createTask(input: CreateTaskInput): Promise<CreatedTask> {
      const response = await request.post('/api/v1/tasks', { data: input });
      if (response.status() !== 201) {
        throw new Error(`Creating task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { id, key, title } = (await response.json()) as CreatedTask;
      return { id, key, title };
    },

    async getTask(id: number): Promise<{ status: number; task?: TaskDetail }> {
      const response = await request.get(`/api/v1/tasks/${id}`);
      if (response.status() === 404) return { status: 404 };
      if (response.status() !== 200) {
        throw new Error(`Getting task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return { status: 200, task: (await response.json()) as TaskDetail };
    },

    async updateTask(id: number, patch: UpdateTaskInput): Promise<TaskDetail> {
      const response = await request.patch(`/api/v1/tasks/${id}`, { data: patch });
      if (!response.ok()) {
        throw new Error(`Updating task failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return (await response.json()) as TaskDetail;
    },

    async addChecklistItem(taskId: number, title: string): Promise<ChecklistItemResponse> {
      const response = await request.post(`/api/v1/tasks/${taskId}/checklist-items`, {
        data: { title },
      });
      if (!response.ok()) {
        throw new Error(
          `Adding checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async removeChecklistItem(taskId: number, itemId: number): Promise<void> {
      const response = await request.delete(`/api/v1/tasks/${taskId}/checklist-items/${itemId}`);
      if (response.status() !== 204) {
        throw new Error(
          `Removing checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async reorderChecklist(taskId: number, itemIds: number[]): Promise<ChecklistItemResponse[]> {
      const response = await request.put(`/api/v1/tasks/${taskId}/checklist-items/order`, {
        data: { itemIds },
      });
      if (!response.ok()) {
        throw new Error(
          `Reordering checklist failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse[];
    },

    async completeChecklistItem(taskId: number, itemId: number): Promise<ChecklistItemResponse> {
      const response = await request.post(
        `/api/v1/tasks/${taskId}/checklist-items/${itemId}/complete`
      );
      if (!response.ok()) {
        throw new Error(
          `Completing checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async patchChecklistItem(
      taskId: number,
      itemId: number,
      patch: ChecklistItemPatch
    ): Promise<ChecklistItemResponse> {
      const response = await request.patch(`/api/v1/tasks/${taskId}/checklist-items/${itemId}`, {
        data: patch,
      });
      if (!response.ok()) {
        throw new Error(
          `Updating checklist item failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as ChecklistItemResponse;
    },

    async listTasks(): Promise<TaskSummary[]> {
      const response = await request.get('/api/v1/tasks');
      if (response.status() !== 200) {
        throw new Error(`Listing tasks failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { items } = (await response.json()) as { items: TaskSummary[] };
      return items;
    },

    async suggestTags(prefix: string): Promise<TaskTag[]> {
      const response = await request.get('/api/v1/tags/suggestions', {
        params: { q: prefix },
      });
      if (response.status() !== 200) {
        throw new Error(
          `Getting tag suggestions failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      const { items } = (await response.json()) as { items: TaskTag[] };
      return items;
    },

    async completeTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/complete`);
      if (!response.ok()) {
        throw new Error(
          `Completing task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async reopenTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/reopen`);
      if (!response.ok()) {
        throw new Error(
          `Reopening task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async archiveTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/archive`);
      if (!response.ok()) {
        throw new Error(
          `Archiving task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async restoreArchivedTask(id: number): Promise<void> {
      const response = await request.post(`/api/v1/tasks/${id}/restore`);
      if (!response.ok()) {
        throw new Error(
          `Restoring archived task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
    },

    async deleteTask(id: number): Promise<void> {
      const response = await request.delete(`/api/v1/tasks/${id}`);
      if (!response.ok()) {
        throw new Error(`Deleting task failed: HTTP ${response.status()} ${await response.text()}`);
      }
    },

    async restoreDeletedTask(id: number): Promise<TaskDetail> {
      const response = await request.post(`/api/v1/tasks/${id}/restore-deleted`);
      if (!response.ok()) {
        throw new Error(
          `Restoring deleted task failed: HTTP ${response.status()} ${await response.text()}`
        );
      }
      return (await response.json()) as TaskDetail;
    },

    createNoteRaw,

    async createNote(
      input: CreateNoteInput,
      idempotencyKey: string = randomUUID()
    ): Promise<CreatedNote> {
      const response = await createNoteRaw(input, idempotencyKey);
      if (response.status() !== 201) {
        throw new Error(`Creating Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { id, title, version } = (await response.json()) as CreatedNote;
      return { id, title, version };
    },

    updateNoteRaw,

    async updateNote(
      id: number,
      patch: UpdateNoteInput
    ): Promise<{ status: number; version?: number }> {
      const response = await updateNoteRaw(id, patch);
      if (response.status() === 409) return { status: 409 };
      if (response.status() !== 200) {
        throw new Error(`Updating Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      const { version } = (await response.json()) as { version: number };
      return { status: 200, version };
    },

    getNoteRaw,

    async getNote(id: number): Promise<{ status: number; note?: NoteDetail }> {
      const response = await getNoteRaw(id);
      if (response.status() === 404) return { status: 404 };
      if (response.status() !== 200) {
        throw new Error(`Getting Note failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return { status: 200, note: (await response.json()) as NoteDetail };
    },

    async listNotes(params: NoteListParams = {}): Promise<NoteListResponse> {
      const response = await listNotesRaw(params);
      if (response.status() !== 200) {
        throw new Error(`Listing Notes failed: HTTP ${response.status()} ${await response.text()}`);
      }
      return (await response.json()) as NoteListResponse;
    },

    listNotesRaw,
    archiveNote,
    restoreArchivedNote,
    deleteNote,
    restoreDeletedNote,

    prepareAttachmentRaw,
    transferAttachmentRaw,
    inspectAttachmentUploadRaw,
    listAttachmentsRaw,
    downloadAttachmentRaw,
    previewAttachmentRaw,
    finalizeAttachmentRaw,
    removeAttachmentRaw,

    async uploadAttachment(
      noteId: number,
      fixture: FileFixture,
      expectedVersion: number
    ): Promise<{ fileId: string; note: NoteDetail }> {
      const prepared = await prepareAttachmentRaw(noteId, fixture);
      await expectStatus(prepared, 200, 'Preparing Note attachment');
      const { fileId } = (await prepared.json()) as NoteUploadSnapshot;
      const transferred = await transferAttachmentRaw(noteId, fileId, fixture);
      await expectStatus(transferred, 200, 'Transferring Note attachment');
      const transferResult = (await transferred.json()) as NoteTransferResponse;
      if (
        transferResult.disposition !== 'VERIFIED' &&
        transferResult.disposition !== 'ALREADY_VERIFIED'
      ) {
        throw new Error(
          `Transferring Note attachment did not verify: ${transferResult.disposition}`
        );
      }
      const finalized = await finalizeAttachmentRaw(noteId, fileId, expectedVersion);
      await expectStatus(finalized, 200, 'Finalizing Note attachment');
      return { fileId, note: (await finalized.json()) as NoteDetail };
    },

    async listAttachments(noteId: number): Promise<NoteAttachmentList> {
      const response = await listAttachmentsRaw(noteId);
      await expectStatus(response, 200, 'Listing Note attachments');
      return (await response.json()) as NoteAttachmentList;
    },

    async removeAttachment(
      noteId: number,
      fileId: string,
      expectedVersion: number
    ): Promise<NoteDetail> {
      const response = await removeAttachmentRaw(noteId, fileId, expectedVersion);
      await expectStatus(response, 200, 'Removing Note attachment');
      return (await response.json()) as NoteDetail;
    },

    prepareImageRaw,
    transferImageRaw,
    inspectImageUploadRaw,
    finalizeImageRaw,
    removeImagesRaw,
    getImageContentRaw,
    getImageThumbnailRaw,

    async insertImage(
      noteId: number,
      fixture: FileFixture,
      options: { version: number; contentBuilder: (fileId: string) => unknown }
    ): Promise<InsertedNoteImage> {
      const prepared = await prepareImageRaw(noteId, fixture);
      await expectStatus(prepared, 200, 'Preparing Note inline image');
      const { fileId } = (await prepared.json()) as NoteUploadSnapshot;
      const transferred = await transferImageRaw(noteId, fileId, fixture);
      await expectStatus(transferred, 200, 'Transferring Note inline image');
      const transferResult = (await transferred.json()) as NoteTransferResponse;
      if (
        transferResult.disposition !== 'VERIFIED' &&
        transferResult.disposition !== 'ALREADY_VERIFIED'
      ) {
        throw new Error(
          `Transferring Note inline image did not verify: ${transferResult.disposition}`
        );
      }
      const finalized = await finalizeImageRaw(
        noteId,
        fileId,
        options.version,
        options.contentBuilder(fileId)
      );
      await expectStatus(finalized, 200, 'Finalizing Note inline image');
      return { fileId, receipt: (await finalized.json()) as NoteImageMutationResponse };
    },

    async removeImages(
      noteId: number,
      expectedVersion: number,
      content: unknown,
      idempotencyKey: string = randomUUID()
    ): Promise<NoteImageMutationResponse> {
      const response = await removeImagesRaw(noteId, expectedVersion, content, idempotencyKey);
      await expectStatus(response, 200, 'Removing Note inline images');
      return (await response.json()) as NoteImageMutationResponse;
    },
  };
}
