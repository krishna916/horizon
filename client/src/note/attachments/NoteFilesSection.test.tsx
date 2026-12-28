import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, NoteUploadPolicy } from '../types';
import type { NoteAttachmentEntry } from './NoteAttachmentCoordinator';
import { NoteFilesSection } from './NoteFilesSection';
import { setCurrentOwnerRevision, setCurrentSessionEpoch } from '@/user/session/sessionRuntime';

const authSessionState = vi.hoisted(() => ({
  value: {
    phase: 'verified' as 'verified' | 'verifying' | 'retryable-error' | 'unauthenticated',
    verifiedUserId: 12 as number | null,
    ownerRevision: 0,
    epoch: 0,
    verifySession: vi.fn(),
  },
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => authSessionState.value,
  useOptionalAuthSession: () => authSessionState.value,
}));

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

function blobOfSize(size: number, type = 'application/pdf'): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

function blobResponse(blob: Blob) {
  return { data: blob, headers: { 'content-type': blob.type } } as never;
}

function renderFiles(
  overrides: Partial<React.ComponentProps<typeof NoteFilesSection>> = {},
  includeEditor = false
) {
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
  const editor = includeEditor ? (
    <div
      data-testid="note-editor-preservation-probe"
      contentEditable
      suppressContentEditableWarning
    >
      Unchanged note text
    </div>
  ) : null;
  return {
    ...render(
      <>
        {editor}
        <NoteFilesSection {...props} />
      </>
    ),
    props,
    editor: includeEditor ? screen.getByTestId('note-editor-preservation-probe') : null,
  };
}

function stubPreviewObjectUrls() {
  let generation = 0;
  const createObjectURL = vi.fn(() => `blob:session-preview-${++generation}`);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
  return { createObjectURL, revokeObjectURL };
}

async function openAuthorizedPdfPreview() {
  const { noteAttachmentApi } = await import('./attachmentApi');
  const preview = vi
    .spyOn(noteAttachmentApi, 'preview')
    .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
  const objectUrls = stubPreviewObjectUrls();
  const rendered = renderFiles({}, true);
  const previewTrigger = screen.getByRole('button', { name: 'Preview itinerary.pdf' });
  previewTrigger.focus();
  fireEvent.click(previewTrigger);
  const dialog = await screen.findByRole('dialog', { name: attachment.originalFilename });
  await screen.findByTitle(`PDF preview: ${attachment.originalFilename}`);
  const rerenderFiles = (overrides: Partial<React.ComponentProps<typeof NoteFilesSection>> = {}) =>
    rendered.rerender(
      <>
        <div
          data-testid="note-editor-preservation-probe"
          contentEditable
          suppressContentEditableWarning
        >
          Unchanged note text
        </div>
        <NoteFilesSection {...rendered.props} {...overrides} />
      </>
    );
  return { ...rendered, dialog, preview, previewTrigger, rerenderFiles, ...objectUrls };
}

