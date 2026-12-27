import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '../../types';
import type { PreviewIdentity, PreviewState } from './useAttachmentPreview';
import { AttachmentPreviewDialog } from './AttachmentPreviewDialog';

const sandboxMocks = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('./mermaidSandbox', () => ({ createMermaidSandbox: sandboxMocks.create }));

const attachment: Attachment = {
  fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
  originalFilename: 'Kyoto weekend itinerary.pdf',
  format: 'PDF',
  sizeBytes: 2048,
  attachedAt: '2026-12-13T12:00:00Z',
};

const identity: PreviewIdentity = {
  noteId: 42,
  fileId: attachment.fileId,
  sessionEpoch: 7,
  ownerRevision: 3,
  requestGeneration: 1,
};
let restorePdfViewerCapability = () => {};

function readyState(
  url: string,
  requestGeneration = 1
): Extract<PreviewState, { status: 'ready' }> {
  return {
    status: 'ready',
    identity: { ...identity, requestGeneration },
    payload: { kind: 'pdf', url },
  };
}

function renderDialog(
  overrides: Partial<React.ComponentProps<typeof AttachmentPreviewDialog>> = {}
) {
  const props: React.ComponentProps<typeof AttachmentPreviewDialog> = {
    attachment,
    open: true,
    state: readyState('blob:verified-pdf'),
    onClose: vi.fn(),
    onRetry: vi.fn(),
    downloading: false,
    downloadError: null,
    onDownload: vi.fn(),
    onRestoreFallbackFocus: vi.fn(),
    ...overrides,
  };
  return { ...render(<AttachmentPreviewDialog {...props} />), props };
}

beforeEach(() => {
  sandboxMocks.create.mockReset().mockImplementation(() => ({
    render: vi.fn(async () => ({ kind: 'ready', width: 240, height: 120 })),
    dispose: vi.fn(),
  }));
});

