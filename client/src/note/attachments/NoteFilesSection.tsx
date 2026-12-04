import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, RefObject } from 'react';
import { Paperclip, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Attachment, FileFormat, NoteUploadPolicy } from '../types';
import type { NoteAttachmentEntry } from './NoteAttachmentCoordinator';
import { noteAttachmentApi } from './attachmentApi';
import { AttachmentRow } from './AttachmentRow';
import { NoteAttachmentRemovalDialog } from './NoteAttachmentRemovalDialog';

const FORMAT_EXTENSIONS: Record<FileFormat, string> = {
  JPEG: '.jpg,.jpeg',
  PNG: '.png',
  WEBP: '.webp',
  GIF: '.gif',
  PDF: '.pdf',
  DOCX: '.docx',
  XLSX: '.xlsx',
  PPTX: '.pptx',
  TXT: '.txt',
  MD: '.md',
  CSV: '.csv',
  MERMAID: '.mmd,.mermaid',
};

function formatMaxSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1) return `${Number(megabytes.toFixed(megabytes >= 10 ? 0 : 1))} MB`;
  const kilobytes = bytes / 1024;
  return kilobytes >= 1 ? `${Math.floor(kilobytes)} KB` : `${bytes} B`;
}

function supportedFormatSummary(formats: FileFormat[]): string {
  const includes = (...values: FileFormat[]) => values.some((value) => formats.includes(value));
  const groups = [
    includes('JPEG', 'PNG', 'WEBP', 'GIF') ? 'Images' : null,
    formats.includes('PDF') ? 'PDF' : null,
    includes('DOCX', 'XLSX', 'PPTX') ? 'Office' : null,
    includes('TXT', 'CSV') ? 'Text' : null,
    includes('MD', 'MERMAID') ? 'Markdown & Mermaid' : null,
  ].filter((value): value is string => value !== null);
  return groups.join(', ');
}

function phaseLabel(entry: NoteAttachmentEntry): string {
  switch (entry.phase) {
    case 'queued':
      return 'Waiting to upload';
    case 'hashing':
      return 'Preparing file';
    case 'preparing':
      return 'Preparing upload';
    case 'transferring':
      return `Uploading ${entry.progress}%`;
    case 'verifying':
      return 'Verifying file';
    case 'finalizing':
      return 'Saving to note';
    case 'outcome-unknown':
      return 'Checking upload status';
    case 'expired':
      return 'Upload expired';
    case 'failed':
      return 'Upload failed';
    case 'attached':
      return 'Attached';
  }
}

function formatUploadSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

export interface NoteFilesSectionProps {
  noteId: number | null;
  files: Attachment[];
  filesLoading: boolean;
  filesError: boolean;
  retryFiles: () => void;
  policy: NoteUploadPolicy | null;
  policyLoading: boolean;
  policyError: boolean;
  retryPolicy: () => void;
  entries: NoteAttachmentEntry[];
  inputRef: RefObject<HTMLInputElement | null>;
  onFilesSelected: (files: File[]) => void;
  onRetry: (entryId: string) => void;
  onAbandon: (entryId: string) => void;
  onRemove: (noteId: number, fileId: string) => Promise<boolean>;
  disabled?: boolean;
}

