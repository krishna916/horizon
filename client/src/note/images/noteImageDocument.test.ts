import { describe, expect, it } from 'vitest';
import { isSupportedRichTextDocument } from '../../components/rich-text/richTextDocument';
import { imageReferenceCounts, normalizeNoteRichTextDocument } from './noteImageDocument';

const firstFileId = '550e8400-e29b-41d4-a716-446655440000';
const secondFileId = '6ba7b810-9dad-41d1-80b4-00c04fd430c8';

function image(fileId = firstFileId, alt?: string) {
  return {
    type: 'image',
    attrs: { fileId, ...(alt === undefined ? {} : { alt }) },
  };
}

describe('Note image document validation', () => {
  it('accepts images at legal Note block positions', () => {
    const document = {
      type: 'doc',
      content: [
        image(firstFileId, 'diagram'),
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'caption' }] },
                image(firstFileId),
              ],
            },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [image(secondFileId)],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(normalizeNoteRichTextDocument(document)).toEqual(document);
  });

  // @covers AC-79.5
  it('rejects inline and structural image positions while Task rich text stays image-free', () => {
    const invalidDocuments = [
      { type: 'doc', content: [{ type: 'paragraph', content: [image()] }] },
      { type: 'doc', content: [{ type: 'heading', content: [image()] }] },
      { type: 'doc', content: [{ type: 'codeBlock', content: [image()] }] },
      { type: 'doc', content: [{ type: 'table', content: [image()] }] },
      {
        type: 'doc',
        content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [image()] }] }],
      },
    ];

    for (const document of invalidDocuments) {
      expect(normalizeNoteRichTextDocument(document)).toBeNull();
      expect(isSupportedRichTextDocument(document)).toBe(false);
    }
    expect(isSupportedRichTextDocument({ type: 'doc', content: [image()] })).toBe(false);
  });

  // @covers AC-79.5
  it('requires a canonical File UUID and rejects unsupported image properties', () => {
    const invalidImages = [
      { type: 'image' },
      image('550E8400-E29B-41D4-A716-446655440000'),
      image('550e8400-e29b-41d4-a716-44665544000'),
      { ...image(), attrs: { fileId: firstFileId, src: 'https://example.com/image.png' } },
      { ...image(), content: [] },
      { ...image(), marks: [{ type: 'bold' }] },
      { ...image(), src: 'https://example.com/image.png' },
      { ...image(), attrs: { fileId: firstFileId, alt: `x${'x'.repeat(512)}` } },
      { ...image(), attrs: { fileId: firstFileId, alt: 'line one\nline two' } },
      { ...image(), attrs: { fileId: firstFileId, alt: '\u0085' } },
    ];

    for (const invalidImage of invalidImages) {
      expect(normalizeNoteRichTextDocument({ type: 'doc', content: [invalidImage] })).toBeNull();
    }
    expect(
      normalizeNoteRichTextDocument({
        type: 'doc',
        content: [image(firstFileId, 'x'.repeat(512))],
      })
    ).not.toBeNull();
  });

  it('omits empty alt and counts repeated nested image occurrences', () => {
    const normalized = normalizeNoteRichTextDocument({
      type: 'doc',
      content: [
        image(firstFileId, ''),
        {
          type: 'blockquote',
          content: [
            { type: 'paragraph' },
            image(firstFileId),
            {
              type: 'bulletList',
              content: [
                { type: 'listItem', content: [{ type: 'paragraph' }, image(secondFileId)] },
              ],
            },
          ],
        },
      ],
    });

    expect(normalized).toEqual({
      type: 'doc',
      content: [
        image(firstFileId),
        {
          type: 'blockquote',
          content: [
            { type: 'paragraph' },
            image(firstFileId),
            {
              type: 'bulletList',
              content: [
                { type: 'listItem', content: [{ type: 'paragraph' }, image(secondFileId)] },
              ],
            },
          ],
        },
      ],
    });
    expect(imageReferenceCounts(normalized)).toEqual(
      new Map([
        [firstFileId, 2],
        [secondFileId, 1],
      ])
    );
    expect(imageReferenceCounts(null)).toEqual(new Map());
  });

  // @covers AC-79.5
  it('keeps the Note serialization and nesting limits', () => {
    const oversized = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(1_048_577) }] }],
    };
    let tooDeep: Record<string, unknown> = { type: 'paragraph' };
    for (let depth = 0; depth < 32; depth++) {
      tooDeep = { type: 'blockquote', content: [tooDeep] };
    }

    expect(normalizeNoteRichTextDocument(oversized)).toBeNull();
    expect(normalizeNoteRichTextDocument({ type: 'doc', content: [tooDeep] })).toBeNull();
  });
});
