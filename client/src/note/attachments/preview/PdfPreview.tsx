import { useEffect, useRef, useState } from 'react';
import type { PreviewFailure } from './attachmentPreviewPolicy';

const unsupportedViewerFailure: PreviewFailure = {
  kind: 'unsupported-viewer',
  retryable: false,
  message: 'This browser cannot display a PDF preview. Download the original to open it.',
};

const renderFailure: PreviewFailure = {
  kind: 'invalid-content',
  retryable: false,
  message: 'The PDF preview could not be displayed. Download the original to open it.',
};

function nativeViewerUnsupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled === false;
}

export function PdfPreview({
  url,
  filename,
  onFailure,
}: {
  readonly url: string;
  readonly filename: string;
  readonly onFailure: (failure: PreviewFailure) => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const onFailureRef = useRef(onFailure);
  const unsupported = nativeViewerUnsupported();

  useEffect(() => {
    onFailureRef.current = onFailure;
  }, [onFailure]);

  useEffect(() => {
    if (unsupported) onFailureRef.current(unsupportedViewerFailure);
  }, [unsupported, url]);

  function failViewer() {
    if (failedUrl === url) return;
    setFailedUrl(url);
    onFailureRef.current(renderFailure);
  }

  if (unsupported) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <h3 className="text-base font-semibold">PDF preview unavailable</h3>
        <p className="text-sm leading-6 text-muted-foreground">
          This browser cannot display a PDF preview. Download the original to open it.
        </p>
      </div>
    );
  }

  if (failedUrl === url) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <h3 className="text-base font-semibold">PDF preview unavailable</h3>
        <p className="text-sm leading-6 text-muted-foreground">
          The PDF preview could not be displayed. Download the original to open it.
        </p>
      </div>
    );
  }

  return (
    <embed
      title={`PDF preview: ${filename}`}
      src={url}
      type="application/pdf"
      className="h-[min(68dvh,48rem)] min-h-72 w-full border border-border bg-background"
      onError={failViewer}
    />
  );
}