export function NoteFilesSection({
  noteId,
  files,
  filesLoading,
  filesError,
  retryFiles,
  policy,
  policyLoading,
  policyError,
  retryPolicy,
  entries,
  inputRef,
  onFilesSelected,
  onRetry,
  onAbandon,
  onRemove,
  disabled = false,
}: NoteFilesSectionProps) {
  const [dropActive, setDropActive] = useState(false);
  const [downloadedFileId, setDownloadedFileId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<
    { kind: 'attached'; file: Attachment } | { kind: 'pending'; entry: NoteAttachmentEntry } | null
  >(null);
  const [removeSessionId, setRemoveSessionId] = useState(0);
  const downloadController = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);

  useEffect(
    () => () => {
      downloadController.current?.abort();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    []
  );

  const accept = useMemo(
    () =>
      policy ? policy.supportedFormats.map((format) => FORMAT_EXTENSIONS[format]).join(',') : '',
    [policy]
  );
  const visibleEntries = entries.filter(
    (entry) =>
      entry.phase !== 'attached' &&
      (entry.phase === 'outcome-unknown' || !files.some((file) => file.fileId === entry.fileId))
  );
  const pickerDisabled = policyLoading || policyError || !policy || disabled;

  function chooseFiles() {
    if (!pickerDisabled) inputRef.current?.click();
  }

  function selectFiles(files: FileList | File[]) {
    const selected = Array.from(files);
    if (selected.length > 0 && !pickerDisabled) onFilesSelected(selected);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDropActive(false);
    if (event.dataTransfer.files.length > 0) selectFiles(event.dataTransfer.files);
  }

  function openRemovalDialog(
    target: { kind: 'attached'; file: Attachment } | { kind: 'pending'; entry: NoteAttachmentEntry }
  ) {
    setRemoveSessionId((current) => current + 1);
    setRemoveTarget(target);
  }

  async function download(file: Attachment) {
    if (noteId === null || downloadedFileId !== null) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloadedFileId(file.fileId);
    setDownloadError(null);
    try {
      const response = await noteAttachmentApi.download(noteId, file.fileId, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(response.data);
      objectUrl.current = url;
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.originalFilename;
      anchor.click();
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
        if (objectUrl.current === url) objectUrl.current = null;
      }, 0);
    } catch {
      if (!controller.signal.aborted)
        setDownloadError(`We couldn’t download ${file.originalFilename}.`);
    } finally {
      if (downloadController.current === controller) downloadController.current = null;
      setDownloadedFileId(null);
    }
  }

  async function confirmRemoval(): Promise<boolean> {
    const target = removeTarget;
    if (!target) return true;
    if (target.kind === 'pending') {
      onAbandon(target.entry.id);
      setRemoveTarget(null);
      return true;
    }
    if (noteId === null) return false;
    const removed = await onRemove(noteId, target.file.fileId);
    if (removed) setRemoveTarget(null);
    return removed;
  }

  const policyMessage = policy
    ? `Up to ${formatMaxSize(policy.maxFileSizeBytes)} per file${supportedFormatSummary(policy.supportedFormats) ? ` · ${supportedFormatSummary(policy.supportedFormats)}` : ''}`
    : null;

  return (
    <section aria-label="Files" className="mt-8 border-t border-border pt-6">
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        aria-label="Choose note files"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          selectFiles(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <Paperclip aria-hidden="true" className="size-4" />
          Files <span className="text-sm font-normal text-muted-foreground">{files.length}</span>
        </h2>
        <Button type="button" variant="outline" disabled={pickerDisabled} onClick={chooseFiles}>
          <Plus aria-hidden="true" />
          Attach files
        </Button>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {policyLoading && 'Loading file rules…'}
        {policyMessage}
      </p>
      {policyError && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <p>File rules are unavailable. Try again before attaching files.</p>
          <button type="button" className="underline" onClick={retryPolicy}>
            Retry attachment rules
          </button>
        </div>
      )}
      {filesError && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <p>We couldn’t load files for this note.</p>
          <button type="button" className="underline" onClick={retryFiles}>
            Retry loading files
          </button>
        </div>
      )}
      {downloadError && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {downloadError}
        </p>
      )}
      <ul aria-label="Attached files" className="mt-3">
        {files.map((file) => (
          <AttachmentRow
            key={file.fileId}
            attachment={file}
            downloading={downloadedFileId === file.fileId}
            downloadDisabled={downloadedFileId !== null}
            disabled={disabled}
            onDownload={() => void download(file)}
            onRemove={() => openRemovalDialog({ kind: 'attached', file })}
          />
        ))}
      </ul>
      {filesLoading && noteId !== null && (
        <output className="mt-3 block text-sm text-muted-foreground" aria-busy="true">
          Loading files…
        </output>
      )}
      {!filesLoading && !filesError && files.length === 0 && visibleEntries.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">No files attached yet.</p>
      )}
      {visibleEntries.length > 0 && (
        <ul aria-label="Uploads in progress" className="mt-2">
          {visibleEntries.map((entry) => {
            const terminal = entry.phase === 'failed' || entry.phase === 'expired';
            return (
              <li
                key={entry.id}
                className="flex min-w-0 items-center gap-3 border-b border-border py-3 last:border-b-0"
              >
                <span className="size-9 shrink-0 rounded-md bg-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{entry.filename}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground" aria-live="polite">
                    {phaseLabel(entry)} · {formatUploadSize(entry.sizeBytes)}
                  </span>
                  {entry.error && (
                    <span role="alert" className="mt-1 block text-xs text-destructive">
                      {entry.error}
                    </span>
                  )}
                  {entry.phase === 'transferring' && (
                    <progress
                      aria-label={`Uploading ${entry.filename}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={entry.progress}
                      className="mt-2 h-1.5 w-full accent-primary"
                      max={100}
                      value={entry.progress}
                    />
                  )}
                </span>
                {entry.retryable && (
                  <button
                    type="button"
                    className="min-h-8 rounded px-2 text-sm underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Retry upload ${entry.filename}`}
                    onClick={() => onRetry(entry.id)}
                  >
                    Retry
                  </button>
                )}
                {terminal && (
                  <button
                    type="button"
                    className="min-h-8 rounded px-2 text-sm underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Dismiss upload ${entry.filename}`}
                    onClick={() => openRemovalDialog({ kind: 'pending', entry })}
                  >
                    Dismiss
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div
        role="group"
        aria-label="Drop files here"
        className={`mt-4 flex min-h-14 items-center justify-center rounded-md border border-dashed px-4 py-3 text-center text-sm text-muted-foreground transition-colors ${dropActive ? 'border-primary bg-muted/60' : 'border-border'} ${pickerDisabled ? 'opacity-60' : ''}`}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!pickerDisabled) setDropActive(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDropActive(false);
        }}
        onDrop={handleDrop}
      >
        Drop files here, or use Attach files
      </div>
      <NoteAttachmentRemovalDialog
        kind={removeTarget?.kind ?? 'attached'}
        filename={
          removeTarget?.kind === 'attached'
            ? removeTarget.file.originalFilename
            : (removeTarget?.entry.filename ?? '')
        }
        open={removeTarget !== null}
        sessionId={removeSessionId}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={confirmRemoval}
      />
    </section>
  );
}
