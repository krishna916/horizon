import { useEffect, useRef } from 'react';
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
  const cancelButton = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLParagraphElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!candidate) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelButton.current?.focus();
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus();
      else onDismissFocus?.();
    };
  }, [candidate, onDismissFocus]);

  useEffect(() => {
    if (!candidate) return;
    if (busy || (!canCancel && !canConfirm)) description.current?.focus();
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
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/30 p-4">
      <dialog
        open
        aria-modal="true"
        aria-labelledby="note-image-removal-title"
        aria-describedby="note-image-removal-description"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy && canCancel) {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === 'Tab') {
            event.preventDefault();
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
            );
            if (controls.length === 0) {
              description.current?.focus();
              return;
            }
            const activeIndex = controls.indexOf(document.activeElement as HTMLButtonElement);
            const nextIndex =
              activeIndex < 0
                ? event.shiftKey
                  ? controls.length - 1
                  : 0
                : event.shiftKey
                  ? (activeIndex - 1 + controls.length) % controls.length
                  : (activeIndex + 1) % controls.length;
            controls[nextIndex]?.focus();
          }
        }}
        className="m-0 w-full max-w-md rounded-lg border border-border bg-background p-6 text-foreground"
      >
        <h2 id="note-image-removal-title" className="text-lg font-medium">
          Remove inline image{count === 1 ? '' : 's'}?
        </h2>
        <p
          ref={description}
          id="note-image-removal-description"
          tabIndex={-1}
          role={busy ? 'status' : undefined}
          className="mt-2 text-sm text-muted-foreground"
        >
          {stale
            ? 'The note changed before this removal could be saved. Cancel and select the image again.'
            : `This change removes ${count} image ${count === 1 ? 'occurrence' : 'occurrences'} from the saved note.`}
          {busy ? ' Saving image removal…' : ''}
        </p>
        {removesLastOccurrence && (
          <p className="mt-2 text-sm">
            Removing the last occurrence schedules the image file for cleanup.
          </p>
        )}
        {retainsOccurrence && (
          <p className="mt-2 text-sm">
            The image stays attached to this Note because another occurrence remains.
          </p>
        )}
        {removesSelectedText && <p className="mt-2 text-sm">Selected text will also be removed.</p>}
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelButton}
            type="button"
            disabled={busy || !canCancel}
            onClick={onCancel}
            className="rounded-md border border-border px-3 py-2 text-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            data-confirm-removal
            disabled={busy || !canConfirm || stale}
            onClick={onConfirm}
            className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Confirm removal'}
          </button>
        </div>
      </dialog>
    </div>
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
