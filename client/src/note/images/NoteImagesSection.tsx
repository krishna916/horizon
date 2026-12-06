import type { NoteImageEntry } from './NoteImageCoordinator';

interface NoteImagesSectionProps {
  readonly entries: NoteImageEntry[];
  readonly onRetry: (id: string) => void;
  readonly onCancel: (id: string) => void;
  readonly onReselect: (id: string) => void;
  readonly onReselectFile: (id: string, file: File) => void;
  readonly disabled?: boolean;
}

function phaseLabel(phase: NoteImageEntry['phase']): string {
  switch (phase) {
    case 'queued':
      return 'Waiting to upload';
    case 'hashing':
      return 'Checking image';
    case 'preparing':
      return 'Preparing upload';
    case 'transferring':
      return 'Uploading';
    case 'verifying':
      return 'Verifying image';
    case 'finalizing':
      return 'Saving image in note';
    case 'needs-placement':
      return 'Choose a position';
    case 'needs-file':
      return 'Select the image again';
    case 'attached':
      return 'Added to note';
    case 'outcome-unknown':
      return 'Checking save status';
    case 'expired':
      return 'Upload expired';
    default:
      return 'Upload failed';
  }
}

export function NoteImagesSection({
  entries,
  onRetry,
  onCancel,
  onReselect,
  onReselectFile,
  disabled = false,
}: NoteImagesSectionProps) {
  const visible = entries.filter((entry) => entry.phase !== 'attached');
  if (visible.length === 0) return null;

  return (
    <section className="mt-5 rounded-lg border border-border p-4" aria-label="Inline image uploads">
      <h2 className="text-sm font-medium">Inline images</h2>
      <ul className="mt-3 space-y-3">
        {visible.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{entry.filename}</p>
              <p
                className="text-xs text-muted-foreground"
                aria-live={entry.placeholderVisible ? 'off' : 'polite'}
              >
                {phaseLabel(entry.phase)}
                {entry.phase === 'transferring' ? ` · ${entry.progress}%` : ''}
              </p>
              {entry.phase === 'transferring' && (
                <progress
                  className="mt-1 block h-1.5 w-full accent-foreground"
                  max={100}
                  value={entry.progress}
                  aria-label={`Uploading ${entry.filename}`}
                />
              )}
              {entry.error && (
                <p className="mt-1 text-xs text-destructive" role="alert">
                  {entry.error}
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-3 text-sm">
              {entry.phase === 'needs-placement' && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onReselect(entry.id)}
                  className="font-medium underline disabled:opacity-50"
                >
                  Reinsert at cursor
                </button>
              )}
              {entry.requiresFile && (
                <label className="cursor-pointer font-medium underline">
                  Select image file
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    aria-label={`Select ${entry.filename} again`}
                    disabled={disabled}
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) onReselectFile(entry.id, file);
                      event.currentTarget.value = '';
                    }}
                  />
                </label>
              )}
              {!entry.placeholderVisible &&
                entry.retryable &&
                (entry.phase === 'failed' || entry.phase === 'outcome-unknown') && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onRetry(entry.id)}
                    className="font-medium underline disabled:opacity-50"
                  >
                    Retry
                  </button>
                )}
              {!entry.placeholderVisible &&
                entry.phase !== 'outcome-unknown' &&
                entry.phase !== 'finalizing' && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onCancel(entry.id)}
                    className="text-muted-foreground underline disabled:opacity-50"
                  >
                    Cancel
                  </button>
                )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
