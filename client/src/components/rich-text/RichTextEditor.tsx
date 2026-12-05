import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { RichTextToolbar } from './RichTextToolbar';
import {
  normalizeRichTextDocument,
  toEditorDocument,
  type RichTextDocument,
} from './richTextDocument';
import { getRichTextExtensions } from './richTextExtensions';
import {
  normalizeNoteRichTextDocument,
  toNoteEditorDocument,
} from '@/note/images/noteImageDocument';
import {
  createNoteImageEditorAdapter,
  createNoteImageMechanics,
} from '@/note/images/noteImageMechanics';
import type { NoteImageRemovalCandidate } from '@/note/images/noteImageMechanics';
import type {
  NoteImageEditorContext,
  NoteImageResourceContext,
  NoteImageResourceContextSource,
} from '@/note/images/noteImageExtension';
import { NoteImageRemovalDialog } from '@/note/images/NoteImageRemovalDialog';

interface RichTextEditorProps {
  readonly value: RichTextDocument | null;
  readonly onChange: (next: RichTextDocument | null) => void;
  readonly disabled?: boolean;
  readonly ariaLabel: string;
  readonly id?: string;
  readonly externalReplacementKey?: number;
  readonly toolbarEnd?: ReactNode;
  readonly noteImages?: NoteImageEditorContext & {
    readonly onConfirmRemoval?: (
      candidate: NoteImageRemovalCandidate,
      adapter: ReturnType<typeof createNoteImageEditorAdapter>
    ) => Promise<RichTextDocument | null | undefined>;
  };
}

type NoteImagesContext = RichTextEditorProps['noteImages'];

interface NoteImagesContextBridge extends NoteImageResourceContextSource {
  get: () => NoteImagesContext;
  isEnabled: () => boolean;
  update: (context: NoteImagesContext, enabled: boolean) => void;
}

function createNoteImagesContextBridge(initial: NoteImagesContext): NoteImagesContextBridge {
  let context = initial;
  let enabled = initial !== undefined;
  let resourceContext: NoteImageResourceContext = {
    ownerId: initial?.ownerId ?? null,
    noteId: initial?.noteId ?? null,
  };
  const listeners = new Set<() => void>();
  return {
    get: () => context,
    getSnapshot: () => resourceContext,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isEnabled: () => enabled,
    update: (nextContext, nextEnabled) => {
      context = nextContext;
      enabled = nextEnabled;
      const nextResourceContext = {
        ownerId: nextContext?.ownerId ?? null,
        noteId: nextContext?.noteId ?? null,
      };
      if (
        resourceContext.ownerId !== nextResourceContext.ownerId ||
        resourceContext.noteId !== nextResourceContext.noteId
      ) {
        resourceContext = nextResourceContext;
        for (const listener of listeners) listener();
      }
    },
  };
}

