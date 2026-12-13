import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PdfPreview } from './PdfPreview';

const filename = 'Kyoto weekend itinerary.pdf';
let restoreCapability = () => {};

function setViewerCapability(value: boolean | undefined): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');
  if (value === undefined) Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
  else Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value });
  return () => {
    if (descriptor) Object.defineProperty(navigator, 'pdfViewerEnabled', descriptor);
    else Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
  };
}

describe('PdfPreview', () => {
  afterEach(() => {
    restoreCapability();
    restoreCapability = () => {};
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('embeds only the verified Blob URL with an accessible native viewer title', () => {
    restoreCapability = setViewerCapability(true);
    render(<PdfPreview url="blob:verified-pdf" filename={filename} onFailure={vi.fn()} />);

    const viewer = screen.getByTitle(`PDF preview: ${filename}`);
    expect(viewer.tagName).toBe('EMBED');
    expect(viewer).toHaveAttribute('src', 'blob:verified-pdf');
    expect(viewer).toHaveAttribute('type', 'application/pdf');
  });

  it('does not treat an embed load event as proof of visible PDF rendering', () => {
    const onFailure = vi.fn();
    render(<PdfPreview url="blob:verified-pdf" filename={filename} onFailure={onFailure} />);

    fireEvent.load(screen.getByTitle(`PDF preview: ${filename}`));
    expect(onFailure).not.toHaveBeenCalled();
    expect(screen.getByTitle(`PDF preview: ${filename}`)).toBeInTheDocument();
  });

  it('shows an honest fallback and reports unsupported native viewing', async () => {
    restoreCapability = setViewerCapability(false);
    const onFailure = vi.fn();
    render(<PdfPreview url="blob:verified-pdf" filename={filename} onFailure={onFailure} />);

    expect(screen.queryByTitle(`PDF preview: ${filename}`)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/browser cannot display a pdf preview/i);
    await waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
    expect(onFailure.mock.calls[0]?.[0].kind).toBe('unsupported-viewer');
  });

  it('reports an observable viewer error and replaces the embed with a fallback', async () => {
    const onFailure = vi.fn();
    render(<PdfPreview url="blob:verified-pdf" filename={filename} onFailure={onFailure} />);

    fireEvent.error(screen.getByTitle(`PDF preview: ${filename}`));

    expect(screen.queryByTitle(`PDF preview: ${filename}`)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/download the original/i);
    await waitFor(() => expect(onFailure).toHaveBeenCalledOnce());
    expect(onFailure.mock.calls[0]?.[0].kind).toBe('invalid-content');
  });

  it('resets an observable rendering failure when the verified URL changes', () => {
    const onFailure = vi.fn();
    const { rerender } = render(
      <PdfPreview url="blob:first" filename={filename} onFailure={onFailure} />
    );
    fireEvent.error(screen.getByTitle(`PDF preview: ${filename}`));
    expect(screen.queryByTitle(`PDF preview: ${filename}`)).not.toBeInTheDocument();

    rerender(<PdfPreview url="blob:second" filename={filename} onFailure={onFailure} />);

    expect(screen.getByTitle(`PDF preview: ${filename}`)).toHaveAttribute('src', 'blob:second');
  });
});
