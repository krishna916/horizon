import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { describe, expect, it, vi } from 'vitest';
import { RichTextEditor } from '@/components/rich-text/RichTextEditor';
import { getRichTextExtensions } from '@/components/rich-text/richTextExtensions';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { NoteImageMutationOutcome } from './NoteImageCoordinator';
import { NOTE_IMAGE_CLIPBOARD_TYPE } from './noteImageExtension';
import {
  createNoteImageMechanics,
  type NoteImageEditorAdapter,
  type NoteImageRemovalCandidate,
} from './noteImageMechanics';

vi.mock('./useNoteImageResource', () => ({
  useNoteImageResource: () => ({
    ref: () => undefined,
    snapshot: { status: 'ready', url: 'blob:editor-test-image' },
    retry: vi.fn(),
  }),
}));

const IMAGE_ID = '6117d451-3242-4ad7-8a5f-0befbd67a101';
const NOTE_CONTENT: RichTextDocument = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'before image' }] },
    { type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } },
    { type: 'paragraph', content: [{ type: 'text', text: 'after image' }] },
  ],
};

function noteImageOptions(
  overrides: Partial<{
    onImageFiles: (
      files: readonly File[],
      position: number,
      adapter: NoteImageEditorAdapter
    ) => void;
    onConfirmRemoval: (
      candidate: NoteImageRemovalCandidate,
      adapter: NoteImageEditorAdapter
    ) => Promise<NoteImageMutationOutcome>;
  }> = {}
) {
  return {
    ownerId: 12,
    noteId: '42',
    ...overrides,
  };
}

function imageCount(document: RichTextDocument | null) {
  let count = 0;
  const visit = (node: Record<string, unknown>) => {
    if (node.type === 'image') count += 1;
    if (Array.isArray(node.content)) {
      node.content.forEach((child) => visit(child as Record<string, unknown>));
    }
  };
  if (document) visit(document);
  return count;
}

function clipboardData(values: Record<string, string>, files: File[] = []) {
  return {
    files,
    items: [],
    types: Object.keys(values),
    getData: (type: string) => values[type] ?? '',
    setData: vi.fn(),
  };
}

function selectImage(editor: Editor) {
  let imagePosition = -1;
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === 'image') {
      imagePosition = position;
      return false;
    }
    return true;
  });
  if (imagePosition < 0) throw new Error('The test document has no inline image.');
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imagePosition))
  );
}

function createClipboardEditor(onClipboardCutBlocked: () => void) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: getRichTextExtensions({
      noteImages: {
        mechanics: createNoteImageMechanics(),
        getContext: () => ({ ownerId: 12, noteId: '42', onClipboardCutBlocked }),
      },
    }),
    content: NOTE_CONTENT,
  });
  return { editor, element };
}

function dispatchClipboardEvent(editor: Editor, type: 'copy' | 'cut', dataTransfer: DataTransfer) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: dataTransfer });
  editor.view.dom.dispatchEvent(event);
  return event;
}

