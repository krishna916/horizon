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
    if (node.type === 'image' && typeof node.attrs === 'object' && node.attrs !== null) {
      const fileId = (node.attrs as Record<string, unknown>).fileId;
      if (typeof fileId === 'string') counts.set(fileId, (counts.get(fileId) ?? 0) + 1);
    }
    if (Array.isArray(node.content)) {
      for (let index = node.content.length - 1; index >= 0; index--) {
        pending.push(node.content[index] as Record<string, unknown>);
      }
    }
  }
  return counts;
}
