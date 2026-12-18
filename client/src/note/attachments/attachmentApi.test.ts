import type { AxiosProgressEvent, AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/lib/api-client';
import { noteAttachmentApi } from './attachmentApi';
import type {
  Attachment,
  AttachmentListResponse,
  NoteUploadPolicy,
  NoteTransferResponse,
  UploadSnapshot,
} from '../types';

const response = <T>(data: T) => ({ data }) as AxiosResponse<T>;
const upload: UploadSnapshot = {
  fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
  lifecycle: 'PREPARED',
  expiresAt: '2026-11-30T10:00:00Z',
  attachedAt: null,
  removedAt: null,
};
const attachment: Attachment = {
  fileId: upload.fileId,
  originalFilename: 'report.pdf',
  format: 'PDF',
  sizeBytes: 4,
  attachedAt: '2026-11-29T10:00:00Z',
};

describe('noteAttachmentApi', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loads policy and owner-authorized attachment collections through the shared client', async () => {
    const policy: NoteUploadPolicy = { maxFileSizeBytes: 100, supportedFormats: ['PDF'] };
    const get = vi.spyOn(apiClient, 'get').mockResolvedValueOnce(response(policy) as never);
    await noteAttachmentApi.policy();
    expect(get).toHaveBeenCalledWith('/notes/files/policy');

    get.mockResolvedValueOnce(response<AttachmentListResponse>({ items: [attachment] }) as never);
    const signal = new AbortController().signal;
    await noteAttachmentApi.list(12, signal);
    expect(get).toHaveBeenLastCalledWith('/notes/12/files', { signal });
  });

  it('prepares with a stable idempotency key and the frozen descriptor', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(response(upload) as never);
    const idempotencyKey = '32dced79-40e2-4c57-a292-c81c3e2d80a7';
    const descriptor = {
      originalFilename: 'report.pdf',
      declaredContentType: 'application/pdf',
      expectedSize: 4,
      expectedSha256: 'a'.repeat(64),
    };

    await noteAttachmentApi.prepare(12, idempotencyKey, descriptor);

    expect(post).toHaveBeenCalledWith('/notes/12/files/prepare', descriptor, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  });

  it('sends raw bytes as octet-stream and forwards progress and cancellation', async () => {
    const put = vi.spyOn(apiClient, 'put').mockResolvedValue(
      response<NoteTransferResponse>({
        disposition: 'VERIFIED',
        upload: { ...upload, lifecycle: 'VERIFIED' },
      }) as never
    );
    const file = new File(['data'], 'report.pdf', { type: 'application/pdf' });
    const progress = vi.fn<(event: AxiosProgressEvent) => void>();
    const signal = new AbortController().signal;

    await noteAttachmentApi.transfer(12, upload.fileId, file, progress, signal);

    expect(put).toHaveBeenCalledWith(`/notes/12/files/${upload.fileId}/content`, file, {
      headers: { 'Content-Type': 'application/octet-stream' },
      onUploadProgress: progress,
      signal,
    });
    const config = put.mock.calls[0]?.[2];
    expect(config?.headers).not.toHaveProperty('Content-Length');
    expect(config?.headers).not.toHaveProperty('content-length');
    expect(put.mock.calls[0]?.[1]).toBeInstanceOf(Blob);
  });

  it('inspects uploads, finalizes and removes with stable version headers, and downloads a Blob', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValueOnce(response(upload) as never);
    await noteAttachmentApi.inspect(12, upload.fileId);
    expect(get).toHaveBeenCalledWith(`/notes/12/files/${upload.fileId}/upload`);

    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(response({ id: 12 }) as never);
    await noteAttachmentApi.finalize(12, upload.fileId, 7);
    expect(post).toHaveBeenCalledWith(`/notes/12/files/${upload.fileId}/finalize`, undefined, {
      headers: { 'X-Expected-Version': '7' },
    });

    const remove = vi.spyOn(apiClient, 'delete').mockResolvedValue(response({ id: 12 }) as never);
    await noteAttachmentApi.remove(12, upload.fileId, 8);
    expect(remove).toHaveBeenCalledWith(`/notes/12/files/${upload.fileId}`, {
      headers: { 'X-Expected-Version': '8' },
    });

    get.mockResolvedValueOnce(response(new Blob(['data'])) as never);
    await noteAttachmentApi.download(12, upload.fileId);
    expect(get).toHaveBeenLastCalledWith(`/notes/12/files/${upload.fileId}/download`, {
      responseType: 'blob',
    });
  });

  it('fetches authorized preview bytes as a Blob and forwards cancellation and download progress', async () => {
    const blob = new Blob(['image'], { type: 'image/png' });
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(response(blob) as never);
    const signal = new AbortController().signal;
    const onDownloadProgress = vi.fn<(event: AxiosProgressEvent) => void>();

    await noteAttachmentApi.preview(42, attachment.fileId, signal, onDownloadProgress);

    expect(get).toHaveBeenCalledWith(`/notes/42/files/${attachment.fileId}/preview`, {
      responseType: 'blob',
      signal,
      onDownloadProgress,
    });
  });
});
