import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import { NotePreview } from '../notePreview';

const resource = vi.hoisted(() => ({
  useResource: vi.fn(),
}));

vi.mock('./useNoteImageResource', () => ({
  useNoteImageResource: resource.useResource,
}));

function image(fileId: string, alt: string): RichTextDocument {
  return { type: 'image', attrs: { fileId, alt } } as RichTextDocument;
}

describe('NotePreview inline images', () => {
  afterEach(() => resource.useResource.mockClear());

  it('preserves document order and fetches only the first two image occurrences', () => {
    resource.useResource.mockImplementation(({ enabled }: { enabled: boolean }) => ({
      ref: () => undefined,
      snapshot: enabled ? { status: 'ready', url: 'blob:thumbnail' } : { status: 'loading' },
      retry: vi.fn(),
    }));
    const document: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        image('550e8400-e29b-41d4-a716-446655440001', 'First figure'),
        { type: 'paragraph', content: [{ type: 'text', text: 'between' }] },
        image('550e8400-e29b-41d4-a716-446655440002', 'Second figure'),
        image('550e8400-e29b-41d4-a716-446655440003', 'Third figure'),
      ],
    };

    const { container } = render(<NotePreview document={document} noteImages={{ noteId: 42 }} />);

    expect(
      [...container.querySelectorAll('p, [data-note-image-thumbnail]')].map(
        (node) => node.getAttribute('aria-label') ?? node.textContent
      )
    ).toEqual(['before', 'First figure', 'between', 'Second figure', 'Third figure']);
    expect(
      [...container.querySelectorAll('[data-note-image-thumbnail]')].map(
        (node) => node.querySelector('img') !== null
      )
    ).toEqual([true, true, false]);
    expect(resource.useResource.mock.calls.map(([options]) => options.enabled)).toEqual([
      true,
      true,
      false,
    ]);
    expect(container.querySelector('button, a')).not.toBeInTheDocument();
  });

  it('does not request image bytes when rendered without a Note resource context', () => {
    const document: RichTextDocument = {
      type: 'doc',
      content: [image('550e8400-e29b-41d4-a716-446655440001', 'List figure')],
    };

    const { container } = render(<NotePreview document={document} />);

    expect(resource.useResource).not.toHaveBeenCalled();
    expect(container.querySelector('[data-note-image-thumbnail]')).not.toBeInTheDocument();
    expect(container.querySelector('button, a')).not.toBeInTheDocument();
  });

  it('reports a browser thumbnail decode failure to the shared resource lease', () => {
    const reportDecodeFailure = vi.fn();
    resource.useResource.mockReturnValue({
      ref: () => undefined,
      snapshot: { status: 'ready', url: 'blob:thumbnail' },
      retry: vi.fn(),
      reportDecodeFailure,
    });
    const document: RichTextDocument = {
      type: 'doc',
      content: [image('550e8400-e29b-41d4-a716-446655440001', 'Broken thumbnail')],
    };

    const { container } = render(<NotePreview document={document} noteImages={{ noteId: 42 }} />);
    fireEvent.error(container.querySelector('img')!);

    expect(reportDecodeFailure).toHaveBeenCalledOnce();
    expect(reportDecodeFailure).toHaveBeenCalledWith('blob:thumbnail');
  });
});
