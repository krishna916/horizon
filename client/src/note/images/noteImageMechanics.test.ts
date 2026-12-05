import { Editor, Extension, Node } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { undo } from '@tiptap/pm/history';
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import {
  createNoteImageEditorAdapter,
  createNoteImageMechanics,
  type NoteImageRemovalCandidate,
} from './noteImageMechanics';

const FIRST = '6117d451-3242-4ad7-8a5f-0befbd67a101';
const SECOND = '6117d451-3242-4ad7-8a5f-0befbd67a102';

const ImageNode = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  addAttributes() {
    return { fileId: { default: null }, alt: { default: null } };
  },
  renderHTML({ HTMLAttributes }) {
    return ['figure', { 'data-note-image': 'true', ...HTMLAttributes }];
  },
});

function makeEditor(
  content: JSONContent,
  onRemovalRequested?: (candidate: NoteImageRemovalCandidate) => void
) {
  const mechanics = createNoteImageMechanics({ onRemovalRequested });
  const mechanicsExtension = Extension.create({
    name: 'noteImageMechanicsTest',
    addProseMirrorPlugins() {
      return [mechanics.placeholders, mechanics.revision, mechanics.transactionGuard];
    },
  });
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, ImageNode, mechanicsExtension],
    content,
  });
  return { editor, mechanics };
}

