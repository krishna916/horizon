import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import type { NoteImageEntry } from './NoteImageCoordinator';

interface NoteImagesSectionProps {
  readonly entries: NoteImageEntry[];
  readonly onRetry: (id: string) => void;
  readonly onCancel: (id: string) => void;
  readonly onReselect: (id: string) => void;
  readonly onReselectFile: (id: string, file: File) => void;
  readonly disabled?: boolean;
  readonly onFocusEditor?: () => HTMLElement | null;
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
  onFocusEditor,
}: NoteImagesSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const focusedControlRef = useRef<HTMLElement | null>(null);
  const wasDisabledRef = useRef(disabled);
  const { request } = useFocusHandoff();
  const resolveEditor = useCallback(() => onFocusEditor?.() ?? null, [onFocusEditor]);
  const handoffToEditor = useCallback(
    () => request(resolveEditor, { scroll: false }),
    [request, resolveEditor]
  );
  useLayoutEffect(() => {
    const becameBlocked = disabled && !wasDisabledRef.current;
    wasDisabledRef.current = disabled;
    const focusedControl = focusedControlRef.current;
    if (focusedControl && !focusedControl.isConnected) {
      const activeElement = document.activeElement;
      if (activeElement === document.body || !activeElement?.isConnected) handoffToEditor();
      focusedControlRef.current = null;
    }
    if (becameBlocked && sectionRef.current?.contains(document.activeElement)) handoffToEditor();
  }, [disabled, entries, handoffToEditor]);

  useEffect(() => {
    const clearOnFocusOutside = (event: FocusEvent) => {
      const target = event.target;
      const focusedControl = focusedControlRef.current;
      if (target === document.body && focusedControl && !focusedControl.isConnected) return;
      if (!(target instanceof Node) || !sectionRef.current?.contains(target)) {
        focusedControlRef.current = null;
      }
    };
    const clearOnPointerOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !sectionRef.current?.contains(event.target)) {
        focusedControlRef.current = null;
      }
    };
    document.addEventListener('focusin', clearOnFocusOutside);
    document.addEventListener('pointerdown', clearOnPointerOutside);
    return () => {
      document.removeEventListener('focusin', clearOnFocusOutside);
      document.removeEventListener('pointerdown', clearOnPointerOutside);
    };
  }, []);

  function runAction(action: () => void) {
    handoffToEditor();
    if (disabled) return;
    action();
  }

  const visible = entries.filter((entry) => entry.phase !== 'attached');
  if (visible.length === 0) return null;

  return (
    <section
      ref={sectionRef}
      className="mt-5 rounded-lg border border-border p-4"
      aria-label="Inline image uploads"
    >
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
                  aria-disabled={disabled || undefined}
                  onFocus={(event) => {
                    focusedControlRef.current = event.currentTarget;
                    if (disabled) handoffToEditor();
                  }}
                  onClick={() => runAction(() => onReselect(entry.id))}
                  className="font-medium underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                >
                  Reinsert at cursor
                </button>
              )}
              {entry.requiresFile && (
                <label
                  className={
                    disabled
                      ? 'cursor-not-allowed font-medium opacity-50 underline'
                      : 'cursor-pointer font-medium underline'
                  }
                >
                  Select image file
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    aria-label={`Select ${entry.filename} again`}
                    aria-disabled={disabled || undefined}
                    className="sr-only"
                    onFocus={(event) => {
                      focusedControlRef.current = event.currentTarget;
                      if (disabled) handoffToEditor();
                    }}
                    onClick={(event) => {
                      if (disabled) {
                        event.preventDefault();
                        handoffToEditor();
                      }
                    }}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) runAction(() => onReselectFile(entry.id, file));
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
                    aria-disabled={disabled || undefined}
                    onFocus={(event) => {
                      focusedControlRef.current = event.currentTarget;
                      if (disabled) handoffToEditor();
                    }}
                    onClick={() => runAction(() => onRetry(entry.id))}
                    className="font-medium underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  >
                    Retry
                  </button>
                )}
              {!entry.placeholderVisible &&
                entry.phase !== 'outcome-unknown' &&
                entry.phase !== 'finalizing' && (
                  <button
                    type="button"
                    aria-disabled={disabled || undefined}
                    onFocus={(event) => {
                      focusedControlRef.current = event.currentTarget;
                      if (disabled) handoffToEditor();
                    }}
                    onClick={() => runAction(() => onCancel(entry.id))}
                    className="text-muted-foreground underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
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
