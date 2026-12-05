import { act, fireEvent, render, screen } from '@testing-library/react';
import type { NodeViewProps } from '@tiptap/react';
import { describe, expect, it, vi } from 'vitest';
import { NoteImageNodeView } from './NoteImageNodeView';

const resource = vi.hoisted(() => ({
  retry: vi.fn(),
  ref: vi.fn(),
  snapshot: { status: 'ready' as const, url: 'blob:private-image' },
  useResource: vi.fn(),
}));

vi.mock('./useNoteImageResource', () => ({
  useNoteImageResource: resource.useResource,
}));

function nodeViewProps(alt = 'Mountain lake') {
  return {
    node: { attrs: { fileId: '550e8400-e29b-41d4-a716-446655440000', alt } },
    editor: { isEditable: true },
    updateAttributes: vi.fn(),
    deleteNode: vi.fn(),
  } as unknown as NodeViewProps;
}

describe('NoteImageNodeView', () => {
  it('renders an authorized original with its accessible description', () => {
    resource.useResource.mockReturnValue({
      ref: resource.ref,
      snapshot: resource.snapshot,
      retry: resource.retry,
    });

    render(
      <NoteImageNodeView {...nodeViewProps()} resourceContext={{ ownerId: 7, noteId: '42' }} />
    );

    expect(screen.getByRole('img', { name: 'Mountain lake' })).toHaveAttribute(
      'src',
      'blob:private-image'
    );
    expect(resource.useResource).toHaveBeenCalledWith({
      ownerId: 7,
      noteId: 42,
      fileId: '550e8400-e29b-41d4-a716-446655440000',
      variant: 'original',
      enabled: true,
    });
  });

  it('updates its image resource when the persisted note identity becomes available', () => {
    let context = { ownerId: 7, noteId: null as string | null };
    const listeners = new Set<() => void>();
    const resourceContextSource = {
      getSnapshot: () => context,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    resource.useResource.mockReturnValue({
      ref: resource.ref,
      snapshot: resource.snapshot,
      retry: resource.retry,
    });

    render(
      <NoteImageNodeView {...nodeViewProps()} resourceContextSource={resourceContextSource} />
    );

    expect(resource.useResource).toHaveBeenLastCalledWith({
      ownerId: 7,
      noteId: null,
      fileId: '550e8400-e29b-41d4-a716-446655440000',
      variant: 'original',
      enabled: true,
    });

    act(() => {
      context = { ownerId: 7, noteId: '42' };
      for (const listener of listeners) listener();
    });

    expect(resource.useResource).toHaveBeenLastCalledWith({
      ownerId: 7,
      noteId: 42,
      fileId: '550e8400-e29b-41d4-a716-446655440000',
      variant: 'original',
      enabled: true,
    });
  });

  it('keeps an unavailable image and offers an explicit retry', () => {
    resource.useResource.mockReturnValue({
      ref: resource.ref,
      snapshot: { status: 'unavailable' },
      retry: resource.retry,
    });

    render(
      <NoteImageNodeView
        {...nodeViewProps('Unavailable map')}
        resourceContext={{ ownerId: 7, noteId: '42' }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry image' }));

    expect(screen.getByText('This image is unavailable.')).toBeInTheDocument();
    expect(resource.retry).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: 'Remove inline image: Unavailable map' })
    ).toBeInTheDocument();
  });

  it('saves an edited alt description and rejects control characters', () => {
    const props = nodeViewProps();
    resource.useResource.mockReturnValue({
      ref: resource.ref,
      snapshot: resource.snapshot,
      retry: resource.retry,
    });

    render(<NoteImageNodeView {...props} resourceContext={{ ownerId: 7, noteId: '42' }} />);
    const description = screen.getByLabelText('Image description');
    fireEvent.change(description, { target: { value: 'Lake at dawn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save description' }));

    expect(props.updateAttributes).toHaveBeenCalledWith({ alt: 'Lake at dawn' });

    fireEvent.change(description, { target: { value: 'Lake\nunsafe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save description' }));
    expect(screen.getByRole('alert')).toHaveTextContent('without control characters');
    expect(props.updateAttributes).toHaveBeenCalledOnce();
  });
});
