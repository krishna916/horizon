import type { Editor } from '@tiptap/core';
import { history } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  isSupportedNoteRichTextDocument,
  noteImageEditorDocumentMatches,
  noteRichTextDocumentsEqual,
  normalizeNoteRichTextDocument,
  toNoteEditorDocument,
  type RichTextDocument,
} from './noteImageDocument';

export interface NoteImagePlaceholder {
  readonly id: string;
  readonly position: number;
  readonly order: number;
}

export interface NoteImageSelectionAnchor {
  readonly from: number;
  readonly to: number;
  readonly revision: number;
}

export interface NoteImageRemovalImpact {
  readonly fileId: string;
  readonly removedOccurrences: number;
}

export interface NoteImageRemovalCandidate {
  readonly id: string;
  readonly revision: number;
  readonly originalDocument: RichTextDocument;
  readonly proposedDocument: RichTextDocument | null;
  readonly selection: Readonly<{ anchor: number; head: number }>;
  readonly affectedImages: readonly NoteImageRemovalImpact[];
}

export interface NoteImageMechanicsOptions {
  readonly onRemovalRequested?: (candidate: NoteImageRemovalCandidate) => void;
  readonly onPlaceholderAction?: (placeholderElement: HTMLElement) => void;
  readonly onFocusedPlaceholderActionRemoved?: (placeholderElement: HTMLElement) => void;
}

