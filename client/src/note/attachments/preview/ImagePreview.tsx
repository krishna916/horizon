import { useState } from 'react';
import type { PreviewFailure } from './attachmentPreviewPolicy';

export function ImagePreview({
  url,
  filename,
  onFailure,
}: {
  readonly url: string;
  readonly filename: string;
  readonly onFailure: (failure: PreviewFailure) => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  function failImage() {
    if (failedUrl === url) return;
    setFailedUrl(url);
    onFailure({
      kind: 'invalid-content',
      retryable: false,
      message: 'This image preview could not be displayed. Download the original to open it.',
    });
  }

  if (failedUrl === url) {
    return (
      <div
        role="status"
        className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <h3 className="text-base font-semibold">Image preview unavailable</h3>
        <p className="text-sm leading-6 text-muted-foreground">
          This image preview could not be displayed. Download the original to open it.
        </p>
      </div>
    );
  }

  return (
    <div className="grid min-h-64 place-items-center">
      <img
        src={url}
        alt={filename}
        className="max-h-[70dvh] max-w-full object-contain"
        onError={failImage}
      />
    </div>
  );
}
