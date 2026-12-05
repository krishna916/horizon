import type { Editor } from '@tiptap/core';
import { history } from '@tiptap/pm/history';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import {
  isSupportedNoteRichTextDocument,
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
}

export interface NoteImageEditorAdapter {
  getDocument: () => RichTextDocument;
  captureAnchor: () => NoteImageSelectionAnchor;
  resolveAnchor: (placeholderId: string) => number | null;
  insertPlaceholder: (placeholderId: string, position: number) => void;
  removePlaceholder: (placeholderId: string) => void;
  buildInsertionCandidate: (
    placeholderId: string,
    fileId: string,
    alt?: string | null
  ) => RichTextDocument | null;
  isCurrentRemovalCandidate: (candidate: NoteImageRemovalCandidate) => boolean;
  applyCommittedInsertion: (
    placeholderId: string,
    expectedRevision: number,
    originalDocument: RichTextDocument | null,
    proposedDocument: RichTextDocument | null,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
  applyConfirmedDocument: (
    candidate: NoteImageRemovalCandidate,
    committedDocument: RichTextDocument | null
  ) => 'applied' | 'stale' | 'invalid';
}

interface PlaceholderState {
  readonly decorations: DecorationSet;
  readonly nextOrder: number;
  readonly invalidatedIds: readonly string[];
}

interface RevisionState {
  readonly revision: number;
}

type PlaceholderAction =
  | { readonly type: 'add'; readonly id: string; readonly position: number }
  | { readonly type: 'remove'; readonly id: string }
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
    buildInsertionCandidate: (placeholderId: string, fileId: string, alt?: string | null) =>
      mechanics.buildInsertionCandidate(editor, placeholderId, fileId, alt),
    isCurrentRemovalCandidate: (candidate: NoteImageRemovalCandidate) =>
      mechanics.isCurrentRemovalCandidate(editor, candidate),
    applyCommittedInsertion: (
      placeholderId: string,
      expectedRevision: number,
      originalDocument: RichTextDocument | null,
      proposedDocument: RichTextDocument | null,
      committedDocument: RichTextDocument | null
    ) =>
      mechanics.applyCommittedInsertion(
        editor,
        placeholderId,
        expectedRevision,
        originalDocument,
        proposedDocument,
        committedDocument
      ),
    applyConfirmedDocument: (
      candidate: NoteImageRemovalCandidate,
      committedDocument: RichTextDocument | null
    ) => mechanics.applyConfirmedDocument(editor, candidate, committedDocument),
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
      init: () => ({ decorations: DecorationSet.empty, nextOrder: 0, invalidatedIds: [] }),
      apply(transaction, previous) {
        const removedIds: string[] = [];
        let decorations = previous.decorations.map(transaction.mapping, transaction.doc, {
          onRemove: (spec) => {
            if (typeof spec.id === 'string') removedIds.push(spec.id);
          },
        });
        let nextOrder = previous.nextOrder;
        const action = transaction.getMeta(placeholderKey) as PlaceholderAction | undefined;
        if (action?.type === 'add') {
          if (
            Number.isInteger(action.position) &&
            action.position >= 0 &&
            action.position <= transaction.doc.content.size
          ) {
            const decoration = Decoration.widget(
              action.position,
              () => {
                const element = document.createElement('span');
                element.dataset.noteImagePlaceholder = action.id;
                element.setAttribute('aria-hidden', 'true');
                return element;
              },
              { id: action.id, order: nextOrder++, side: 1 }
            );
            decorations = decorations.add(transaction.doc, [decoration]);
          }
        } else if (action?.type === 'remove') {
          decorations = decorations.remove(
            decorations.find().filter((decoration) => decoration.spec.id === action.id)
          );
        }

        return {
          decorations,
          nextOrder,
          invalidatedIds:
            action?.type === 'clear-invalidated' ? [] : [...previous.invalidatedIds, ...removedIds],
        };
      },
    },
    props: {
      decorations(state) {
        return placeholderKey.getState(state)?.decorations ?? null;
      },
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
      expectedRevision,
      originalDocument,
      proposedDocument,
      committedDocument
    ) {
      const activeRevision = revisionKey.getState(editor.state)?.revision ?? 0;
      const currentDocument = editor.state.doc.toJSON() as RichTextDocument;
      if (
        activeRevision !== expectedRevision ||
        !noteRichTextDocumentsEqual(currentDocument, originalDocument) ||
        this.resolveAnchor(editor, placeholderId) === null
      ) {
        return 'stale';
      }
      if (
        !isSupportedNoteRichTextDocument(committedDocument) ||
        !noteRichTextDocumentsEqual(proposedDocument, committedDocument)
      ) {
        return 'invalid';
      }
      const replacement = editor.schema.nodeFromJSON(toNoteEditorDocument(committedDocument));
      const oldContent = editor.state.doc.content;
      const start = oldContent.findDiffStart(replacement.content);
      const end = oldContent.findDiffEnd(replacement.content);
      if (start === null || end === null) return 'invalid';
      const transaction = editor.state.tr
        .replaceWith(start, end.a, replacement.content.cut(start, end.b))
        .setMeta(commitKey, commitCapability)
        .setMeta('addToHistory', false)
        .setMeta(placeholderKey, { type: 'remove', id: placeholderId });
      editor.view.dispatch(transaction);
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

      const replacement = editor.schema.nodeFromJSON(toNoteEditorDocument(committedDocument));
      const oldContent = editor.state.doc.content;
      const start = oldContent.findDiffStart(replacement.content);
      const end = oldContent.findDiffEnd(replacement.content);
      if (start === null || end === null) {
        pendingCandidate = null;
        return 'invalid';
      }
      // Repeated identical image nodes can make the prefix/suffix diff ranges overlap.
      const diffRangeIsValid = start <= end.a && start <= end.b;
      const transaction = editor.state.tr
        .replaceWith(
          diffRangeIsValid ? start : 0,
          diffRangeIsValid ? end.a : oldContent.size,
          diffRangeIsValid ? replacement.content.cut(start, end.b) : replacement.content
        )
        .setMeta(commitKey, commitCapability)
        .setMeta('addToHistory', false);
      editor.view.dispatch(transaction);
      pendingCandidate = null;
      resetHistory(editor);
      return 'applied';
    },
    resetHistory,
  };

  function resetHistory(editor: Editor) {
    editor.unregisterPlugin('history');
    editor.registerPlugin(history());
  }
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