export interface NoteImageEditorAdapter {
  getDocument: () => RichTextDocument;
  captureAnchor: () => NoteImageSelectionAnchor;
  resolveAnchor: (placeholderId: string) => number | null;
  insertPlaceholder: (placeholderId: string, position: number) => void;
  removePlaceholder: (placeholderId: string) => void;
  updatePlaceholder: (
    placeholderId: string,
    presentation: NoteImagePlaceholderPresentation
  ) => void;
  buildInsertionCandidate: (
    placeholderId: string,
    fileId: string,
    alt?: string | null
  ) => RichTextDocument | null;
  isCurrentRemovalCandidate: (candidate: NoteImageRemovalCandidate) => boolean;
  applyCommittedInsertion: (
    placeholderId: string,
    fileId: string,
    expectedRevision: number,
    originalDocument: RichTextDocument | null,
    proposedDocument: RichTextDocument | null,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
  applyConfirmedDocument: (
    candidate: NoteImageRemovalCandidate,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
  applyAuthoritativeDocument: (
    document: RichTextDocument | null,
    expectedCurrentDocument?: RichTextDocument | null | readonly (RichTextDocument | null)[]
  ) => 'applied' | 'stale' | 'invalid';
}

interface PlaceholderState {
  readonly decorations: DecorationSet;
  readonly nextOrder: number;
  readonly invalidatedIds: readonly string[];
  readonly presentations: ReadonlyMap<string, NoteImagePlaceholderPresentation>;
}

interface PlaceholderActionResult {
  readonly decorations: DecorationSet;
  readonly nextOrder: number;
  readonly relocatedIds: ReadonlySet<string>;
}

export interface NoteImagePlaceholderPresentation {
  readonly filename: string;
  readonly phase: string;
  readonly progress: number;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly cancelable: boolean;
  readonly onRetry?: () => void;
  readonly onCancel?: () => void;
}

interface RevisionState {
  readonly revision: number;
}

type PlaceholderAction =
  | { readonly type: 'add'; readonly id: string; readonly position: number }
  | {
      readonly type: 'update';
      readonly id: string;
      readonly presentation: NoteImagePlaceholderPresentation;
    }
  | { readonly type: 'remove'; readonly id: string }
  | {
      readonly type: 'commit';
      readonly id: string;
      readonly relocations: readonly {
        readonly id: string;
        readonly position: number;
        readonly order: number;
      }[];
    }
  | { readonly type: 'clear-invalidated' };

interface ImageNodeLike {
  readonly attrs: { readonly fileId?: unknown };
  readonly type: { readonly name: string };
}

export interface NoteImageMechanics {
  readonly placeholders: Plugin;
  readonly revision: Plugin;
  readonly transactionGuard: Plugin;
  addPlaceholder: (editor: Editor, id: string, position: number) => void;
  insertPlaceholder: (editor: Editor, id: string, position: number) => void;
  removePlaceholder: (editor: Editor, id: string) => void;
  updatePlaceholder: (
    editor: Editor,
    id: string,
    presentation: NoteImagePlaceholderPresentation
  ) => void;
  placeholdersAt: (editor: Editor) => NoteImagePlaceholder[];
  resolveAnchor: (editor: Editor, id: string) => number | null;
  captureAnchor: (editor: Editor) => NoteImageSelectionAnchor;
  getDocument: (editor: Editor) => RichTextDocument;
  buildInsertionCandidate: (
    editor: Editor,
    placeholderId: string,
    fileId: string,
    alt?: string | null
  ) => RichTextDocument | null;
  isCurrentRemovalCandidate: (editor: Editor, candidate: NoteImageRemovalCandidate) => boolean;
  applyCommittedInsertion: (
    editor: Editor,
    placeholderId: string,
    fileId: string,
    expectedRevision: number,
    originalDocument: RichTextDocument | null,
    proposedDocument: RichTextDocument | null,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
  invalidatedPlaceholderIds: (editor: Editor) => string[];
  takeInvalidatedPlaceholderIds: (editor: Editor) => string[];
  dismissRemovalRequest: (candidateId: string) => void;
  applyConfirmedDocument: (
    editor: Editor,
    candidate: NoteImageRemovalCandidate,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
  applyAuthoritativeDocument: (
    editor: Editor,
    document: RichTextDocument | null,
    expectedCurrentDocument?: RichTextDocument | null | readonly (RichTextDocument | null)[]
  ) => 'applied' | 'stale' | 'invalid';
  resetHistory: (editor: Editor) => void;
}

export function createNoteImageEditorAdapter(
  editor: Editor,
  mechanics: NoteImageMechanics
): NoteImageEditorAdapter {
  const adapter: NoteImageEditorAdapter = {
    getDocument: () => mechanics.getDocument(editor),
    captureAnchor: () => mechanics.captureAnchor(editor),
    resolveAnchor: (placeholderId: string) => mechanics.resolveAnchor(editor, placeholderId),
    insertPlaceholder: (placeholderId: string, position: number) =>
      mechanics.insertPlaceholder(editor, placeholderId, position),
    removePlaceholder: (placeholderId: string) =>
      mechanics.removePlaceholder(editor, placeholderId),
    updatePlaceholder: (placeholderId, presentation) =>
      mechanics.updatePlaceholder(editor, placeholderId, presentation),
    buildInsertionCandidate: (placeholderId: string, fileId: string, alt?: string | null) =>
      mechanics.buildInsertionCandidate(editor, placeholderId, fileId, alt),
    isCurrentRemovalCandidate: (candidate: NoteImageRemovalCandidate) =>
      mechanics.isCurrentRemovalCandidate(editor, candidate),
    applyCommittedInsertion: (
      placeholderId: string,
      fileId: string,
      expectedRevision: number,
      originalDocument: RichTextDocument | null,
      proposedDocument: RichTextDocument | null,
      committedDocument: RichTextDocument | null
    ) =>
      mechanics.applyCommittedInsertion(
        editor,
        placeholderId,
        fileId,
        expectedRevision,
        originalDocument,
        proposedDocument,
        committedDocument
      ),
    applyConfirmedDocument: (
      candidate: NoteImageRemovalCandidate,
      committedDocument: RichTextDocument | null
    ) => mechanics.applyConfirmedDocument(editor, candidate, committedDocument),
    applyAuthoritativeDocument: (document, expectedCurrentDocument) =>
      mechanics.applyAuthoritativeDocument(editor, document, expectedCurrentDocument),
  };
  return Object.freeze(adapter);
}

export function createNoteImageMechanics(
  options: NoteImageMechanicsOptions = {}
): NoteImageMechanics {
  const placeholderKey = new PluginKey<PlaceholderState>(`noteImagePlaceholders-${Math.random()}`);
  const revisionKey = new PluginKey<RevisionState>(`noteImageRevision-${Math.random()}`);
  const commitKey = new PluginKey(`noteImageCommit-${Math.random()}`);
  const commitCapability = Object.freeze({ capability: 'note-image-server-commit' });
  let candidateSequence = 0;
  let pendingCandidate: NoteImageRemovalCandidate | null = null;

  const placeholders = new Plugin<PlaceholderState>({
    key: placeholderKey,
    state: {
      init: () => ({
        decorations: DecorationSet.empty,
        nextOrder: 0,
        invalidatedIds: [],
        presentations: new Map(),
      }),
      apply(transaction, previous) {
        const removedIds: string[] = [];
        const mappedDecorations = previous.decorations.map(transaction.mapping, transaction.doc, {
          onRemove: (spec) => {
            if (typeof spec.id === 'string') removedIds.push(spec.id);
          },
        });
        const presentations = new Map(previous.presentations);
        const action = transaction.getMeta(placeholderKey) as PlaceholderAction | undefined;
        const result = applyPlaceholderAction(
          action,
          mappedDecorations,
          presentations,
          previous.nextOrder,
          transaction.doc,
          options
        );
        for (const removedId of removedIds) {
          if (!result.relocatedIds.has(removedId)) presentations.delete(removedId);
        }

        return {
          decorations: result.decorations,
          nextOrder: result.nextOrder,
          invalidatedIds: nextInvalidatedPlaceholderIds(
            action,
            previous.invalidatedIds,
            removedIds,
            result.relocatedIds
          ),
          presentations,
        };
      },
    },
    props: {
      decorations(state) {
        return placeholderKey.getState(state)?.decorations ?? null;
      },
    },
    view: (view) => {
      const refreshWidgets = () => {
        const presentations = placeholderKey.getState(view.state)?.presentations;
        if (!presentations) return;
        for (const element of view.dom.querySelectorAll<HTMLElement>(
          '[data-note-image-placeholder]'
        )) {
          const id = element.dataset.noteImagePlaceholder;
          const presentation = id ? presentations.get(id) : undefined;
          if (presentation) refreshPlaceholderElement(element, presentation, options);
        }
      };
      refreshWidgets();
      return { update: refreshWidgets };
    },
  });

  const revision = new Plugin<RevisionState>({
    key: revisionKey,
    state: {
      init: () => ({ revision: 0 }),
      apply(transaction, previous) {
        return { revision: previous.revision + (transaction.docChanged ? 1 : 0) };
      },
    },
  });

  const transactionGuard = new Plugin({
    key: new PluginKey(`noteImageTransactionGuard-${Math.random()}`),
    filterTransaction(transaction, state) {
      if (!transaction.docChanged || transaction.getMeta(commitKey) === commitCapability)
        return true;
      const impacts = getRemovalImpacts(state.doc, transaction.doc);
      if (impacts.length === 0) return true;

      const revisionNumber = revisionKey.getState(state)?.revision ?? 0;
      const candidate = createRemovalCandidate(
        ++candidateSequence,
        revisionNumber,
        state.doc.toJSON() as RichTextDocument,
        transaction.doc.toJSON() as RichTextDocument,
        state.selection.anchor,
        state.selection.head,
        impacts
      );
      pendingCandidate = candidate;
      queueMicrotask(() => {
        if (pendingCandidate === candidate) options.onRemovalRequested?.(candidate);
      });
      return false;
    },
  });

  return {
    placeholders,
    revision,
    transactionGuard,
    addPlaceholder(editor, id, position) {
      editor.view.dispatch(editor.state.tr.setMeta(placeholderKey, { type: 'add', id, position }));
    },
    insertPlaceholder(editor, id, position) {
      editor.view.dispatch(editor.state.tr.setMeta(placeholderKey, { type: 'add', id, position }));
    },
    removePlaceholder(editor, id) {
      editor.view.dispatch(editor.state.tr.setMeta(placeholderKey, { type: 'remove', id }));
    },
    updatePlaceholder(editor, id, presentation) {
      editor.view.dispatch(
        editor.state.tr.setMeta(placeholderKey, { type: 'update', id, presentation })
      );
    },
    placeholdersAt(editor) {
      const state = placeholderKey.getState(editor.state);
      if (!state) return [];
      return state.decorations
        .find()
        .map(({ from, spec }) => ({
          id: String(spec.id),
          position: from,
          order: Number(spec.order),
        }))
        .sort((first, second) => first.order - second.order);
    },
    resolveAnchor(editor, id) {
      return (
        this.placeholdersAt(editor).find((placeholder) => placeholder.id === id)?.position ?? null
      );
    },
    captureAnchor(editor) {
      return Object.freeze({
        from: editor.state.selection.from,
        to: editor.state.selection.to,
        revision: revisionKey.getState(editor.state)?.revision ?? 0,
      });
    },
    getDocument(editor) {
      return (
        normalizeNoteRichTextDocument(editor.state.doc.toJSON() as RichTextDocument) ?? {
          type: 'doc',
          content: [{ type: 'paragraph' }],
        }
      );
    },
    buildInsertionCandidate(editor, placeholderId, fileId, alt = null) {
      if (!isCanonicalUuid(fileId)) return null;
      const position = this.resolveAnchor(editor, placeholderId);
      if (position === null) return null;
      const image = editor.schema.nodes.image?.create({ fileId, alt });
      if (!image) return null;
      const transaction = editor.state.tr.insert(position, image);
      const normalized = normalizeNoteRichTextDocument(
        transaction.doc.toJSON() as RichTextDocument
      );
      return normalized;
    },
    isCurrentRemovalCandidate(editor, candidate) {
      const activeRevision = revisionKey.getState(editor.state)?.revision ?? 0;
      const currentDocument = editor.state.doc.toJSON() as RichTextDocument;
      return (
        activeRevision === candidate.revision &&
        JSON.stringify(currentDocument) === JSON.stringify(candidate.originalDocument)
      );
    },
    applyCommittedInsertion(
      editor,
      placeholderId,
      fileId,
      expectedRevision,
      originalDocument,
      proposedDocument,
      committedDocument
    ) {
      const activeRevision = revisionKey.getState(editor.state)?.revision ?? 0;
      const currentDocument = editor.state.doc.toJSON() as RichTextDocument;
      const resolvedAnchor = this.resolveAnchor(editor, placeholderId);
      const documentMatches = noteRichTextDocumentsEqual(currentDocument, originalDocument);
      if (activeRevision !== expectedRevision || !documentMatches || resolvedAnchor === null) {
        return 'stale';
      }
      if (!isCanonicalUuid(fileId)) return 'invalid';
      let fileAlreadyExists = false;
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'image' && node.attrs.fileId === fileId) fileAlreadyExists = true;
      });
      if (fileAlreadyExists) return 'invalid';
      const supported = isSupportedNoteRichTextDocument(committedDocument);
      const documentsMatch = noteRichTextDocumentsEqual(proposedDocument, committedDocument);
      if (!supported || !documentsMatch) return 'invalid';
      const image = editor.schema.nodes.image?.create({ fileId });
      if (!image) return 'invalid';
      const insertion = editor.state.tr.insert(resolvedAnchor, image);
      if (
        !noteImageEditorDocumentMatches(
          insertion.doc.toJSON() as RichTextDocument,
          committedDocument
        )
      )
        return 'invalid';
      let mappedAnchor: number | null = null;
      insertion.doc.descendants((node, position) => {
        if (node.type.name === 'image' && node.attrs.fileId === fileId)
          mappedAnchor = position + node.nodeSize;
      });
      if (mappedAnchor === null) return 'invalid';
      const relocations = (placeholderKey.getState(editor.state)?.decorations.find() ?? [])
        .filter(
          (decoration) => decoration.spec.id !== placeholderId && decoration.from === resolvedAnchor
        )
        .flatMap((decoration) => {
          const id = decoration.spec.id;
          return typeof id === 'string'
            ? [{ id, position: mappedAnchor, order: Number(decoration.spec.order) }]
            : [];
        });
      const transaction = insertion
        .setMeta(commitKey, commitCapability)
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false)
        .setMeta(placeholderKey, { type: 'commit', id: placeholderId, relocations });
      editor.view.dispatch(transaction);
      if (
        !noteImageEditorDocumentMatches(
          editor.state.doc.toJSON() as RichTextDocument,
          committedDocument
        )
      ) {
        return 'invalid';
      }
      resetHistory(editor);
      return 'applied';
    },
    invalidatedPlaceholderIds(editor) {
      return [...(placeholderKey.getState(editor.state)?.invalidatedIds ?? [])];
    },
    takeInvalidatedPlaceholderIds(editor) {
      const invalidated = [...(placeholderKey.getState(editor.state)?.invalidatedIds ?? [])];
      if (invalidated.length > 0) {
        editor.view.dispatch(
          editor.state.tr.setMeta(placeholderKey, { type: 'clear-invalidated' })
        );
      }
      return invalidated;
    },
    dismissRemovalRequest(candidateId) {
      if (pendingCandidate?.id === candidateId) pendingCandidate = null;
    },
    applyConfirmedDocument(editor, candidate, committedDocument) {
      if (!pendingCandidate || pendingCandidate.id !== candidate.id) return 'stale';
      const activeRevision = revisionKey.getState(editor.state)?.revision ?? 0;
      const currentDocument = editor.state.doc.toJSON() as RichTextDocument;
      if (
        activeRevision !== candidate.revision ||
        JSON.stringify(currentDocument) !== JSON.stringify(candidate.originalDocument)
      ) {
        pendingCandidate = null;
        return 'stale';
      }
      if (
        !isSupportedNoteRichTextDocument(committedDocument) ||
        !noteRichTextDocumentsEqual(candidate.proposedDocument, committedDocument)
      ) {
        return 'invalid';
      }

      const result = this.applyAuthoritativeDocument(
        editor,
        committedDocument,
        candidate.originalDocument
      );
      if (result !== 'applied') return result;
      pendingCandidate = null;
      return 'applied';
    },
    applyAuthoritativeDocument(editor, authoritativeDocument, expectedCurrentDocument) {
      if (authoritativeDocument === null || !isSupportedNoteRichTextDocument(authoritativeDocument))
        return 'invalid';
      if (!matchesExpectedCurrentDocument(editor, expectedCurrentDocument)) return 'stale';
      const replacement = editor.schema.nodeFromJSON(toNoteEditorDocument(authoritativeDocument));
      if (!replaceAuthoritativeDocument(editor, replacement, authoritativeDocument))
        return 'invalid';
      resetHistory(editor);
      return 'applied';
    },
    resetHistory,
  };

