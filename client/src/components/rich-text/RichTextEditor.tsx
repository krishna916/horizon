import { EditorContent, useEditor } from '@tiptap/react';
import { history } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type {
  Selection as ProseMirrorSelection,
  SelectionBookmark,
  Transaction,
} from '@tiptap/pm/state';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import type { NoteImageMutationOutcome } from '@/note/images/NoteImageCoordinator';
import { getFormatForFilename } from '@/note/attachments/attachmentPolicy';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { resolveRichTextEditorBody } from './resolveRichTextEditorBody';

interface RichTextEditorProps {
  readonly value: RichTextDocument | null;
  readonly onChange: (next: RichTextDocument | null) => void;
  readonly disabled?: boolean;
  readonly locked?: boolean;
  readonly focusOnMount?: boolean;
  readonly ariaLabel: string;
  readonly id?: string;
  readonly externalReplacementKey?: number;
  readonly toolbarEnd?: ReactNode;
  readonly noteImages?: NoteImageEditorContext & {
    readonly onConfirmRemoval?: (
      candidate: NoteImageRemovalCandidate,
      adapter: ReturnType<typeof createNoteImageEditorAdapter>
    ) => Promise<NoteImageMutationOutcome>;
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
    resources: initial?.resources ?? null,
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
        resources: nextContext?.resources ?? null,
      };
      if (
        resourceContext.ownerId !== nextResourceContext.ownerId ||
        resourceContext.noteId !== nextResourceContext.noteId ||
        resourceContext.resources !== nextResourceContext.resources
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
  locked = false,
  focusOnMount = false,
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
  const [unresolvedRemoval, setUnresolvedRemoval] = useState<{
    candidate: NoteImageRemovalCandidate;
    message: string;
  } | null>(null);
  const [imageSelectionError, setImageSelectionError] = useState<string | null>(null);
  const [clipboardCutError, setClipboardCutError] = useState<string | null>(null);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const restoreEditorFocusAfterLinkCloseRef = useRef(false);
  const editorScopeRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const unresolvedRemovalStatus = useRef<HTMLDivElement>(null);
  const retryUnknownRemovalButton = useRef<HTMLButtonElement>(null);
  const onChangeRef = useRef(onChange);
  const lastEmittedDocument = useRef<string | null>(null);
  const focusedOnMount = useRef(false);
  const replacementKey = useRef(externalReplacementKey);
  const selectionBookmarkRef = useRef<SelectionBookmark | null>(null);
  const wasImageLockedRef = useRef(false);
  const restoreEditorFocusRef = useRef(false);
  const focusMovedDuringLockRef = useRef(false);
  const { request: requestFocus } = useFocusHandoff();
  const editorUnavailable = disabled || locked;
  useEffect(() => {
    if (!unresolvedRemoval) return;
    if (removalBusy) unresolvedRemovalStatus.current?.focus();
    else retryUnknownRemovalButton.current?.focus();
  }, [removalBusy, unresolvedRemoval]);
  useLayoutEffect(() => {
    noteImagesBridge.update(noteImages, noteImagesEnabled);
  }, [noteImages, noteImagesBridge, noteImagesEnabled]);
  const editorConfiguration = useMemo(() => {
    if (!noteImagesEnabled) return { extensions: getRichTextExtensions(), mechanics: null };
    const mechanics = createNoteImageMechanics({
      onRemovalRequested: setRemovalCandidate,
      onPlaceholderAction: (placeholderElement) => {
        const editorBody = resolveRichTextEditorBody(placeholderElement);
        if (editorBody) requestFocus(() => editorBody, { scroll: false });
      },
      onFocusedPlaceholderActionRemoved: (placeholderElement) => {
        const editorBody = resolveRichTextEditorBody(placeholderElement);
        if (editorBody) requestFocus(() => editorBody, { scroll: false });
      },
    });
    return {
      extensions: getRichTextExtensions({
        noteImages: {
          mechanics,
          getContext: () => {
            const context = noteImagesBridge.get();
            return {
              ...(context ?? {}),
              ownerId: context?.ownerId ?? null,
              noteId: context?.noteId ?? null,
              onClipboardCutBlocked: () => {
                setClipboardCutError(
                  'Inline images cannot be cut to the clipboard yet. Use Delete and confirm image removal.'
                );
                context?.onClipboardCutBlocked?.();
              },
              onUnsupportedImageFiles: () => {
                setImageSelectionError(
                  'Choose a JPEG, PNG, WebP, or GIF image. Unsupported selections were skipped.'
                );
                context?.onUnsupportedImageFiles?.();
              },
            };
          },
          resourceContextSource: noteImagesBridge,
        },
      }),
      mechanics,
    };
  }, [noteImagesBridge, noteImagesEnabled, requestFocus]);
  const editor = useEditor({
    extensions: editorConfiguration.extensions,
    content: documentForMode(value, noteImagesEnabled),
    editable: !editorUnavailable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        'aria-label': `${ariaLabel} editor`,
        'aria-multiline': 'true',
        class: 'rich-text-content',
        role: 'textbox',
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
      setClipboardCutError(null);
      if (noteImagesBridge.isEnabled()) noteImagesBridge.get()?.onEditorDocumentChanged?.();
    },
  });
  useLayoutEffect(() => {
    if (!editor || linkDialogOpen || !restoreEditorFocusAfterLinkCloseRef.current) return;
    restoreEditorFocusAfterLinkCloseRef.current = false;
    editor.chain().focus().run();
    editor.view.dom.focus({ preventScroll: true });
  }, [editor, linkDialogOpen]);