describe('NoteFilesSection', () => {
  beforeEach(() => {
    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 0,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(0);
    setCurrentOwnerRevision(0);
  });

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
    const fileInput = screen.getByLabelText('Choose note files');
    expect(fileInput).toHaveAttribute('multiple');
    expect(fileInput.closest('section')).toHaveClass('relative');
    expect(screen.getByText('itinerary.pdf')).toBeInTheDocument();
  });

  // @covers AC-100.2, AC-100.4
  it('keeps full long filenames in committed-file and retry action names', () => {
    const filename = 'issue-100-long-filename-for-mobile-notes-attachment-layout-regression.txt';
    renderFiles({
      files: [{ ...attachment, originalFilename: filename }],
      entries: [entry({ filename, phase: 'outcome-unknown', fileId: attachment.fileId })],
    });

    expect(screen.getByRole('button', { name: `Preview ${filename}` })).toBeEnabled();
    expect(screen.getByRole('button', { name: `Download ${filename}` })).toBeEnabled();
    expect(screen.getByRole('button', { name: `Remove ${filename}` })).toBeEnabled();
    expect(screen.getByRole('button', { name: `Retry upload ${filename}` })).toBeEnabled();
    expect(screen.getByText('Checking upload status · 1 KB')).toBeInTheDocument();
  });

  it('fails closed while policy is unavailable and provides a retry', async () => {
    const { props } = renderFiles({ policy: null, policyError: true });

    expect(screen.getByRole('alert')).toHaveTextContent(/file rules are unavailable/i);
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeDisabled();
    const retry = screen.getByRole('button', { name: 'Retry attachment rules' });
    fireEvent.click(retry);
    expect(props.retryPolicy).toHaveBeenCalledOnce();
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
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

  it('keeps Attach files natively enabled but aria-disabled during session and rules loading', () => {
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const { rerender, props } = renderFiles({ files: [], policy: null, policyLoading: true });
    const attach = screen.getByRole('button', { name: 'Attach files' });

    expect(attach).toHaveAttribute('aria-disabled', 'true');
    expect((attach as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(attach);
    expect(inputClick).not.toHaveBeenCalled();

    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    rerender(<NoteFilesSection {...props} policy={policy} policyLoading={false} />);
    expect(attach).toHaveAttribute('aria-disabled', 'true');
    expect((attach as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(attach);
    expect(inputClick).not.toHaveBeenCalled();
  });

  it('keeps Retry attachment rules focused on failure and moves to Attach files on success', async () => {
    let succeed = false;
    let updateToSuccess = () => {};
    const retryPolicy = vi.fn(async () => {
      if (succeed) updateToSuccess();
    });
    const rendered = renderFiles({ policyError: true, retryPolicy });
    updateToSuccess = () =>
      rendered.rerender(
        <NoteFilesSection
          {...rendered.props}
          policy={policy}
          policyError={false}
          policyLoading={false}
        />
      );

    const retry = screen.getByRole('button', { name: 'Retry attachment rules' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(retryPolicy).toHaveBeenCalledOnce());
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
    expect(retry).toHaveFocus();

    succeed = true;
    fireEvent.click(retry);
    await waitFor(() => expect(retryPolicy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('keeps Retry loading files focused on failure and moves to Attach files on success', async () => {
    let succeed = false;
    let updateToSuccess = () => {};
    const retryFiles = vi.fn(async () => {
      if (succeed) updateToSuccess();
    });
    const rendered = renderFiles({ filesError: true, retryFiles });
    updateToSuccess = () =>
      rendered.rerender(
        <NoteFilesSection {...rendered.props} filesError={false} filesLoading={false} />
      );

    const retry = screen.getByRole('button', { name: 'Retry loading files' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(retryFiles).toHaveBeenCalledOnce());
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
    expect(retry).toHaveFocus();

    succeed = true;
    fireEvent.click(retry);
    await waitFor(() => expect(retryFiles).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('does not steal focus after a held attachment-rules retry succeeds', async () => {
    let resolveRetry!: () => void;
    const pendingRetry = new Promise<void>((resolve) => {
      resolveRetry = resolve;
    });
    const retryPolicy = vi.fn(() => pendingRetry);
    const rendered = renderFiles({ policyError: true, retryPolicy });
    const retry = screen.getByRole('button', { name: 'Retry attachment rules' });
    retry.focus();
    fireEvent.click(retry);

    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    rendered.rerender(
      <NoteFilesSection
        {...rendered.props}
        policy={policy}
        policyError={false}
        policyLoading={false}
      />
    );
    await act(async () => resolveRetry());

    expect(outside).toHaveFocus();
    expect(retryPolicy).toHaveBeenCalledOnce();
    outside.remove();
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

  it('keeps download buttons aria-disabled and natively enabled while one download is in flight', async () => {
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

    const firstDownload = screen.getByRole('button', { name: 'Download itinerary.pdf' });
    firstDownload.focus();
    fireEvent.click(firstDownload);

    const secondDownload = screen.getByRole('button', { name: 'Download agenda.pdf' });
    for (const button of [firstDownload, secondDownload]) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
    expect(firstDownload).toHaveFocus();
    fireEvent.click(secondDownload);
    expect(noteAttachmentApi.download).toHaveBeenCalledOnce();
    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
    });
  });

  it('hands removal focus off when Cancel owns focus as the dialog closes', async () => {
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    const rendered = renderFiles({ onRemove: vi.fn(() => pendingRemoval) });

    const opener = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    opener.focus();
    fireEvent.click(opener);
    const remove = screen.getByRole('button', { name: 'Remove file' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(rendered.props.onRemove).toHaveBeenCalledOnce());
    fireEvent.keyDown(remove, { key: 'Tab', shiftKey: true });
    cancel.focus();

    await act(async () => resolveRemoval(true));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('falls back to attachment rules when file loading succeeds but rules remain unavailable', async () => {
    let updateToSuccess = () => {};
    const retryFiles = vi.fn(async () => updateToSuccess());
    const rendered = renderFiles({ filesError: true, policyError: true, retryFiles });
    updateToSuccess = () =>
      rendered.rerender(
        <NoteFilesSection {...rendered.props} filesError={false} filesLoading={false} />
      );
    const retry = screen.getByRole('button', { name: 'Retry loading files' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retryFiles).toHaveBeenCalledOnce());

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry attachment rules' })).toHaveFocus()
    );
  });

  it('hands removal focus to attachment rules when the only file leaves and rules are unavailable', async () => {
    renderFiles({ files: [attachment], policyError: true, onRemove: vi.fn(async () => true) });

    const remove = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    remove.focus();
    fireEvent.click(remove);
    const confirm = screen.getByRole('button', { name: 'Remove file' });
    confirm.focus();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry attachment rules' })).toHaveFocus()
    );
  });

  it('keeps the removal dialog open while confirmation is in flight', async () => {
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    const onRemove = vi.fn(() => pendingRemoval);
    renderFiles({ onRemove });

    const opener = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('alertdialog', { name: 'Remove this file?' });
    const remove = screen.getByRole('button', { name: 'Remove file' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    remove.focus();
    fireEvent.click(remove);
    fireEvent.click(remove);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Removing…' })).toBe(remove));
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect((remove as HTMLButtonElement).disabled).toBe(false);
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    expect(onRemove).toHaveBeenCalledOnce();

    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(screen.getByRole('alertdialog', { name: 'Remove this file?' })).toBeInTheDocument();
    await act(async () => resolveRemoval(false));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t remove/i);
    const retryRemove = screen.getByRole('button', { name: 'Remove file' });
    await waitFor(() => expect(retryRemove).toHaveFocus());
  });

  it('hands a successful middle-file removal to the next file Preview', async () => {
    const previous: Attachment = {
      ...attachment,
      fileId: 'file-previous',
      originalFilename: 'a.pdf',
    };
    const next: Attachment = { ...attachment, fileId: 'file-next', originalFilename: 'c.pdf' };
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    const onRemove = vi.fn(() => pendingRemoval);
    const rendered = renderFiles({ files: [previous, attachment, next], onRemove });

    const opener = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    opener.focus();
    fireEvent.click(opener);
    const remove = screen.getByRole('button', { name: 'Remove file' });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(onRemove).toHaveBeenCalledOnce());
    rendered.rerender(<NoteFilesSection {...rendered.props} files={[previous, next]} />);
    await act(async () => resolveRemoval(true));

    const nextPreview = screen.getByRole('button', { name: 'Preview c.pdf' });
    await waitFor(() => expect(nextPreview).toHaveFocus());
  });

  it('resolves removal neighbours by file id and skips a neighbour that left', async () => {
    const previous: Attachment = {
      ...attachment,
      fileId: 'file-previous',
      originalFilename: 'a.pdf',
    };
    const next: Attachment = { ...attachment, fileId: 'file-next', originalFilename: 'c.pdf' };
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    const onRemove = vi.fn(() => pendingRemoval);
    const rendered = renderFiles({ files: [previous, attachment, next], onRemove });

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    const remove = screen.getByRole('button', { name: 'Remove file' });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(onRemove).toHaveBeenCalledOnce());
    rendered.rerender(<NoteFilesSection {...rendered.props} files={[previous]} />);
    await act(async () => resolveRemoval(true));

    const previousPreview = screen.getByRole('button', { name: 'Preview a.pdf' });
    await waitFor(() => expect(previousPreview).toHaveFocus());
  });

  it('hands removal of the only file to Attach files', async () => {
    const onRemove = vi.fn(async () => true);
    renderFiles({ files: [attachment], onRemove });

    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));
    const remove = screen.getByRole('button', { name: 'Remove file' });
    remove.focus();
    fireEvent.click(remove);

    await waitFor(() => expect(onRemove).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('falls back to the Files heading when attachment rules disable Attach files without a retry control', async () => {
    renderFiles({
      files: [attachment],
      policy: null,
      policyLoading: false,
      policyError: false,
      onRemove: vi.fn(async () => true),
    });

    const remove = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    remove.focus();
    fireEvent.click(remove);
    const confirm = screen.getByRole('button', { name: 'Remove file' });
    confirm.focus();
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Files 1' })).toHaveFocus());
  });

  it('does not steal focus after a held file removal succeeds', async () => {
    let resolveRemoval!: (removed: boolean) => void;
    const pendingRemoval = new Promise<boolean>((resolve) => {
      resolveRemoval = resolve;
    });
    const onRemove = vi.fn(() => pendingRemoval);
    renderFiles({ onRemove });

    const opener = screen.getByRole('button', { name: 'Remove itinerary.pdf' });
    opener.focus();
    fireEvent.click(opener);
    const remove = screen.getByRole('button', { name: 'Remove file' });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(onRemove).toHaveBeenCalledOnce());
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    await act(async () => resolveRemoval(true));

    expect(outside).toHaveFocus();
    outside.remove();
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
      .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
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

  it('hands upload Retry and Discard focus to Attach files', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    vi.spyOn(noteAttachmentApi, 'download').mockRejectedValue(new Error('offline'));
    const onRetry = vi.fn();
    const { props } = renderFiles({
      entries: [entry()],
      onRetry,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    expect(await screen.findByText('We couldn’t download itinerary.pdf.')).toBeInTheDocument();

    const retry = screen.getByRole('button', { name: 'Retry upload research.md' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss upload research.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard upload' }));
    await waitFor(() => expect(props.onAbandon).toHaveBeenCalledWith('upload-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('shows loading and retryable attachment-list failures', async () => {
    const { props, rerender } = renderFiles({ files: [], filesLoading: true });
    expect(screen.getByText(/Loading files/)).toBeInTheDocument();
    rerender(<NoteFilesSection {...props} filesLoading={false} filesError />);
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t load files/i);
    const retry = screen.getByRole('button', { name: 'Retry loading files' });
    fireEvent.click(retry);
    expect(props.retryFiles).toHaveBeenCalledOnce();
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('opens only the selected finalized file from its accessible filename action', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const preview = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
    const secondAttachment: Attachment = {
      ...attachment,
      fileId: 'file-2',
      originalFilename: 'agenda.pdf',
    };
    renderFiles({ files: [attachment, secondAttachment] });

    const previewTrigger = screen.getByRole('button', { name: 'Preview itinerary.pdf' });
    fireEvent.click(previewTrigger);

    expect(await screen.findByRole('dialog', { name: attachment.originalFilename })).toBeVisible();
    await waitFor(() =>
      expect(preview).toHaveBeenCalledWith(
        7,
        'file-1',
        expect.any(AbortSignal),
        expect.any(Function)
      )
    );
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalledWith(7, 'file-2', expect.anything(), expect.anything());
    expect(screen.getByRole('button', { name: 'Download agenda.pdf' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(previewTrigger).toHaveFocus());
  });

  it('falls back to the enabled Files action when session verification disables the preview opener', async () => {
    const { dialog, previewTrigger, rerenderFiles } = await openAuthorizedPdfPreview();
    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    rerenderFiles();

    expect(previewTrigger).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('focuses Attach files when lifecycle work blocks file actions', async () => {
    const { dialog, rerenderFiles } = await openAuthorizedPdfPreview();

    rerenderFiles({ disabled: true });

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());
  });

  it('keeps row Download and Remove actions independent from opening a preview', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
    const createObjectURL = vi.fn(() => 'blob:independent-download');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { props } = renderFiles();

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    await waitFor(() =>
      expect(download).toHaveBeenCalledWith(7, 'file-1', expect.any(AbortSignal))
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove itinerary.pdf' }));

    expect(screen.getByRole('alertdialog', { name: 'Remove this file?' })).toBeInTheDocument();
    expect(props.onRemove).not.toHaveBeenCalled();
  });

  it('opens download-only information without requesting preview bytes', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const preview = vi.spyOn(noteAttachmentApi, 'preview');
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockResolvedValue(
        blobResponse(
          blobOfSize(
            attachment.sizeBytes,
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          )
        )
      );
    renderFiles({ files: [{ ...attachment, format: 'DOCX', originalFilename: 'agenda.docx' }] });

    fireEvent.click(screen.getByRole('button', { name: 'Preview agenda.docx' }));

    expect(await screen.findByRole('heading', { name: 'Download to open' })).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download original' }));
    await waitFor(() =>
      expect(download).toHaveBeenCalledWith(7, 'file-1', expect.any(AbortSignal))
    );
  });

  it('does not expose preview actions for pending or failed uploads', () => {
    renderFiles({ files: [], entries: [entry(), entry({ id: 'pending-1', phase: 'queued' })] });

    expect(screen.queryByRole('button', { name: /Preview research\.md/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shares one synchronous download attempt between row and modal and lets it finish after close', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const preview = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
    let resolveDownload!: (response: never) => void;
    const pendingDownload = new Promise<never>((resolve) => {
      resolveDownload = resolve;
    });
    const download = vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload);
    const createObjectURL = vi
      .fn()
      .mockReturnValueOnce('blob:verified-preview')
      .mockReturnValueOnce('blob:verified-download');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Preview itinerary.pdf' }));
    await screen.findByRole('dialog', { name: attachment.originalFilename });
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());
    const rowDownload = screen.getByRole('button', { name: 'Download itinerary.pdf' });
    const modalDownload = screen.getByRole('button', { name: 'Download original' });

    act(() => {
      rowDownload.click();
      modalDownload.click();
    });
    expect(download).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingDownload;
    });

    expect(click).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:verified-download'));
  });

  it('disables the modal download while another attachment download is in flight', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const otherAttachment = {
      ...attachment,
      fileId: 'file-2',
      originalFilename: 'agenda.pdf',
    };
    const preview = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(blobResponse(blobOfSize(otherAttachment.sizeBytes)));
    let resolveDownload!: (response: never) => void;
    const pendingDownload = new Promise<never>((resolve) => {
      resolveDownload = resolve;
    });
    const download = vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:verified-download'),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderFiles({ files: [attachment, otherAttachment] });

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Preview agenda.pdf' }));
    await screen.findByRole('dialog', { name: otherAttachment.originalFilename });
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());

    const modalDownload = screen.getByRole('button', { name: 'Download original' });
    expect(modalDownload).toHaveAttribute('aria-disabled', 'true');
    expect((modalDownload as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(modalDownload);
    expect(download).toHaveBeenCalledOnce();
    expect(screen.queryByText(/preparing original download/i)).not.toBeInTheDocument();

    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingDownload;
    });

    expect(modalDownload).toBeEnabled();
  });

  it('keeps a verified preview visible after a download failure and retries the original', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const preview = vi
      .spyOn(noteAttachmentApi, 'preview')
      .mockResolvedValue(blobResponse(blobOfSize(attachment.sizeBytes)));
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(blobResponse(blobOfSize(attachment.sizeBytes)));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:download-retry'),
      revokeObjectURL: vi.fn(),
    });
    renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Preview itinerary.pdf' }));
    await screen.findByRole('dialog', { name: attachment.originalFilename });
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole('button', { name: 'Download original' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t download itinerary\.pdf/i);
    expect(screen.getByTitle(`PDF preview: ${attachment.originalFilename}`)).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download original' }));

    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(download).toHaveBeenCalledTimes(2);
    expect(preview).toHaveBeenCalledOnce();
  });

  it.each([
    ['incorrect byte length', blobOfSize(attachment.sizeBytes - 1)],
    ['incorrect original MIME', blobOfSize(attachment.sizeBytes, 'text/plain')],
  ])('does not hand off a download with %s', async (_reason, blob) => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    vi.spyOn(noteAttachmentApi, 'download').mockResolvedValue(blobResponse(blob));
    const createObjectURL = vi.fn(() => 'blob:invalid-download');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    renderFiles();

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));

    expect(await screen.findByText(/couldn’t download itinerary\.pdf/i)).toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('downloads a verified 50 MiB original without applying preview limits', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const sizeBytes = 50 * 1024 * 1024;
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockResolvedValue(blobResponse(blobOfSize(sizeBytes)));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:large-original'),
      revokeObjectURL: vi.fn(),
    });
    renderFiles({ files: [{ ...attachment, sizeBytes }] });

    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));

    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
  });

  it('uses the original Markdown MIME when validating a download', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    const markdown: Attachment = {
      ...attachment,
      originalFilename: 'notes.md',
      format: 'MD',
    };
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockResolvedValue(blobResponse(blobOfSize(markdown.sizeBytes, 'text/markdown')));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:markdown-original'),
      revokeObjectURL: vi.fn(),
    });
    renderFiles({ files: [markdown] });

    fireEvent.click(screen.getByRole('button', { name: 'Download notes.md' }));

    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
  });

  it('keeps a preview open during list refresh and closes it after authoritative removal', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolvePreview!: (response: never) => void;
    const pendingPreview = new Promise<never>((resolve) => {
      resolvePreview = resolve;
    });
    const preview = vi.spyOn(noteAttachmentApi, 'preview').mockReturnValue(pendingPreview);
    const createObjectURL = vi.fn(() => 'blob:late-preview');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const { rerender, props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Preview itinerary.pdf' }));
    const dialog = await screen.findByRole('dialog', { name: attachment.originalFilename });
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());

    rerender(<NoteFilesSection {...props} filesLoading />);
    expect(dialog).toBeInTheDocument();
    rerender(<NoteFilesSection {...props} files={[]} filesLoading={false} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(preview.mock.calls[0]?.[2]?.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach files' })).toHaveFocus());

    await act(async () => {
      resolvePreview(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingPreview;
    });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('keeps the preview shell while re-verifying and reloads same-owner content at the new epoch', async () => {
    const harness = await openAuthorizedPdfPreview();
    const requestSignal = harness.preview.mock.calls[0]?.[2];
    const dialog = harness.dialog;
    const closeButton = screen.getByRole('button', { name: 'Close' });
    const originalPreviewUrl = 'blob:session-preview-1';
    expect(closeButton).toHaveFocus();

    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();

    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);
    expect(screen.getByText('Loading preview…')).toBeInTheDocument();
    expect(
      screen.queryByTitle(`PDF preview: ${attachment.originalFilename}`)
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download original' })).toBeDisabled();
    const activeDownload = screen.getByRole('button', { name: 'Download itinerary.pdf' });
    expect(activeDownload).toBeDisabled();
    expect(closeButton).toHaveFocus();
    expect(requestSignal?.aborted).toBe(true);
    expect(harness.revokeObjectURL).toHaveBeenCalledWith(originalPreviewUrl);
    expect(harness.editor).toBeInTheDocument();
    expect(harness.editor).toHaveTextContent('Unchanged note text');
    expect(harness.editor).toBe(
      document.querySelector('[data-testid="note-editor-preservation-probe"]')
    );

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();

    await waitFor(() => expect(harness.preview).toHaveBeenCalledTimes(2));
    expect(await screen.findByTitle(`PDF preview: ${attachment.originalFilename}`)).toHaveAttribute(
      'src',
      'blob:session-preview-2'
    );
    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);
    expect(screen.getByRole('button', { name: 'Download original' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Download itinerary.pdf' })).toBeEnabled();
    expect(closeButton).toHaveFocus();
    expect(harness.preview.mock.calls[1]?.[2]).toBeInstanceOf(AbortSignal);
    expect(harness.createObjectURL).toHaveBeenCalledTimes(2);
    expect(harness.editor).toBe(
      document.querySelector('[data-testid="note-editor-preservation-probe"]')
    );
    expect(harness.editor).toHaveTextContent('Unchanged note text');
  });

  it('closes the retained preview shell when verification resolves to a different user', async () => {
    const harness = await openAuthorizedPdfPreview();
    const dialog = harness.dialog;
    const previewTrigger = harness.previewTrigger;
    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();
    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);
    expect(screen.getByText('Loading preview…')).toBeInTheDocument();

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 13,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    harness.rerenderFiles();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(previewTrigger).toHaveFocus());
  });

  it('closes the retained preview shell when owner revision changes', async () => {
    const harness = await openAuthorizedPdfPreview();
    const previewTrigger = harness.previewTrigger;
    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();
    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBeInTheDocument();

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    harness.rerenderFiles();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(previewTrigger).toHaveFocus());
  });

  it('does not reopen a preview after failed verification until the user opens it again', async () => {
    const harness = await openAuthorizedPdfPreview();
    const dialog = harness.dialog;
    const previewTrigger = harness.previewTrigger;
    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();
    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);
    expect(screen.getByText('Loading preview…')).toBeInTheDocument();
    expect(
      screen.queryByTitle(`PDF preview: ${attachment.originalFilename}`)
    ).not.toBeInTheDocument();

    authSessionState.value = {
      phase: 'retryable-error',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 2,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(2);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 2,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(2);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(harness.preview).toHaveBeenCalledOnce();

    fireEvent.click(previewTrigger);
    const reopenedDialog = await screen.findByRole('dialog', {
      name: attachment.originalFilename,
    });
    expect(reopenedDialog).not.toBe(dialog);
    await waitFor(() => expect(harness.preview).toHaveBeenCalledTimes(2));
  });

  it('does not reopen a preview after unauthenticated state and same-owner login', async () => {
    const harness = await openAuthorizedPdfPreview();
    const previewTrigger = harness.previewTrigger;
    authSessionState.value = {
      phase: 'unauthenticated',
      verifiedUserId: null,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 1,
      epoch: 2,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(2);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(harness.preview).toHaveBeenCalledOnce();

    fireEvent.click(previewTrigger);
    expect(
      await screen.findByRole('dialog', { name: attachment.originalFilename })
    ).toBeInTheDocument();
    await waitFor(() => expect(harness.preview).toHaveBeenCalledTimes(2));
  });

  it('does not reopen a preview after verification changes to a different owner', async () => {
    const harness = await openAuthorizedPdfPreview();
    const dialog = harness.dialog;
    const previewTrigger = harness.previewTrigger;
    authSessionState.value = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    harness.rerenderFiles();
    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 13,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 2,
      epoch: 2,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(2);
    setCurrentOwnerRevision(2);
    harness.rerenderFiles();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(harness.preview).toHaveBeenCalledOnce();

    fireEvent.click(previewTrigger);
    expect(
      await screen.findByRole('dialog', { name: attachment.originalFilename })
    ).toBeInTheDocument();
    await waitFor(() => expect(harness.preview).toHaveBeenCalledTimes(2));
  });

  it('keeps a silent same-owner frame-return check from reloading an open preview', async () => {
    const harness = await openAuthorizedPdfPreview();
    const dialog = harness.dialog;
    const viewer = screen.getByTitle(`PDF preview: ${attachment.originalFilename}`);
    const viewerSource = viewer.getAttribute('src');

    // R22's silent same-owner result leaves the session identity consumed by this component unchanged.
    authSessionState.value = { ...authSessionState.value };
    harness.rerenderFiles();

    expect(screen.getByRole('dialog', { name: attachment.originalFilename })).toBe(dialog);
    expect(screen.getByTitle(`PDF preview: ${attachment.originalFilename}`)).toBe(viewer);
    expect(viewer).toHaveAttribute('src', viewerSource);
    expect(harness.preview).toHaveBeenCalledOnce();
  });

  it('aborts stale downloads when the session is no longer verified', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolveDownload!: (response: never) => void;
    const pendingDownload = new Promise<never>((resolve) => {
      resolveDownload = resolve;
    });
    const download = vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload);
    const createObjectURL = vi.fn(() => 'blob:stale-download');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const { rerender, props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    const requestSignal = download.mock.calls[0]?.[2];
    expect(requestSignal).toBeInstanceOf(AbortSignal);

    authSessionState.value = {
      phase: 'unauthenticated',
      verifiedUserId: null,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    rerender(<NoteFilesSection {...props} />);
    expect(requestSignal?.aborted).toBe(true);
    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingDownload;
    });

    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('aborts stale downloads when the verified owner changes', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolveDownload!: (response: never) => void;
    const pendingDownload = new Promise<never>((resolve) => {
      resolveDownload = resolve;
    });
    const download = vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload);
    const createObjectURL = vi.fn(() => 'blob:previous-owner-download');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const { rerender, props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    const requestSignal = download.mock.calls[0]?.[2];

    authSessionState.value = {
      phase: 'verified',
      verifiedUserId: 13,
      ownerRevision: 1,
      epoch: 1,
      verifySession: vi.fn(),
    };
    setCurrentSessionEpoch(1);
    setCurrentOwnerRevision(1);
    rerender(<NoteFilesSection {...props} />);
    expect(requestSignal?.aborted).toBe(true);
    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingDownload;
    });

    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('aborts a download after authoritative attachment removal', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolveDownload!: (response: never) => void;
    const pendingDownload = new Promise<never>((resolve) => {
      resolveDownload = resolve;
    });
    const download = vi.spyOn(noteAttachmentApi, 'download').mockReturnValue(pendingDownload);
    const createObjectURL = vi.fn(() => 'blob:removed-file-download');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const { rerender, props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    const requestSignal = download.mock.calls[0]?.[2];

    rerender(<NoteFilesSection {...props} filesLoading files={[]} />);
    expect(requestSignal?.aborted).toBe(false);
    rerender(<NoteFilesSection {...props} filesLoading={false} files={[]} />);
    expect(requestSignal?.aborted).toBe(true);
    await act(async () => {
      resolveDownload(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await pendingDownload;
    });

    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('aborts the older request on a note switch without letting its finally clear the newer download', async () => {
    const { noteAttachmentApi } = await import('./attachmentApi');
    let resolveFirst!: (response: never) => void;
    let resolveSecond!: (response: never) => void;
    const first = new Promise<never>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<never>((resolve) => {
      resolveSecond = resolve;
    });
    const download = vi
      .spyOn(noteAttachmentApi, 'download')
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:current-download'),
      revokeObjectURL: vi.fn(),
    });
    const { rerender, props } = renderFiles();
    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    const firstSignal = download.mock.calls[0]?.[2];
    rerender(<NoteFilesSection {...props} noteId={8} />);
    expect(firstSignal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Download itinerary.pdf' }));
    expect(download).toHaveBeenCalledTimes(2);
    const activeDownload = screen.getByRole('button', { name: 'Download itinerary.pdf' });
    expect(activeDownload).toHaveAttribute('aria-disabled', 'true');
    expect((activeDownload as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      resolveFirst(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await first;
    });
    expect(activeDownload).toHaveAttribute('aria-disabled', 'true');
    expect((activeDownload as HTMLButtonElement).disabled).toBe(false);
    expect(click).not.toHaveBeenCalled();
    await act(async () => {
      resolveSecond(blobResponse(blobOfSize(attachment.sizeBytes)) as never);
      await second;
    });
    expect(click).toHaveBeenCalledOnce();
  });
});
