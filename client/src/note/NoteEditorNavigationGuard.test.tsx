import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginLogoutNavigation, isCurrentLogoutNavigation } from '@/user/logoutNavigation';
import { NoteEditorNavigationGuard } from './NoteEditorNavigationGuard';

const blockerState = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'blocked',
  nextPathname: '/notes',
  proceed: vi.fn(),
  reset: vi.fn(),
  options: null as null | {
    shouldBlockFn: (args: { current: { pathname: string }; next: { pathname: string } }) => boolean;
    enableBeforeUnload: () => boolean;
  },
}));

vi.mock('@tanstack/react-router', () => ({
  useBlocker: (options: typeof blockerState.options) => {
    blockerState.options = options;
    return {
      status: blockerState.status,
      next: blockerState.status === 'blocked' ? { pathname: blockerState.nextPathname } : undefined,
      proceed: blockerState.status === 'blocked' ? blockerState.proceed : undefined,
      reset: blockerState.status === 'blocked' ? blockerState.reset : undefined,
    };
  },
}));

const noHold = () => {};
const cleanNavigationState = () => ({
  writeInFlight: false,
  outcomeUncertain: false,
  hasUnsavedChanges: false,
  persistedNoteId: null,
});

describe('NoteEditorNavigationGuard', () => {
  afterEach(() => {
    blockerState.status = 'idle';
    blockerState.nextPathname = '/notes';
    blockerState.proceed.mockReset();
    blockerState.reset.mockReset();
    vi.clearAllMocks();
  });

  it('uses current coordinator state when a saved Note navigation races the next render', () => {
    const hold = vi.fn();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={hold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({
          writeInFlight: false,
          outcomeUncertain: false,
          hasUnsavedChanges: true,
          persistedNoteId: 7,
        })}
        persistedNoteIdNow={() => 7}
        // The render can still say "saved" while the synchronous coordinator
        // snapshot has already observed the edit.
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/7' },
        next: { pathname: '/login' },
      })
    ).toBe(true);
    expect(blockerState.options?.enableBeforeUnload()).toBe(true);
    expect(hold).toHaveBeenCalledOnce();
  });

  it('waits for active attachments before proceeding with navigation', async () => {
    let uploading = true;
    const proceed = blockerState.proceed;
    const waitForAttachments = vi.fn(async () => {
      uploading = false;
    });
    const props = {
      canLeaveNow: () => !uploading,
      holdQueuedWritesForNavigation: noHold,
      releaseQueuedWritesForNavigation: noHold,
      getNavigationSaveStateNow: () => ({
        writeInFlight: false,
        outcomeUncertain: false,
        hasUnsavedChanges: false,
        persistedNoteId: 9,
        attachmentMutationBusy: uploading,
        attachmentOutcomeUnknown: false,
        hasUnresolvedAttachments: uploading,
      }),
      persistedNoteIdNow: () => 9,
      phase: 'saved',
      writeInFlight: false,
      outcomeUncertain: false,
      flush: vi.fn(async () => undefined),
      retry: vi.fn(async () => undefined),
      discardDraft: vi.fn(),
      attachmentEntries: [
        {
          id: 'upload-1',
          filename: 'report.pdf',
          sizeBytes: 5,
          phase: 'transferring' as const,
          progress: 100,
          fileId: 'file-1',
          error: null,
          retryable: false,
        },
      ],
      waitForAttachments,
      children: <p>Editor</p>,
    };
    const view = render(<NoteEditorNavigationGuard {...props} />);
    act(() => {
      expect(
        blockerState.options?.shouldBlockFn({
          current: { pathname: '/notes/9' },
          next: { pathname: '/notes' },
        })
      ).toBe(true);
    });
    blockerState.status = 'blocked';
    view.rerender(<NoteEditorNavigationGuard {...props} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Wait for save' }));
    });
    await waitFor(() => expect(waitForAttachments).toHaveBeenCalledOnce());
    await waitFor(() => expect(proceed).toHaveBeenCalledOnce());
  });

  it('settles Wait for save after an image attempt while keeping an unknown mutation fenced', async () => {
    blockerState.status = 'blocked';
    const waitForImages = vi.fn(async () => undefined);
    const flush = vi.fn(async () => undefined);
    const view = render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({
          writeInFlight: false,
          outcomeUncertain: false,
          hasUnsavedChanges: false,
          persistedNoteId: 42,
          imageMutationBusy: false,
          imageOutcomeUnknown: true,
          hasUnresolvedImages: true,
        })}
        persistedNoteIdNow={() => 42}
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={flush}
        retry={vi.fn(async () => undefined)}
        discardDraft={vi.fn()}
        imageEntries={[
          {
            id: 'image-unknown',
            filename: 'photo.png',
            sizeBytes: 5,
            phase: 'outcome-unknown',
            progress: 100,
            fileId: 'file-1',
            error: 'The image result is unknown.',
            retryable: true,
            requiresFile: false,
            placeholderVisible: false,
          },
        ]}
        waitForImages={waitForImages}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Wait for save' }));
    });

    expect(flush).toHaveBeenCalledOnce();
    expect(waitForImages).toHaveBeenCalledOnce();
    expect(blockerState.proceed).not.toHaveBeenCalled();
    expect(screen.getByText(/may have completed/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stay' })).toBeInTheDocument();
    view.unmount();
  });

  it('settles Retry uploads and leave after blocked image work without navigating past the unknown owner', async () => {
    blockerState.status = 'blocked';
    const retryImages = vi.fn(async () => undefined);
    const waitForImages = vi.fn(async () => undefined);
    const getNavigationSaveStateNow = () => ({
      writeInFlight: false,
      outcomeUncertain: false,
      hasUnsavedChanges: false,
      persistedNoteId: 42,
      imageMutationBusy: true,
      imageOutcomeUnknown: true,
      hasUnresolvedImages: true,
    });
    const view = render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={getNavigationSaveStateNow}
        persistedNoteIdNow={() => 42}
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn(async () => undefined)}
        retry={vi.fn(async () => undefined)}
        discardDraft={vi.fn()}
        retryImages={retryImages}
        waitForImages={waitForImages}
        imageEntries={[
          {
            id: 'image-unknown-owner',
            filename: 'first.png',
            sizeBytes: 5,
            phase: 'outcome-unknown',
            progress: 100,
            fileId: 'file-first',
            error: 'The image result is unknown.',
            retryable: true,
            requiresFile: false,
            placeholderVisible: false,
          },
          ...['second', 'third', 'fourth'].map((name) => ({
            id: `image-${name}`,
            filename: `${name}.png`,
            sizeBytes: 5,
            phase: 'finalizing' as const,
            progress: 100,
            fileId: `file-${name}`,
            error: null,
            retryable: false,
            requiresFile: false,
            placeholderVisible: false,
          })),
        ]}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry uploads and leave' }));
    });

    expect(retryImages).toHaveBeenCalledOnce();
    expect(waitForImages).toHaveBeenCalledOnce();
    expect(getNavigationSaveStateNow()).toMatchObject({
      imageMutationBusy: true,
      imageOutcomeUnknown: true,
      hasUnresolvedImages: true,
    });
    expect(blockerState.proceed).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stay' })).toBeInTheDocument();
    view.unmount();
  });

  it('requires explicit confirmation before discarding failed attachment entries', () => {
    blockerState.status = 'blocked';
    const discardDraft = vi.fn();
    const abandonFailedAttachments = vi.fn();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({
          writeInFlight: false,
          outcomeUncertain: false,
          hasUnsavedChanges: false,
          persistedNoteId: 9,
          attachmentMutationBusy: false,
          attachmentOutcomeUnknown: false,
          hasUnresolvedAttachments: true,
        })}
        persistedNoteIdNow={() => 9}
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn(async () => undefined)}
        retry={vi.fn(async () => undefined)}
        discardDraft={discardDraft}
        attachmentEntries={[
          {
            id: 'failed-1',
            filename: 'report.pdf',
            sizeBytes: 5,
            phase: 'failed',
            progress: 0,
            fileId: null,
            error: 'Transfer failed',
            retryable: true,
          },
        ]}
        abandonFailedAttachments={abandonFailedAttachments}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    const discardButton = screen.getByRole('button', {
      name: 'Discard failed uploads and changes',
    });
    expect(discardButton).toHaveAttribute('data-variant', 'destructive');
    expect(discardButton).toHaveAttribute('data-size', 'lg');
    fireEvent.click(discardButton);
    expect(discardDraft).not.toHaveBeenCalled();
    const confirmButton = screen.getByRole('button', {
      name: 'Confirm discard uploads and changes',
    });
    expect(confirmButton).toHaveAttribute('data-variant', 'destructive');
    expect(confirmButton).toHaveAttribute('data-size', 'lg');
    fireEvent.click(confirmButton);
    expect(abandonFailedAttachments).toHaveBeenCalledOnce();
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('rechecks for a sent or uncertain write when confirming discard', () => {
    blockerState.status = 'blocked';
    const writeState = {
      writeInFlight: false,
      outcomeUncertain: false,
      hasUnsavedChanges: true,
      persistedNoteId: 9,
      attachmentMutationBusy: false,
      attachmentOutcomeUnknown: false,
      hasUnresolvedAttachments: true,
    };
    const abandonFailedAttachments = vi.fn();
    const discardDraft = vi.fn();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => writeState}
        persistedNoteIdNow={() => 9}
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn(async () => undefined)}
        retry={vi.fn(async () => undefined)}
        discardDraft={discardDraft}
        attachmentEntries={[
          {
            id: 'failed-1',
            filename: 'report.pdf',
            sizeBytes: 5,
            phase: 'failed',
            progress: 0,
            fileId: null,
            error: 'Transfer failed',
            retryable: true,
          },
        ]}
        abandonFailedAttachments={abandonFailedAttachments}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Discard failed uploads and changes' }));
    writeState.writeInFlight = true;
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard uploads and changes' }));

    expect(abandonFailedAttachments).not.toHaveBeenCalled();
    expect(discardDraft).not.toHaveBeenCalled();
    expect(blockerState.proceed).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /save, file, or image request is in progress or uncertain/i
    );
  });

  it.each(['attachmentMutationBusy', 'attachmentOutcomeUnknown'] as const)(
    'rechecks an attachment %s before confirming discard',
    (stateField) => {
      blockerState.status = 'blocked';
      const writeState = {
        writeInFlight: false,
        outcomeUncertain: false,
        hasUnsavedChanges: true,
        persistedNoteId: 9,
        attachmentMutationBusy: false,
        attachmentOutcomeUnknown: false,
        hasUnresolvedAttachments: true,
      };
      const abandonFailedAttachments = vi.fn();
      const discardDraft = vi.fn();
      render(
        <NoteEditorNavigationGuard
          canLeaveNow={() => false}
          holdQueuedWritesForNavigation={noHold}
          releaseQueuedWritesForNavigation={noHold}
          getNavigationSaveStateNow={() => writeState}
          persistedNoteIdNow={() => 9}
          phase="saved"
          writeInFlight={false}
          outcomeUncertain={false}
          flush={vi.fn(async () => undefined)}
          retry={vi.fn(async () => undefined)}
          discardDraft={discardDraft}
          attachmentEntries={[
            {
              id: 'failed-1',
              filename: 'report.pdf',
              sizeBytes: 5,
              phase: 'failed',
              progress: 0,
              fileId: null,
              error: 'Transfer failed',
              retryable: true,
            },
          ]}
          abandonFailedAttachments={abandonFailedAttachments}
        >
          <p>Editor</p>
        </NoteEditorNavigationGuard>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Discard failed uploads and changes' }));
      writeState[stateField] = true;
      fireEvent.click(screen.getByRole('button', { name: 'Confirm discard uploads and changes' }));

      expect(abandonFailedAttachments).not.toHaveBeenCalled();
      expect(discardDraft).not.toHaveBeenCalled();
      expect(blockerState.proceed).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(
        /save, file, or image request is in progress or uncertain/i
      );
    }
  );

  it('blocks dirty navigation and native unload, while allowing clean and create-to-ID replacement', () => {
    let isDirty = true;
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => !isDirty}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => 14}
        phase="dirty"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );
    expect(blockerState.options?.enableBeforeUnload()).toBe(true);
    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/1' },
        next: { pathname: '/notes' },
      })
    ).toBe(true);
    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/new' },
        next: { pathname: '/notes/14' },
      })
    ).toBe(false);
    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/new' },
        next: { pathname: '/notes/99' },
      })
    ).toBe(true);

    isDirty = false;
    expect(blockerState.options?.enableBeforeUnload()).toBe(false);
    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/1' },
        next: { pathname: '/tasks' },
      })
    ).toBe(false);
  });

  it('offers Stay or Discard Tags and Leave for a tag-only draft, including beforeunload', () => {
    blockerState.status = 'blocked';
    const discardDraft = vi.fn();
    render(
      <NoteEditorNavigationGuard
        hasTagOnlyDraft={true}
        canLeaveNow={() => true}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({ ...cleanNavigationState(), hasTagOnlyDraft: true })}
        persistedNoteIdNow={() => null}
        phase="clean"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={discardDraft}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(blockerState.options?.enableBeforeUnload()).toBe(true);
    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/new' },
        next: { pathname: '/notes' },
      })
    ).toBe(true);
    expect(screen.getByRole('dialog')).toHaveTextContent('Tags');
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(discardDraft).not.toHaveBeenCalled();
    expect(blockerState.reset).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Discard Tags and Leave' }));
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('offers Stay or Retry and leave when a save failed', async () => {
    blockerState.status = 'blocked';
    const retry = vi.fn().mockResolvedValue(undefined);
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => true}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="failed"
        writeInFlight={false}
        outcomeUncertain={true}
        flush={vi.fn()}
        retry={retry}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(screen.getByRole('dialog')).toHaveTextContent('unsaved changes');
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(blockerState.reset).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry and leave' }));
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('does not offer Wait for save when only failed uploads remain', () => {
    blockerState.status = 'blocked';
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({
          ...cleanNavigationState(),
          persistedNoteId: 9,
          hasUnresolvedAttachments: true,
        })}
        persistedNoteIdNow={() => 9}
        phase="saved"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
        attachmentEntries={[
          {
            id: 'failed-1',
            filename: 'research.pdf',
            sizeBytes: 100,
            phase: 'failed',
            progress: 0,
            fileId: 'file-1',
            error: 'Upload failed',
            retryable: true,
          },
        ]}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(screen.queryByRole('button', { name: 'Wait for save' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry uploads and leave' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Discard failed uploads and changes' })
    ).toBeInTheDocument();
  });

  it('requires explicit discard confirmation before a logout navigation proceeds', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    const discardDraft = vi.fn();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => true}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="dirty"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={discardDraft}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(screen.getByRole('dialog')).toHaveTextContent('Sign out with an unsaved note');
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsent changes and sign out' }));
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('checks synchronous coordinator state after Wait resolves before React rerenders', async () => {
    blockerState.status = 'blocked';
    const flush = vi.fn().mockResolvedValue(undefined);
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => true}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="saving"
        writeInFlight={true}
        outcomeUncertain={false}
        flush={flush}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Wait for save' }));
    await waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  // @covers BUG-87.5
  it('does not describe an issued write as discardable and requires acknowledgement to leave', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="saving"
        writeInFlight
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(screen.getByRole('dialog')).toHaveTextContent('It may still be applied');
    expect(screen.getByRole('button', { name: 'Wait for save and sign out' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Discard/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out without waiting' }));
    expect(blockerState.proceed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /changes may already have saved/ }));
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('stays blocked if flush resolves while the coordinator still has unsaved work', async () => {
    blockerState.status = 'blocked';
    const flush = vi.fn().mockResolvedValue(undefined);
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="saving"
        writeInFlight={true}
        outcomeUncertain={false}
        flush={flush}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Wait for save' }));
    await waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(blockerState.proceed).not.toHaveBeenCalled();
  });

  it('moves focus into the leave modal, traps Tab, and lets Escape stay', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    const logoutNavigation = beginLogoutNavigation();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="dirty"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    const dialog = screen.getByRole('dialog');
    const stay = screen.getByRole('button', { name: 'Stay' });
    const discard = screen.getByRole('button', { name: 'Discard unsent changes and sign out' });
    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    expect(document.activeElement).toBe(stay);
    fireEvent.keyDown(stay, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(discard);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(false);
    expect(blockerState.reset).toHaveBeenCalledOnce();
  });

  it('cancels a pending logout navigation when choosing Stay', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    const logoutNavigation = beginLogoutNavigation();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="dirty"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(false);
    expect(blockerState.reset).toHaveBeenCalledOnce();
  });

  it('keeps a pending logout navigation current when discarding the Note and proceeding', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    const logoutNavigation = beginLogoutNavigation();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={cleanNavigationState}
        persistedNoteIdNow={() => null}
        phase="dirty"
        writeInFlight={false}
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsent changes and sign out' }));

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('keeps a pending logout navigation current after confirming sign out anyway', () => {
    blockerState.status = 'blocked';
    blockerState.nextPathname = '/login';
    const logoutNavigation = beginLogoutNavigation();
    render(
      <NoteEditorNavigationGuard
        canLeaveNow={() => false}
        holdQueuedWritesForNavigation={noHold}
        releaseQueuedWritesForNavigation={noHold}
        getNavigationSaveStateNow={() => ({
          writeInFlight: true,
          outcomeUncertain: false,
          hasUnsavedChanges: true,
          persistedNoteId: null,
        })}
        persistedNoteIdNow={() => null}
        phase="saving"
        writeInFlight
        outcomeUncertain={false}
        flush={vi.fn()}
        retry={vi.fn()}
        discardDraft={vi.fn()}
      >
        <p>Editor</p>
      </NoteEditorNavigationGuard>
    );

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out without waiting' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign out anyway — changes may already have saved' })
    );

    expect(isCurrentLogoutNavigation(logoutNavigation)).toBe(true);
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });

  it('holds queued work before blocking and releases before Stay and Wait actions', async () => {
    const order: string[] = [];
    const hold = vi.fn(() => order.push('hold'));
    const release = vi.fn(() => order.push('release'));
    const flush = vi.fn(async () => {
      order.push('flush');
    });
    const props = {
      canLeaveNow: () => false,
      holdQueuedWritesForNavigation: hold,
      releaseQueuedWritesForNavigation: release,
      getNavigationSaveStateNow: () => ({
        writeInFlight: false,
        outcomeUncertain: false,
        hasUnsavedChanges: true,
        persistedNoteId: null,
      }),
      persistedNoteIdNow: () => null,
      phase: 'dirty',
      writeInFlight: false,
      outcomeUncertain: false,
      flush,
      retry: vi.fn(),
      discardDraft: vi.fn(),
      children: <p>Editor</p>,
    };
    const view = render(<NoteEditorNavigationGuard {...props} />);

    expect(
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/7' },
        next: { pathname: '/tasks' },
      })
    ).toBe(true);
    expect(hold).toHaveBeenCalledOnce();

    blockerState.status = 'blocked';
    view.rerender(<NoteEditorNavigationGuard {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(release).toHaveBeenCalledOnce();
    expect(blockerState.reset).toHaveBeenCalledOnce();

    blockerState.status = 'idle';
    view.rerender(<NoteEditorNavigationGuard {...props} />);
    act(() => {
      blockerState.options?.shouldBlockFn({
        current: { pathname: '/notes/7' },
        next: { pathname: '/login' },
      });
    });
    blockerState.status = 'blocked';
    view.rerender(<NoteEditorNavigationGuard {...props} phase="saving" writeInFlight />);
    order.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Wait for save' }));
    await waitFor(() => expect(order).toEqual(['release', 'flush']));
  });

  it('keeps the issued-write warning after the request is acknowledged during the decision', () => {
    blockerState.status = 'idle';
    blockerState.nextPathname = '/login';
    const props = {
      canLeaveNow: () => false,
      holdQueuedWritesForNavigation: vi.fn(),
      releaseQueuedWritesForNavigation: vi.fn(),
      getNavigationSaveStateNow: () => ({
        writeInFlight: true,
        outcomeUncertain: false,
        hasUnsavedChanges: true,
        persistedNoteId: 7,
      }),
      persistedNoteIdNow: () => 7,
      phase: 'saving',
      writeInFlight: true,
      outcomeUncertain: false,
      flush: vi.fn(),
      retry: vi.fn(),
      discardDraft: vi.fn(),
      children: <p>Editor</p>,
    };
    const view = render(<NoteEditorNavigationGuard {...props} />);
    act(() => {
      expect(
        blockerState.options?.shouldBlockFn({
          current: { pathname: '/notes/7' },
          next: { pathname: '/login' },
        })
      ).toBe(true);
    });
    blockerState.status = 'blocked';
    view.rerender(<NoteEditorNavigationGuard {...props} />);

    view.rerender(
      <NoteEditorNavigationGuard
        {...props}
        canLeaveNow={() => true}
        getNavigationSaveStateNow={() => ({
          writeInFlight: false,
          outcomeUncertain: false,
          hasUnsavedChanges: false,
          persistedNoteId: 7,
        })}
        phase="saved"
        writeInFlight={false}
      />
    );

    expect(screen.getByRole('dialog')).toHaveTextContent('may still be applied');
    expect(screen.getByRole('button', { name: 'Sign out without waiting' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Discard unsent changes and sign out' })
    ).toBeNull();
  });

  it('uses the uncertain-write warning for a restored frozen create', () => {
    blockerState.status = 'idle';
    blockerState.nextPathname = '/login';
    const discardDraft = vi.fn();
    const props = {
      canLeaveNow: () => false,
      holdQueuedWritesForNavigation: noHold,
      releaseQueuedWritesForNavigation: noHold,
      getNavigationSaveStateNow: () => ({
        writeInFlight: false,
        outcomeUncertain: true,
        hasUnsavedChanges: true,
        persistedNoteId: null,
      }),
      persistedNoteIdNow: () => null,
      phase: 'dirty',
      writeInFlight: false,
      outcomeUncertain: true,
      flush: vi.fn(),
      retry: vi.fn(),
      discardDraft,
      children: <p>Editor</p>,
    };
    const view = render(<NoteEditorNavigationGuard {...props} />);
    act(() => {
      expect(
        blockerState.options?.shouldBlockFn({
          current: { pathname: '/notes/new' },
          next: { pathname: '/login' },
        })
      ).toBe(true);
    });
    blockerState.status = 'blocked';
    view.rerender(<NoteEditorNavigationGuard {...props} />);

    expect(screen.getByRole('dialog')).toHaveTextContent('may still be applied');
    expect(screen.getByRole('button', { name: 'Sign out without waiting' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Discard unsent changes and sign out' })
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out without waiting' }));
    expect(blockerState.proceed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /changes may already have saved/ }));
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(blockerState.proceed).toHaveBeenCalledOnce();
  });
});
