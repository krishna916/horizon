import { Suspense, useId, useState, useSyncExternalStore } from 'react';
import { Download, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useNoteModal } from '../../useNoteModal';
import type { Attachment } from '../../types';
import { previewFailures } from './attachmentPreviewPolicy';
import type { PreviewFailure } from './attachmentPreviewPolicy';
import type { PreviewPayload, PreviewState } from './useAttachmentPreview';
import { ImagePreview } from './ImagePreview';
import { PdfPreview } from './PdfPreview';
import { PreviewRendererErrorBoundary } from './PreviewRendererErrorBoundary';
import {
  getMarkdownPreviewLazy,
  getMermaidPreviewLazy,
  resetMarkdownPreviewLazy,
  resetMermaidPreviewLazy,
} from './previewRendererImports';

interface RendererFailure {
  readonly payloadKey: string;
  readonly failure: PreviewFailure;
}

export interface AttachmentPreviewDialogProps {
  readonly attachment: Attachment;
  readonly open: boolean;
  readonly state: PreviewState;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly downloading: boolean;
  readonly downloadPending?: boolean;
  readonly downloadDisabled?: boolean;
  readonly downloadError: string | null;
  readonly onDownload: () => void;
  readonly onRestoreFallbackFocus: () => void;
}

export function AttachmentPreviewDialog({
  attachment,
  open,
  state,
  onClose,
  onRetry,
  downloading,
  downloadPending = false,
  downloadDisabled = false,
  downloadError,
  onDownload,
  onRestoreFallbackFocus,
}: AttachmentPreviewDialogProps) {
  const titleId = useId();
  const metadataId = useId();
  const [rendererFailure, setRendererFailure] = useState<RendererFailure | null>(null);
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const resolvedTheme = useResolvedTheme();
  const dialogRef = useNoteModal(open, onClose, onRestoreFallbackFocus);
  const payloadKey = state.status === 'ready' ? getPayloadKey(state.identity, state.payload) : null;
  const currentRendererFailure =
    payloadKey !== null && rendererFailure?.payloadKey === payloadKey
      ? rendererFailure.failure
      : null;

  if (!open) return null;

  function reportRendererFailure(failure: PreviewFailure) {
    if (payloadKey !== null) setRendererFailure({ payloadKey, failure });
  }

  function retryPreview() {
    setRendererFailure(null);
    setRendererAttempt((attempt) => attempt + 1);
    onRetry();
  }

  const displayedFailure =
    currentRendererFailure ?? (state.status === 'failed' ? state.failure : null);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={metadataId}
      className="m-auto flex max-h-[min(92dvh,58rem)] w-[min(96vw,68rem)] max-w-none flex-col overflow-hidden rounded-xl border border-border bg-background p-0 text-foreground backdrop:bg-black/50"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2
            id={titleId}
            className="text-balance text-lg font-semibold leading-6 [overflow-wrap:anywhere]"
          >
            {attachment.originalFilename}
          </h2>
          <p id={metadataId} className="mt-1 text-sm text-muted-foreground">
            {formatLabel(attachment.format)} · {formatSize(attachment.sizeBytes)} ·{' '}
            {previewLabel(attachment.format)}
          </p>
        </div>
        <Button type="button" variant="ghost" data-note-modal-initial-focus onClick={onClose}>
          <X aria-hidden="true" />
          Close
        </Button>
      </header>

      <div data-preview-scroll-container className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        {state.status === 'loading' && (
          <div
            role="status"
            aria-live="polite"
            className="mx-auto flex min-h-64 max-w-3xl flex-col gap-4 p-6"
          >
            <span className="text-sm text-muted-foreground">Loading preview…</span>
            <span
              className="h-5 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span
              className="h-4 w-full animate-pulse rounded bg-muted motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span
              className="h-4 w-5/6 animate-pulse rounded bg-muted motion-reduce:animate-none"
              aria-hidden="true"
            />
          </div>
        )}

        {displayedFailure && (
          <PreviewFailureView
            failure={displayedFailure}
            format={attachment.format}
            onRetry={retryPreview}
          />
        )}

        {state.status === 'ready' && !displayedFailure && (
          <PreviewPayloadRenderer
            key={`${payloadKey ?? 'pending'}-${rendererAttempt}`}
            payload={state.payload}
            attachment={attachment}
            identity={state.identity}
            onFailure={reportRendererFailure}
            theme={resolvedTheme}
            rendererKey={`${payloadKey ?? 'pending'}-${rendererAttempt}`}
          />
        )}

        {state.status === 'idle' && <div className="min-h-64" aria-hidden="true" />}
      </div>

      <footer className="flex shrink-0 flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        {downloadError ? (
          <p role="alert" className="text-sm text-destructive">
            {downloadError}
          </p>
        ) : downloading ? (
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            Preparing original download…
          </p>
        ) : (
          <span aria-hidden="true" />
        )}
        <Button
          type="button"
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          disabled={downloadDisabled}
          aria-disabled={downloading || downloadPending || undefined}
          onClick={() => {
            if (!downloading && !downloadPending && !downloadDisabled) onDownload();
          }}
        >
          <Download aria-hidden="true" />
          Download original
        </Button>
      </footer>
    </dialog>
  );
}