  function matchesExpectedCurrentDocument(
    editor: Editor,
    expectedCurrentDocument?: RichTextDocument | null | readonly (RichTextDocument | null)[]
  ): boolean {
    if (expectedCurrentDocument === undefined) return true;
    const expectedDocuments = Array.isArray(expectedCurrentDocument)
      ? expectedCurrentDocument
      : [expectedCurrentDocument];
    const currentDocument = editor.state.doc.toJSON() as RichTextDocument;
    return expectedDocuments.some((expected) =>
      noteRichTextDocumentsEqual(currentDocument, expected)
    );
  }

  function replaceAuthoritativeDocument(
    editor: Editor,
    replacement: ProseMirrorNode,
    authoritativeDocument: RichTextDocument
  ): boolean {
    const oldContent = editor.state.doc.content;
    const start = oldContent.findDiffStart(replacement.content);
    const end = oldContent.findDiffEnd(replacement.content);
    if (start !== null && end !== null) {
      // Repeated identical image nodes can make the prefix/suffix diff ranges overlap.
      const diffRangeIsValid = start <= end.a && start <= end.b;
      const transaction = editor.state.tr
        .replaceWith(
          diffRangeIsValid ? start : 0,
          diffRangeIsValid ? end.a : oldContent.size,
          diffRangeIsValid ? replacement.content.cut(start, end.b) : replacement.content
        )
        .setMeta(commitKey, commitCapability)
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false);
      editor.view.dispatch(transaction);
    }
    if (
      !noteImageEditorDocumentMatches(
        editor.state.doc.toJSON() as RichTextDocument,
        authoritativeDocument
      )
    ) {
      const fullReplacement = editor.state.tr
        .replaceWith(0, editor.state.doc.content.size, replacement.content)
        .setMeta(commitKey, commitCapability)
        .setMeta('preventUpdate', true)
        .setMeta('addToHistory', false);
      editor.view.dispatch(fullReplacement);
      if (
        !noteImageEditorDocumentMatches(
          editor.state.doc.toJSON() as RichTextDocument,
          authoritativeDocument
        )
      )
        return false;
    }
    return true;
  }

  function resetHistory(editor: Editor) {
    editor.unregisterPlugin('history');
    editor.registerPlugin(history());
  }
}

