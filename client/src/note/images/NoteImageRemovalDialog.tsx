import { useCallback, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { useNoteModal } from '../useNoteModal';
import type { NoteImageRemovalCandidate } from './noteImageMechanics';

interface NoteImageRemovalDialogProps {
  readonly candidate: NoteImageRemovalCandidate | null;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly stale?: boolean;
  readonly canConfirm?: boolean;
  readonly canCancel?: boolean;
  readonly onDismissFocus?: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function NoteImageRemovalDialog({
  candidate,
  busy = false,
  error = null,
  stale = false,
  canConfirm = true,
  canCancel = true,
  onDismissFocus,
  onConfirm,
  onCancel,
}: NoteImageRemovalDialogProps) {
  const description = useRef<HTMLParagraphElement>(null);
  const cancel = useCallback(() => {
    if (!busy && canCancel) onCancel();
  }, [busy, canCancel, onCancel]);
  const dialogRef = useNoteModal(Boolean(candidate), cancel, onDismissFocus);

  useEffect(() => {
    if (!candidate) return;
    if (busy || !canCancel || !canConfirm) description.current?.focus();
  }, [busy, canCancel, canConfirm, candidate, stale]);

  if (!candidate) return null;
  const count = candidate.affectedImages.reduce(
    (total, item) => total + item.removedOccurrences,
    0
  );
  const remainingReferences = countImageReferences(candidate.proposedDocument);
  const removesLastOccurrence = candidate.affectedImages.some(
    (item) => (remainingReferences.get(item.fileId) ?? 0) === 0
  );
  const retainsOccurrence = candidate.affectedImages.some(
    (item) => (remainingReferences.get(item.fileId) ?? 0) > 0
  );
  const removesSelectedText =
    textContent(candidate.originalDocument) !== textContent(candidate.proposedDocument);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="note-image-removal-title"
      aria-describedby="note-image-removal-description"
      className="m-auto w-[min(100%-2rem,28rem)] rounded-xl border border-border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-black/50"
    >
      <div className="space-y-4 p-5 sm:p-6">
        <div>
          <h2 id="note-image-removal-title" className="text-lg font-semibold">
            Remove inline image{count === 1 ? '' : 's'}?
          </h2>
          <div
            id="note-image-removal-description"
            className="mt-2 space-y-2 text-sm leading-6 text-muted-foreground"
          >
            <p
              ref={description}
              tabIndex={-1}
              role={busy || stale || !canCancel || !canConfirm ? 'status' : undefined}
              data-note-modal-initial-focus={
                busy || stale || !canCancel || !canConfirm ? '' : undefined
              }
            >
              {stale
                ? 'The note changed before this removal could be saved. Cancel and select the image again.'
                : `This change removes ${count} image ${count === 1 ? 'occurrence' : 'occurrences'} from the saved note.`}
              {busy ? ' Saving image removal…' : ''}
            </p>
            {removesLastOccurrence && (
              <p>Removing the last occurrence schedules the image file for cleanup.</p>
            )}
            {retainsOccurrence && (
              <p>The image stays attached to this Note because another occurrence remains.</p>
            )}
            {removesSelectedText && <p>Selected text will also be removed.</p>}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy || !canCancel} onClick={cancel}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-confirm-removal
            disabled={busy || !canConfirm || stale}
            onClick={onConfirm}
          >
            {busy ? 'Saving…' : 'Confirm removal'}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

function countImageReferences(document: Record<string, unknown> | null): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as Record<string, unknown>;
    if (node.type === 'image' && typeof node.attrs === 'object' && node.attrs !== null) {
      const fileId = (node.attrs as Record<string, unknown>).fileId;
      if (typeof fileId === 'string') counts.set(fileId, (counts.get(fileId) ?? 0) + 1);
    }
    visit(node.content);
  };
  visit(document);
  return counts;
}

function textContent(document: Record<string, unknown> | null): string {
  let text = '';
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as Record<string, unknown>;
    if (node.type === 'text' && typeof node.text === 'string') text += node.text;
    visit(node.content);
  };
  visit(document);
  return text;
}