  function handleLinkDialogOpenChange(open: boolean, restoreFocus = false) {
    if (open) restoreEditorFocusAfterLinkCloseRef.current = false;
    else if (restoreFocus) restoreEditorFocusAfterLinkCloseRef.current = true;
    setLinkDialogOpen(open);
  }

  const restoreFocusAfterImageLock = useCallback(() => {
    if (!editor || !restoreEditorFocusRef.current || disabled || locked) return;

    const activeElement = document.activeElement;
    const focusIsAvailable = activeElement === document.body || !activeElement?.isConnected;
    if (!focusMovedDuringLockRef.current && focusIsAvailable) {
      const bookmark = selectionBookmarkRef.current;
      let selection: ProseMirrorSelection | null = null;
      if (bookmark) {
        try {
          selection = bookmark.resolve(editor.state.doc);
        } catch {
          selection = null;
        }
      }
      if (selection instanceof NodeSelection && selection.node.type.name === 'image') {
        selection = TextSelection.near(editor.state.doc.resolve(selection.$to.pos), 1);
      }
      if (selection && !selection.eq(editor.state.selection)) {
        editor.view.dispatch(editor.state.tr.setSelection(selection));
      }
      editor.view.dom.focus({ preventScroll: true });
    }
    restoreEditorFocusRef.current = false;
    selectionBookmarkRef.current = null;
    focusMovedDuringLockRef.current = false;
  }, [disabled, editor, locked]);
  const focusEditor = useCallback(() => editor?.commands.focus(), [editor]);