function applyPlaceholderAction(
  action: PlaceholderAction | undefined,
  decorations: DecorationSet,
  presentations: Map<string, NoteImagePlaceholderPresentation>,
  nextOrder: number,
  document: ProseMirrorNode,
  options: NoteImageMechanicsOptions
): PlaceholderActionResult {
  if (!action || action.type === 'clear-invalidated')
    return { decorations, nextOrder, relocatedIds: new Set() };
  if (action.type === 'add')
    return addPlaceholderAction(action, decorations, presentations, nextOrder, document, options);
  if (action.type === 'remove')
    return removePlaceholderAction(action, decorations, presentations, nextOrder);
  if (action.type === 'commit')
    return commitPlaceholderAction(
      action,
      decorations,
      presentations,
      nextOrder,
      document,
      options
    );
  return updatePlaceholderAction(action, decorations, presentations, nextOrder, document, options);
}

function addPlaceholderAction(
  action: Extract<PlaceholderAction, { type: 'add' }>,
  decorations: DecorationSet,
  presentations: Map<string, NoteImagePlaceholderPresentation>,
  nextOrder: number,
  document: ProseMirrorNode,
  options: NoteImageMechanicsOptions
): PlaceholderActionResult {
  if (
    !Number.isInteger(action.position) ||
    action.position < 0 ||
    action.position > document.content.size
  )
    return { decorations, nextOrder, relocatedIds: new Set() };
  const presentation: NoteImagePlaceholderPresentation = {
    filename: 'Image',
    phase: 'Waiting to upload',
    progress: 0,
    error: null,
    retryable: false,
    cancelable: false,
  };
  presentations.set(action.id, presentation);
  const decoration = placeholderDecoration(
    action.position,
    action.id,
    nextOrder,
    presentation,
    options
  );
  return {
    decorations: decorations.add(document, [decoration]),
    nextOrder: nextOrder + 1,
    relocatedIds: new Set(),
  };
}

