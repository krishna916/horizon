import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Attachment, FileFormat } from '../../types';
import {
  classifyPreviewError,
  expectedPreviewMediaType,
  previewByteLimit,
  validatePreviewBlob,
} from './attachmentPreviewPolicy';

const supportedFormats: Array<{ format: FileFormat; bytes: number; mediaType: string }> = [
  { format: 'JPEG', bytes: 20_971_520, mediaType: 'image/jpeg' },
  { format: 'PNG', bytes: 20_971_520, mediaType: 'image/png' },
  { format: 'WEBP', bytes: 20_971_520, mediaType: 'image/webp' },
  { format: 'GIF', bytes: 20_971_520, mediaType: 'image/gif' },
  { format: 'PDF', bytes: 20_971_520, mediaType: 'application/pdf' },
  { format: 'MD', bytes: 1_048_576, mediaType: 'text/plain' },
  { format: 'MERMAID', bytes: 200_000, mediaType: 'text/plain' },
];

const downloadOnlyFormats: FileFormat[] = ['DOCX', 'XLSX', 'PPTX', 'TXT', 'CSV'];

function makeAttachment(format: FileFormat, sizeBytes: number): Attachment {
  return {
    fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
    originalFilename: 'fixture',
    format,
    sizeBytes,
    attachedAt: '2026-12-13T12:00:00Z',
  };
}

function axiosFailure(status: number, data: unknown, contentType = 'application/problem+json') {
  return {
    isAxiosError: true,
    response: { status, data, headers: { 'content-type': contentType } },
  };
}

describe('attachment preview byte policy', () => {
  it.each(supportedFormats)(
    '$format has its approved inclusive byte limit and media type',
    (item) => {
      expect(previewByteLimit(item.format)).toBe(item.bytes);
      expect(expectedPreviewMediaType(item.format)).toBe(item.mediaType);
    }
  );

  it('keeps frontend byte limits in parity with the backend policy constants', () => {
    const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../');
    const backendSource = readFileSync(
      join(
        projectRoot,
        'server/src/main/java/com/krishnamurti/horizon/note/application/AttachmentPreviewPolicy.java'
      ),
      'utf8'
    );
    const constants = Object.fromEntries(
      [...backendSource.matchAll(/private\s+static\s+final\s+long\s+(\w+)\s*=\s*([\d_]+)L/g)].map(
        ([, name, digits]) => [name, Number(digits?.replaceAll('_', ''))]
      )
    );

    expect(constants).toEqual({
      IMAGE_AND_PDF_MAX_BYTES: 20_971_520,
      MARKDOWN_MAX_BYTES: 1_048_576,
      MERMAID_MAX_BYTES: 200_000,
    });
    expect(supportedFormats.every((item) => previewByteLimit(item.format) === item.bytes)).toBe(
      true
    );
  });

  it.each(downloadOnlyFormats)('%s stays download-only', (format) => {
    expect(previewByteLimit(format)).toBeNull();
    expect(expectedPreviewMediaType(format)).toBeNull();
    expect(() => validatePreviewBlob(makeAttachment(format, 1), new Blob(['x']))).toThrow();
  });

  it.each(supportedFormats)(
    'accepts a verified %s Blob with normalized media type essence',
    ({ format, mediaType }) => {
      const blob = new Blob(['data'], { type: mediaType });
      expect(() =>
        validatePreviewBlob(
          makeAttachment(format, blob.size),
          blob,
          ` ${mediaType.toUpperCase()} ; charset=UTF-8 `
        )
      ).not.toThrow();
    }
  );

  it('uses the Blob MIME when the response header is absent and rejects contradictory MIME values', () => {
    const attachment = makeAttachment('PNG', 4);
    const png = new Blob(['data'], { type: 'image/png' });
    expect(() => validatePreviewBlob(attachment, png)).not.toThrow();
    expect(() => validatePreviewBlob(attachment, png, 'image/jpeg')).toThrow();
  });

  it.each([
    [
      'zero-length payload',
      makeAttachment('PNG', 0),
      new Blob([], { type: 'image/png' }),
      'image/png',
    ],
    [
      'length mismatch',
      makeAttachment('PNG', 5),
      new Blob(['data'], { type: 'image/png' }),
      'image/png',
    ],
    [
      'unexpected HTML',
      makeAttachment('PNG', 14),
      new Blob(['<script>x</script>'], { type: 'text/html' }),
      'text/html',
    ],
    [
      'unexpected JSON',
      makeAttachment('PDF', 2),
      new Blob(['{}'], { type: 'application/json' }),
      'application/json',
    ],
  ])('rejects %s before rendering', (_label, attachment, blob, responseMediaType) => {
    expect(() => validatePreviewBlob(attachment, blob, responseMediaType)).toThrow();
  });

  it('rejects a Blob above the preview cap even when verified metadata matches it', () => {
    const blob = new Blob([new Uint8Array(20_971_521)], { type: 'application/pdf' });
    expect(() => validatePreviewBlob(makeAttachment('PDF', blob.size), blob, blob.type)).toThrow();
  });
});

