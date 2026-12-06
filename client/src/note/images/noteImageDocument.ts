import {
  isSupportedNoteRichTextDocument,
  noteRichTextDocumentsEqual,
  normalizeNoteRichTextDocument,
  toNoteEditorDocument,
} from '../../components/rich-text/richTextDocument';
import type { RichTextDocument } from '../../components/rich-text/richTextDocument';

export {
  isSupportedNoteRichTextDocument,
  noteRichTextDocumentsEqual,
  normalizeNoteRichTextDocument,
  toNoteEditorDocument,
};
export type { RichTextDocument };

/** Matches a committed Note document against editor JSON with one generated empty tail paragraph. */
export function noteImageEditorDocumentMatches(
  editorDocument: RichTextDocument | null,
  committedDocument: RichTextDocument | null
): boolean {
  if (noteRichTextDocumentsEqual(editorDocument, committedDocument)) return true;
  if (
    editorDocument === null ||
    editorDocument.type !== 'doc' ||
    !Array.isArray(editorDocument.content) ||
    editorDocument.content.length === 0
  ) {
    return false;
  }

  const trailingNode: unknown = editorDocument.content.at(-1);
  if (!isEmptyTrailingParagraph(trailingNode)) return false;

  return noteRichTextDocumentsEqual(
    { ...editorDocument, content: editorDocument.content.slice(0, -1) } as RichTextDocument,
    committedDocument
  );
}

function isEmptyTrailingParagraph(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const node = value as Record<string, unknown>;
  if (
    node.type !== 'paragraph' ||
    (node.content !== undefined && (!Array.isArray(node.content) || node.content.length > 0)) ||
    Object.keys(node).some((key) => !['type', 'content', 'attrs'].includes(key))
  ) {
    return false;
  }
  return (
    node.attrs === undefined ||
    (typeof node.attrs === 'object' &&
      node.attrs !== null &&
      !Array.isArray(node.attrs) &&
      Object.keys(node.attrs).length === 0)
  );
}

/** Counts image nodes in a valid Note document without consulting File state. */
export function imageReferenceCounts(
  document: RichTextDocument | null
): ReadonlyMap<string, number> {
  if (document === null) return new Map();
  if (!isSupportedNoteRichTextDocument(document)) {
    throw new TypeError('image references require a valid Note document');
  }

  const counts = new Map<string, number>();
  const pending: Record<string, unknown>[] = [document];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) continue;
    countImageReference(node, counts);
    appendChildrenForReferenceCount(node, pending);
  }
  return counts;
}

function countImageReference(node: Record<string, unknown>, counts: Map<string, number>): void {
  if (node.type !== 'image' || typeof node.attrs !== 'object' || node.attrs === null) return;
  const fileId = (node.attrs as Record<string, unknown>).fileId;
  if (typeof fileId === 'string') counts.set(fileId, (counts.get(fileId) ?? 0) + 1);
}

function appendChildrenForReferenceCount(
  node: Record<string, unknown>,
  pending: Record<string, unknown>[]
): void {
  if (!Array.isArray(node.content)) return;
  for (let index = node.content.length - 1; index >= 0; index--) {
    pending.push(node.content[index] as Record<string, unknown>);
  }
}