function removePlaceholderAction(
  action: Extract<PlaceholderAction, { type: 'remove' }>,
  decorations: DecorationSet,
  presentations: Map<string, NoteImagePlaceholderPresentation>,
  nextOrder: number
): PlaceholderActionResult {
  const removed = decorations.remove(
    decorations.find().filter((decoration) => decoration.spec.id === action.id)
  );
  presentations.delete(action.id);
  return { decorations: removed, nextOrder, relocatedIds: new Set() };
}

function commitPlaceholderAction(
  action: Extract<PlaceholderAction, { type: 'commit' }>,
  decorations: DecorationSet,
  presentations: Map<string, NoteImagePlaceholderPresentation>,
  nextOrder: number,
  document: ProseMirrorNode,
  options: NoteImageMechanicsOptions
): PlaceholderActionResult {
  decorations = decorations.remove(
    decorations
      .find()
      .filter(
        (decoration) =>
          decoration.spec.id === action.id ||
          action.relocations.some((relocation) => relocation.id === decoration.spec.id)
      )
  );
  presentations.delete(action.id);
  const relocatedIds = new Set<string>();
  for (const relocation of action.relocations) {
    const presentation = presentations.get(relocation.id);
    if (
      !presentation ||
      !Number.isInteger(relocation.position) ||
      relocation.position < 0 ||
      relocation.position > document.content.size
    )
      continue;
    const decoration = placeholderDecoration(
      relocation.position,
      relocation.id,
      relocation.order,
      presentation,
      options
    );
    decorations = decorations.add(document, [decoration]);
    relocatedIds.add(relocation.id);
  }
  return { decorations, nextOrder, relocatedIds };
}

