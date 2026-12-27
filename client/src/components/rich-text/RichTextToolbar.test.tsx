import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useMemo } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RichTextToolbar } from './RichTextToolbar';
import { getRichTextExtensions } from './richTextExtensions';

interface ToolbarHarnessProps {
  readonly ariaLabel: string;
  readonly onEditor: (editor: Editor) => void;
  readonly locked?: boolean;
  readonly onChooseImage?: () => void;
}

function ToolbarHarness({
  ariaLabel,
  onEditor,
  locked = false,
  onChooseImage,
}: ToolbarHarnessProps): React.JSX.Element | null {
  const extensions = useMemo(() => getRichTextExtensions(), []);
  const editor = useEditor({
    extensions,
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Initial text' }] }],
    },
    immediatelyRender: false,
    editorProps: { attributes: { 'aria-label': `${ariaLabel} editor` } },
  });
  useEffect(() => {
    if (editor) onEditor(editor);
  }, [editor, onEditor]);

  if (!editor) return null;

  return (
    <>
      <EditorContent editor={editor} />
      <RichTextToolbar
        editor={editor}
        disabled={false}
        locked={locked}
        ariaLabel={ariaLabel}
        onChooseImage={onChooseImage}
      />
    </>
  );
}

function findTextPosition(editor: Editor, text: string): number {
  let result: number | null = null;
  editor.state.doc.descendants((node, position) => {
    if (node.isText && node.text === text) {
      result = position;
      return false;
    }
    return true;
  });
  if (result === null) throw new Error(`Missing text node: ${text}`);
  return result;
}

describe('RichTextToolbar editor state', () => {
  it('keeps toolbar buttons natively enabled but guards them during an editor lock', async () => {
    const editorRef: { current: Editor | null } = { current: null };
    const onChooseImage = vi.fn();
    render(
      <ToolbarHarness
        ariaLabel="Note content"
        onEditor={(value) => (editorRef.current = value)}
        locked
        onChooseImage={onChooseImage}
      />
    );
    await waitFor(() => expect(editorRef.current).not.toBeNull());

    const insertImage = screen.getByRole('button', { name: 'Insert image' });
    const bold = screen.getByRole('button', { name: 'Bold' });
    expect(insertImage).toHaveAttribute('aria-disabled', 'true');
    expect(insertImage).toHaveProperty('disabled', false);
    expect(bold).toHaveAttribute('aria-disabled', 'true');
    expect(bold).toHaveProperty('disabled', false);

    fireEvent.click(insertImage);
    fireEvent.click(bold);

    expect(onChooseImage).not.toHaveBeenCalled();
    expect(editorRef.current?.isActive('bold')).toBe(false);
    expect(screen.getByRole('button', { name: 'Add table row' })).toBeDisabled();
  });

  it.each(['Note content', 'Task description'])(
    '%s toolbar follows active formatting when the selection moves',
    async (ariaLabel) => {
      const editorRef: { current: Editor | null } = { current: null };
      render(
        <ToolbarHarness ariaLabel={ariaLabel} onEditor={(value) => (editorRef.current = value)} />
      );
      await screen.findByLabelText(`${ariaLabel} editor`);
      await waitFor(() => expect(editorRef.current).not.toBeNull());

      const activeEditor = editorRef.current;
      if (!activeEditor) throw new Error('The editor did not initialize');
      const bold = screen.getByRole('button', { name: 'Bold' });
      const textPosition = findTextPosition(activeEditor, 'Initial text');

      act(() => {
        activeEditor.commands.setTextSelection({ from: textPosition, to: textPosition + 7 });
      });
      act(() => {
        activeEditor.commands.toggleBold();
      });
      await waitFor(() => expect(bold).toHaveAttribute('aria-pressed', 'true'));

      act(() => {
        activeEditor.commands.setTextSelection(textPosition + 9);
      });
      await waitFor(() => expect(bold).toHaveAttribute('aria-pressed', 'false'));
    }
  );

  it.each(['Note content', 'Task description'])(
    '%s toolbar enables table commands only while the selection is inside a table',
    async (ariaLabel) => {
      const editorRef: { current: Editor | null } = { current: null };
      render(
        <ToolbarHarness ariaLabel={ariaLabel} onEditor={(value) => (editorRef.current = value)} />
      );
      await screen.findByLabelText(`${ariaLabel} editor`);
      await waitFor(() => expect(editorRef.current).not.toBeNull());

      const activeEditor = editorRef.current;
      if (!activeEditor) throw new Error('The editor did not initialize');
      const tableCommands = [
        'Add table row',
        'Add table column',
        'Delete table row',
        'Delete table column',
        'Delete table',
      ].map((name) => screen.getByRole('button', { name }));
      for (const command of tableCommands) expect(command).toBeDisabled();

      act(() => {
        activeEditor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
        activeEditor.commands.insertContentAt(activeEditor.state.doc.content.size, {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Outside table' }],
        });
      });

      let cellPosition: number | null = null;
      activeEditor.state.doc.descendants((node, position) => {
        if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
          cellPosition = position + 2;
          return false;
        }
        return true;
      });
      expect(cellPosition).not.toBeNull();
      act(() => {
        activeEditor.commands.setTextSelection(cellPosition as number);
      });
      await waitFor(() => {
        for (const command of tableCommands) expect(command).toBeEnabled();
      });

      const outsidePosition = findTextPosition(activeEditor, 'Outside table');
      act(() => {
        activeEditor.commands.setTextSelection(outsidePosition + 1);
      });
      await waitFor(() => {
        for (const command of tableCommands) expect(command).toBeDisabled();
      });
    }
  );
});
