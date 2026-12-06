import type { AxiosProgressEvent } from 'axios';
import { apiClient } from '@/lib/api-client';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type {
  NoteDetail,
  NoteImageMutationResponse,
  NoteTransferResponse,
  NoteUploadDescriptor,
  NoteUploadPolicy,
  UploadSnapshot,
} from '../types';

const imagePath = (noteId: number, fileId: string) => `/notes/${noteId}/images/${fileId}`;

export const noteImageApi = {
  policy: (signal?: AbortSignal) =>
    signal
      ? apiClient.get<NoteUploadPolicy>('/notes/images/policy', { signal })
      : apiClient.get<NoteUploadPolicy>('/notes/images/policy'),

  prepare: (
    noteId: number,
    idempotencyKey: string,
    descriptor: NoteUploadDescriptor,
    signal?: AbortSignal
  ) =>
    apiClient.post<UploadSnapshot>(`/notes/${noteId}/images/prepare`, descriptor, {
      headers: { 'Idempotency-Key': idempotencyKey },
      ...(signal ? { signal } : {}),
    }),

  transfer: (
    noteId: number,
    fileId: string,
    file: Blob,
    onUploadProgress?: (event: AxiosProgressEvent) => void,
    signal?: AbortSignal
  ) =>
    apiClient.put<NoteTransferResponse>(`${imagePath(noteId, fileId)}/content`, file, {
      headers: { 'Content-Type': 'application/octet-stream' },
      ...(onUploadProgress ? { onUploadProgress } : {}),
      ...(signal ? { signal } : {}),
    }),

  inspect: (noteId: number, fileId: string, signal?: AbortSignal) =>
    signal
      ? apiClient.get<UploadSnapshot>(`${imagePath(noteId, fileId)}/upload`, { signal })
      : apiClient.get<UploadSnapshot>(`${imagePath(noteId, fileId)}/upload`),

  finalize: (
    noteId: number,
    fileId: string,
    operationKey: string,
    expectedVersion: number,
    content: RichTextDocument | null,
    signal?: AbortSignal
  ) =>
    apiClient.post<NoteImageMutationResponse>(
      `${imagePath(noteId, fileId)}/finalize`,
      { content },
      {
        headers: {
          'Idempotency-Key': operationKey,
          'X-Expected-Version': String(expectedVersion),
        },
        ...(signal ? { signal } : {}),
      }
    ),

  remove: (
    noteId: number,
    operationKey: string,
    expectedVersion: number,
    content: RichTextDocument | null,
    signal?: AbortSignal
  ) =>
    apiClient.post<NoteImageMutationResponse>(
      `/notes/${noteId}/images/remove`,
      { content },
      {
        headers: {
          'Idempotency-Key': operationKey,
          'X-Expected-Version': String(expectedVersion),
        },
        ...(signal ? { signal } : {}),
      }
    ),

  getOriginal: (noteId: number, fileId: string, signal?: AbortSignal) =>
    apiClient.get<Blob>(`${imagePath(noteId, fileId)}/content`, {
      responseType: 'blob',
      ...(signal ? { signal } : {}),
    }),

  getThumbnail: (noteId: number, fileId: string, signal?: AbortSignal) =>
    apiClient.get<Blob>(`${imagePath(noteId, fileId)}/thumbnail`, {
      responseType: 'blob',
      ...(signal ? { signal } : {}),
    }),

  getNote: (noteId: number, signal?: AbortSignal) =>
    signal
      ? apiClient.get<NoteDetail>(`/notes/${noteId}`, { signal })
      : apiClient.get<NoteDetail>(`/notes/${noteId}`),
};