function updatePlaceholderAction(
  action: Extract<PlaceholderAction, { type: 'update' }>,
  decorations: DecorationSet,
  presentations: Map<string, NoteImagePlaceholderPresentation>,
  nextOrder: number,
  document: ProseMirrorNode,
  options: NoteImageMechanicsOptions
): PlaceholderActionResult {
  presentations.set(action.id, action.presentation);
  const current = decorations.find().find((decoration) => decoration.spec.id === action.id);
  if (current) {
    const replacement = placeholderDecoration(
      current.from,
      action.id,
      Number(current.spec.order),
      action.presentation,
      options
    );
    decorations = decorations.remove([current]).add(document, [replacement]);
  }
  return { decorations, nextOrder, relocatedIds: new Set() };
}

function nextInvalidatedPlaceholderIds(
  action: PlaceholderAction | undefined,
  previousInvalidatedIds: readonly string[],
  removedIds: readonly string[],
  relocatedIds: ReadonlySet<string>
): readonly string[] {
  if (action?.type === 'clear-invalidated') return [];
  return [...previousInvalidatedIds, ...removedIds].filter((id) => !relocatedIds.has(id));
}

function placeholderDecoration(
  position: number,
  id: string,
  order: number,
  presentation: NoteImagePlaceholderPresentation,
  options: NoteImageMechanicsOptions
) {
  return Decoration.widget(
    position,
    () => {
      const element = document.createElement('span');
      element.dataset.noteImagePlaceholder = id;
      element.contentEditable = 'false';
      element.setAttribute('role', 'group');
      element.className =
        'mx-1 inline-flex max-w-full flex-wrap items-center gap-2 rounded border border-border bg-muted/30 px-2 py-1 align-middle text-xs';
      const status = document.createElement('span');
      status.dataset.placeholderStatus = 'true';
      status.tabIndex = -1;
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      element.append(status);
      refreshPlaceholderElement(element, presentation, options);
      return element;
    },
    { id, order, key: id, side: 1 }
  );
}

