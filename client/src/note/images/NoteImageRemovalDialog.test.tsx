import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('explains that confirming a mixed selection also removes selected text', () => {
    render(<NoteImageRemovalDialog candidate={candidate} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Selected text will also be removed.'
    );
  });

  it('opens through the native modal dialog API', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: showModal,
    });
    try {
      render(
        <NoteImageRemovalDialog candidate={candidate} onConfirm={vi.fn()} onCancel={vi.fn()} />
      );

      await waitFor(() => expect(showModal).toHaveBeenCalledOnce());
      expect(screen.getByRole('alertdialog')).toHaveAttribute('open');
    } finally {
      if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', descriptor);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    }
  });

  it('focuses and announces a meaningful status while confirmation controls are disabled', async () => {
    const onCancel = vi.fn();
    render(
      <NoteImageRemovalDialog
        candidate={candidate}
        busy
        canCancel={false}
        canConfirm={false}
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    );

    const status = screen.getByRole('status');
    await waitFor(() => expect(status).toHaveFocus());
    expect(status).toHaveTextContent('Saving image removal');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  });

  it('uses the editor fallback when the element focused before dismissal was removed', async () => {
    const removedTrigger = document.createElement('button');
    document.body.append(removedTrigger);
    removedTrigger.focus();
    const fallbackFocus = vi.fn();
    const { rerender } = render(
      <NoteImageRemovalDialog
        candidate={candidate}
        onDismissFocus={fallbackFocus}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());

    removedTrigger.remove();
    rerender(
      <NoteImageRemovalDialog
        candidate={null}
        onDismissFocus={fallbackFocus}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(fallbackFocus).toHaveBeenCalledOnce();
    removedTrigger.remove();
  });
});
