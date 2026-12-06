import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NoteImageRemovalCandidate } from './noteImageMechanics';
import { NoteImageRemovalDialog } from './NoteImageRemovalDialog';

const candidate: NoteImageRemovalCandidate = {
  id: 'remove-mixed-selection',
  revision: 4,
  originalDocument: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'selected text' }] },
      { type: 'image', attrs: { fileId: '550e8400-e29b-41d4-a716-446655440000' } },
    ],
  },
  proposedDocument: { type: 'doc', content: [] },
  selection: { anchor: 1, head: 16 },
  affectedImages: [{ fileId: '550e8400-e29b-41d4-a716-446655440000', removedOccurrences: 1 }],
};

describe('NoteImageRemovalDialog', () => {
  it('explains that confirming a mixed selection also removes selected text', () => {
    render(<NoteImageRemovalDialog candidate={candidate} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole('dialog')).toHaveTextContent('Selected text will also be removed.');
  });
});