describe('AttachmentPreviewDialog', () => {
  afterEach(() => {
    restorePdfViewerCapability();
    restorePdfViewerCapability = () => {};
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows a named native dialog with filename, format, size and read-only metadata', async () => {
    renderDialog();

    const dialog = screen.getByRole('dialog', { name: attachment.originalFilename });
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('PDF · 2 KB · Read-only preview')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sample page|simulate/i })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
  });

  it('announces loading and renders a retry button only for retryable preview failures', () => {
    const retry = vi.fn();
    const { rerender } = renderDialog({ state: { status: 'loading' }, onRetry: retry });

    expect(screen.getByRole('status')).toHaveTextContent(/loading preview/i);

    rerender(
      <AttachmentPreviewDialog
        attachment={attachment}
        open
        state={{
          status: 'failed',
          failure: {
            kind: 'temporary',
            retryable: true,
            message: 'Preview is temporarily unavailable.',
          },
        }}
        onClose={vi.fn()}
        onRetry={retry}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
    expect(retry).toHaveBeenCalledOnce();

    rerender(
      <AttachmentPreviewDialog
        attachment={attachment}
        open
        state={{
          status: 'failed',
          failure: {
            kind: 'invalid-content',
            retryable: false,
            message: 'This attachment could not be previewed.',
          },
        }}
        onClose={vi.fn()}
        onRetry={retry}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument();
  });

  it('offers Download to open for download-only formats without a preview retry', () => {
    renderDialog({
      attachment: { ...attachment, format: 'DOCX', originalFilename: 'itinerary.docx' },
      state: {
        status: 'failed',
        failure: {
          kind: 'download-only',
          retryable: false,
          message: 'This file type cannot be previewed. Download the original to open it.',
        },
      },
    });

    expect(screen.getByText('DOCX · 2 KB · Download only')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Download to open' })).toBeInTheDocument();
    expect(screen.getByText(/preview isn’t available/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument();
  });

  it('keeps download errors independent while a verified preview remains visible', () => {
    const { props } = renderDialog({ downloadError: 'Download failed. Try again.' });

    expect(screen.getByRole('alert')).toHaveTextContent('Download failed. Try again.');
    expect(screen.getByTitle(`PDF preview: ${attachment.originalFilename}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download original' }));
    expect(props.onDownload).toHaveBeenCalledOnce();
  });

  it('keeps Download original natively enabled but aria-disabled during a download', () => {
    const onDownload = vi.fn();
    renderDialog({ downloading: true, onDownload });

    const download = screen.getByRole('button', { name: 'Download original' });
    expect(download).toHaveAttribute('aria-disabled', 'true');
    expect((download as HTMLButtonElement).disabled).toBe(false);
    download.focus();
    fireEvent.click(download);
    expect(download).toHaveFocus();
    expect(onDownload).not.toHaveBeenCalled();
  });

  // @covers AC-80.11
  it('keeps the original download available for a generic missing-object failure', () => {
    renderDialog({
      attachment: { ...attachment, originalFilename: 'private-itinerary.pdf' },
      state: {
        status: 'failed',
        failure: {
          kind: 'unavailable',
          retryable: false,
          message: 'This attachment is unavailable.',
        },
      },
    });

    const dialog = screen.getByRole('dialog', { name: 'private-itinerary.pdf' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('This attachment is unavailable.');
    expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download original' })).toBeEnabled();
    expect(dialog).not.toHaveTextContent(attachment.fileId);
    expect(dialog).not.toHaveTextContent(/file exists/i);
  });

  // @covers AC-80.11
  it('keeps original download reachable when the browser has no native PDF viewer', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');
    Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: false });
    restorePdfViewerCapability = () => {
      if (descriptor) Object.defineProperty(navigator, 'pdfViewerEnabled', descriptor);
      else Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
    };
    const { props } = renderDialog();

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/cannot display a PDF preview/i)
    );
    const download = screen.getByRole('button', { name: 'Download original' });
    expect(download).toBeEnabled();
    fireEvent.click(download);
    expect(props.onDownload).toHaveBeenCalledOnce();
  });

  // @covers AC-80.11
  it('wraps modal focus at keyboard boundaries and keeps Close, Retry and Download focusable', async () => {
    const onClose = vi.fn();
    renderDialog({
      state: {
        status: 'failed',
        failure: {
          kind: 'temporary',
          retryable: true,
          message: 'Preview is temporarily unavailable. Try again.',
        },
      },
      onClose,
    });

    const dialog = screen.getByRole('dialog', { name: attachment.originalFilename });
    const close = screen.getByRole('button', { name: 'Close' });
    const retry = screen.getByRole('button', { name: 'Retry preview' });
    const download = screen.getByRole('button', { name: 'Download original' });
    await waitFor(() => expect(close).toHaveFocus());

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(download).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(close).toHaveFocus();
    retry.focus();
    expect(retry).toHaveFocus();
    download.focus();
    expect(download).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('calls onClose when the explicit Close control is activated', () => {
    const onClose = vi.fn();
    renderDialog({ onClose });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes and reopens without remounting or changing surrounding editor state', () => {
    function EditorHarness() {
      const [open, setOpen] = useState(true);
      const [draft, setDraft] = useState('Original draft');

      return (
        <>
          <label>
            Draft
            <input value={draft} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <button type="button" onClick={() => setOpen(true)}>
            Open preview
          </button>
          <AttachmentPreviewDialog
            attachment={attachment}
            open={open}
            state={readyState('blob:verified-pdf')}
            onClose={() => setOpen(false)}
            onRetry={vi.fn()}
            downloading={false}
            downloadError={null}
            onDownload={vi.fn()}
            onRestoreFallbackFocus={vi.fn()}
          />
        </>
      );
    }

    render(<EditorHarness />);
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    fireEvent.change(draft, { target: { value: 'Unsaved editor draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(draft).toHaveValue('Unsaved editor draft');
    fireEvent.click(screen.getByRole('button', { name: 'Open preview' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Draft' })).toHaveValue('Unsaved editor draft');
  });

  it('closes on Escape and restores focus to the opener', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open attachment';
    document.body.append(opener);
    opener.focus();
    const onClose = vi.fn();
    const { rerender } = renderDialog({ onClose });
    const dialog = screen.getByRole('dialog');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    rerender(
      <AttachmentPreviewDialog
        attachment={attachment}
        open={false}
        state={{ status: 'idle' }}
        onClose={onClose}
        onRetry={vi.fn()}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={vi.fn()}
      />
    );
    await waitFor(() => expect(opener).toHaveFocus());

    opener.remove();
  });

  it('uses the fallback focus target when the opener has been removed', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const fallbackFocus = vi.fn();
    const { rerender } = renderDialog({ onRestoreFallbackFocus: fallbackFocus });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());

    opener.remove();
    rerender(
      <AttachmentPreviewDialog
        attachment={attachment}
        open={false}
        state={{ status: 'idle' }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={fallbackFocus}
      />
    );

    expect(fallbackFocus).toHaveBeenCalledOnce();
  });

  it('renders Markdown read-only and sends standalone Mermaid through the shared sandbox', async () => {
    const markdownState: PreviewState = {
      status: 'ready',
      identity,
      payload: { kind: 'markdown', source: '# private source' },
    };
    const { rerender } = renderDialog({
      attachment: { ...attachment, format: 'MD' },
      state: markdownState,
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'private source' })
    ).toBeInTheDocument();
    expect(screen.queryByText(/markdown preview will be available soon/i)).not.toBeInTheDocument();

    rerender(
      <AttachmentPreviewDialog
        attachment={{ ...attachment, format: 'MERMAID' }}
        open
        state={{ ...markdownState, payload: { kind: 'mermaid', source: 'flowchart TD' } }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={vi.fn()}
      />
    );
    expect(await screen.findByTitle('Mermaid diagram preview')).toHaveAttribute(
      'sandbox',
      'allow-scripts'
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());
    const handle = sandboxMocks.create.mock.results[0]?.value as {
      render: ReturnType<typeof vi.fn>;
    };
    expect(handle.render).toHaveBeenCalledOnce();
    expect(handle.render).toHaveBeenCalledWith(
      'flowchart TD',
      expect.any(String),
      expect.any(String)
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument();
    expect(screen.queryByText(/mermaid preview will be available soon/i)).not.toBeInTheDocument();
  });

  it.each([
    {
      label: 'Markdown',
      format: 'MD' as const,
      payload: { kind: 'markdown' as const, source: '# Theme follows the application' },
    },
    {
      label: 'Mermaid',
      format: 'MERMAID' as const,
      payload: { kind: 'mermaid' as const, source: 'flowchart TD\n  A --> B' },
    },
  ])('$label preview follows resolved theme changes while open', async ({ format, payload }) => {
    const previouslyDark = document.documentElement.classList.contains('dark');
    document.documentElement.classList.remove('dark');
    const { unmount } = renderDialog({
      attachment: { ...attachment, format },
      state: { status: 'ready', identity, payload },
    });

    try {
      if (payload.kind === 'markdown') {
        await waitFor(() =>
          expect(document.querySelector('[data-markdown-preview]')).toHaveAttribute(
            'data-preview-theme',
            'light'
          )
        );

        act(() => document.documentElement.classList.add('dark'));

        await waitFor(() =>
          expect(document.querySelector('[data-markdown-preview]')).toHaveAttribute(
            'data-preview-theme',
            'dark'
          )
        );
      } else {
        await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(1));
        const firstSandbox = sandboxMocks.create.mock.results[0]?.value as {
          render: ReturnType<typeof vi.fn>;
        };
        expect(firstSandbox.render).toHaveBeenCalledWith(
          payload.source,
          'light',
          expect.any(String)
        );

        act(() => document.documentElement.classList.add('dark'));

        await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
        const secondSandbox = sandboxMocks.create.mock.results[1]?.value as {
          render: ReturnType<typeof vi.fn>;
        };
        expect(secondSandbox.render).toHaveBeenCalledWith(
          payload.source,
          'dark',
          expect.any(String)
        );
      }
    } finally {
      unmount();
      document.documentElement.classList.toggle('dark', previouslyDark);
    }
  });

  it('clears renderer errors when the verified preview identity or URL changes', () => {
    const { rerender } = renderDialog({
      state: { ...readyState('blob:first'), payload: { kind: 'image', url: 'blob:first' } },
    });
    fireEvent.error(screen.getByRole('img', { name: attachment.originalFilename }));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    rerender(
      <AttachmentPreviewDialog
        attachment={{ ...attachment, format: 'PNG' }}
        open
        state={{ ...readyState('blob:second', 2), payload: { kind: 'image', url: 'blob:second' } }}
        onClose={vi.fn()}
        onRetry={vi.fn()}
        downloading={false}
        downloadError={null}
        onDownload={vi.fn()}
        onRestoreFallbackFocus={vi.fn()}
      />
    );

    expect(screen.getByRole('img', { name: attachment.originalFilename })).toHaveAttribute(
      'src',
      'blob:second'
    );
    expect(screen.getByRole('img', { name: attachment.originalFilename })).toHaveClass(
      'object-contain'
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
