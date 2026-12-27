import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, RefObject } from 'react';
import { Paperclip, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import type { Attachment, FileFormat, NoteUploadPolicy } from '../types';
import type { NoteAttachmentEntry } from './NoteAttachmentCoordinator';
import { noteAttachmentApi } from './attachmentApi';
import { AttachmentRow } from './AttachmentRow';
import { NoteAttachmentRemovalDialog } from './NoteAttachmentRemovalDialog';
import { AttachmentPreviewDialog } from './preview/AttachmentPreviewDialog';
import { useAttachmentPreview } from './preview/useAttachmentPreview';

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

const ORIGINAL_MEDIA_TYPES: Record<FileFormat, string> = {
  JPEG: 'image/jpeg',
  PNG: 'image/png',
  WEBP: 'image/webp',
  GIF: 'image/gif',
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PPTX: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  TXT: 'text/plain',
  MD: 'text/markdown',
  CSV: 'text/csv',
  MERMAID: 'text/plain',
};

interface SelectedPreview {
  readonly attachment: Attachment;
  readonly noteId: number;
  readonly sessionUserId: number;
  readonly epoch: number;
  readonly ownerRevision: number;
}

interface DownloadError {
  readonly fileId: string;
  readonly message: string;
  readonly noteId: number;
  readonly sessionUserId: number;
  readonly epoch: number;
  readonly ownerRevision: number;
}

interface RemovalFocusIntent {
  readonly candidateFileIds: readonly string[];
  readonly shouldHandoff: boolean;
}

function retryResultFailed(result: unknown): boolean | null {
  if (typeof result !== 'object' || result === null || !('isError' in result)) return null;
  return result.isError === true;
}

function findAttachmentPreview(fileId: string): HTMLElement | null {
  const rows = document.querySelectorAll<HTMLElement>('[data-note-attachment-id]');
  for (const row of rows) {
    if (row.dataset.noteAttachmentId !== fileId) continue;
    return row.querySelector<HTMLElement>('[data-note-attachment-preview]');
  }
  return null;
}

interface DownloadAttempt {
  readonly controller: AbortController;
  readonly file: Attachment;
  readonly fileId: string;
  readonly generation: number;
  readonly noteId: number;
  readonly sessionUserId: number;
  readonly epoch: number;
  readonly ownerRevision: number;
  objectUrl: string | null;
  revokeTimer: number | null;
}

interface LiveAttachmentIdentity {
  readonly noteId: number | null;
  readonly files: Attachment[];
  readonly filesLoading: boolean;
  readonly filesError: boolean;
  readonly phase: ReturnType<typeof useAuthSession>['phase'];
  readonly verifiedUserId: number | null;
  readonly epoch: number;
  readonly ownerRevision: number;
}

function normalizeMediaType(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const essence = value.split(';', 1)[0]?.trim().toLowerCase();
  return essence || null;
}

function responseMediaType(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type');
  return typeof entry?.[1] === 'string' ? entry[1] : undefined;
}

function validateOriginalBlob(file: Attachment, blob: Blob, mediaType: string | undefined): void {
  const expected = ORIGINAL_MEDIA_TYPES[file.format];
  if (
    !(blob instanceof Blob) ||
    !Number.isSafeInteger(file.sizeBytes) ||
    file.sizeBytes <= 0 ||
    blob.size !== file.sizeBytes ||
    normalizeMediaType(blob.type) !== expected ||
    normalizeMediaType(mediaType) !== expected
  ) {
    throw new Error('The original attachment did not match its verified metadata.');
  }
}

function matchesAttachment(left: Attachment, right: Attachment): boolean {
  return (
    left.fileId === right.fileId &&
    left.originalFilename === right.originalFilename &&
    left.format === right.format &&
    left.sizeBytes === right.sizeBytes &&
    left.attachedAt === right.attachedAt
  );
}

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

function getPolicyMessage(policy: NoteUploadPolicy | null): string | null {
  if (!policy) return null;
  const formats = supportedFormatSummary(policy.supportedFormats);
  const formatMessage = formats ? ` · ${formats}` : '';
  return `Up to ${formatMaxSize(policy.maxFileSizeBytes)} per file${formatMessage}`;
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
  retryFiles: () => void | Promise<unknown>;
  policy: NoteUploadPolicy | null;
  policyLoading: boolean;
  policyError: boolean;
  retryPolicy: () => void | Promise<unknown>;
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
  const { phase, verifiedUserId, epoch, ownerRevision } = useAuthSession();
  const [dropActive, setDropActive] = useState(false);
  const [downloadedFileId, setDownloadedFileId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<DownloadError | null>(null);
  const [selectedPreview, setSelectedPreview] = useState<SelectedPreview | null>(null);
  const [policyRetryPending, setPolicyRetryPending] = useState(false);
  const [filesRetryPending, setFilesRetryPending] = useState(false);
  const [retryingUploadIds, setRetryingUploadIds] = useState<ReadonlySet<string>>(() => new Set());
  const [removeTarget, setRemoveTarget] = useState<
    { kind: 'attached'; file: Attachment } | { kind: 'pending'; entry: NoteAttachmentEntry } | null
  >(null);
  const [removeSessionId, setRemoveSessionId] = useState(0);
  const downloadAttempt = useRef<DownloadAttempt | null>(null);
  const downloadGeneration = useRef(0);
  const attachButtonRef = useRef<HTMLButtonElement | null>(null);
  const policyRetryButtonRef = useRef<HTMLButtonElement | null>(null);
  const filesRetryButtonRef = useRef<HTMLButtonElement | null>(null);
  const filesHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const policyRetryPendingRef = useRef(false);
  const filesRetryPendingRef = useRef(false);
  const policyRetryFailedRef = useRef(policyError);
  const filesRetryFailedRef = useRef(filesError);
  const latestRetryErrorsRef = useRef({ policy: policyError, files: filesError });
  const retryingUploadEntriesRef = useRef(new Map<string, NoteAttachmentEntry>());
  const removalFocusIntentRef = useRef<RemovalFocusIntent | null>(null);
  const { request } = useFocusHandoff();
  const previewOpener = useRef<HTMLElement | null>(null);
  const filesSection = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (selectedPreview === null) previewOpener.current = null;
  }, [selectedPreview]);
  const liveIdentity = useRef<LiveAttachmentIdentity>({
    noteId,
    files,
    filesLoading,
    filesError,
    phase,
    verifiedUserId,
    epoch,
    ownerRevision,
  });
  useLayoutEffect(() => {
    liveIdentity.current = {
      noteId,
      files,
      filesLoading,
      filesError,
      phase,
      verifiedUserId,
      epoch,
      ownerRevision,
    };
  }, [noteId, files, filesLoading, filesError, phase, verifiedUserId, epoch, ownerRevision]);
  useLayoutEffect(() => {
    latestRetryErrorsRef.current = { policy: policyError, files: filesError };
    if (!policyRetryPendingRef.current) policyRetryFailedRef.current = policyError;
    if (!filesRetryPendingRef.current) filesRetryFailedRef.current = filesError;
    const retrying = retryingUploadEntriesRef.current;
    let changed = false;
    for (const [entryId, startingEntry] of retrying) {
      const current = entries.find((entry) => entry.id === entryId);
      if (
        !current ||
        (current !== startingEntry &&
          ['attached', 'expired', 'failed', 'outcome-unknown'].includes(current.phase))
      ) {
        retrying.delete(entryId);
        changed = true;
      }
    }
    if (changed) setRetryingUploadIds(new Set(retrying.keys()));
  }, [entries, filesError, policyError]);

  const revokeAttemptUrl = useCallback((attempt: DownloadAttempt) => {
    if (attempt.revokeTimer !== null) {
      window.clearTimeout(attempt.revokeTimer);
      attempt.revokeTimer = null;
    }
    if (attempt.objectUrl !== null) {
      const url = attempt.objectUrl;
      attempt.objectUrl = null;
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Revocation is best-effort and must not mask the download result.
      }
    }
  }, []);

  const isCurrentDownload = useCallback((attempt: DownloadAttempt): boolean => {
    const current = liveIdentity.current;
    if (
      downloadAttempt.current !== attempt ||
      attempt.controller.signal.aborted ||
      current.noteId !== attempt.noteId ||
      current.phase !== 'verified' ||
      current.verifiedUserId !== attempt.sessionUserId ||
      current.epoch !== attempt.epoch ||
      current.ownerRevision !== attempt.ownerRevision ||
      getCurrentSessionEpoch() !== attempt.epoch ||
      getCurrentOwnerRevision() !== attempt.ownerRevision
    ) {
      return false;
    }
    if (current.filesLoading || current.filesError) return true;
    return current.files.some((candidate) => matchesAttachment(candidate, attempt.file));
  }, []);

  const abortAttempt = useCallback(
    (attempt: DownloadAttempt) => {
      attempt.controller.abort();
      revokeAttemptUrl(attempt);
      if (downloadAttempt.current === attempt) {
        downloadAttempt.current = null;
        setDownloadedFileId((current) => (current === attempt.fileId ? null : current));
      }
    },
    [revokeAttemptUrl]
  );

  function originalMediaTypeMatches(
    file: Attachment,
    response: { readonly data: Blob; readonly headers?: unknown }
  ): boolean {
    try {
      validateOriginalBlob(file, response.data, responseMediaType(response.headers));
      return true;
    } catch {
      return false;
    }
  }

  useEffect(() => {
    const attempt = downloadAttempt.current;
    if (attempt && !isCurrentDownload(attempt)) abortAttempt(attempt);
  }, [
    noteId,
    phase,
    verifiedUserId,
    epoch,
    ownerRevision,
    files,
    filesLoading,
    filesError,
    isCurrentDownload,
    abortAttempt,
  ]);

  useEffect(
    () => () => {
      const attempt = downloadAttempt.current;
      if (attempt) {
        attempt.controller.abort();
        revokeAttemptUrl(attempt);
        downloadAttempt.current = null;
      }
    },
    [revokeAttemptUrl]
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
  const sessionVerified =
    phase === 'verified' &&
    verifiedUserId !== null &&
    getCurrentSessionEpoch() === epoch &&
    getCurrentOwnerRevision() === ownerRevision;
  const pickerRulesUnavailable = policyError || (!policyLoading && !policy);
  const pickerPending = disabled || !sessionVerified || policyLoading;
  const pickerBlocked = pickerPending || pickerRulesUnavailable;

  function resolveAttachFilesTarget(): HTMLElement | null {
    const attachButton = attachButtonRef.current;
    if (attachButton?.disabled) return policyRetryButtonRef.current ?? filesHeadingRef.current;
    return attachButton ?? filesHeadingRef.current;
  }

  function shouldHandoffRemoval(source: HTMLButtonElement): boolean {
    const active = document.activeElement;
    return (
      active === document.body ||
      active === source ||
      (active instanceof Node && source.closest('dialog')?.contains(active) === true)
    );
  }
  const currentDownloadError =
    downloadError &&
    downloadError.noteId === noteId &&
    downloadError.sessionUserId === verifiedUserId &&
    downloadError.epoch === epoch &&
    downloadError.ownerRevision === ownerRevision &&
    sessionVerified
      ? downloadError
      : null;

  const selectedAttachment = selectedPreview?.attachment ?? null;
  const selectedFileIsPresent =
    selectedAttachment !== null &&
    files.some((file) => matchesAttachment(file, selectedAttachment));
  const selectedFileWasRemoved =
    selectedAttachment !== null && !filesLoading && !filesError && !selectedFileIsPresent;
  const selectedPreviewInvalidated =
    selectedPreview !== null &&
    (phase === 'retryable-error' ||
      phase === 'unauthenticated' ||
      ownerRevision !== selectedPreview.ownerRevision ||
      (phase === 'verified' && verifiedUserId !== selectedPreview.sessionUserId) ||
      selectedPreview.noteId !== noteId ||
      disabled ||
      selectedFileWasRemoved ||
      removeTarget !== null);
  if (selectedPreviewInvalidated) {
    setSelectedPreview(null);
  }
  const previewAttachment =
    selectedAttachment && (selectedFileIsPresent || filesLoading || filesError)
      ? selectedAttachment
      : null;
  const selectedPreviewCanRemainOpen =
    selectedPreview !== null &&
    selectedPreview.noteId === noteId &&
    previewAttachment !== null &&
    !disabled &&
    !selectedFileWasRemoved &&
    removeTarget === null;
  const previewReverificationInProgress =
    selectedPreviewCanRemainOpen &&
    phase === 'verifying' &&
    selectedPreview !== null &&
    ownerRevision === selectedPreview.ownerRevision &&
    epoch > selectedPreview.epoch;
  const previewReverificationResolved =
    selectedPreviewCanRemainOpen &&
    selectedPreview !== null &&
    phase === 'verified' &&
    sessionVerified &&
    verifiedUserId === selectedPreview.sessionUserId &&
    ownerRevision === selectedPreview.ownerRevision &&
    epoch > selectedPreview.epoch;
  // Bind the retained selection to the newly verified epoch before opening a fresh request.
  const sessionBoundPreview =
    selectedPreview !== null && previewReverificationResolved
      ? { ...selectedPreview, epoch }
      : selectedPreview;
  const previewOpen =
    sessionBoundPreview !== null &&
    sessionBoundPreview.noteId === noteId &&
    sessionBoundPreview.sessionUserId === verifiedUserId &&
    sessionBoundPreview.epoch === epoch &&
    sessionBoundPreview.ownerRevision === ownerRevision &&
    sessionVerified &&
    !disabled &&
    !selectedFileWasRemoved &&
    removeTarget === null;
  const previewRequest = useAttachmentPreview({
    noteId: previewOpen ? (sessionBoundPreview?.noteId ?? null) : noteId,
    attachment: previewAttachment,
    open: previewOpen,
    epoch,
    ownerRevision,
    verified: sessionVerified,
  });

  function chooseFiles() {
    if (!pickerBlocked) inputRef.current?.click();
  }

  function selectFiles(files: FileList | File[]) {
    const selected = Array.from(files);
    if (selected.length > 0 && !pickerBlocked) onFilesSelected(selected);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDropActive(false);
    if (event.dataTransfer.files.length > 0) selectFiles(event.dataTransfer.files);
  }

  function openRemovalDialog(
    target: { kind: 'attached'; file: Attachment } | { kind: 'pending'; entry: NoteAttachmentEntry }
  ) {
    removalFocusIntentRef.current = null;
    setSelectedPreview(null);
    previewOpener.current = null;
    setRemoveSessionId((current) => current + 1);
    setRemoveTarget(target);
  }

  function removalNeighbourIds(fileId: string): string[] {
    const index = files.findIndex((file) => file.fileId === fileId);
    if (index < 0) return [];
    return [files[index + 1]?.fileId, files[index - 1]?.fileId].filter(
      (candidate): candidate is string => candidate !== undefined
    );
  }

  function restoreAfterRemoval(): void {
    const intent = removalFocusIntentRef.current;
    removalFocusIntentRef.current = null;
    if (!intent?.shouldHandoff) return;
    request(() => {
      for (const fileId of intent.candidateFileIds) {
        const preview = findAttachmentPreview(fileId);
        if (preview) return preview;
      }
      return resolveAttachFilesTarget();
    });
  }

  async function confirmRemoval(source: HTMLButtonElement): Promise<boolean> {
    const target = removeTarget;
    if (!target) return true;
    const candidateFileIds =
      target.kind === 'attached' ? removalNeighbourIds(target.file.fileId) : [];
    if (target.kind === 'pending') {
      onAbandon(target.entry.id);
      removalFocusIntentRef.current = {
        candidateFileIds: [],
        shouldHandoff: shouldHandoffRemoval(source),
      };
      setRemoveTarget(null);
      return true;
    }
    if (noteId === null) return false;
    const removed = await onRemove(noteId, target.file.fileId);
    if (removed) {
      removalFocusIntentRef.current = {
        candidateFileIds,
        shouldHandoff: shouldHandoffRemoval(source),
      };
      setRemoveTarget(null);
    }
    return removed;
  }

  async function retryAttachmentRules(): Promise<void> {
    if (policyRetryPendingRef.current) return;
    policyRetryPendingRef.current = true;
    policyRetryFailedRef.current = true;
    setPolicyRetryPending(true);
    request(() => {
      if (policyRetryPendingRef.current) return null;
      return policyRetryFailedRef.current
        ? (policyRetryButtonRef.current ?? filesHeadingRef.current)
        : resolveAttachFilesTarget();
    });
    try {
      const result = await retryPolicy();
      policyRetryFailedRef.current =
        retryResultFailed(result) ?? latestRetryErrorsRef.current.policy;
    } catch {
      policyRetryFailedRef.current = true;
    } finally {
      policyRetryPendingRef.current = false;
      setPolicyRetryPending(false);
    }
  }

  async function retryAttachmentList(): Promise<void> {
    if (filesRetryPendingRef.current) return;
    filesRetryPendingRef.current = true;
    filesRetryFailedRef.current = true;
    setFilesRetryPending(true);
    request(() => {
      if (filesRetryPendingRef.current) return null;
      return filesRetryFailedRef.current
        ? (filesRetryButtonRef.current ?? filesHeadingRef.current)
        : resolveAttachFilesTarget();
    });
    try {
      const result = await retryFiles();
      filesRetryFailedRef.current = retryResultFailed(result) ?? latestRetryErrorsRef.current.files;
    } catch {
      filesRetryFailedRef.current = true;
    } finally {
      filesRetryPendingRef.current = false;
      setFilesRetryPending(false);
    }
  }

  function retryUpload(entry: NoteAttachmentEntry): void {
    if (!entry.retryable || retryingUploadEntriesRef.current.has(entry.id)) return;
    retryingUploadEntriesRef.current.set(entry.id, entry);
    setRetryingUploadIds(new Set(retryingUploadEntriesRef.current.keys()));
    request(resolveAttachFilesTarget);
    onRetry(entry.id);
  }

  function openPreview(file: Attachment) {
    if (
      disabled ||
      noteId === null ||
      !sessionVerified ||
      verifiedUserId === null ||
      getCurrentSessionEpoch() !== epoch ||
      getCurrentOwnerRevision() !== ownerRevision
    ) {
      return;
    }
    previewOpener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDownloadError((current) => (current?.fileId === file.fileId ? null : current));
    setSelectedPreview({
      attachment: file,
      noteId,
      sessionUserId: verifiedUserId,
      epoch,
      ownerRevision,
    });
  }

  function restorePreviewFocus() {
    if (previewOpener.current?.isConnected) {
      previewOpener.current.focus();
      if (document.activeElement === previewOpener.current) return;
    }
    const section = filesSection.current;
    const heading = section?.querySelector<HTMLHeadingElement>('h2');
    const fallbackButton =
      heading?.parentElement?.querySelector<HTMLButtonElement>('button:not([disabled])');
    if (fallbackButton) {
      fallbackButton.focus();
      if (document.activeElement === fallbackButton) return;
    }
    heading?.focus();
  }

  async function download(file: Attachment) {
    if (
      noteId === null ||
      downloadAttempt.current !== null ||
      !sessionVerified ||
      verifiedUserId === null ||
      getCurrentSessionEpoch() !== epoch ||
      getCurrentOwnerRevision() !== ownerRevision
    ) {
      return;
    }
    const controller = new AbortController();
    const attempt: DownloadAttempt = {
      controller,
      file,
      fileId: file.fileId,
      generation: ++downloadGeneration.current,
      noteId,
      sessionUserId: verifiedUserId,
      epoch,
      ownerRevision,
      objectUrl: null,
      revokeTimer: null,
    };
    downloadAttempt.current = attempt;
    setDownloadedFileId(file.fileId);
    setDownloadError(null);
    try {
      const response = await noteAttachmentApi.download(noteId, file.fileId, controller.signal);
      if (!isCurrentDownload(attempt)) return;
      if (!originalMediaTypeMatches(file, response)) {
        throw new Error('The original attachment did not match its verified metadata.');
      }
      if (!isCurrentDownload(attempt)) return;
      const url = URL.createObjectURL(response.data);
      attempt.objectUrl = url;
      if (!isCurrentDownload(attempt)) {
        revokeAttemptUrl(attempt);
        return;
      }
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.originalFilename;
      anchor.click();
      attempt.revokeTimer = window.setTimeout(() => revokeAttemptUrl(attempt), 0);
    } catch {
      if (attempt.revokeTimer === null) revokeAttemptUrl(attempt);
      if (isCurrentDownload(attempt)) {
        setDownloadError({
          fileId: file.fileId,
          message: `We couldn’t download ${file.originalFilename}.`,
          noteId: attempt.noteId,
          sessionUserId: attempt.sessionUserId,
          epoch: attempt.epoch,
          ownerRevision: attempt.ownerRevision,
        });
      }
    } finally {
      if (downloadAttempt.current === attempt) {
        downloadAttempt.current = null;
        setDownloadedFileId(null);
      }
    }
  }

  const policyMessage = getPolicyMessage(policy);

  return (
    <section
      ref={filesSection}
      aria-label="Files"
      className="relative mt-8 border-t border-border pt-6"
    >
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
        <h2
          ref={filesHeadingRef}
          tabIndex={-1}
          className="flex items-center gap-2 text-base font-semibold text-foreground"
        >
          <Paperclip aria-hidden="true" className="size-4" />
          Files <span className="text-sm font-normal text-muted-foreground">{files.length}</span>
        </h2>
        <Button
          ref={attachButtonRef}
          type="button"
          variant="outline"
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          disabled={pickerRulesUnavailable}
          aria-disabled={pickerPending || undefined}
          onClick={chooseFiles}
        >
          <Plus aria-hidden="true" />
          Attach files
        </Button>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {policyLoading && 'Loading file rules…'}
        {policyMessage}
      </p>
      {(policyError || policyRetryPending) && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <p>File rules are unavailable. Try again before attaching files.</p>
          <button
            ref={policyRetryButtonRef}
            type="button"
            className="underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            aria-disabled={policyRetryPending || undefined}
            onClick={() => void retryAttachmentRules()}
          >
            Retry attachment rules
          </button>
        </div>
      )}
      {(filesError || filesRetryPending) && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <p>We couldn’t load files for this note.</p>
          <button
            ref={filesRetryButtonRef}
            type="button"
            className="underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            aria-disabled={filesRetryPending || undefined}
            onClick={() => void retryAttachmentList()}
          >
            Retry loading files
          </button>
        </div>
      )}
      {currentDownloadError &&
        !(previewOpen && selectedAttachment?.fileId === currentDownloadError.fileId) && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {currentDownloadError.message}
          </p>
        )}
      <ul aria-label="Attached files" className="mt-3">
        {files.map((file) => (
          <AttachmentRow
            key={file.fileId}
            attachment={file}
            downloading={downloadedFileId === file.fileId}
            downloadPending={downloadedFileId !== null}
            disabled={disabled || !sessionVerified}
            onPreview={() => openPreview(file)}
            onDownload={() => void download(file)}
            onRemove={() => openRemovalDialog({ kind: 'attached', file })}
          />
        ))}
      </ul>
      {selectedAttachment && (
        <AttachmentPreviewDialog
          attachment={selectedAttachment}
          open={previewOpen || previewReverificationInProgress || previewReverificationResolved}
          state={
            previewReverificationInProgress ||
            (previewReverificationResolved && previewRequest.state.status === 'idle')
              ? { status: 'loading' }
              : previewRequest.state
          }
          onClose={() => {
            setSelectedPreview(null);
            previewOpener.current = null;
          }}
          onRetry={previewRequest.retry}
          downloading={downloadedFileId === selectedAttachment.fileId}
          downloadPending={downloadedFileId !== null}
          downloadDisabled={disabled || !sessionVerified}
          downloadError={
            currentDownloadError?.fileId === selectedAttachment.fileId
              ? currentDownloadError.message
              : null
          }
          onDownload={() => void download(selectedAttachment)}
          onRestoreFallbackFocus={restorePreviewFocus}
        />
      )}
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
                {(entry.retryable || retryingUploadIds.has(entry.id)) && (
                  <button
                    type="button"
                    className="min-h-8 rounded px-2 text-sm underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    aria-label={`Retry upload ${entry.filename}`}
                    aria-disabled={retryingUploadIds.has(entry.id) || undefined}
                    onClick={() => retryUpload(entry)}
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
        className={`mt-4 flex min-h-14 items-center justify-center rounded-md border border-dashed px-4 py-3 text-center text-sm text-muted-foreground transition-colors ${dropActive ? 'border-primary bg-muted/60' : 'border-border'} ${pickerBlocked ? 'opacity-60' : ''}`}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!pickerBlocked) setDropActive(true);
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
        onRestoreFocus={restoreAfterRemoval}
      />
    </section>
  );
}
