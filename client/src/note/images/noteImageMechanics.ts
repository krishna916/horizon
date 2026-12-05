import type { Editor } from '@tiptap/core';
import { history } from '@tiptap/pm/history';
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface NoteImagePlaceholder {
  readonly id: string;
  readonly position: number;
  readonly order: number;
}

interface PlaceholderState {
  readonly decorations: DecorationSet;
  readonly nextOrder: number;
  readonly invalidatedIds: readonly string[];
}

type PlaceholderAction =
  | { readonly type: 'add'; readonly id: string; readonly position: number }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'clear-invalidated' };

interface ImageNodeLike {
  readonly attrs: { readonly fileId?: unknown };
  readonly type: { readonly name: string };
}

const placeholderKey = new PluginKey<PlaceholderState>('noteImagePlaceholders');
const removalConfirmationKey = new PluginKey('noteImageRemovalConfirmation');

export interface NoteImageMechanics {
  readonly placeholders: Plugin;
  readonly transactionGuard: Plugin;
  addPlaceholder: (editor: Editor, id: string, position: number) => void;
  removePlaceholder: (editor: Editor, id: string) => void;
  placeholdersAt: (editor: Editor) => NoteImagePlaceholder[];
  invalidatedPlaceholderIds: (editor: Editor) => string[];
  takeInvalidatedPlaceholderIds: (editor: Editor) => string[];
  confirmImageRemoval: (transaction: Transaction) => void;
  resetHistory: (editor: Editor) => void;
}

export function createNoteImageMechanics(): NoteImageMechanics {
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

  const transactionGuard = new Plugin({
    key: new PluginKey('noteImageTransactionGuard'),
    filterTransaction(transaction, state) {
      if (!transaction.docChanged || transaction.getMeta(removalConfirmationKey) === true) {
        return true;
      }
      return !hasImageReferenceDecrease(state.doc, transaction.doc);
    },
  });

  return {
    placeholders,
    transactionGuard,
    addPlaceholder(editor, id, position) {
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
    confirmImageRemoval(transaction) {
      transaction.setMeta(removalConfirmationKey, true);
    },
    resetHistory(editor) {
      editor.unregisterPlugin('history');
      editor.registerPlugin(history());
    },
  };
}

function hasImageReferenceDecrease(
  before: Parameters<typeof countImageReferences>[0],
  after: Parameters<typeof countImageReferences>[0]
): boolean {
  const previous = countImageReferences(before);
  const next = countImageReferences(after);
  for (const [fileId, count] of previous) {
    if ((next.get(fileId) ?? 0) < count) return true;
  }
  return false;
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
