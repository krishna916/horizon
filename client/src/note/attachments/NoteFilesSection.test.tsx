import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, NoteUploadPolicy } from '../types';
import type { NoteAttachmentEntry } from './NoteAttachmentCoordinator';
import { NoteFilesSection } from './NoteFilesSection';

const attachment: Attachment = {
  fileId: 'file-1',
  originalFilename: 'itinerary.pdf',
  format: 'PDF',
  sizeBytes: 2048,
  attachedAt: '2026-11-29T10:00:00Z',
};

const policy: NoteUploadPolicy = {
  maxFileSizeBytes: 2 * 1024 * 1024,
  supportedFormats: ['PDF', 'PNG', 'DOCX', 'TXT', 'MD', 'MERMAID'],
};

function entry(overrides: Partial<NoteAttachmentEntry> = {}): NoteAttachmentEntry {
  return {
    id: 'upload-1',
    filename: 'research.md',
    sizeBytes: 1024,
    phase: 'failed',
    progress: 0,
    fileId: null,
    error: 'The transfer failed.',
    retryable: true,
    ...overrides,
  };
}

function renderFiles(overrides: Partial<React.ComponentProps<typeof NoteFilesSection>> = {}) {
  const props: React.ComponentProps<typeof NoteFilesSection> = {
    noteId: 7,
    files: [attachment],
    filesLoading: false,
    filesError: false,
    retryFiles: vi.fn(),
    policy,
    policyLoading: false,
    policyError: false,
    retryPolicy: vi.fn(),
    entries: [],
    inputRef: createRef<HTMLInputElement>(),
    onFilesSelected: vi.fn(),
    onRetry: vi.fn(),
    onAbandon: vi.fn(),
    onRemove: vi.fn(async () => true),
    ...overrides,
  };
  return { ...render(<NoteFilesSection {...props} />), props };
}

