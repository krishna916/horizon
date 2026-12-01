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

  it.each([
    ['photo.jpg', 'image/jpeg'],
    ['photo.JPEG', 'image/jpeg'],
    ['photo.png', 'image/png'],
    ['photo.webp', 'image/webp'],
    ['photo.gif', 'image/gif'],
    ['report.pdf', 'application/pdf'],
    ['report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['report.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['report.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['notes.txt', 'text/plain'],
    ['notes.md', 'text/markdown'],
    ['data.csv', 'text/csv'],
    ['diagram.mmd', 'text/vnd.mermaid'],
    ['diagram.MERMAID', 'text/vnd.mermaid'],
    ['unknown.exe', 'application/octet-stream'],
  ])('derives the declared content type for %s from its supported filename', (filename, type) => {
    expect(getDeclaredContentType(filename)).toBe(type);
  });

  it('does not let an empty, generic, or misleading browser MIME type affect the descriptor', () => {
    const filenames = ['report.pdf', 'diagram.mmd'];
    const browserTypes = ['', 'application/octet-stream', 'text/plain', 'image/jpeg'];

    for (const filename of filenames) {
      for (const browserType of browserTypes) {
        const file = new File(['x'], filename, { type: browserType });
        expect(getDeclaredContentType(file.name)).toBe(
          filename.endsWith('.pdf') ? 'application/pdf' : 'text/vnd.mermaid'
        );
      }
    }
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
