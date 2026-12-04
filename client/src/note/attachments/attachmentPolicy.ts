import type { FileFormat, NoteUploadPolicy, UploadLifecycle } from '../types';

const OCTET_STREAM = 'application/octet-stream';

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

const FORMAT_CONTENT_TYPES: Record<FileFormat, string> = {
  JPEG: 'image/jpeg',
  PNG: 'image/png',
  WEBP: 'image/webp',
  GIF: 'image/gif',
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PPTX: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  TXT: 'text/plain',
  MD: 'text/markdown',
  CSV: 'text/csv',
  MERMAID: 'text/vnd.mermaid',
};

export type AttachmentPolicyError =
  'policy-unavailable' | 'empty-file' | 'file-too-large' | 'unsupported-format';

export function getFormatForFilename(filename: string): FileFormat | null {
  const extension = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  return EXTENSION_FORMATS[extension] ?? null;
}

export function getDeclaredContentType(filename: string): string {
  const format = getFormatForFilename(filename);
  return format ? FORMAT_CONTENT_TYPES[format] : OCTET_STREAM;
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
