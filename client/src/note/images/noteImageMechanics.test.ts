import { Editor, Extension, Node } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { undo } from '@tiptap/pm/history';
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { createNoteImageMechanics } from './noteImageMechanics';

const ImageNode = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  addAttributes() {
    return { fileId: { default: null } };
  },
  renderHTML({ HTMLAttributes }) {
    return ['img', HTMLAttributes];
  },
});

function makeEditor(content: JSONContent) {
  const mechanics = createNoteImageMechanics();
  const mechanicsExtension = Extension.create({
    name: 'noteImageMechanicsTest',
    addProseMirrorPlugins() {
      return [mechanics.placeholders, mechanics.transactionGuard];
    },
  });
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, ImageNode, mechanicsExtension],
    content,
  });
  return { editor, mechanics };
}

describe('note image editor mechanics', () => {
  it('maps ordered pending anchors through actual text transactions', () => {
    const { editor, mechanics } = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abcd' }] }],
    });
    try {
      mechanics.addPlaceholder(editor, 'first', 3);
      mechanics.addPlaceholder(editor, 'second', 3);
      mechanics.addPlaceholder(editor, 'third', 5);
      editor.view.dispatch(editor.state.tr.insertText('X', 2));

      expect(mechanics.placeholdersAt(editor)).toEqual([
        { id: 'first', position: 4, order: 0 },
        { id: 'second', position: 4, order: 1 },
        { id: 'third', position: 6, order: 2 },
      ]);
    } finally {
      editor.destroy();
    }
  });

  it('preserves other anchors across a history reset without remounting the editor', () => {
    const { editor, mechanics } = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    });
    try {
      mechanics.addPlaceholder(editor, 'keep-a', 2);
      mechanics.addPlaceholder(editor, 'keep-b', 5);
      editor.view.dispatch(editor.state.tr.insertText('!', 1));
      const beforeReset = editor.state.selection.from;

      mechanics.resetHistory(editor);

      expect(editor.isDestroyed).toBe(false);
      expect(editor.state.selection.from).toBe(beforeReset);
      expect(mechanics.placeholdersAt(editor).map(({ id }) => id)).toEqual(['keep-a', 'keep-b']);
      expect(undo(editor.state, (transaction) => editor.view.dispatch(transaction))).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  it('marks a pending anchor invalid when a transaction deletes across it', () => {
    const { editor, mechanics } = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abcdef' }] }],
    });
    try {
      mechanics.addPlaceholder(editor, 'removed', 4);
      editor.view.dispatch(editor.state.tr.delete(3, 5));

      expect(mechanics.placeholdersAt(editor)).toEqual([]);
      expect(mechanics.takeInvalidatedPlaceholderIds(editor)).toEqual(['removed']);
      expect(mechanics.invalidatedPlaceholderIds(editor)).toEqual([]);
    } finally {
      editor.destroy();
    }
  });

  it('filters a destructive image transaction before it reaches history', () => {
    const { editor, mechanics } = makeEditor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        { type: 'image', attrs: { fileId: 'image-a' } },
        { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
      ],
    });
    try {
      const imagePosition = editor.state.doc.content.firstChild!.nodeSize;
      const transaction = editor.state.tr.delete(imagePosition, imagePosition + 1);

      editor.view.dispatch(transaction);
      expect(editor.state.doc.childCount).toBe(3);

      const confirmed = editor.state.tr.delete(imagePosition, imagePosition + 1);
      mechanics.confirmImageRemoval(confirmed);
      editor.view.dispatch(confirmed);
      expect(editor.state.doc.childCount).toBe(2);
    } finally {
      editor.destroy();
    }
  });

  it('keeps ordinary undo available when a destructive removal is cancelled', () => {
    const { editor } = makeEditor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        { type: 'image', attrs: { fileId: 'image-a' } },
      ],
    });
    try {
      editor.view.dispatch(editor.state.tr.insertText('!', 2));
      const imagePosition = editor.state.doc.child(0).nodeSize;
      const beforeCancel = editor.state.doc.toJSON();
      editor.view.dispatch(editor.state.tr.delete(imagePosition, imagePosition + 1));

      expect(editor.state.doc.toJSON()).toEqual(beforeCancel);
      expect(editor.commands.undo()).toBe(true);
      expect(editor.state.doc.textContent).toBe('before');
      expect(countImages(editor)).toBe(1);
    } finally {
      editor.destroy();
    }
  });
});

function countImages(editor: Editor) {
  let count = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'image') count += 1;
  });
  return count;
}
