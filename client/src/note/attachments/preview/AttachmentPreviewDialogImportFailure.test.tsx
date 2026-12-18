import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { lazy, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '../../types';
import type { PreviewIdentity, PreviewPayload, PreviewState } from './useAttachmentPreview';

const importMocks = vi.hoisted(() => ({
  createMarkdown: vi.fn(),
  createMermaid: vi.fn(),
  loadMarkdown: vi.fn(),
  loadMermaid: vi.fn(),
  markdownLazy: undefined as unknown,
  mermaidLazy: undefined as unknown,
}));

vi.mock('./previewRendererImports', () => ({
  getMarkdownPreviewLazy: () => importMocks.markdownLazy,
  getMermaidPreviewLazy: () => importMocks.mermaidLazy,
  resetMarkdownPreviewLazy: (rejectedRenderer: unknown) => {
    if (importMocks.markdownLazy === rejectedRenderer) {
      importMocks.markdownLazy = importMocks.createMarkdown();
    }
  },
  resetMermaidPreviewLazy: (rejectedRenderer: unknown) => {
    if (importMocks.mermaidLazy === rejectedRenderer) {
      importMocks.mermaidLazy = importMocks.createMermaid();
    }
  },
}));
vi.mock('./mermaidSandbox', () => ({ createMermaidSandbox: vi.fn() }));

import { AttachmentPreviewDialog } from './AttachmentPreviewDialog';

const attachment: Attachment = {
  fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
  originalFilename: 'notes.md',
  format: 'MD',
  sizeBytes: 64,
  attachedAt: '2026-12-14T08:00:00Z',
};

const identity: PreviewIdentity = {
  noteId: 42,
  fileId: attachment.fileId,
  sessionEpoch: 7,
  ownerRevision: 3,
  requestGeneration: 1,
};

function readyState(payload: PreviewPayload): PreviewState {
  return { status: 'ready', identity, payload };
}

function LoadedMarkdownPreview({ theme }: { readonly theme: 'light' | 'dark' }) {
  return (
    <div data-markdown-preview data-theme={theme}>
      Markdown renderer loaded
    </div>
  );
}

function LoadedMermaidPreview() {
  return <div data-testid="mermaid-renderer">Mermaid renderer loaded</div>;
}

function EditorHarness({
  payload,
  onClose,
  onRetry,
  onDownload,
}: {
  readonly payload: PreviewPayload;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onDownload: () => void;
}) {
  const [draft, setDraft] = useState('Existing editor draft');

  return (
    <>
      <label>
        Existing note draft
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
      <AttachmentPreviewDialog
        attachment={attachment}
        open
        state={readyState(payload)}
        onClose={onClose}
        onRetry={onRetry}
        downloading={false}
        downloadError={null}
        onDownload={onDownload}
        onRestoreFallbackFocus={vi.fn()}
      />
    </>
  );
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  importMocks.createMarkdown.mockReset().mockImplementation(() => lazy(importMocks.loadMarkdown));
  importMocks.createMermaid.mockReset().mockImplementation(() => lazy(importMocks.loadMermaid));
  importMocks.markdownLazy = importMocks.createMarkdown();
  importMocks.mermaidLazy = importMocks.createMermaid();
  importMocks.loadMarkdown
    .mockReset()
    .mockRejectedValueOnce(new Error('renderer chunk unavailable'))
    .mockResolvedValue({ default: LoadedMarkdownPreview });
  importMocks.loadMermaid
    .mockReset()
    .mockRejectedValueOnce(new Error('renderer chunk unavailable'))
    .mockResolvedValue({ default: LoadedMermaidPreview });
});

afterEach(() => {
  document.documentElement.classList.remove('dark');
  vi.restoreAllMocks();
});

describe('AttachmentPreviewDialog renderer import failures', () => {
  it.each([
    {
      label: 'Markdown',
      payload: { kind: 'markdown', source: '# renderer import test' } as const,
      createLazy: importMocks.createMarkdown,
      load: importMocks.loadMarkdown,
      loadedText: 'Markdown renderer loaded',
    },
    {
      label: 'standalone Mermaid',
      payload: { kind: 'mermaid', source: 'flowchart TD\n  A --> B' } as const,
      createLazy: importMocks.createMermaid,
      load: importMocks.loadMermaid,
      loadedText: 'Mermaid renderer loaded',
    },
  ])(
    'keeps the dialog and editor available after a rejected $label import',
    async ({ payload, createLazy, load, loadedText }) => {
      const onClose = vi.fn();
      const onRetry = vi.fn();
      const onDownload = vi.fn();
      render(
        <EditorHarness
          payload={payload}
          onClose={onClose}
          onRetry={onRetry}
          onDownload={onDownload}
        />
      );

      const dialog = screen.getByRole('dialog', { name: 'notes.md' });
      await waitFor(() =>
        expect(dialog).toHaveTextContent('Preview is temporarily unavailable. Try again.')
      );
      expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Download original' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Existing note draft' })).toHaveValue(
        'Existing editor draft'
      );
      expect(screen.getByRole('button', { name: 'Retry preview' })).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      expect(onRetry).not.toHaveBeenCalled();
      expect(onDownload).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Retry preview' }));
      await waitFor(() => expect(screen.getByText(loadedText)).toBeInTheDocument());
      expect(createLazy).toHaveBeenCalledTimes(2);
      expect(load).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledOnce();
      expect(screen.getByRole('textbox', { name: 'Existing note draft' })).toHaveValue(
        'Existing editor draft'
      );
    }
  );
});