  useEffect(() => {
    if (!focusOnMount || !editor || focusedOnMount.current) return;
    focusedOnMount.current = true;
    editor.commands.focus('end', { scrollIntoView: true });
  }, [editor, focusOnMount]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!editor) return;
    const mapSelectionBookmark = ({ transaction }: { transaction: Transaction }) => {
      const bookmark = selectionBookmarkRef.current;
      if (bookmark) selectionBookmarkRef.current = bookmark.map(transaction.mapping);
    };
    editor.on('transaction', mapSelectionBookmark);
    return () => {
      editor.off('transaction', mapSelectionBookmark);
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (!editor) return;
    if (locked && !wasImageLockedRef.current) {
      const editorHadFocus =
        editor.view.hasFocus() || editor.view.dom.contains(document.activeElement);
      restoreEditorFocusRef.current = editorHadFocus;
      focusMovedDuringLockRef.current = false;
      selectionBookmarkRef.current = editorHadFocus ? editor.state.selection.getBookmark() : null;
    }

    editor.setEditable(!editorUnavailable, false);
    wasImageLockedRef.current = locked;
  }, [disabled, editor, editorUnavailable, locked]);

  useLayoutEffect(() => {
    if (!editor || locked || disabled || !restoreEditorFocusRef.current) return;
    const expectedDocument = documentForMode(value, noteImagesEnabled);
    const hasPendingReplacement =
      externalReplacementKey === undefined
        ? JSON.stringify(editor.getJSON()) !== JSON.stringify(expectedDocument)
        : replacementKey.current !== externalReplacementKey;
    if (!hasPendingReplacement) restoreFocusAfterImageLock();
  }, [
    disabled,
    editor,
    externalReplacementKey,
    locked,
    noteImagesEnabled,
    restoreFocusAfterImageLock,
    value,
  ]);

  useEffect(() => {
    if (!editor || !restoreEditorFocusRef.current) return;
    const markFocusMoved = (event: FocusEvent) => {
      const target = event.target;
      if (target === document.body) return;
      if (!(target instanceof Node) || !editor.view.dom.contains(target)) {
        focusMovedDuringLockRef.current = true;
      }
    };
    const markPointerMoved = (event: PointerEvent) => {
      if (event.target instanceof Node && !editor.view.dom.contains(event.target)) {
        focusMovedDuringLockRef.current = true;
      }
    };
    document.addEventListener('focusin', markFocusMoved);
    document.addEventListener('pointerdown', markPointerMoved);
    return () => {
      document.removeEventListener('focusin', markFocusMoved);
      document.removeEventListener('pointerdown', markPointerMoved);
    };
  }, [disabled, editor, locked]);

  const applyEditorDocument = useCallback(
    (replacement: RichTextDocument, resetTaskHistory: boolean): boolean => {
      if (!editor) return false;
      if (noteImagesEnabled && editorConfiguration.mechanics) {
        const adapter = createNoteImageEditorAdapter(editor, editorConfiguration.mechanics);
        if (adapter.applyAuthoritativeDocument(replacement, adapter.getDocument()) !== 'applied') {
          restoreFocusAfterImageLock();
          return false;
        }
        noteImagesBridge.get()?.onEditorDocumentChanged?.();
        restoreFocusAfterImageLock();
        return true;
      }

      editor.commands.setContent(replacement, { emitUpdate: false });
      if (resetTaskHistory) {
        editor.unregisterPlugin('history');
        editor.registerPlugin(history());
      }
      restoreFocusAfterImageLock();
      return true;
    },
    [
      editor,
      editorConfiguration.mechanics,
      noteImagesBridge,
      noteImagesEnabled,
      restoreFocusAfterImageLock,
    ]
  );

  useEffect(() => {
    if (!editor) return;
    if (externalReplacementKey !== undefined) {
      if (replacementKey.current === externalReplacementKey) return;
      const replacement = documentForMode(value, noteImagesEnabled);
      if (JSON.stringify(editor.getJSON()) !== JSON.stringify(replacement)) {
        lastEmittedDocument.current = null;
        if (!applyEditorDocument(replacement, true)) return;
      }
      replacementKey.current = externalReplacementKey;
      restoreFocusAfterImageLock();
      return;
    }
    const nextDocument = documentForMode(value, noteImagesEnabled);
    const serialized = JSON.stringify(nextDocument);
    if (lastEmittedDocument.current === serialized) {
      lastEmittedDocument.current = null;
      return;
    }
    if (JSON.stringify(editor.getJSON()) !== serialized) {
      if (!applyEditorDocument(nextDocument, false)) return;
    }
    restoreFocusAfterImageLock();
  }, [
    applyEditorDocument,
    editor,
    externalReplacementKey,
    noteImagesEnabled,
    restoreFocusAfterImageLock,
    value,
  ]);

  async function confirmImageRemoval() {
    const candidate = removalCandidate;
    if (!candidate) return;
    await runImageRemoval(candidate, true);
  }

  async function retryUnknownImageRemoval() {
    if (!unresolvedRemoval) return;
    await runImageRemoval(unresolvedRemoval.candidate, false);
  }

  async function runImageRemoval(candidate: NoteImageRemovalCandidate, inDialog: boolean) {
    const callback = noteImagesBridge.get()?.onConfirmRemoval;
    const mechanics = editorConfiguration.mechanics;
    if (!callback || !mechanics) return;
    setRemovalBusy(true);
    setRemovalError(null);
    try {
      const adapter = createNoteImageEditorAdapter(editor!, mechanics);
      const outcome = await callback(candidate, adapter);
      if (outcome.kind === 'committed') {
        setRemovalCandidate(null);
        setUnresolvedRemoval(null);
        setRemovalIsStale(false);
      } else if (outcome.kind === 'stale') {
        if (!inDialog) setRemovalCandidate(candidate);
        setUnresolvedRemoval(null);
        setRemovalIsStale(true);
        setRemovalError(
          'No image was removed. Review the current Note and select the image again.'
        );
      } else if (outcome.kind === 'outcome-unknown') {
        setRemovalCandidate(null);
        setRemovalIsStale(false);
        setUnresolvedRemoval({ candidate, message: outcome.message });
      } else if (outcome.kind === 'conflict') {
        setRemovalCandidate(null);
        setUnresolvedRemoval(null);
        setRemovalIsStale(false);
        setRemovalError(
          'The Note changed during image removal. Load the current Note before continuing.'
        );
      } else {
        setRemovalCandidate(candidate);
        setUnresolvedRemoval(null);
        setRemovalIsStale(false);
        setRemovalError(outcome.message);
      }
    } catch {
      setRemovalError('The image change was not saved. Your Note content is unchanged.');
    } finally {
      setRemovalBusy(false);
    }
  }

  function cancelImageRemoval() {
    if (removalCandidate) editorConfiguration.mechanics?.dismissRemovalRequest(removalCandidate.id);
    setRemovalCandidate(null);
    setRemovalError(null);
    setRemovalIsStale(false);
    setUnresolvedRemoval(null);
  }

  function chooseImageFiles() {
    if (disabled || locked) return;
    imageInputRef.current?.click();
  }

  function handleImageFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    if (disabled) {
      event.currentTarget.value = '';
      return;
    }
    const selectedFiles = Array.from(event.currentTarget.files ?? []);
    const files = selectedFiles.filter((file) =>
      ['JPEG', 'PNG', 'WEBP', 'GIF'].includes(getFormatForFilename(file.name) ?? '')
    );
    setImageSelectionError(
      files.length < selectedFiles.length
        ? 'Choose a JPEG, PNG, WebP, or GIF image. Unsupported selections were skipped.'
        : null
    );
    setClipboardCutError(null);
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
    <div
      ref={editorScopeRef}
      className="rich-text-editor"
      data-testid="rich-text-editor"
      data-handles-escape={linkDialogOpen ? '' : undefined}
    >
      <RichTextToolbar
        editor={editor}
        disabled={disabled}
        locked={locked}
        ariaLabel={ariaLabel}
        toolbarEnd={toolbarEnd}
        onChooseImage={noteImagesEnabled ? chooseImageFiles : undefined}
        linkDialogEscapeScopeRef={editorScopeRef}
        linkDialogOpen={linkDialogOpen}
        onLinkDialogOpenChange={handleLinkDialogOpenChange}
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
        canCancel={!unresolvedRemoval}
        onDismissFocus={focusEditor}
        onConfirm={() => void confirmImageRemoval()}
        onCancel={cancelImageRemoval}
      />
      {unresolvedRemoval && (
        <div
          ref={unresolvedRemovalStatus}
          className="mt-3 flex flex-wrap items-center gap-2 text-sm"
          role="alert"
          tabIndex={-1}
        >
          <span>{unresolvedRemoval.message}</span>
          <button
            ref={retryUnknownRemovalButton}
            type="button"
            disabled={removalBusy}
            onClick={() => void retryUnknownImageRemoval()}
            className="rounded-md border border-border px-2 py-1 text-foreground disabled:opacity-50"
          >
            Retry image removal
          </button>
        </div>
      )}
      {removalError && !removalCandidate && !unresolvedRemoval && (
        <p className="mt-3 text-sm text-destructive" role="alert">
          {removalError}
        </p>
      )}
      {imageSelectionError && (
        <p className="mt-2 text-sm text-destructive" role="alert">
          {imageSelectionError}
        </p>
      )}
      {clipboardCutError && (
        <p className="mt-2 text-sm text-muted-foreground" role="status">
          {clipboardCutError}
        </p>
      )}
    </div>
  );
}

function documentForMode(
  value: RichTextDocument | null,
  noteImagesEnabled: boolean
): RichTextDocument {
  return noteImagesEnabled ? toNoteEditorDocument(value) : toEditorDocument(value);
}
