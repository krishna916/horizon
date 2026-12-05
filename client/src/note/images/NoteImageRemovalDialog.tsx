import { useEffect, useRef } from 'react';
import type { NoteImageRemovalCandidate } from './noteImageMechanics';

interface NoteImageRemovalDialogProps {
  readonly candidate: NoteImageRemovalCandidate | null;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly stale?: boolean;
  readonly canConfirm?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function NoteImageRemovalDialog({
  candidate,
  busy = false,
  error = null,
  stale = false,
  canConfirm = true,
  onConfirm,
  onCancel,
}: NoteImageRemovalDialogProps) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!candidate) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelButton.current?.focus();
    return () => previousFocus.current?.focus();
  }, [candidate]);

  if (!candidate) return null;
  const count = candidate.affectedImages.reduce(
    (total, item) => total + item.removedOccurrences,
    0
  );

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/30 p-4">
      <dialog
        open
        aria-modal="true"
        aria-labelledby="note-image-removal-title"
        aria-describedby="note-image-removal-description"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === 'Tab') {
            event.preventDefault();
            if (event.shiftKey) cancelButton.current?.focus();
            else
              event.currentTarget
                .querySelector<HTMLButtonElement>('[data-confirm-removal]')
                ?.focus();
          }
        }}
        className="m-0 w-full max-w-md rounded-lg border border-border bg-background p-6 text-foreground"
      >
        <h2 id="note-image-removal-title" className="text-lg font-medium">
          Remove inline image{count === 1 ? '' : 's'}?
        </h2>
        <p id="note-image-removal-description" className="mt-2 text-sm text-muted-foreground">
          {stale
            ? 'The note changed before this removal could be saved. Cancel and select the image again.'
            : `This change removes ${count} image ${count === 1 ? 'occurrence' : 'occurrences'} from the saved note.`}
        </p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelButton}
            type="button"
            disabled={busy}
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