const placeholderActions = new WeakMap<HTMLButtonElement, () => void>();

function refreshPlaceholderElement(
  element: HTMLElement,
  presentation: NoteImagePlaceholderPresentation,
  options: NoteImageMechanicsOptions
): void {
  element.setAttribute('aria-label', `Inline image upload: ${presentation.filename}`);
  const status = element.querySelector<HTMLElement>('[data-placeholder-status="true"]');
  if (!status) return;
  status.textContent = `${presentation.filename} · ${presentation.phase}${
    presentation.phase === 'Uploading' ? ` · ${presentation.progress}%` : ''
  }${presentation.error ? ` · ${presentation.error}` : ''}`;

  const showProgress = presentation.phase === 'Uploading';
  let progress = element.querySelector<HTMLProgressElement>('progress');
  if (showProgress && !progress) {
    progress = document.createElement('progress');
    progress.max = 100;
    element.insertBefore(progress, element.querySelector('button'));
  } else if (!showProgress && progress) {
    progress.remove();
    progress = null;
  }
  if (progress) {
    progress.value = Math.min(100, Math.max(0, presentation.progress));
    progress.setAttribute('aria-label', `Uploading ${presentation.filename}`);
  }

  updatePlaceholderButton(
    element,
    'retry',
    'Retry image upload',
    presentation.retryable ? presentation.onRetry : undefined,
    status,
    options.onPlaceholderAction,
    options.onFocusedPlaceholderActionRemoved
  );
  updatePlaceholderButton(
    element,
    'cancel',
    'Cancel image upload',
    presentation.cancelable ? presentation.onCancel : undefined,
    status,
    options.onPlaceholderAction,
    options.onFocusedPlaceholderActionRemoved
  );
}

