import { EditorContent, useEditor } from '@tiptap/react';
import { useMemo } from 'react';
import {
  isSupportedRichTextDocument,
  toEditorDocument,
  type RichTextDocument,
} from './richTextDocument';
import { getRichTextExtensions } from './richTextExtensions';
import { createNoteImageMechanics } from '@/note/images/noteImageMechanics';
import type { NoteImageEditorContext } from '@/note/images/noteImageExtension';

type NoteImageReadContext = Pick<NoteImageEditorContext, 'ownerId' | 'noteId'>;

interface RichTextViewerProps {
  readonly value: RichTextDocument | null;
  readonly ariaLabel?: string;
  readonly noteImages?: NoteImageReadContext;
}

export function RichTextViewer({
  value,
  ariaLabel = 'Task description',
  noteImages,
}: RichTextViewerProps) {
  const supported = isSupportedRichTextDocument(value);
  const noteImageOwnerId = noteImages?.ownerId ?? null;
  const noteImageNoteId = noteImages?.noteId ?? null;
  const hasNoteImages = noteImages !== undefined;
  const extensions = useMemo(() => {
    if (!hasNoteImages) return getRichTextExtensions();
    const mechanics = createNoteImageMechanics();
    const context: NoteImageReadContext = {
      ownerId: noteImageOwnerId,
      noteId: noteImageNoteId,
    };
    return getRichTextExtensions({
      noteImages: { mechanics, getContext: () => context },
    });
  }, [hasNoteImages, noteImageNoteId, noteImageOwnerId]);
  const editor = useEditor(
    {
      extensions,
      content: supported ? toEditorDocument(value) : toEditorDocument(null),
      editable: false,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          'aria-label': ariaLabel,
          class: 'rich-text-content',
        },
      },
    },
    [value, supported, ariaLabel, extensions]
  );

  if (!supported) {
    return <output aria-live="polite">This description can’t be displayed.</output>;
  }

  return (
    <div className="rich-text-viewer" data-testid="rich-text-viewer">
      <EditorContent editor={editor} />
    </div>
  );
}