export function RichTextEditor({
  value,
  onChange,
  disabled = false,
  ariaLabel,
  id,
  externalReplacementKey,
  toolbarEnd,
  noteImages,
}: RichTextEditorProps) {
  const noteImagesEnabled = noteImages !== undefined;
  const [noteImagesBridge] = useState(() => createNoteImagesContextBridge(noteImages));
  const [removalCandidate, setRemovalCandidate] = useState<NoteImageRemovalCandidate | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [removalIsStale, setRemovalIsStale] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  const lastEmittedDocument = useRef<string | null>(null);
  const replacementKey = useRef(externalReplacementKey);
  useLayoutEffect(() => {
    noteImagesBridge.update(noteImages, noteImagesEnabled);
  }, [noteImages, noteImagesBridge, noteImagesEnabled]);
  const editorConfiguration = useMemo(() => {
    if (!noteImagesEnabled) return { extensions: getRichTextExtensions(), mechanics: null };
    const mechanics = createNoteImageMechanics({ onRemovalRequested: setRemovalCandidate });
    return {
      extensions: getRichTextExtensions({
        noteImages: {
          mechanics,
          getContext: () => noteImagesBridge.get() ?? { ownerId: null, noteId: null },
          resourceContextSource: noteImagesBridge,
        },
      }),
      mechanics,
    };
  }, [noteImagesBridge, noteImagesEnabled]);
  const editor = useEditor({
    extensions: editorConfiguration.extensions,
    content: documentForMode(value, noteImagesEnabled),
    editable: !disabled,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        'aria-label': `${ariaLabel} editor`,
        class: 'rich-text-content',
      },
    },
    onUpdate: ({ editor: currentEditor }) => {
      if (!currentEditor.isInitialized) return;
      const document = currentEditor.getJSON() as RichTextDocument;
      const next = noteImagesBridge.isEnabled()
        ? normalizeNoteRichTextDocument(document)
        : normalizeRichTextDocument(document);
      lastEmittedDocument.current = JSON.stringify(next);
      onChangeRef.current(next);
    },
  });

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [disabled, editor]);

  useEffect(() => {
    if (!editor) return;
    if (externalReplacementKey !== undefined) {
      if (replacementKey.current === externalReplacementKey) return;
      replacementKey.current = externalReplacementKey;
      const replacement = documentForMode(value, noteImagesEnabled);
      if (JSON.stringify(editor.getJSON()) !== JSON.stringify(replacement)) {
        lastEmittedDocument.current = null;
        editor.commands.setContent(replacement, { emitUpdate: false });
      }
      return;
    }
    const nextDocument = documentForMode(value, noteImagesEnabled);
    const serialized = JSON.stringify(nextDocument);
    if (lastEmittedDocument.current === serialized) {
      lastEmittedDocument.current = null;
      return;
    }
    if (JSON.stringify(editor.getJSON()) !== serialized) {
      editor.commands.setContent(nextDocument, { emitUpdate: false });
    }
  }, [editor, externalReplacementKey, noteImagesEnabled, value]);

  async function confirmImageRemoval() {
    const candidate = removalCandidate;
    const callback = noteImagesBridge.get()?.onConfirmRemoval;
    const mechanics = editorConfiguration.mechanics;
    if (!candidate || !callback || !mechanics) return;
    setRemovalBusy(true);
    setRemovalError(null);
    try {
      const adapter = createNoteImageEditorAdapter(editor!, mechanics);
      const committedDocument = await callback(candidate, adapter);
      if (committedDocument === undefined) return;
      const result = mechanics.applyConfirmedDocument(editor!, candidate, committedDocument);
      if (result === 'applied') {
        setRemovalCandidate(null);
        setRemovalIsStale(false);
      } else if (result === 'stale') {
        setRemovalIsStale(true);
        setRemovalError(
          'No image was removed. Review the current note and select the image again.'
        );
      } else {
        setRemovalError('The server response did not match the confirmed image change.');
      }
    } catch {
      setRemovalError('The image change was not saved. Your note content is unchanged.');
    } finally {
      setRemovalBusy(false);
    }
  }

  function cancelImageRemoval() {
    if (removalCandidate) editorConfiguration.mechanics?.dismissRemovalRequest(removalCandidate.id);
    setRemovalCandidate(null);
    setRemovalError(null);
    setRemovalIsStale(false);
  }

  function chooseImageFiles() {
    imageInputRef.current?.click();
  }

  function handleImageFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []).filter((file) =>
      file.type.startsWith('image/')
    );
    const context = noteImagesBridge.get();
    const mechanics = editorConfiguration.mechanics;
    const position = editor?.state.selection.from ?? 0;
    if (files.length > 0 && editor && mechanics) {
      context?.onImageFiles?.(files, position, createNoteImageEditorAdapter(editor, mechanics));
    }
    event.currentTarget.value = '';
  }

  if (!editor) {
    return <div className="rich-text-editor" aria-label={ariaLabel} aria-busy="true" />;
  }

  return (
    <div className="rich-text-editor" data-testid="rich-text-editor">
      <RichTextToolbar
        editor={editor}
        disabled={disabled}
        ariaLabel={ariaLabel}
        toolbarEnd={toolbarEnd}
        onChooseImage={noteImagesEnabled ? chooseImageFiles : undefined}
      />
      <EditorContent editor={editor} />
      {noteImagesEnabled && (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          aria-label="Choose inline images"
          className="sr-only"
          tabIndex={-1}
          onChange={handleImageFilesSelected}
        />
      )}
      <NoteImageRemovalDialog
        candidate={removalCandidate}
        busy={removalBusy}
        error={removalError}
        stale={removalIsStale}
        canConfirm={noteImages?.onConfirmRemoval !== undefined}
        onConfirm={() => void confirmImageRemoval()}
        onCancel={cancelImageRemoval}
      />
    </div>
  );
}

function documentForMode(
  value: RichTextDocument | null,
  noteImagesEnabled: boolean
): RichTextDocument {
  return noteImagesEnabled ? toNoteEditorDocument(value) : toEditorDocument(value);
}