function PreviewPayloadRenderer({
  payload,
  attachment,
  identity,
  onFailure,
  theme,
  rendererKey,
}: {
  readonly payload: PreviewPayload;
  readonly attachment: Attachment;
  readonly identity: Extract<PreviewState, { status: 'ready' }>['identity'];
  readonly onFailure: (failure: PreviewFailure) => void;
  readonly theme: 'light' | 'dark';
  readonly rendererKey: string;
}) {
  const [MarkdownRenderer] = useState(getMarkdownPreviewLazy);
  const [MermaidRenderer] = useState(getMermaidPreviewLazy);

  return renderPayload(
    payload,
    attachment,
    identity,
    onFailure,
    theme,
    MarkdownRenderer,
    MermaidRenderer,
    rendererKey
  );
}

function PreviewFailureView({
  failure,
  format,
  onRetry,
}: {
  readonly failure: PreviewFailure;
  readonly format: Attachment['format'];
  readonly onRetry: () => void;
}) {
  const downloadOnly = failure.kind === 'download-only';
  const title = downloadOnly ? 'Download to open' : 'Preview unavailable';

  return (
    <section
      role={failure.retryable ? 'status' : 'alert'}
      aria-live={failure.retryable ? 'polite' : 'assertive'}
      className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <h3 className="text-balance text-base font-semibold">{title}</h3>
      <p className="text-sm leading-6 text-muted-foreground">{failure.message}</p>
      {downloadOnly && (
        <p className="text-sm leading-6 text-muted-foreground">
          {formatLabel(format)} files can be downloaded and opened on your device. An in-app preview
          isn’t available.
        </p>
      )}
      {failure.retryable && (
        <Button type="button" variant="outline" onClick={onRetry}>
          Retry preview
        </Button>
      )}
    </section>
  );
}

function renderPayload(
  payload: PreviewPayload,
  attachment: Attachment,
  identity: Extract<PreviewState, { status: 'ready' }>['identity'],
  onFailure: (failure: PreviewFailure) => void,
  theme: 'light' | 'dark',
  MarkdownRenderer: ReturnType<typeof getMarkdownPreviewLazy>,
  MermaidRenderer: ReturnType<typeof getMermaidPreviewLazy>,
  rendererKey: string
) {
  switch (payload.kind) {
    case 'image':
      return (
        <ImagePreview
          url={payload.url}
          filename={attachment.originalFilename}
          onFailure={onFailure}
        />
      );
    case 'pdf':
      return (
        <PdfPreview
          url={payload.url}
          filename={attachment.originalFilename}
          onFailure={onFailure}
        />
      );
    case 'markdown':
      return (
        <PreviewRendererErrorBoundary
          key={`markdown-${rendererKey}`}
          onError={() => {
            resetMarkdownPreviewLazy(MarkdownRenderer);
            onFailure(previewFailures.temporary);
          }}
          fallback={null}
        >
          <Suspense fallback={<PreviewLoading label="Markdown" />}>
            <MarkdownRenderer
              source={payload.source}
              theme={theme}
              identity={identity}
              onFailure={onFailure}
            />
          </Suspense>
        </PreviewRendererErrorBoundary>
      );
    case 'mermaid':
      return (
        <PreviewRendererErrorBoundary
          key={`mermaid-${rendererKey}`}
          onError={() => {
            resetMermaidPreviewLazy(MermaidRenderer);
            onFailure(previewFailures.temporary);
          }}
          fallback={null}
        >
          <Suspense fallback={<PreviewLoading label="Mermaid" />}>
            <MermaidRenderer
              source={payload.source}
              theme={theme}
              identity={identity}
              renderEnabled
              onSettled={() => undefined}
            />
          </Suspense>
        </PreviewRendererErrorBoundary>
      );
  }
}

function PreviewLoading({ label }: { readonly label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto flex min-h-64 items-center justify-center"
    >
      <span className="text-sm text-muted-foreground">Loading {label} preview…</span>
    </div>
  );
}

function getResolvedTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

function subscribeToResolvedTheme(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
  return () => observer.disconnect();
}

function useResolvedTheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribeToResolvedTheme, getResolvedTheme, () => 'light');
}

function getPayloadKey(
  identity: {
    noteId: number;
    fileId: string;
    sessionEpoch: number;
    ownerRevision: number;
    requestGeneration: number;
  },
  payload: PreviewPayload
): string {
  return JSON.stringify([
    identity.noteId,
    identity.fileId,
    identity.sessionEpoch,
    identity.ownerRevision,
    identity.requestGeneration,
    payload.kind,
    'url' in payload ? payload.url : null,
  ]);
}

function formatLabel(format: Attachment['format']): string {
  switch (format) {
    case 'WEBP':
      return 'WebP';
    case 'MD':
      return 'Markdown';
    case 'MERMAID':
      return 'Mermaid';
    case 'JPEG':
    case 'PNG':
    case 'GIF':
    case 'PDF':
    case 'DOCX':
    case 'XLSX':
    case 'PPTX':
    case 'TXT':
    case 'CSV':
      return format;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

function previewLabel(format: Attachment['format']): string {
  switch (format) {
    case 'DOCX':
    case 'XLSX':
    case 'PPTX':
    case 'TXT':
    case 'CSV':
      return 'Download only';
    case 'JPEG':
    case 'PNG':
    case 'WEBP':
    case 'GIF':
    case 'PDF':
    case 'MD':
    case 'MERMAID':
      return 'Read-only preview';
  }
}