describe('attachment preview error classification', () => {
  it.each([
    ['PREVIEW_FORMAT_UNSUPPORTED', 'download-only'],
    ['PREVIEW_SIZE_LIMIT_EXCEEDED', 'size-limit'],
  ] as const)('maps the known 422 code %s without exposing server prose', async (code, kind) => {
    const body = new Blob([JSON.stringify({ code, detail: '<script>provider secret</script>' })], {
      type: 'application/problem+json',
    });
    const failure = await classifyPreviewError(axiosFailure(422, body));

    expect(failure).toMatchObject({ kind, retryable: false });
    expect(failure.message).not.toContain('provider secret');
    expect(failure.message).not.toContain('<script>');
  });

  it('fails unknown or malformed 422 responses safely without rendering their body', async () => {
    const unknown = new Blob(
      [JSON.stringify({ code: 'FUTURE_REASON', detail: '<script>raw error</script>' })],
      { type: 'application/problem+json' }
    );
    const malformed = new Blob(['<html>raw error</html>'], { type: 'text/html' });

    for (const data of [unknown, malformed]) {
      const failure = await classifyPreviewError(axiosFailure(422, data));
      expect(failure).toMatchObject({ kind: 'invalid-content', retryable: false });
      expect(failure.message).not.toContain('raw error');
      expect(failure.message).not.toContain('<html>');
    }
  });

  it('does not decode oversized problem bodies', async () => {
    const body = new Blob(
      [`{"code":"PREVIEW_SIZE_LIMIT_EXCEEDED","padding":"${'x'.repeat(20_000)}"}`],
      { type: 'application/problem+json' }
    );

    const failure = await classifyPreviewError(axiosFailure(422, body));
    expect(failure).toMatchObject({ kind: 'invalid-content', retryable: false });
  });

  it('keeps 404 generic and non-retryable without claiming whether the file exists', async () => {
    const failure = await classifyPreviewError(axiosFailure(404, new Blob(['private details'])));
    expect(failure).toMatchObject({ kind: 'unavailable', retryable: false });
    expect(failure.message).not.toContain('not found');
    expect(failure.message).not.toContain('private details');
  });

  it('makes 503 and Axios network failures retryable', async () => {
    const unavailable = await classifyPreviewError(axiosFailure(503, new Blob(['secret'])));
    const network = await classifyPreviewError({ isAxiosError: true, code: 'ERR_NETWORK' });

    expect(unavailable).toMatchObject({ kind: 'temporary', retryable: true });
    expect(network).toMatchObject({ kind: 'temporary', retryable: true });
    expect(unavailable.message).not.toContain('secret');
  });

  it.each([500, 502, 504, 599])('makes HTTP %i server errors retryable', async (status) => {
    const failure = await classifyPreviewError(axiosFailure(status, new Blob(['server detail'])));

    expect(failure).toMatchObject({ kind: 'temporary', retryable: true });
    expect(failure.message).not.toContain('server detail');
  });

  it('classifies 401 as generic and non-retryable for the shared session handler to own', async () => {
    const failure = await classifyPreviewError(axiosFailure(401, new Blob(['session details'])));
    expect(failure).toMatchObject({ kind: 'unavailable', retryable: false });
    expect(failure.message).not.toContain('session details');
  });
});