async function flushRemovalRequest() {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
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
      expect(mechanics.resolveAnchor(editor, 'second')).toBe(4);
    } finally {
      editor.destroy();
    }
  });

  it('keeps placeholders out of JSON and builds an insertion candidate at the mapped anchor', () => {
    const { editor, mechanics } = makeEditor({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'start end' }] }],
    });
    try {
      const adapter = createNoteImageEditorAdapter(editor, mechanics);
      const initial = editor.state.doc.toJSON();
      adapter.insertPlaceholder('upload-a', 7);
      editor.view.dispatch(editor.state.tr.insertText('more ', 2));

      expect(JSON.stringify(editor.state.doc.toJSON())).not.toContain('upload-a');
      expect(editor.state.doc.toJSON()).not.toEqual(initial);
      const mappedPosition = adapter.resolveAnchor('upload-a');
      expect(mappedPosition).toBe(12);
      const candidate = adapter.buildInsertionCandidate('upload-a', FIRST, 'image alt');
      expect(candidate).not.toBeNull();
      expect(JSON.stringify(candidate)).not.toContain('upload-a');
      expect(JSON.stringify(candidate)).toContain(FIRST);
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

  it('blocks image decreases and asynchronously captures an immutable document candidate', async () => {
    const requests: NoteImageRemovalCandidate[] = [];
    const { editor, mechanics } = makeEditor(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { fileId: FIRST, alt: 'first' } },
          { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
        ],
      },
      (candidate) => requests.push(candidate)
    );
    try {
      const imagePosition = editor.state.doc.child(0).nodeSize;
      mechanics.addPlaceholder(editor, 'before-image', 2);
      mechanics.addPlaceholder(editor, 'after-image', imagePosition + 1);
      editor.view.dispatch(editor.state.tr.delete(imagePosition, imagePosition + 1));
      await flushRemovalRequest();

      expect(editor.state.doc.childCount).toBe(3);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.affectedImages).toEqual([{ fileId: FIRST, removedOccurrences: 1 }]);
      expect(requests[0]?.proposedDocument).toEqual({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
        ],
      });
      expect(Object.isFrozen(requests[0])).toBe(true);
      expect(Object.isFrozen(requests[0]?.affectedImages)).toBe(true);
      expect(
        mechanics.applyConfirmedDocument(editor, requests[0]!, requests[0]!.proposedDocument)
      ).toBe('applied');
      expect(editor.state.doc.childCount).toBe(2);
      expect(mechanics.placeholdersAt(editor)).toEqual([
        { id: 'before-image', position: 2, order: 0 },
        { id: 'after-image', position: imagePosition, order: 1 },
      ]);
    } finally {
      editor.destroy();
    }
  });

  it('does not accept a caller supplied confirmation meta as a bypass', () => {
    const { editor } = makeEditor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
        { type: 'image', attrs: { fileId: FIRST } },
      ],
    });
    try {
      const imagePosition = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(
        editor.state.tr
          .delete(imagePosition, imagePosition + 1)
          .setMeta('noteImageRemovalConfirmation', true)
      );
      expect(countImages(editor)).toBe(1);
    } finally {
      editor.destroy();
    }
  });

  it('rejects a stale confirmed candidate without overwriting later edits', async () => {
    const requests: NoteImageRemovalCandidate[] = [];
    const { editor, mechanics } = makeEditor(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { fileId: FIRST } },
        ],
      },
      (candidate) => requests.push(candidate)
    );
    try {
      const imagePosition = editor.state.doc.child(0).nodeSize;
      editor.view.dispatch(editor.state.tr.delete(imagePosition, imagePosition + 1));
      await flushRemovalRequest();
      const candidate = requests[0]!;
      editor.view.dispatch(editor.state.tr.insertText(' updated', 7));

      expect(mechanics.applyConfirmedDocument(editor, candidate, candidate.proposedDocument)).toBe(
        'stale'
      );
      expect(countImages(editor)).toBe(1);
      expect(editor.state.doc.textContent).toContain('updated');
    } finally {
      editor.destroy();
    }
  });

  it('keeps ordinary undo available when a destructive removal is cancelled', async () => {
    let request: NoteImageRemovalCandidate | undefined;
    const { editor, mechanics } = makeEditor(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { fileId: FIRST } },
        ],
      },
      (candidate) => {
        request = candidate;
      }
    );
    try {
      editor.view.dispatch(editor.state.tr.insertText('!', 2));
      const imagePosition = editor.state.doc.child(0).nodeSize;
      const beforeCancel = editor.state.doc.toJSON();
      editor.view.dispatch(editor.state.tr.delete(imagePosition, imagePosition + 1));
      await flushRemovalRequest();
      if (request) mechanics.dismissRemovalRequest(request.id);

      expect(editor.state.doc.toJSON()).toEqual(beforeCancel);
      expect(editor.commands.undo()).toBe(true);
      expect(editor.state.doc.textContent).toBe('before');
      expect(countImages(editor)).toBe(1);
    } finally {
      editor.destroy();
    }
  });

  it('captures the complete impact when deleting the first duplicate occurrence', async () => {
    const requests: NoteImageRemovalCandidate[] = [];
    const { editor } = makeEditor(
      {
        type: 'doc',
        content: [
          { type: 'image', attrs: { fileId: FIRST } },
          { type: 'image', attrs: { fileId: FIRST } },
          { type: 'image', attrs: { fileId: SECOND } },
        ],
      },
      (candidate) => requests.push(candidate)
    );
    try {
      editor.view.dispatch(editor.state.tr.delete(0, 1));
      await flushRemovalRequest();
      expect(countImages(editor)).toBe(3);
      expect(requests[0]?.affectedImages).toEqual([{ fileId: FIRST, removedOccurrences: 1 }]);
    } finally {
      editor.destroy();
    }
  });

  it('captures one batch when a mixed-content replacement removes several image references', async () => {
    const requests: NoteImageRemovalCandidate[] = [];
    const { editor } = makeEditor(
      {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { fileId: FIRST } },
          { type: 'paragraph', content: [{ type: 'text', text: 'middle' }] },
          { type: 'image', attrs: { fileId: SECOND } },
          { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
        ],
      },
      (candidate) => requests.push(candidate)
    );
    try {
      const replacement = editor.schema.nodeFromJSON({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'replacement' }] }],
      });
      editor.view.dispatch(
        editor.state.tr.replaceWith(0, editor.state.doc.content.size, replacement.content)
      );
      await flushRemovalRequest();

      expect(editor.state.doc.textContent).toBe('beforemiddleafter');
      expect(requests).toHaveLength(1);
      expect(requests[0]?.affectedImages).toEqual([
        { fileId: FIRST, removedOccurrences: 1 },
        { fileId: SECOND, removedOccurrences: 1 },
      ]);
      expect(requests[0]?.proposedDocument).toEqual({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'replacement' }] }],
      });
    } finally {
      editor.destroy();
    }
  });

  it('allows reorder and duplicate increases while preventing reference-count decreases', async () => {
    const { editor } = makeEditor({
      type: 'doc',
      content: [
        { type: 'image', attrs: { fileId: FIRST } },
        { type: 'image', attrs: { fileId: SECOND } },
      ],
    });
    try {
      const second = editor.state.doc.child(1);
      const first = editor.state.doc.child(0);
      editor.view.dispatch(
        editor.state.tr.replaceWith(0, editor.state.doc.content.size, [second, first])
      );
      expect(editor.state.doc.child(0).attrs.fileId).toBe(SECOND);
      expect(editor.state.doc.child(1).attrs.fileId).toBe(FIRST);
      editor.view.dispatch(editor.state.tr.insert(0, first.copy()));
      expect(countImages(editor)).toBe(3);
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
