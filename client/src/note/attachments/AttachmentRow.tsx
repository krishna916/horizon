import { Download, FileText, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Attachment } from '../types';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

export function AttachmentRow({
  attachment,
  downloading,
  downloadPending,
  disabled,
  onPreview,
  onDownload,
  onRemove,
}: {
  readonly attachment: Attachment;
  readonly downloading: boolean;
  readonly downloadPending?: boolean;
  readonly disabled: boolean;
  readonly onPreview: () => void;
  readonly onDownload: () => void;
  readonly onRemove: () => void;
}) {
  return (
    <li
      data-note-attachment-id={attachment.fileId}
      className="flex min-w-0 items-center gap-3 border-b border-border py-3 last:border-b-0"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <FileText aria-hidden="true" className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <Button
          type="button"
          variant="link"
          className="h-auto max-w-full justify-start truncate p-0 text-left text-sm font-medium whitespace-normal text-foreground"
          aria-label={`Preview ${attachment.originalFilename}`}
          data-note-attachment-preview
          disabled={disabled}
          onClick={(event) => {
            event.currentTarget.focus();
            onPreview();
          }}
        >
          {attachment.originalFilename}
        </Button>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {attachment.format} · {formatSize(attachment.sizeBytes)}
        </span>
      </span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        aria-label={`Download ${attachment.originalFilename}`}
        title={`Download ${attachment.originalFilename}`}
        disabled={disabled}
        aria-disabled={downloading || downloadPending || undefined}
        onClick={onDownload}
      >
        <Download aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={`Remove ${attachment.originalFilename}`}
        title={`Remove ${attachment.originalFilename}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </li>
  );
}
