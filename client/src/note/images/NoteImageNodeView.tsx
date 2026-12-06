import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { useNoteImageResource } from './useNoteImageResource';
import type { NoteImageEditorContext, NoteImageResourceContextSource } from './noteImageExtension';

function subscribeToNoResourceContext(): () => void {
  return () => undefined;
}

export function NoteImageNodeView({
  node,
  editor,
  updateAttributes,
  deleteNode,
  resourceContext,
  resourceContextSource,
}: NodeViewProps & {
  readonly resourceContext?: NoteImageEditorContext;
  readonly resourceContextSource?: NoteImageResourceContextSource;
}) {
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const fileId = typeof node.attrs.fileId === 'string' ? node.attrs.fileId : '';
  const fallbackResourceContext = useMemo(
    () => ({
      ownerId: resourceContext?.ownerId ?? null,
      noteId: resourceContext?.noteId ?? null,
      resources: resourceContext?.resources ?? null,
    }),
    [resourceContext?.noteId, resourceContext?.ownerId, resourceContext?.resources]
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      resourceContextSource?.subscribe(listener) ?? subscribeToNoResourceContext(),
    [resourceContextSource]
  );
  const getSnapshot = useCallback(
    () => resourceContextSource?.getSnapshot() ?? fallbackResourceContext,
    [fallbackResourceContext, resourceContextSource]
  );
  const imageContext = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const noteIdValue = Number(imageContext.noteId);
  const noteId = Number.isSafeInteger(noteIdValue) && noteIdValue > 0 ? noteIdValue : null;
  const {
    ref: setImageElement,
    snapshot,
    retry,
    reportDecodeFailure,
  } = useNoteImageResource({
    ownerId: imageContext.ownerId,
    noteId,
    fileId,
    variant: 'original',
    resources: imageContext.resources,
    enabled: fileId.length > 0,
  });
  const [descriptionDraft, setDescriptionDraft] = useState({ base: alt, value: alt });
  const [error, setError] = useState<string | null>(null);
  const description = descriptionDraft.base === alt ? descriptionDraft.value : alt;
  const accessibleDescription = description || snapshot.filename || 'Inline image';

  function saveDescription() {
    if (description.length > 512 || hasControlCharacters(description)) {
      setError('Use at most 512 characters without control characters.');
      return;
    }
    updateAttributes({ alt: description || null });
    setError(null);
  }

  return (
    <NodeViewWrapper
      ref={setImageElement}
      contentEditable={false}
      data-note-image="true"
      className="my-4 flex max-w-full flex-col gap-2 rounded-md border border-border p-3"
      role="group"
      aria-label={accessibleDescription}
    >
      <div className="grid min-h-32 max-w-full place-items-center overflow-hidden rounded border border-border bg-muted/30 text-sm text-muted-foreground">
        {snapshot.status === 'ready' && snapshot.url ? (
          <img
            src={snapshot.url}
            alt={accessibleDescription}
            aria-label={accessibleDescription}
            onError={() => {
              if (snapshot.url) reportDecodeFailure(snapshot.url);
            }}
            className="max-h-[480px] max-w-full object-contain"
          />
        ) : snapshot.status === 'unavailable' ? (
          <div
            className="grid justify-items-center gap-2 p-3"
            role="img"
            aria-label={accessibleDescription}
          >
            <span>This image is unavailable.</span>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={retry}
              className="rounded-md border border-border px-2 py-1 text-sm text-foreground"
            >
              Retry image
            </button>
          </div>
        ) : (
          <output className="p-3">Loading image…</output>
        )}
      </div>
      {editor.isEditable && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <details>
            <summary className="cursor-pointer text-sm underline">Edit image description</summary>
            <div className="mt-2 grid gap-2">
              <label className="grid gap-1 text-sm">
                Description for screen readers
                <textarea
                  aria-label="Image description"
                  maxLength={512}
                  rows={2}
                  value={description}
                  onChange={(event) => {
                    setDescriptionDraft({ base: alt, value: event.currentTarget.value });
                    setError(null);
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="min-w-64 rounded-md border border-border bg-background px-2 py-1"
                />
              </label>
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={saveDescription}
                className="w-fit rounded-md border border-border px-2 py-1 text-sm"
              >
                Save description
              </button>
            </div>
          </details>
          <button
            type="button"
            aria-label={
              description || snapshot.filename
                ? `Remove inline image: ${accessibleDescription}`
                : 'Remove inline image'
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault();
              deleteNode();
            }}
            className="rounded-md border border-border px-2 py-1 text-sm text-destructive"
          >
            Remove image
          </button>
        </div>
      )}
    </NodeViewWrapper>
  );
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 31 || (codePoint >= 127 && codePoint <= 159));
  });
}
