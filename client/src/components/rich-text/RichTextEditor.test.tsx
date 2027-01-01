import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from './richTextDocument';
import { RichTextEditor } from './RichTextEditor';

vi.mock('@/note/images/useNoteImageResource', () => ({
  useNoteImageResource: () => ({
    ref: () => undefined,
    snapshot: { status: 'ready', url: 'blob:editor-test-image' },
    retry: vi.fn(),
  }),
}));

// JSDOM omits Range geometry methods that ProseMirror calls when focusOnMount scrolls to the cursor.
if (typeof window.Range.prototype.getClientRects !== 'function') {
  Object.defineProperty(window.Range.prototype, 'getClientRects', { value: () => [] });
}
if (typeof window.Range.prototype.getBoundingClientRect !== 'function') {
  Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', {
    value: () => new DOMRect(0, 0, 0, 0),
  });
}

const initialDocument: RichTextDocument = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task notes' }] }],
};

describe('RichTextEditor', () => {
  it('exposes an empty Note editor as a multiline textbox', async () => {
    render(<RichTextEditor value={null} onChange={vi.fn()} ariaLabel="Note content" />);

    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(editor).toHaveAttribute('aria-multiline', 'true');
  });

  it('does not take focus by default', async () => {
    render(<RichTextEditor value={initialDocument} onChange={vi.fn()} ariaLabel="Note content" />);

    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    expect(editor).not.toHaveFocus();
  });

  it('focuses the document end once when focusOnMount is enabled', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <StrictMode>
        <button type="button">Outside editor</button>
        <RichTextEditor
          value={initialDocument}
          onChange={onChange}
          ariaLabel="Task description"
          focusOnMount
        />
      </StrictMode>
    );

    const editor = await screen.findByRole('textbox', { name: 'Task description editor' });
    await waitFor(() => {
      expect(editor).toHaveFocus();
      expect(window.getSelection()?.anchorNode?.textContent).toBe('Task notes');
      expect(window.getSelection()?.anchorOffset).toBe('Task notes'.length);
    });
    const outside = screen.getByRole('button', { name: 'Outside editor' });
    outside.focus();

    rerender(
      <StrictMode>
        <button type="button">Outside editor</button>
        <RichTextEditor
          value={initialDocument}
          onChange={onChange}
          ariaLabel="Task description"
          focusOnMount
          disabled
        />
      </StrictMode>
    );

    expect(outside).toHaveFocus();
  });

  it('does not report content changes when editability changes', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toBeInTheDocument()
    );

    rerender(
      <RichTextEditor
        value={initialDocument}
        onChange={onChange}
        ariaLabel="Task description"
        disabled
      />
    );
    rerender(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );

    expect(onChange).not.toHaveBeenCalled();
  });

  it('locks and unlocks the body editor without changing its document', async () => {
    const onChange = vi.fn();
    const rendered = render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Note content" />
    );
    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    editor.focus();
    const textNode = editor.querySelector('p')?.firstChild;
    if (!textNode) throw new Error('The test editor did not render its text node.');
    const selection = window.getSelection();
    if (!selection) throw new Error('The test environment did not create a selection.');
    const range = document.createRange();
    range.setStart(textNode, 5);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    act(() => document.dispatchEvent(new Event('selectionchange')));
    rendered.rerender(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Note content" locked />
    );
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'false'));
    editor.blur();
    rendered.rerender(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Note content" />
    );

    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'true'));
    expect(editor).toHaveFocus();
    expect(editor).toHaveTextContent('Task notes');
    expect(window.getSelection()?.anchorNode?.textContent).toBe('Task notes');
    expect(window.getSelection()?.anchorOffset).toBe(5);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not restore body focus after the user moves elsewhere during a lock', async () => {
    const onChange = vi.fn();
    const rendered = render(
      <>
        <button type="button">Elsewhere</button>
        <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Note content" />
      </>
    );
    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    editor.focus();

    rendered.rerender(
      <>
        <button type="button">Elsewhere</button>
        <RichTextEditor
          value={initialDocument}
          onChange={onChange}
          ariaLabel="Note content"
          locked
        />
      </>
    );
    elsewhere.focus();
    rendered.rerender(
      <>
        <button type="button">Elsewhere</button>
        <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Note content" />
      </>
    );

    expect(elsewhere).toHaveFocus();
  });

  it('restores body focus after an authoritative replacement and an image lock end together', async () => {
    const replacementDocument: RichTextDocument = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New body!!' }] }],
    };
    const onChange = vi.fn();
    const noteImages = { ownerId: 12, noteId: '42' };
    const rendered = render(
      <RichTextEditor
        value={initialDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={0}
      />
    );
    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    editor.focus();
    const textNode = editor.querySelector('p')?.firstChild;
    if (!textNode) throw new Error('The test editor did not render its text node.');
    const selection = window.getSelection();
    if (!selection) throw new Error('The test environment did not create a selection.');
    const range = document.createRange();
    range.setStart(textNode, 4);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    act(() => document.dispatchEvent(new Event('selectionchange')));

    rendered.rerender(
      <RichTextEditor
        value={initialDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={0}
        locked
      />
    );
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'false'));
    editor.blur();
    rendered.rerender(
      <RichTextEditor
        value={replacementDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={1}
      />
    );

    await waitFor(() => expect(editor).toHaveTextContent('New body!!'));
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(editor).toHaveFocus();
    expect(window.getSelection()?.anchorNode?.textContent).toBe('New body!!');
  });

  it('restores focus when a keyed canonical image document stays unchanged through the lock', async () => {
    const canonicalDocument: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before image' }] },
        { type: 'image', attrs: { fileId: '6117d451-3242-4ad7-8a5f-0befbd67a101' } },
      ],
    };
    const noteImages = { ownerId: 12, noteId: '42' };
    const onChange = vi.fn();
    const rendered = render(
      <RichTextEditor
        value={canonicalDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={0}
      />
    );
    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    editor.focus();

    rendered.rerender(
      <RichTextEditor
        value={canonicalDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={0}
        locked
      />
    );
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'false'));
    editor.blur();
    rendered.rerender(
      <RichTextEditor
        value={canonicalDocument}
        onChange={onChange}
        ariaLabel="Note content"
        noteImages={noteImages}
        externalReplacementKey={0}
      />
    );

    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'true'));
    expect(editor).toHaveFocus();
  });

  it('keeps the selection when equivalent parent content changes only key order', async () => {
    const onChange = vi.fn();
    const stored = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Docs',
              marks: [
                {
                  type: 'link',
                  attrs: {
                    title: null,
                    class: null,
                    rel: null,
                    target: null,
                    href: 'https://example.com',
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const reordered = {
      content: [
        {
          content: [
            {
              marks: [
                {
                  attrs: {
                    href: 'https://example.com',
                    target: null,
                    rel: null,
                    class: null,
                    title: null,
                  },
                  type: 'link',
                },
              ],
              text: 'Docs',
              type: 'text',
            },
          ],
          type: 'paragraph',
        },
      ],
      type: 'doc',
    };
    const { rerender } = render(
      <RichTextEditor value={stored} onChange={onChange} ariaLabel="Task description" />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toBeInTheDocument()
    );
    selectAllInEditor();

    rerender(<RichTextEditor value={reordered} onChange={onChange} ariaLabel="Task description" />);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: [
          expect.objectContaining({
            content: [
              expect.objectContaining({
                text: 'Docs',
                marks: expect.arrayContaining([
                  expect.objectContaining({ type: 'bold' }),
                  expect.objectContaining({ type: 'link' }),
                ]),
              }),
            ],
          }),
        ],
      })
    );
  });

  it('replaces content only when the explicit replacement key changes', async () => {
    const onChange = vi.fn();
    const local = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Local edits' }] }],
    } satisfies RichTextDocument;
    const server = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Server version' }] }],
    } satisfies RichTextDocument;
    const { rerender } = render(
      <RichTextEditor
        value={initialDocument}
        onChange={onChange}
        ariaLabel="Note content"
        externalReplacementKey={0}
      />
    );
    const editor = await screen.findByLabelText('Note content editor');

    rerender(
      <RichTextEditor
        value={local}
        onChange={onChange}
        ariaLabel="Note content"
        externalReplacementKey={0}
      />
    );
    expect(editor).toHaveTextContent('Task notes');

    rerender(
      <RichTextEditor
        value={server}
        onChange={onChange}
        ariaLabel="Note content"
        externalReplacementKey={1}
      />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Note content editor')).toHaveTextContent('Server version')
    );
    const replacedEditor = screen.getByLabelText('Note content editor');
    fireEvent.keyDown(replacedEditor, { key: 'z', ctrlKey: true });
    expect(replacedEditor).toHaveTextContent('Server version');
    expect(replacedEditor).not.toHaveTextContent('Local edits');
    expect(onChange).not.toHaveBeenCalled();
  });

  // @covers AC-24.5
  it.each(['Note content', 'Task description'])(
    '%s editor toggles marks and block formatting and emits JSON documents',
    async (ariaLabel) => {
      const onChange = vi.fn();
      render(<RichTextEditor value={initialDocument} onChange={onChange} ariaLabel={ariaLabel} />);
      await waitFor(() => expect(screen.getByLabelText(`${ariaLabel} editor`)).toBeInTheDocument());
      expect(onChange).not.toHaveBeenCalled();
      selectAllInEditor(ariaLabel);

      fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
      expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          content: [
            expect.objectContaining({
              content: [expect.objectContaining({ text: 'Task notes', marks: [{ type: 'bold' }] })],
            }),
          ],
        })
      );

      fireEvent.click(screen.getByRole('button', { name: 'Heading 2' }));
      expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
        content: expect.arrayContaining([
          expect.objectContaining({ type: 'heading', attrs: { level: 2 } }),
        ]),
      });

      const editor = screen.getByLabelText(`${ariaLabel} editor`);
      fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
      expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
        content: [
          expect.objectContaining({
            type: 'paragraph',
            content: [expect.objectContaining({ marks: [{ type: 'bold' }] })],
          }),
        ],
      });
    }
  );

  it('validates and applies safe links to the current selection', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toBeInTheDocument()
    );
    expect(onChange).not.toHaveBeenCalled();
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    fireEvent.change(screen.getByLabelText('Link URL'), {
      target: { value: 'javascript:alert(1)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply link' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter an absolute http, https, or mailto URL.'
    );
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Link URL'), {
      target: { value: 'https://example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply link' }));
    const renderedLink = screen.getByRole('link', { name: 'Task notes' });
    expect(renderedLink).toHaveAttribute('target', '_blank');
    expect(renderedLink.getAttribute('rel')?.split(/\s+/)).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer'])
    );
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: [
          expect.objectContaining({
            content: [
              expect.objectContaining({
                marks: [
                  expect.objectContaining({
                    type: 'link',
                    attrs: expect.objectContaining({ href: 'https://example.com' }),
                  }),
                ],
              }),
            ],
          }),
        ],
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    fireEvent.change(screen.getByLabelText('Link URL'), {
      target: { value: 'https://example.org/updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply link' }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
      content: [
        expect.objectContaining({
          content: [
            expect.objectContaining({
              marks: [
                expect.objectContaining({
                  attrs: expect.objectContaining({ href: 'https://example.org/updated' }),
                }),
              ],
            }),
          ],
        }),
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove link' }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
      content: [
        expect.objectContaining({ content: [expect.objectContaining({ text: 'Task notes' })] }),
      ],
    });
  });

  it('closes the link popup with Escape without changing the selected text', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    const editor = await screen.findByLabelText('Task description editor');
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const linkInput = await screen.findByLabelText('Link URL');
    fireEvent.change(linkInput, { target: { value: 'https://example.com/cancelled' } });
    fireEvent.keyDown(linkInput, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Edit link' })).not.toBeInTheDocument();
    expect(editor).toHaveFocus();
    expect(editor.querySelector('a')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes the link popup with Escape from a popup button and restores editor focus', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    const editor = await screen.findByLabelText('Task description editor');
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await screen.findByLabelText('Link URL');
    const cancel = screen.getByRole('button', { name: 'Cancel link' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Edit link' })).not.toBeInTheDocument();
    expect(editor).toHaveFocus();
    expect(editor.querySelector('a')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(['locked', 'disabled'] as const)(
    'keeps the link popup open and focused during Escape while the editor is %s',
    async (unavailable) => {
      const onChange = vi.fn();
      const view = render(
        <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
      );
      selectAllInEditor();
      fireEvent.click(screen.getByRole('button', { name: 'Link' }));
      const linkInput = await screen.findByLabelText('Link URL');

      view.rerender(
        <RichTextEditor
          value={initialDocument}
          onChange={onChange}
          ariaLabel="Task description"
          {...(unavailable === 'locked' ? { locked: true } : { disabled: true })}
        />
      );
      fireEvent.keyDown(linkInput, { key: 'Escape' });

      expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument();
      expect(linkInput).toHaveFocus();
      expect(onChange).not.toHaveBeenCalled();
    }
  );

  it('keeps the link popup open when Cancel link is activated while the editor is locked', async () => {
    const onChange = vi.fn();
    const view = render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    selectAllInEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const linkInput = await screen.findByLabelText('Link URL');

    view.rerender(
      <RichTextEditor
        value={initialDocument}
        onChange={onChange}
        ariaLabel="Task description"
        locked
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel link' }));

    expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument();
    expect(linkInput).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores Escape during IME composition', async () => {
    render(
      <RichTextEditor value={initialDocument} onChange={vi.fn()} ariaLabel="Task description" />
    );
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const linkInput = await screen.findByLabelText('Link URL');
    fireEvent.keyDown(linkInput, { key: 'Escape', isComposing: true });

    expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument();
    expect(linkInput).toHaveFocus();
  });

  it('closes the link popup on Escape when focus is in the editor and keeps focus there', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    const editor = await screen.findByLabelText('Task description editor');
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await screen.findByLabelText('Link URL');
    editor.focus();
    fireEvent.keyDown(editor, { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Edit link' })).not.toBeInTheDocument();
    expect(editor).toHaveFocus();
    expect(editor.querySelector('a')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('returns focus to the editor when Cancel link is activated', async () => {
    const onChange = vi.fn();
    render(
      <RichTextEditor value={initialDocument} onChange={onChange} ariaLabel="Task description" />
    );
    const editor = await screen.findByLabelText('Task description editor');
    selectAllInEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await screen.findByLabelText('Link URL');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel link' }));

    expect(screen.queryByRole('dialog', { name: 'Edit link' })).not.toBeInTheDocument();
    expect(editor).toHaveFocus();
    expect(editor.querySelector('a')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('inserts tables, adds a row, and deletes a column', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value={null} onChange={onChange} ariaLabel="Task description" />);
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Insert table' }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
      content: expect.arrayContaining([expect.objectContaining({ type: 'table' })]),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add table row' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete table column' }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
      content: expect.arrayContaining([expect.objectContaining({ type: 'table' })]),
    });
  });

  // @covers AC-24.5
  it('pastes Markdown as structure and rich HTML as formatting in the live editor', async () => {
    const onChange = vi.fn();
    render(<RichTextEditor value={null} onChange={onChange} ariaLabel="Task description" />);
    const editor = await screen.findByLabelText('Task description editor');

    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) => (type === 'text/plain' ? '# Pasted heading' : ''),
      },
    });
    await waitFor(() =>
      expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
        content: expect.arrayContaining([expect.objectContaining({ type: 'heading' })]),
      })
    );

    fireEvent.paste(editor, {
      clipboardData: {
        getData: (type: string) =>
          type === 'text/html'
            ? '<p><strong>Rich HTML</strong></p>'
            : type === 'text/plain'
              ? '**plain text**'
              : '',
      },
    });
    await waitFor(() => expect(editor).toHaveTextContent('Rich HTML'));
    expect(editor.querySelector('strong')).toHaveTextContent('Rich HTML');
    expect(editor).not.toHaveTextContent('**plain text**');
  });

  it('disables editing and keeps formatting controls from submitting the parent form', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const { rerender } = render(
      <form onSubmit={onSubmit}>
        <RichTextEditor
          value={initialDocument}
          onChange={vi.fn()}
          disabled
          ariaLabel="Task description"
        />
        <button type="submit">Save</button>
      </form>
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toHaveAttribute(
        'contenteditable',
        'false'
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(
      <form onSubmit={onSubmit}>
        <RichTextEditor value={initialDocument} onChange={vi.fn()} ariaLabel="Task description" />
        <button type="submit">Save</button>
      </form>
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Task description editor')).toHaveAttribute(
        'contenteditable',
        'true'
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    fireEvent.change(screen.getByLabelText('Link URL'), {
      target: { value: 'https://example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply link' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

function selectAllInEditor(ariaLabel = 'Task description') {
  const editor = screen.getByLabelText(`${ariaLabel} editor`);
  act(() => {
    editor.focus();
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });
  });
}
