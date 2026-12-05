import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { createElement } from 'react';
import { Plugin } from '@tiptap/pm/state';
import { Slice } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import { imageReferenceCounts, isSupportedNoteRichTextDocument } from './noteImageDocument';
import type { RichTextDocument } from './noteImageDocument';
import { NoteImageNodeView } from './NoteImageNodeView';
import { createNoteImageEditorAdapter } from './noteImageMechanics';
import type { NoteImageEditorAdapter, NoteImageMechanics } from './noteImageMechanics';

export const NOTE_IMAGE_CLIPBOARD_TYPE = 'application/x-horizon-note-image+json';

export interface NoteImageEditorContext {
  readonly ownerId: number | null;
  readonly noteId: string | null;
  readonly onImageFiles?: (
    files: readonly File[],
    position: number,
    adapter: NoteImageEditorAdapter
  ) => void;
  readonly onEditorReady?: (adapter: NoteImageEditorAdapter) => void;
}

export interface NoteImageResourceContext {
  readonly ownerId: number | null;
  readonly noteId: string | null;
}

export interface NoteImageResourceContextSource {
  readonly getSnapshot: () => NoteImageResourceContext;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface NoteImageExtensionOptions {
  readonly mechanics: NoteImageMechanics;
  readonly getContext: () => NoteImageEditorContext;
  readonly resourceContextSource?: NoteImageResourceContextSource;
}

export const NoteImage = Node.create<NoteImageExtensionOptions>({
  name: 'image',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return {
      mechanics: undefined as unknown as NoteImageMechanics,
      getContext: () => ({ ownerId: null, noteId: null }),
    };
  },

  addAttributes() {
    return {
      fileId: { default: null },
      alt: { default: null },
    };
  },

  parseHTML() {
    // Note images are private File references. Never adopt an <img> URL from pasted HTML.
    return [];
  },

  renderHTML({ node }) {
    const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : 'Inline image';
    return [
      'figure',
      mergeAttributes({
        'data-note-inline-image': 'true',
        'aria-label': alt,
      }),
    ];
  },

  onCreate() {
    this.options
      .getContext()
      .onEditorReady?.(createNoteImageEditorAdapter(this.editor, this.options.mechanics));
  },

  addNodeView() {
    const getContext = this.options.getContext;
    const resourceContextSource = this.options.resourceContextSource;
    return ReactNodeViewRenderer((props: NodeViewProps) =>
      createElement(NoteImageNodeView, {
        ...props,
        resourceContext: getContext(),
        resourceContextSource,
      })
    );
  },

  addProseMirrorPlugins() {
    const { mechanics, getContext } = this.options;
    const adapter = createNoteImageEditorAdapter(this.editor, mechanics);
    const clipboard = new Plugin({
      props: {
        handleDOMEvents: {
          copy(view, event) {
            const clipboard = getClipboardData(event);
            if (!clipboard) return false;
            const context = getContext();
            if (context.ownerId === null || context.noteId === null) return false;
            const selected = view.state.selection.content();
            const slice = selected.toJSON();
            if (!slice || !Array.isArray(slice.content)) return false;
            const document: RichTextDocument = { type: 'doc', content: slice.content };
            if (!isSupportedNoteRichTextDocument(document)) return false;
            const references = imageReferenceCounts(document);
            if (references.size === 0) return false;
            clipboard.setData(
              NOTE_IMAGE_CLIPBOARD_TYPE,
              JSON.stringify({
                version: 1,
                ownerId: context.ownerId,
                noteId: context.noteId,
                slice,
              })
            );
            return false;
          },
        },
        handlePaste(view, event) {
          const clipboard = getClipboardData(event);
          if (!clipboard) return false;
          const files = imageFilesFrom(clipboard);
          const context = getContext();
          if (files.length > 0) {
            context.onImageFiles?.(files, view.state.selection.from, adapter);
            return true;
          }

          const custom = clipboard.getData(NOTE_IMAGE_CLIPBOARD_TYPE);
          if (!custom) return false;
          const currentContext = getContext();
          const safeSlice = parseSafeSlice(custom, view.state, currentContext);
          if (!safeSlice) return false;
          view.dispatch(view.state.tr.replaceSelection(safeSlice).scrollIntoView());
          return true;
        },
        handleDrop(view, event) {
          const transfer = getDataTransfer(event);
          if (!transfer) return false;
          const files = imageFilesFrom(transfer);
          if (files.length === 0) return false;
          const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          getContext().onImageFiles?.(files, position ?? view.state.selection.from, adapter);
          return true;
        },
      },
    });
    return [mechanics.placeholders, mechanics.revision, mechanics.transactionGuard, clipboard];
  },
});

function parseSafeSlice(
  raw: string,
  state: EditorState,
  context: NoteImageEditorContext
): Slice | null {
  if (context.ownerId === null || context.noteId === null) return null;
  try {
    const payload = JSON.parse(raw) as {
      readonly version?: unknown;
      readonly ownerId?: unknown;
      readonly noteId?: unknown;
      readonly slice?: unknown;
    };
    if (
      payload.version !== 1 ||
      payload.ownerId !== context.ownerId ||
      payload.noteId !== context.noteId ||
      typeof payload.slice !== 'object' ||
      payload.slice === null
    ) {
      return null;
    }
    const sliceJson = payload.slice as { readonly content?: unknown };
    if (!Array.isArray(sliceJson.content)) return null;
    const copiedDocument: RichTextDocument = { type: 'doc', content: sliceJson.content };
    if (!isSupportedNoteRichTextDocument(copiedDocument)) return null;

    const available = imageReferenceCounts(state.doc.toJSON() as RichTextDocument);
    for (const [fileId, count] of imageReferenceCounts(copiedDocument)) {
      if ((available.get(fileId) ?? 0) < count) return null;
    }
    return Slice.fromJSON(state.schema, payload.slice);
  } catch {
    return null;
  }
}

function getClipboardData(event: Event): DataTransfer | null {
  return 'clipboardData' in event ? (event as ClipboardEvent).clipboardData : null;
}

function getDataTransfer(event: Event): DataTransfer | null {
  return 'dataTransfer' in event ? (event as DragEvent).dataTransfer : null;
}

function imageFilesFrom(transfer: DataTransfer | ClipboardData): File[] {
  const candidates = Array.from(transfer.files);
  if (candidates.length > 0) return candidates.filter((file) => file.type.startsWith('image/'));
  const images: File[] = [];
  for (const item of Array.from(transfer.items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) images.push(file);
    }
  }
  return images;
}

interface ClipboardData {
  readonly files: FileList;
  readonly items: DataTransferItemList;
}
