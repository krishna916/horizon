import type { AxiosProgressEvent } from 'axios';
import { apiClient } from '@/lib/api-client';
import type {
  AttachmentListResponse,
  NoteDetail,
  NoteUploadDescriptor,
  NoteUploadPolicy,
  NoteTransferResponse,
  UploadSnapshot,
} from '../types';

const noteFilesPath = (noteId: number) => `/notes/${noteId}/files`;
const uploadPath = (noteId: number, fileId: string) => `${noteFilesPath(noteId)}/${fileId}`;

export const noteAttachmentApi = {
  policy: (signal?: AbortSignal) =>
    signal
      ? apiClient.get<NoteUploadPolicy>('/notes/files/policy', { signal })
      : apiClient.get<NoteUploadPolicy>('/notes/files/policy'),

  list: (noteId: number, signal?: AbortSignal) =>
    signal
      ? apiClient.get<AttachmentListResponse>(noteFilesPath(noteId), { signal })
      : apiClient.get<AttachmentListResponse>(noteFilesPath(noteId)),

  prepare: (
    noteId: number,
    idempotencyKey: string,
    descriptor: NoteUploadDescriptor,
    signal?: AbortSignal
  ) =>
    apiClient.post<UploadSnapshot>(`${noteFilesPath(noteId)}/prepare`, descriptor, {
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
    apiClient.put<NoteTransferResponse>(`${uploadPath(noteId, fileId)}/content`, file, {
      headers: { 'Content-Type': 'application/octet-stream' },
      ...(onUploadProgress ? { onUploadProgress } : {}),
      ...(signal ? { signal } : {}),
    }),

  inspect: (noteId: number, fileId: string, signal?: AbortSignal) =>
    signal
      ? apiClient.get<UploadSnapshot>(`${uploadPath(noteId, fileId)}/upload`, { signal })
      : apiClient.get<UploadSnapshot>(`${uploadPath(noteId, fileId)}/upload`),

  finalize: (noteId: number, fileId: string, expectedVersion: number, signal?: AbortSignal) =>
    apiClient.post<NoteDetail>(`${uploadPath(noteId, fileId)}/finalize`, undefined, {
      headers: { 'X-Expected-Version': String(expectedVersion) },
      ...(signal ? { signal } : {}),
    }),

  preview: (
    noteId: number,
    fileId: string,
    signal?: AbortSignal,
    onDownloadProgress?: (event: AxiosProgressEvent) => void
  ) =>
    apiClient.get<Blob>(`${uploadPath(noteId, fileId)}/preview`, {
      responseType: 'blob',
      ...(signal ? { signal } : {}),
      ...(onDownloadProgress ? { onDownloadProgress } : {}),
    }),

  download: (noteId: number, fileId: string, signal?: AbortSignal) =>
    apiClient.get<Blob>(`${uploadPath(noteId, fileId)}/download`, {
      responseType: 'blob',
      ...(signal ? { signal } : {}),
    }),

  remove: (noteId: number, fileId: string, expectedVersion: number, signal?: AbortSignal) =>
    apiClient.delete<NoteDetail>(uploadPath(noteId, fileId), {
      headers: { 'X-Expected-Version': String(expectedVersion) },
      ...(signal ? { signal } : {}),
    }),
};
