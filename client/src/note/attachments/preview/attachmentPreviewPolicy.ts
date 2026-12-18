import axios from 'axios';
import type { Attachment, FileFormat } from '../../types';

export type PreviewFailureKind =
  | 'download-only'
  | 'size-limit'
  | 'unavailable'
  | 'unsupported-viewer'
  | 'invalid-content'
  | 'temporary';

export interface PreviewFailure {
  kind: PreviewFailureKind;
  retryable: boolean;
  message: string;
}

const IMAGE_AND_PDF_MAX_BYTES = 20_971_520;
const MARKDOWN_MAX_BYTES = 1_048_576;
const MERMAID_MAX_BYTES = 200_000;
const MAX_PROBLEM_BODY_BYTES = 16_384;

export const previewFailures = {
  downloadOnly: {
    kind: 'download-only',
    retryable: false,
    message: 'This file type cannot be previewed. Download the original to open it.',
  },
  sizeLimit: {
    kind: 'size-limit',
    retryable: false,
    message: 'This file is too large to preview. Download the original to open it.',
  },
  unavailable: {
    kind: 'unavailable',
    retryable: false,
    message: 'This attachment is unavailable.',
  },
  invalidContent: {
    kind: 'invalid-content',
    retryable: false,
    message: 'This attachment could not be previewed.',
  },
  temporary: {
    kind: 'temporary',
    retryable: true,
    message: 'Preview is temporarily unavailable. Try again.',
  },
} satisfies Record<string, PreviewFailure>;

class PreviewBlobValidationError extends Error {
  readonly failure: PreviewFailure;

  constructor(failure: PreviewFailure) {
    super(failure.message);
    this.name = 'PreviewBlobValidationError';
    this.failure = failure;
  }
}

export function previewByteLimit(format: FileFormat): number | null {
  switch (format) {
    case 'JPEG':
    case 'PNG':
    case 'WEBP':
    case 'GIF':
    case 'PDF':
      return IMAGE_AND_PDF_MAX_BYTES;
    case 'MD':
      return MARKDOWN_MAX_BYTES;
    case 'MERMAID':
      return MERMAID_MAX_BYTES;
    case 'DOCX':
    case 'XLSX':
    case 'PPTX':
    case 'TXT':
    case 'CSV':
      return null;
  }
}

export function expectedPreviewMediaType(format: FileFormat): string | null {
  switch (format) {
    case 'JPEG':
      return 'image/jpeg';
    case 'PNG':
      return 'image/png';
    case 'WEBP':
      return 'image/webp';
    case 'GIF':
      return 'image/gif';
    case 'PDF':
      return 'application/pdf';
    case 'MD':
    case 'MERMAID':
      return 'text/plain';
    case 'DOCX':
    case 'XLSX':
    case 'PPTX':
    case 'TXT':
    case 'CSV':
      return null;
  }
}

export function readPreviewBlobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new TypeError('Preview Blob could not be read.'));
    });
    reader.addEventListener('error', () => {
      reject(reader.error ?? new TypeError('Preview Blob could not be read.'));
    });
    reader.readAsArrayBuffer(blob);
  });
}

export function validatePreviewBlob(
  attachment: Attachment,
  blob: Blob,
  responseMediaType?: string
): void {
  if (!(blob instanceof Blob)) {
    throw new PreviewBlobValidationError(previewFailures.invalidContent);
  }
  const limit = previewByteLimit(attachment.format);
  const expectedMediaType = expectedPreviewMediaType(attachment.format);
  if (limit === null || expectedMediaType === null) {
    throw new PreviewBlobValidationError(previewFailures.downloadOnly);
  }
  if (!Number.isSafeInteger(attachment.sizeBytes) || attachment.sizeBytes <= 0) {
    throw new PreviewBlobValidationError(previewFailures.invalidContent);
  }
  if (attachment.sizeBytes > limit || blob.size > limit) {
    throw new PreviewBlobValidationError(previewFailures.sizeLimit);
  }
  if (blob.size !== attachment.sizeBytes) {
    throw new PreviewBlobValidationError(previewFailures.invalidContent);
  }

  const blobMediaType = normalizeMediaType(blob.type);
  const responseType = normalizeMediaType(responseMediaType);
  if (
    (blobMediaType !== null && blobMediaType !== expectedMediaType) ||
    (responseType !== null && responseType !== expectedMediaType) ||
    (blobMediaType !== null && responseType !== null && blobMediaType !== responseType) ||
    (blobMediaType === null && responseType === null)
  ) {
    throw new PreviewBlobValidationError(previewFailures.invalidContent);
  }
}

export async function classifyPreviewError(error: unknown): Promise<PreviewFailure> {
  if (error instanceof PreviewBlobValidationError) return error.failure;
  if (!axios.isAxiosError(error)) return previewFailures.invalidContent;

  const status = error.response?.status;
  if (status === 401 || status === 404) return previewFailures.unavailable;
  if (
    (status !== undefined && status >= 500 && status <= 599) ||
    (status === undefined && error.response === undefined)
  )
    return previewFailures.temporary;
  if (status === 422) {
    const code = await readPreviewProblemCode(error.response?.data, error.response?.headers);
    if (code === 'PREVIEW_FORMAT_UNSUPPORTED') return previewFailures.downloadOnly;
    if (code === 'PREVIEW_SIZE_LIMIT_EXCEEDED') return previewFailures.sizeLimit;
  }
  return previewFailures.invalidContent;
}

function normalizeMediaType(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const essence = value.split(';', 1)[0]?.trim().toLowerCase();
  return essence ? essence : null;
}

async function readPreviewProblemCode(data: unknown, headers: unknown): Promise<string | null> {
  if (!(data instanceof Blob) || data.size > MAX_PROBLEM_BODY_BYTES) return null;

  const headerType = getContentType(headers);
  const blobType = normalizeMediaType(data.type);
  const isJsonMediaType = (value: string | null) =>
    value === 'application/problem+json' || value === 'application/json';
  if (
    (!isJsonMediaType(headerType) && !isJsonMediaType(blobType)) ||
    (headerType !== null && blobType !== null && headerType !== blobType)
  ) {
    return null;
  }

  try {
    const bodyText = new TextDecoder('utf-8', { fatal: true }).decode(
      await readPreviewBlobBytes(data)
    );
    const body = JSON.parse(bodyText) as unknown;
    if (!body || typeof body !== 'object' || !('code' in body)) return null;
    return typeof body.code === 'string' ? body.code : null;
  } catch {
    return null;
  }
}

function getContentType(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const value = (headers as Record<string, unknown>)['content-type'];
  return normalizeMediaType(typeof value === 'string' ? value : undefined);
}
