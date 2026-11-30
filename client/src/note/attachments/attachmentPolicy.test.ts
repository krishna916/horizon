import { describe, expect, it } from 'vitest';
import {
  getAttachmentPolicyError,
  getDeclaredContentType,
  getFormatForFilename,
} from './attachmentPolicy';
import type { NoteUploadPolicy } from '../types';

const policy: NoteUploadPolicy = {
  maxFileSizeBytes: 10,
  supportedFormats: ['JPEG', 'PNG', 'PDF', 'DOCX', 'MD', 'MERMAID'],
};

describe('attachmentPolicy', () => {
  it('maps allowed extensions to validated file formats', () => {
    expect(getFormatForFilename('photo.JPG')).toBe('JPEG');
    expect(getFormatForFilename('photo.jpeg')).toBe('JPEG');
    expect(getFormatForFilename('diagram.mmd')).toBe('MERMAID');
    expect(getFormatForFilename('readme.md')).toBe('MD');
    expect(getFormatForFilename('unknown.exe')).toBeNull();
  });

  it('uses octet-stream when the browser MIME type is empty or unknown', () => {
    expect(getDeclaredContentType('')).toBe('application/octet-stream');
    expect(getDeclaredContentType('   ')).toBe('application/octet-stream');
    expect(getDeclaredContentType('application/x-custom')).toBe('application/octet-stream');
    expect(getDeclaredContentType('application/pdf')).toBe('application/pdf');
  });

  it('accepts the exact inclusive size limit and rejects the next byte', () => {
    expect(getAttachmentPolicyError(new File(['0123456789'], 'note.pdf'), policy)).toBeNull();
    expect(getAttachmentPolicyError(new File([], 'note.pdf'), policy)).toBe('empty-file');
    expect(getAttachmentPolicyError(new File(['01234567890'], 'note.pdf'), policy)).toBe(
      'file-too-large'
    );
  });

  it('fails closed when policy is unavailable and rejects unsupported formats', () => {
    expect(getAttachmentPolicyError(new File(['x'], 'note.pdf'), null)).toBe('policy-unavailable');
    expect(getAttachmentPolicyError(new File(['x'], 'note.exe'), policy)).toBe(
      'unsupported-format'
    );
  });

  it('does not reapply a lower current policy to a server-verified retry', () => {
    const reducedPolicy = { maxFileSizeBytes: 1, supportedFormats: [] } satisfies NoteUploadPolicy;
    const retry = new File(['0123456789'], 'note.pdf');

    expect(getAttachmentPolicyError(retry, reducedPolicy, { lifecycle: 'VERIFIED' })).toBeNull();
  });
});
