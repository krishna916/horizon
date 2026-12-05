import type { AxiosProgressEvent, AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@/lib/api-client';
import { noteImageApi } from './noteImageApi';
import type {
  NoteDetail,
  NoteImageMutationResponse,
  NoteTransferResponse,
  UploadSnapshot,
} from '../types';

const response = <T>(data: T) => ({ data }) as AxiosResponse<T>;
const upload: UploadSnapshot = {
  fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
  lifecycle: 'PREPARED',
  expiresAt: null,
  attachedAt: null,
  removedAt: null,
};
const content = { type: 'doc', content: [{ type: 'image', attrs: { fileId: upload.fileId } }] };
const note: NoteDetail = {
  id: 12,
  title: null,
  content,
  tags: [],
  attachmentCount: 0,
  imageCount: 1,
  version: 8,
  inbox: false,
  archivedAt: null,
  createdAt: '2026-12-05T00:00:00Z',
  updatedAt: '2026-12-05T00:00:00Z',
};

describe('noteImageApi', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uses the dedicated dynamic image upload policy and supports cancellation', async () => {
    const get = vi
      .spyOn(apiClient, 'get')
      .mockResolvedValue(response({ maxFileSizeBytes: 99 }) as never);
    const signal = new AbortController().signal;
    await noteImageApi.policy(signal);
    expect(get).toHaveBeenCalledWith('/notes/images/policy', { signal });
  });

  it('prepares with a stable upload key and sends raw binary without a length header', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(response(upload) as never);
    const descriptor = {
      originalFilename: 'image.png',
      declaredContentType: 'image/png',
      expectedSize: 4,
      expectedSha256: 'a'.repeat(64),
    };
    const signal = new AbortController().signal;
    await noteImageApi.prepare(12, 'upload-key', descriptor, signal);
    expect(post).toHaveBeenCalledWith('/notes/12/images/prepare', descriptor, {
      headers: { 'Idempotency-Key': 'upload-key' },
      signal,
    });

    const put = vi.spyOn(apiClient, 'put').mockResolvedValue(
      response<NoteTransferResponse>({
        disposition: 'VERIFIED',
        upload: { ...upload, lifecycle: 'VERIFIED' },
      }) as never
    );
    const file = new File(['data'], 'image.png', { type: 'image/png' });
    const progress = vi.fn<(event: AxiosProgressEvent) => void>();
    await noteImageApi.transfer(12, upload.fileId, file, progress, signal);
    expect(put).toHaveBeenCalledWith(`/notes/12/images/${upload.fileId}/content`, file, {
      headers: { 'Content-Type': 'application/octet-stream' },
      onUploadProgress: progress,
      signal,
    });
    expect(put.mock.calls[0]?.[2]?.headers).not.toHaveProperty('Content-Length');
  });

  it('inspects, atomically finalizes, removes, and reads authorized Blob variants', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(response(upload) as never);
    await noteImageApi.inspect(12, upload.fileId);
    expect(get).toHaveBeenCalledWith(`/notes/12/images/${upload.fileId}/upload`);

    const mutation: NoteImageMutationResponse = { committedVersion: 8, note };
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(response(mutation) as never);
    const signal = new AbortController().signal;
    await noteImageApi.finalize(12, upload.fileId, 'operation-finalize', 7, content, signal);
    expect(post).toHaveBeenCalledWith(
      `/notes/12/images/${upload.fileId}/finalize`,
      { content },
      {
        headers: { 'Idempotency-Key': 'operation-finalize', 'X-Expected-Version': '7' },
        signal,
      }
    );
    await noteImageApi.remove(12, 'operation-remove', 8, null);
    expect(post).toHaveBeenLastCalledWith(
      '/notes/12/images/remove',
      { content: null },
      {
        headers: { 'Idempotency-Key': 'operation-remove', 'X-Expected-Version': '8' },
      }
    );

    const blob = new Blob(['image']);
    get.mockResolvedValueOnce(response(blob) as never);
    await noteImageApi.getOriginal(12, upload.fileId, signal);
    expect(get).toHaveBeenLastCalledWith(`/notes/12/images/${upload.fileId}/content`, {
      responseType: 'blob',
      signal,
    });
    get.mockResolvedValueOnce(response(blob) as never);
    await noteImageApi.getThumbnail(12, upload.fileId);
    expect(get).toHaveBeenLastCalledWith(`/notes/12/images/${upload.fileId}/thumbnail`, {
      responseType: 'blob',
    });
  });
});