describe('Note-only inline image editor', () => {
  // @covers AC-79.5
  it('keeps the shared Task editor free of image controls and image nodes', () => {
    render(<RichTextEditor value={NOTE_CONTENT} onChange={vi.fn()} ariaLabel="Task description" />);

    expect(screen.queryByRole('button', { name: 'Insert image' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'A mountain' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Task description editor')).toHaveTextContent('');
  });

  it('shows the Note image picker and accessible bounded description editor', async () => {
    render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles: vi.fn() })}
      />
    );

    expect(screen.getByRole('button', { name: 'Insert image' })).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'A mountain' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Image description')).toHaveAttribute('maxLength', '512');
    expect(
      await screen.findByRole('button', { name: 'Remove inline image: A mountain' })
    ).toBeInTheDocument();
  });

  it('sends toolbar-picked image files to the Note adapter at the selected position', async () => {
    const onImageFiles = vi.fn();
    const file = new File(['toolbar image'], 'picked.png', { type: 'image/png' });
    render(
      <RichTextEditor
        value={null}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Insert image' }));
    fireEvent.change(screen.getByLabelText('Choose inline images'), {
      target: { files: [file] },
    });
    expect(onImageFiles).toHaveBeenCalledWith(
      [file],
      expect.any(Number),
      expect.objectContaining({ buildInsertionCandidate: expect.any(Function) })
    );
  });

  it('queues a second picked image while the first image mutation holds the editor lock', async () => {
    const onImageFiles = vi.fn();
    const secondFile = new File(['second image'], 'second.png', { type: 'image/png' });
    render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={vi.fn()}
        ariaLabel="Note content"
        locked
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );

    await screen.findByLabelText('Choose inline images');
    fireEvent.change(screen.getByLabelText('Choose inline images'), {
      target: { files: [secondFile] },
    });

    expect(onImageFiles).toHaveBeenCalledWith(
      [secondFile],
      expect.any(Number),
      expect.objectContaining({ buildInsertionCandidate: expect.any(Function) })
    );
  });

  it.each([
    ['Retry image upload', 'onRetry'],
    ['Cancel image upload', 'onCancel'],
  ] as const)(
    'hands placeholder %s to the editor body when it disappears',
    async (label, action) => {
      const file = new File(['upload bytes'], 'upload.png', { type: 'image/png' });
      const actionRan = vi.fn();
      const onImageFiles = vi.fn(
        (_files: readonly File[], position: number, adapter: NoteImageEditorAdapter) => {
          adapter.insertPlaceholder('upload-1', position);
          adapter.updatePlaceholder('upload-1', {
            filename: 'upload.png',
            phase: 'Upload failed',
            progress: 0,
            error: 'Retry available.',
            retryable: true,
            cancelable: true,
            onRetry:
              action === 'onRetry'
                ? () => {
                    actionRan(action);
                    adapter.removePlaceholder('upload-1');
                  }
                : undefined,
            onCancel:
              action === 'onCancel'
                ? () => {
                    actionRan(action);
                    adapter.removePlaceholder('upload-1');
                  }
                : undefined,
          });
        }
      );
      render(
        <RichTextEditor
          value={null}
          onChange={vi.fn()}
          ariaLabel="Note content"
          noteImages={noteImageOptions({ onImageFiles })}
        />
      );
      const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
      fireEvent.change(screen.getByLabelText('Choose inline images'), {
        target: { files: [file] },
      });
      const actionButton = await screen.findByRole('button', { name: label });
      actionButton.focus();

      fireEvent.click(actionButton);

      await waitFor(() => expect(editor).toHaveFocus());
      expect(editor.querySelector('[data-note-image-placeholder]')).toBeNull();
      expect(actionRan).toHaveBeenCalledWith(action);
    }
  );

  it('admits a supported image filename when the browser reports an empty MIME type', () => {
    const onImageFiles = vi.fn();
    const file = new File(['png bytes'], 'photo.png', { type: '' });
    render(
      <RichTextEditor
        value={null}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );

    fireEvent.change(screen.getByLabelText('Choose inline images'), {
      target: { files: [file] },
    });

    expect(onImageFiles).toHaveBeenCalledWith(
      [file],
      expect.any(Number),
      expect.objectContaining({ buildInsertionCandidate: expect.any(Function) })
    );
  });

  it('rejects an unsupported image extension even when the browser reports an allowed MIME type', async () => {
    const onImageFiles = vi.fn();
    const file = new File(['svg bytes'], 'drawing.svg', { type: 'image/png' });
    render(
      <RichTextEditor
        value={null}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );

    fireEvent.change(screen.getByLabelText('Choose inline images'), {
      target: { files: [file] },
    });

    expect(onImageFiles).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a JPEG, PNG, WebP, or GIF image.'
    );
  });

  it('explains when an unsupported file is rejected instead of silently ignoring it', async () => {
    const onImageFiles = vi.fn();
    const file = new File(['notes'], 'readme.txt', { type: 'text/plain' });
    render(
      <RichTextEditor
        value={null}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );

    fireEvent.change(screen.getByLabelText('Choose inline images'), {
      target: { files: [file] },
    });

    expect(onImageFiles).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a JPEG, PNG, WebP, or GIF image.'
    );
  });

  it('keeps an uncertain removal fenced and exposes retry outside the confirmation dialog', async () => {
    const onChange = vi.fn();
    const confirmed = vi.fn(async () => ({
      kind: 'outcome-unknown' as const,
      message: 'The image removal result is unknown. Retry to check the same request.',
    }));
    render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onConfirmRemoval: confirmed })}
      />
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Remove inline image: A mountain' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove inline image?' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('result is unknown');
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry image removal' })).toHaveFocus()
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it('captures a deletion and applies the document only after the server callback succeeds', async () => {
    const onChange = vi.fn();
    const confirmed = vi.fn(
      async (candidate: NoteImageRemovalCandidate, adapter: NoteImageEditorAdapter) => {
        expect(
          adapter.applyAuthoritativeDocument(candidate.proposedDocument, candidate.originalDocument)
        ).toBe('applied');
        return {
          kind: 'committed' as const,
          committedVersion: 4,
          note: {
            id: 42,
            title: null,
            content: candidate.proposedDocument,
            tags: [],
            attachmentCount: 0,
            imageCount: 0,
            version: 4,
            inbox: false,
            archivedAt: null,
            createdAt: '2026-12-05T00:00:00Z',
            updatedAt: '2026-12-05T00:00:00Z',
          },
        };
      }
    );
    render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onConfirmRemoval: confirmed })}
      />
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Remove inline image: A mountain' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove inline image?' });
    expect(dialog).toHaveTextContent('removes 1 image occurrence');
    expect(dialog).toHaveTextContent(
      'Removing the last occurrence schedules the image file for cleanup.'
    );
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirm = within(dialog).getByRole('button', { name: 'Confirm removal' });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
    await waitFor(() => expect(confirmed).toHaveBeenCalledOnce());
    expect(confirmed.mock.calls[0]?.[0].affectedImages).toEqual([
      { fileId: IMAGE_ID, removedOccurrences: 1 },
    ]);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: 'A mountain' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('applies a confirmed removal when the same image reference appears twice', async () => {
    const duplicateDocument: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before image' }] },
        { type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } },
        { type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } },
        { type: 'paragraph', content: [{ type: 'text', text: 'after image' }] },
      ],
    };
    const committedDocument: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before image' }] },
        { type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } },
        { type: 'paragraph', content: [{ type: 'text', text: 'after image' }] },
      ],
    };
    const onChange = vi.fn();
    const confirmed = vi.fn(
      async (_candidate: NoteImageRemovalCandidate, adapter: NoteImageEditorAdapter) => {
        expect(adapter.applyAuthoritativeDocument(committedDocument, duplicateDocument)).toBe(
          'applied'
        );
        return {
          kind: 'committed' as const,
          committedVersion: 4,
          note: {
            id: 42,
            title: null,
            content: committedDocument,
            tags: [],
            attachmentCount: 0,
            imageCount: 1,
            version: 4,
            inbox: false,
            archivedAt: null,
            createdAt: '2026-12-05T00:00:00Z',
            updatedAt: '2026-12-05T00:00:00Z',
          },
        };
      }
    );
    render(
      <RichTextEditor
        value={duplicateDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onConfirmRemoval: confirmed })}
      />
    );

    expect(await screen.findAllByRole('img', { name: 'A mountain' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove inline image: A mountain' })[0]!);
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove inline image?' });
    expect(dialog).toHaveTextContent('removes 1 image occurrence');
    expect(dialog).toHaveTextContent(
      'The image stays attached to this Note because another occurrence remains.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));

    await waitFor(() => expect(confirmed).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByRole('img', { name: 'A mountain' })).toHaveLength(1));
  });

  it('leaves the document intact after a definite server failure and lets Escape cancel', async () => {
    const onChange = vi.fn();
    const confirm = vi.fn(async () => {
      throw new Error('write failed');
    });
    render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onConfirmRemoval: confirm })}
      />
    );
    const removeButton = await screen.findByRole('button', {
      name: 'Remove inline image: A mountain',
    });
    removeButton.focus();
    fireEvent.click(removeButton);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The image change was not saved. Your Note content is unchanged.'
    );
    expect(imageCount(NOTE_CONTENT)).toBe(1);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(removeButton).toHaveFocus());
    expect(removeButton.isConnected).toBe(true);
  });

  it('pastes image bytes separately and does not create a foreign blob URL', () => {
    const onImageFiles = vi.fn();
    const file = new File(['safe image bytes'], 'clipboard.png', { type: 'image/png' });
    render(
      <RichTextEditor
        value={null}
        onChange={vi.fn()}
        ariaLabel="Note content"
        noteImages={noteImageOptions({ onImageFiles })}
      />
    );
    const editor = screen.getByLabelText('Note content editor');
    fireEvent.paste(editor, { clipboardData: clipboardData({}, [file]) });
    expect(onImageFiles).toHaveBeenCalledWith(
      [file],
      expect.any(Number),
      expect.objectContaining({
        insertPlaceholder: expect.any(Function),
        resolveAnchor: expect.any(Function),
      })
    );
    expect(document.querySelector('img[src^="blob:"]')).not.toBeInTheDocument();
  });

  it('pastes a same-Note internal reference and ignores an external HTML image', async () => {
    const onChange = vi.fn();
    const internalSlice = JSON.stringify({
      version: 1,
      ownerId: 12,
      noteId: '42',
      slice: {
        content: [{ type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } }],
        openStart: 0,
        openEnd: 0,
      },
    });
    const { rerender } = render(
      <RichTextEditor
        value={NOTE_CONTENT}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions()}
      />
    );
    expect(await screen.findByRole('img', { name: 'A mountain' })).toBeInTheDocument();
    const editor = screen.getByLabelText('Note content editor');

    act(() => {
      fireEvent.paste(editor, {
        clipboardData: clipboardData({ [NOTE_IMAGE_CLIPBOARD_TYPE]: internalSlice }),
      });
    });
    await waitFor(() =>
      expect(imageCount(onChange.mock.calls.at(-1)?.[0] as RichTextDocument)).toBe(2)
    );

    rerender(
      <RichTextEditor
        value={null}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImageOptions()}
      />
    );
    const emptyEditor = screen.getByLabelText('Note content editor');
    fireEvent.paste(emptyEditor, {
      clipboardData: clipboardData({
        'text/html': '<p>safe text<img src="https://outside.invalid/image.png" alt="bad"></p>',
        'text/plain': 'safe text',
      }),
    });
    await waitFor(() => expect(emptyEditor).toHaveTextContent('safe text'));
    expect(
      emptyEditor.querySelector('img[src^="https://outside.invalid/"]')
    ).not.toBeInTheDocument();

    const foreignSlice = JSON.stringify({
      version: 1,
      ownerId: 99,
      noteId: '42',
      slice: {
        content: [{ type: 'image', attrs: { fileId: IMAGE_ID, alt: 'Foreign image' } }],
        openStart: 0,
        openEnd: 0,
      },
    });
    fireEvent.paste(emptyEditor, {
      clipboardData: clipboardData({
        [NOTE_IMAGE_CLIPBOARD_TYPE]: foreignSlice,
        'text/html': '<p>foreign text<img src="https://outside.invalid/foreign.png"></p>',
        'text/plain': 'foreign text',
      }),
    });
    await waitFor(() => expect(emptyEditor).toHaveTextContent('foreign text'));
    expect(
      emptyEditor.querySelector('img[src^="https://outside.invalid/"]')
    ).not.toBeInTheDocument();
  });

  it('copies the selected image reference and blocks cutting inline images', () => {
    const onClipboardCutBlocked = vi.fn();
    const { editor, element } = createClipboardEditor(onClipboardCutBlocked);
    const values = new Map<string, string>();
    const transfer = {
      files: [],
      items: [],
      types: [],
      clearData: (type?: string) => {
        if (type) values.delete(type);
        else values.clear();
      },
      getData: (type: string) => values.get(type) ?? '',
      setData: (type: string, value: string) => values.set(type, value),
    } as unknown as DataTransfer;

    try {
      selectImage(editor);
      dispatchClipboardEvent(editor, 'copy', transfer);
      expect(JSON.parse(values.get(NOTE_IMAGE_CLIPBOARD_TYPE) ?? '')).toMatchObject({
        version: 1,
        ownerId: 12,
        noteId: '42',
        slice: {
          content: [{ type: 'image', attrs: { fileId: IMAGE_ID, alt: 'A mountain' } }],
        },
      });

      selectImage(editor);
      const cutEvent = dispatchClipboardEvent(editor, 'cut', transfer);
      expect(cutEvent.defaultPrevented).toBe(true);
      expect(onClipboardCutBlocked).toHaveBeenCalledOnce();
    } finally {
      editor.destroy();
      element.remove();
    }
  });
});