describe('NoteFilesSection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows committed files, dynamic policy guidance, and an accessible multi-file picker', () => {
    renderFiles();

    expect(screen.getByRole('region', { name: 'Files' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Files 1' })).toBeInTheDocument();
    expect(screen.getByText(/2 MB per file/)).toBeInTheDocument();
    expect(screen.getByText(/Images.*PDF.*Office.*Text/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeEnabled();
    expect(screen.getByLabelText('Choose note files')).toHaveAttribute('multiple');
    expect(screen.getByText('itinerary.pdf')).toBeInTheDocument();
  });

  it('fails closed while policy is unavailable and provides a retry', () => {
    const { props } = renderFiles({ policy: null, policyError: true });

    expect(screen.getByRole('alert')).toHaveTextContent(/file rules are unavailable/i);
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry attachment rules' }));
    expect(props.retryPolicy).toHaveBeenCalledOnce();
  });

  it('sends multi-select and drop files to independent upload entries', () => {
    const { props } = renderFiles({ files: [] });
    const pdf = new File(['pdf'], 'one.pdf', { type: 'application/pdf' });
    const markdown = new File(['text'], 'two.md', { type: 'text/markdown' });

    fireEvent.change(screen.getByLabelText('Choose note files'), {
      target: { files: [pdf, markdown] },
    });
    expect(props.onFilesSelected).toHaveBeenNthCalledWith(1, [pdf, markdown]);

    fireEvent.drop(screen.getByRole('group', { name: 'Drop files here' }), {
      dataTransfer: { files: [pdf] },
    });
    expect(props.onFilesSelected).toHaveBeenNthCalledWith(2, [pdf]);
  });

  // @covers AC-78.6
  it('shows per-file progress and keeps verified attachments separate from failed uploads', () => {
    renderFiles({
      entries: [
        entry({ phase: 'transferring', progress: 63, error: null, retryable: false }),
        entry({ id: 'upload-2', filename: 'broken.csv', error: 'Unsupported format.' }),
      ],
    });

    expect(screen.getByRole('progressbar', { name: 'Uploading research.md' })).toHaveAttribute(
      'aria-valuenow',
      '63'
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Unsupported format/);
    expect(screen.getByRole('button', { name: 'Retry upload broken.csv' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Files 1' })).toBeInTheDocument();
  });

  it('renders every pending upload phase and formats byte and megabyte sizes', () => {
    renderFiles({
      files: [],
      entries: [
        entry({ id: 'queued', filename: 'queued.pdf', phase: 'queued', sizeBytes: 100 }),
        entry({ id: 'hashing', filename: 'hashing.pdf', phase: 'hashing', sizeBytes: 1024 * 1024 }),
        entry({ id: 'preparing', filename: 'preparing.pdf', phase: 'preparing' }),
        entry({ id: 'verifying', filename: 'verifying.pdf', phase: 'verifying' }),
        entry({ id: 'finalizing', filename: 'finalizing.pdf', phase: 'finalizing' }),
        entry({ id: 'unknown', filename: 'unknown.pdf', phase: 'outcome-unknown' }),
        entry({ id: 'expired', filename: 'expired.pdf', phase: 'expired', retryable: false }),
      ],
    });

    expect(screen.getByText('Waiting to upload · 100 B')).toBeInTheDocument();
    expect(screen.getByText('Preparing file · 1 MB')).toBeInTheDocument();
    expect(screen.getByText('Preparing upload · 1 KB')).toBeInTheDocument();
    expect(screen.getByText('Verifying file · 1 KB')).toBeInTheDocument();
    expect(screen.getByText('Saving to note · 1 KB')).toBeInTheDocument();
    expect(screen.getByText('Checking upload status · 1 KB')).toBeInTheDocument();
    expect(screen.getByText('Upload expired · 1 KB')).toBeInTheDocument();
  });

  it('keeps retry visible when an unresolved file also appears in the attached list', () => {
    renderFiles({
      entries: [
        entry({
          id: 'unknown-finalize',
          filename: 'itinerary.pdf',
          phase: 'outcome-unknown',
          fileId: attachment.fileId,
          error: 'The attachment result could not be confirmed.',
        }),
      ],
    });

    expect(screen.getByRole('button', { name: 'Retry upload itinerary.pdf' })).toBeInTheDocument();
    expect(screen.getByText('Checking upload status · 1 KB')).toBeInTheDocument();
  });

  it('opens the file picker and tracks drag hover only when uploads are allowed', () => {
    const inputRef = createRef<HTMLInputElement>();
    const { rerender, props } = renderFiles({ files: [], inputRef });
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const dropTarget = screen.getByRole('group', { name: 'Drop files here' });

    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    expect(inputClick).toHaveBeenCalledOnce();
    fireEvent.dragEnter(dropTarget);
    expect(dropTarget).toHaveClass('border-primary');
    fireEvent.dragLeave(dropTarget);
    expect(dropTarget).toHaveClass('border-border');

    rerender(<NoteFilesSection {...props} disabled />);
    fireEvent.dragEnter(dropTarget);
    expect(dropTarget).not.toHaveClass('border-primary');
  });

  it('formats small policy limits and omits empty format groups', () => {
    const { rerender, props } = renderFiles({
      files: [],
      policy: { maxFileSizeBytes: 512, supportedFormats: ['JPEG', 'XLSX', 'CSV'] },
    });

    expect(screen.getByText('Up to 512 B per file · Images, Office, Text')).toBeInTheDocument();
    rerender(
      <NoteFilesSection {...props} policy={{ maxFileSizeBytes: 10 * 1024, supportedFormats: [] }} />
    );
    expect(screen.getByText('Up to 10 KB per file')).toBeInTheDocument();
  });

  it('keeps a removal cancel side-effect free, then confirms against the current note', async () => {
    const { props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    expect(screen.getByRole('alertdialog', { name: 'Remove this file?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onRemove).not.toHaveBeenCalled();
    expect(screen.getByText('itinerary.pdf')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    await waitFor(() => expect(props.onRemove).toHaveBeenCalledWith(7, 'file-1'));
  });

  it('retains the committed row and reports a failed detach', async () => {
    renderFiles({ onRemove: vi.fn(async () => false) });
    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t remove/i);
    expect(screen.getByText('itinerary.pdf')).toBeInTheDocument();
  });

  it('keeps other download buttons disabled while one download is in flight', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolveDownload!: (response: { data: Blob }) => void;
    const pendingDownload = new Promise<{ data: Blob }>((resolve) => {
      resolveDownload = resolve;
    });
    vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload as never);
    const secondAttachment: Attachment = {
      ...attachment,
      fileId: 'file-2',
      originalFilename: 'agenda.pdf',
    };
    renderFiles({ files: [attachment, secondAttachment] });

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));

    expect(screen.getByRole('button', { name: 'Download itinerary.pdf' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download agenda.pdf' })).toBeDisabled();
    await act(async () => {
      resolveDownload({ data: new Blob(['pdf']) });
    });
  });

  it('keeps the removal dialog open while confirmation is in flight', async () => {
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    renderFiles({ onRemove: vi.fn(() => pendingRemoval) });

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove this file?' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Removing…' })).toBeDisabled());

    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(screen.getByRole('alertdialog', { name: 'Remove this file?' })).toBeInTheDocument();
    resolveRemoval(false);
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t remove/i);
  });

  it('clears a prior removal error when a new dialog session opens', async () => {
    renderFiles({ onRemove: vi.fn(async () => false) });

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t remove/i);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('downloads the original through the authenticated attachment API', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockResolvedValue({ data: new Blob(['pdf']) } as never);
    const createObjectURL = vi.fn(() => 'blob:private-download');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    renderFiles();

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));

    await waitFor(() =>
      expect(download).toHaveBeenCalledWith(7, 'file-1', expect.any(AbortSignal))
    );
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:private-download'));
  });

  it('reports download failures and dismisses a failed pending upload locally', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    vi.spyOn(noteAttachmentApi, 'download').mockRejectedValue(new Error('offline'));
    const { props } = renderFiles({
      entries: [entry({ retryable: false })],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    expect(await screen.findByText('We couldn’t download itinerary.pdf.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss upload research.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard upload' }));
    await waitFor(() => expect(props.onAbandon).toHaveBeenCalledWith('upload-1'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('shows loading and retryable attachment-list failures', () => {
    const { props, rerender } = renderFiles({ files: [], filesLoading: true });
    expect(screen.getByText(/Loading files/)).toBeInTheDocument();
    rerender(<NoteFilesSection {...props} filesLoading={false} filesError />);
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t load files/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading files' }));
    expect(props.retryFiles).toHaveBeenCalledOnce();
  });
});
