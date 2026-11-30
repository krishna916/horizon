import type { FileFormat, NoteUploadPolicy, UploadLifecycle } from '../types';

const OCTET_STREAM = 'application/octet-stream';
const KNOWN_BROWSER_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/markdown',
  'text/csv',
]);

const EXTENSION_FORMATS: Record<string, FileFormat> = {
  '.jpg': 'JPEG',
  '.jpeg': 'JPEG',
  '.png': 'PNG',
  '.webp': 'WEBP',
  '.gif': 'GIF',
  '.pdf': 'PDF',
  '.docx': 'DOCX',
  '.xlsx': 'XLSX',
  '.pptx': 'PPTX',
  '.txt': 'TXT',
  '.md': 'MD',
  '.csv': 'CSV',
  '.mmd': 'MERMAID',
  '.mermaid': 'MERMAID',
};

export type AttachmentPolicyError =
  'policy-unavailable' | 'empty-file' | 'file-too-large' | 'unsupported-format';

export function getDeclaredContentType(browserMimeType: string): string {
  const mimeType = browserMimeType.trim().toLowerCase();
  return KNOWN_BROWSER_MIME_TYPES.has(mimeType) ? mimeType : OCTET_STREAM;
}

export function getFormatForFilename(filename: string): FileFormat | null {
  const extension = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  return EXTENSION_FORMATS[extension] ?? null;
}

export function getAttachmentPolicyError(
  file: Blob & { name?: string },
  policy: NoteUploadPolicy | null | undefined,
  options: { lifecycle?: UploadLifecycle; alreadyVerified?: boolean } = {}
): AttachmentPolicyError | null {
  if (options.alreadyVerified || options.lifecycle === 'VERIFIED') return null;
  if (
    !policy ||
    !Number.isFinite(policy.maxFileSizeBytes) ||
    policy.maxFileSizeBytes <= 0 ||
    !Array.isArray(policy.supportedFormats)
  ) {
    return 'policy-unavailable';
  }
  if (file.size <= 0) return 'empty-file';
  if (file.size > policy.maxFileSizeBytes) return 'file-too-large';

  const format = getFormatForFilename(file.name ?? '');
  if (format === null || !policy.supportedFormats.includes(format)) return 'unsupported-format';
  return null;
}
