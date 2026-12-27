import { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useNoteModal } from '../useNoteModal';

function getRemovalActionLabel(kind: 'attached' | 'pending', busy: boolean): string {
  if (busy) return 'Removing…';
  if (kind === 'attached') return 'Remove file';
  return 'Discard upload';
}

export function NoteAttachmentRemovalDialog({
  kind,
  filename,
  open,
  sessionId,
  onCancel,
  onConfirm,
  onRestoreFocus,
}: {
  readonly kind: 'attached' | 'pending';
  readonly filename: string;
  readonly open: boolean;
  readonly sessionId: number;
  readonly onCancel: () => void;
  readonly onConfirm: (source: HTMLButtonElement) => Promise<boolean>;
  readonly onRestoreFocus: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [skipRestoreForSessionId, setSkipRestoreForSessionId] = useState<number | null>(null);
  const [error, setError] = useState<{ sessionId: number; message: string } | null>(null);
  const busyRef = useRef(false);
  const cancel = useCallback(() => {
    if (!busyRef.current) onCancel();
  }, [onCancel]);
  const dialogRef = useNoteModal(
    open,
    cancel,
    onRestoreFocus,
    false,
    skipRestoreForSessionId !== sessionId
  );

  const titleId = 'note-file-removal-title';
  const descriptionId = 'note-file-removal-description';

  async function confirm(source: HTMLButtonElement) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await onConfirm(source)) {
        setSkipRestoreForSessionId(sessionId);
      } else {
        setError({
          sessionId,
          message:
            kind === 'attached'
              ? 'We couldn’t remove this file. It is still attached to the note.'
              : 'We couldn’t dismiss this upload. Its status is still being checked.',
        });
      }
    } catch {
      setError({
        sessionId,
        message:
          kind === 'attached'
            ? 'We couldn’t remove this file. It is still attached to the note.'
            : 'We couldn’t dismiss this upload. Its status is still being checked.',
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="m-auto w-[min(100%-2rem,28rem)] rounded-xl border border-border bg-card p-0 text-card-foreground shadow-xl backdrop:bg-black/50"
      onClose={cancel}
    >
      <div className="space-y-4 p-5 sm:p-6">
        <div>
          <h2 id={titleId} className="text-lg font-semibold">
            {kind === 'attached' ? 'Remove this file?' : 'Discard this upload?'}
          </h2>
          <p id={descriptionId} className="mt-2 text-sm leading-6 text-muted-foreground">
            {kind === 'attached'
              ? `${filename} will be removed from this note after the note is updated. This can’t be undone. Cancel keeps the file.`
              : `${filename} will be removed from this editor. Any other files and their progress will be kept.`}
          </p>
        </div>
        {error?.sessionId === sessionId && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            aria-disabled={busy || undefined}
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            aria-disabled={busy || undefined}
            onClick={(event) => void confirm(event.currentTarget)}
          >
            {getRemovalActionLabel(kind, busy)}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