function updatePlaceholderButton(
  element: HTMLElement,
  actionName: 'retry' | 'cancel',
  label: string,
  action: (() => void) | undefined,
  status: HTMLElement,
  onAction?: (placeholderElement: HTMLElement) => void,
  onFocusedActionRemoved?: (placeholderElement: HTMLElement) => void
): void {
  let button = element.querySelector<HTMLButtonElement>(
    `[data-placeholder-action="${actionName}"]`
  );
  if (!action) {
    if (button) {
      const wasFocused = document.activeElement === button;
      if (wasFocused) {
        if (onFocusedActionRemoved) onFocusedActionRemoved(element);
      }
      button.remove();
      if (wasFocused && !onFocusedActionRemoved) status.focus();
    }
    return;
  }
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.dataset.placeholderAction = actionName;
    button.textContent = label;
    button.className = 'font-medium underline';
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onAction?.(element);
      placeholderActions.get(button!)?.();
    });
    element.append(button);
  }
  placeholderActions.set(button, action);
}

function createRemovalCandidate(
  sequence: number,
  revision: number,
  originalDocument: RichTextDocument,
  proposedDocument: RichTextDocument,
  anchor: number,
  head: number,
  affectedImages: NoteImageRemovalImpact[]
): NoteImageRemovalCandidate {
  return deepFreeze({
    id: `note-image-removal-${sequence}`,
    revision,
    originalDocument: cloneJson(originalDocument),
    proposedDocument: normalizeNoteRichTextDocument(cloneJson(proposedDocument)),
    selection: { anchor, head },
    affectedImages,
  });
}

function getRemovalImpacts(
  before: { descendants: (callback: (node: unknown) => void) => void },
  after: { descendants: (callback: (node: unknown) => void) => void }
): NoteImageRemovalImpact[] {
  const previous = countImageReferences(before);
  const next = countImageReferences(after);
  return [...previous.entries()]
    .flatMap(([fileId, count]) => {
      const removedOccurrences = count - (next.get(fileId) ?? 0);
      return removedOccurrences > 0 ? [{ fileId, removedOccurrences }] : [];
    })
    .sort((first, second) => first.fileId.localeCompare(second.fileId));
}

function countImageReferences(document: {
  descendants: (callback: (node: unknown) => void) => void;
}): Map<string, number> {
  const counts = new Map<string, number>();
  document.descendants((candidate) => {
    if (!isImageNode(candidate)) return;
    const fileId = candidate.attrs.fileId;
    if (typeof fileId !== 'string') return;
    counts.set(fileId, (counts.get(fileId) ?? 0) + 1);
  });
  return counts;
}

function isImageNode(candidate: unknown): candidate is ImageNodeLike {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'type' in candidate &&
    typeof candidate.type === 'object' &&
    candidate.type !== null &&
    'name' in candidate.type &&
    candidate.type.name === 'image' &&
    'attrs' in candidate &&
    typeof candidate.attrs === 'object' &&
    candidate.attrs !== null
  );
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function isCanonicalUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
