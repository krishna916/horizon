import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { createElement } from 'react';
import { Plugin } from '@tiptap/pm/state';
import { DOMParser, Slice } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { imageReferenceCounts, isSupportedNoteRichTextDocument } from './noteImageDocument';
import type { RichTextDocument } from './noteImageDocument';
import { NoteImageNodeView } from './NoteImageNodeView';
import { createNoteImageEditorAdapter } from './noteImageMechanics';
import type { NoteImageEditorAdapter, NoteImageMechanics } from './noteImageMechanics';
import { getFormatForFilename } from '@/note/attachments/attachmentPolicy';
import type { NoteImageResources } from './NoteImageResources';

export const NOTE_IMAGE_CLIPBOARD_TYPE = 'application/x-horizon-note-image+json';

export interface NoteImageEditorContext {
  readonly ownerId: number | null;
  readonly noteId: string | null;
  readonly resources?: NoteImageResources | null;
  readonly onImageFiles?: (
    files: readonly File[],
    position: number,
    adapter: NoteImageEditorAdapter
  ) => void;
  readonly onEditorReady?: (adapter: NoteImageEditorAdapter) => void;
  readonly onEditorDocumentChanged?: () => void;
  readonly onClipboardCutBlocked?: () => void;
  readonly onUnsupportedImageFiles?: () => void;
}

export interface NoteImageResourceContext {
  readonly ownerId: number | null;
  readonly noteId: string | null;
  readonly resources: NoteImageResources | null;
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
          cut(view, event) {
            const selection = view.state.selection.content().toJSON();
            if (!selection || !Array.isArray(selection.content)) return false;
            const selectedDocument: RichTextDocument = { type: 'doc', content: selection.content };
            if (imageReferenceCounts(selectedDocument).size === 0) return false;
            event.preventDefault();
            getContext().onClipboardCutBlocked?.();
            return true;
          },
        },
        handlePaste(view, event) {
          const clipboard = getClipboardData(event);
          if (!clipboard) return false;
          const files = imageFilesFrom(clipboard);
          const context = getContext();
          const hasUnsupported = hasUnsupportedImageFiles(clipboard);
          if (hasUnsupported) context.onUnsupportedImageFiles?.();
          if (files.length > 0) {
            const text = clipboardTextSlice(view, clipboard);
            let imagePosition = view.state.selection.from;
            if (text && text.size > 0) {
              const transaction = view.state.tr.replaceSelection(text).scrollIntoView();
              imagePosition = transaction.selection.from;
              view.dispatch(transaction);
            }
            context.onImageFiles?.(files, imagePosition, adapter);
            return true;
          }
          if (hasUnsupported) {
            const text = clipboardTextSlice(view, clipboard);
            if (text && text.size > 0) {
              view.dispatch(view.state.tr.replaceSelection(text).scrollIntoView());
            }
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
          if (hasUnsupportedImageFiles(transfer)) getContext().onUnsupportedImageFiles?.();
          if (files.length === 0) {
            return hasUnsupportedImageFiles(transfer);
          }
          const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          getContext().onImageFiles?.(files, position ?? view.state.selection.from, adapter);
          return true;
        },
      },
      view: (view) => {
        const appendImageReference = (event: Event) => {
          const clipboard = getClipboardData(event);
          if (!clipboard) return;
          const context = getContext();
          if (context.ownerId === null || context.noteId === null) return;
          const selected = view.state.selection.content();
          const slice = selected.toJSON();
          if (!slice || !Array.isArray(slice.content)) return;
          const document: RichTextDocument = { type: 'doc', content: slice.content };
          if (!isSupportedNoteRichTextDocument(document)) return;
          if (imageReferenceCounts(document).size === 0) return;
          clipboard.setData(
            NOTE_IMAGE_CLIPBOARD_TYPE,
            JSON.stringify({
              version: 1,
              ownerId: context.ownerId,
              noteId: context.noteId,
              slice,
            })
          );
        };
        // ProseMirror serializes ordinary clipboard formats and clears existing data first.
        view.dom.addEventListener('copy', appendImageReference);
        return { destroy: () => view.dom.removeEventListener('copy', appendImageReference) };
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

function clipboardTextSlice(view: EditorView, clipboard: DataTransfer): Slice | null {
  const text = clipboard.getData('text/plain');
  if (!text) return null;
  const escapeHtml = (value: string) =>
    value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  const normalizedText = text.replace(/\r\n?/gu, '\n');
  const paragraphs = normalizedText
    .split(/\n{2,}/u)
    .map((paragraph) => `<p>${paragraph.split('\n').map(escapeHtml).join('<br>')}</p>`);
  const container = document.createElement('div');
  container.innerHTML = paragraphs.join('');
  return DOMParser.fromSchema(view.state.schema).parseSlice(container, {
    preserveWhitespace: 'full',
  });
}

function getDataTransfer(event: Event): DataTransfer | null {
  return 'dataTransfer' in event ? (event as DragEvent).dataTransfer : null;
}

function imageFilesFrom(transfer: DataTransfer | ClipboardData): File[] {
  const candidates = Array.from(transfer.files);
  if (candidates.length > 0) return candidates.filter(isSupportedInlineImage);
  const images: File[] = [];
  for (const item of Array.from(transfer.items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file && isSupportedInlineImage(file)) images.push(file);
    }
  }
  return images;
}

function hasUnsupportedImageFiles(transfer: DataTransfer | ClipboardData): boolean {
  if (
    Array.from(transfer.files).some(
      (file) => isImageFileCandidate(file) && !isSupportedInlineImage(file)
    )
  )
    return true;
  return Array.from(transfer.items).some((item) => {
    if (item.kind !== 'file' || !item.type.toLowerCase().startsWith('image/')) return false;
    const file = item.getAsFile();
    return file
      ? !isSupportedInlineImage(file)
      : !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(item.type.toLowerCase());
  });
}

function isImageFileCandidate(file: File): boolean {
  return file.type.startsWith('image/') || getFormatForFilename(file.name) !== null;
}

function isSupportedInlineImage(file: File): boolean {
  const format = getFormatForFilename(file.name);
  if (file.name.includes('.')) return ['JPEG', 'PNG', 'WEBP', 'GIF'].includes(format ?? '');
  return ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type.toLowerCase());
}

interface ClipboardData {
  readonly files: FileList;
  readonly items: DataTransferItemList;
}
