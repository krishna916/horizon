import { useNoteImageResource } from './useNoteImageResource';

export function NoteImageThumbnail({
  noteId,
  fileId,
  alt,
  eligible,
}: {
  readonly noteId: number;
  readonly fileId: string;
  readonly alt: string;
  readonly eligible: boolean;
}) {
  const {
    ref: setImageElement,
    snapshot,
    reportDecodeFailure,
  } = useNoteImageResource({
    noteId,
    fileId,
    variant: 'thumbnail',
    enabled: eligible,
  });

  return (
    <span
      ref={setImageElement}
      className="my-2 grid min-h-24 max-w-full place-items-center overflow-hidden rounded border border-border bg-muted/30"
      role="img"
      aria-label={alt || 'Inline image'}
      data-note-image-thumbnail="true"
    >
      {!eligible ? (
        <span className="text-xs text-muted-foreground">Inline image</span>
      ) : snapshot.status === 'ready' && snapshot.url ? (
        <img
          key={snapshot.url}
          src={snapshot.url}
          alt={alt}
          className="max-h-32 max-w-full object-contain"
          onError={() => {
            if (snapshot.url) reportDecodeFailure(snapshot.url);
          }}
        />
      ) : snapshot.status === 'unavailable' ? (
        <span className="p-2 text-xs text-muted-foreground">Image preview unavailable</span>
      ) : (
        <span className="p-2 text-xs text-muted-foreground" aria-hidden="true">
          Loading image preview…
        </span>
      )}
    </span>
  );
}
