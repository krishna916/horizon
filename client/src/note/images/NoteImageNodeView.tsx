import { useEffect, useState } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';

export function NoteImageNodeView({ node, updateAttributes, deleteNode }: NodeViewProps) {
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const [description, setDescription] = useState(alt);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDescription(alt);
  }, [alt]);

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
      contentEditable={false}
      data-note-image="true"
      className="my-4 flex max-w-full flex-col gap-2 rounded-md border border-border p-3"
      role="group"
      aria-label={alt || 'Inline image'}
    >
      <div
        role="img"
        aria-label={alt || 'Inline image preview'}
        className="grid min-h-32 place-items-center rounded border border-border bg-muted/30 text-sm text-muted-foreground"
      >
        Inline image
      </div>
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
                  setDescription(event.currentTarget.value);
                  setError(null);
                }}
                onKeyDown={(event) => event.stopPropagation()}
                className="min-w-64 rounded-md border border-border bg-background px-2 py-1"
              />
            </label>
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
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
          aria-label={`Remove inline image${alt ? `: ${alt}` : ''}`}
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
    </NodeViewWrapper>
  );
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 31 || (codePoint >= 127 && codePoint <= 159));
  });
}
