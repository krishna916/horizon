import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteEditorPage } from './NoteEditorPage';
import { NoteFocusProvider, useNoteFocus } from './NoteFocusContext';
import { NoteSaveCoordinator } from './NoteSaveCoordinator';
import type { NoteDraft } from './noteDraft';
import type { Attachment, NoteDetail } from './types';
import { setCurrentOwnerRevision, setCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';

const state = vi.hoisted(() => ({
  noteQueryError: false,
  noteQueryPending: false,
  session: {
    phase: 'verified',
    verifiedUserId: 12 as number | null,
    ownerRevision: 0,
    epoch: 0,
    verifySession: vi.fn(),
  },
  note: null as NoteDetail | null,
  imageEntries: [] as never[],
  attachments: [] as Attachment[],
  snapshot: {
    draft: { title: '', content: null as NoteDraft['content'] } as NoteDraft,
    phase: 'clean',
    replacementRevision: 0,
    hasUnsavedChanges: false,
    tagValidationError: null as string | null,
    requestIdError: null as string | null,
    knownTags: [] as Array<{ id: number; name: string }>,
    persisted: null as { id: number; version: number } | null,
    writeInFlight: false,
    outcomeUncertain: false,
    resolvingConflict: false,
    lifecycleBusy: false,
    imageMutationBusy: false,
  },
  prepareLifecycleMutation: vi.fn(async () => null as { id: number; version: number } | null),
  completeLifecycleMutation: vi.fn(),
  cancelLifecycleMutation: vi.fn(),
  lifecycleRun: vi.fn(
    async () =>
      null as
        | { kind: 'note'; note: NoteDetail }
        | { kind: 'deleted'; receipt: { id: number; version: number } }
        | null
  ),
  lifecycleState: {
    pending: false,
    error: null as string | null,
    note: undefined as NoteDetail | undefined,
    outcomeUnknown: false,
    recoveryRequired: false,
    retryOperation: undefined as 'archive' | 'restore' | 'delete' | undefined,
    retryTarget: undefined as
      { id: number; version: number; archivedAt: string | null } | undefined,
    retry: vi.fn(),
  },
  lifecycleCheckStatus: vi.fn(),
  onBack: vi.fn(),
  edit: vi.fn(),
  retry: vi.fn(),
  resolveConflict: vi.fn(),
  flush: vi.fn(),
  discardDraft: vi.fn(),
  canLeaveNow: vi.fn(() => true),
  getNavigationSaveStateNow: vi.fn(() => ({
    phase: state.snapshot.phase,
    writeInFlight: false,
    outcomeUncertain: false,
    hasUnsavedChanges: false,
    persistedNoteId: null,
    requestIdError: state.snapshot.requestIdError,
    attachmentMutationBusy: false,
    attachmentOutcomeUnknown: false,
    hasUnresolvedAttachments: false,
  })),
  persistedNoteIdNow: vi.fn(() => null),
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => state.session,
  useOptionalAuthSession: () => state.session,
}));
vi.mock('./queries', () => ({
  useNoteDetail: () => ({
    isPending: state.noteQueryPending,
    isSuccess: state.note !== null,
    isError: state.noteQueryError,
    error: state.noteQueryError ? new Error('Note request failed') : null,
    data: state.note ? { data: state.note } : undefined,
    refetch: vi.fn(),
  }),
  useNoteAttachments: () => ({
    isPending: false,
    isError: false,
    data: { data: { items: state.attachments } },
    refetch: vi.fn(),
  }),
  useNoteUploadPolicy: () => ({
    isPending: false,
    isError: false,
    data: { data: { maxFileSizeBytes: 20_971_519, supportedFormats: ['PDF', 'PNG'] } },
    refetch: vi.fn(),
  }),
}));
vi.mock('./useNoteAutosave', () => ({
  useNoteAutosave: () => ({
    snapshot: state.snapshot,
    edit: state.edit,
    retry: state.retry,
    resolveConflict: state.resolveConflict,
    flush: state.flush,
    discardDraft: state.discardDraft,
    canLeave: true,
    canLeaveNow: state.canLeaveNow,
    holdQueuedWritesForNavigation: vi.fn(),
    releaseQueuedWritesForNavigation: vi.fn(),
    getNavigationSaveStateNow: state.getNavigationSaveStateNow,
    persistedNoteIdNow: state.persistedNoteIdNow,
    prepareLifecycleMutation: state.prepareLifecycleMutation,
    completeLifecycleMutation: state.completeLifecycleMutation,
    cancelLifecycleMutation: state.cancelLifecycleMutation,
    attachments: {
      entries: [],
      addFiles: vi.fn(),
      retry: vi.fn(),
      abandon: vi.fn(),
      remove: vi.fn(async () => true),
      waitForIdle: vi.fn(async () => undefined),
      retryAll: vi.fn(),
      abandonFailed: vi.fn(),
    },
    images: {
      entries: state.imageEntries,
      noteImages: {
        ownerId: 12,
        noteId: null,
        onImageFiles: vi.fn(),
        onConfirmRemoval: vi.fn(async () => undefined),
        onEditorReady: vi.fn(),
      },
      waitForIdle: vi.fn(async () => undefined),
      retryAll: vi.fn(),
      abandonFailed: vi.fn(),
      retry: vi.fn(),
      cancel: vi.fn(),
      reselect: vi.fn(),
      reselectFile: vi.fn(),
    },
  }),
}));
vi.mock('./NoteLifecycleProvider', () => ({
  useNoteLifecycle: () => ({
    ownerId: 12,
    run: state.lifecycleRun,
    registerEditor: () => () => {},
    stateFor: () => ({ ...state.lifecycleState, checkStatus: state.lifecycleCheckStatus }),
  }),
}));
vi.mock('./NoteDraftRecoveryProvider', () => ({
  useNoteDraftRecovery: () => ({ peekForVerifiedOwner: () => null }),
}));
vi.mock('@tanstack/react-router', () => ({
  useBlocker: () => ({ status: 'idle', proceed: undefined, reset: undefined }),
}));
vi.mock('@/components/rich-text/RichTextEditor', () => ({
  RichTextEditor: ({
    ariaLabel,
    disabled,
    locked,
    toolbarEnd,
  }: {
    ariaLabel: string;
    disabled?: boolean;
    locked?: boolean;
    toolbarEnd?: import('react').ReactNode;
  }) => (
    <div aria-label={ariaLabel} aria-disabled={disabled} data-editor-locked={locked}>
      {toolbarEnd}
    </div>
  ),
}));
vi.mock('@/tag/TagSelector', () => ({
  TagSelector: ({
    value,
    onChange,
    userId,
    knownTags,
    createLabel,
    disabled,
    locked,
  }: {
    value: Array<{ id: number } | { name: string }>;
    onChange: (value: Array<{ id: number } | { name: string }>) => void;
    userId: number;
    knownTags: Array<{ id: number; name: string }>;
    createLabel: string;
    disabled?: boolean;
    locked?: boolean;
  }) => (
    <div
      aria-label="Note Tags"
      data-user-id={userId}
      aria-disabled={disabled}
      data-editor-locked={locked}
    >
      {value.map((tag) =>
        'name' in tag
          ? tag.name
          : (knownTags.find((knownTag) => knownTag.id === tag.id)?.name ?? `Tag ${tag.id}`)
      )}
      <button type="button" onClick={() => onChange([{ name: 'Ideas' }])}>
        {createLabel === 'add' ? 'Add tag' : 'Create tag'}
      </button>
    </div>
  ),
}));

const content = { type: 'doc' as const, content: [{ type: 'paragraph' as const }] };
const archivedNote: NoteDetail = {
  id: 6,
  title: null,
  content,
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version: 2,
  inbox: false,
  archivedAt: '2026-11-08T10:00:00Z',
  createdAt: '2026-11-07T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
};

const archivedAttachment: Attachment = {
  fileId: 'file-archive',
  originalFilename: 'archive-notes.md',
  format: 'MD',
  sizeBytes: 18,
  attachedAt: '2026-11-29T10:00:00Z',
};

function renderEditor(routeNoteId: string | null = null, arrivalFrom?: string) {
  setCurrentSessionEpoch(state.session.epoch);
  setCurrentOwnerRevision(state.session.ownerRevision);
  const pathname = routeNoteId === null ? '/notes/new' : `/notes/${routeNoteId}`;
  const targets = new Map<string, (arrival: { from: string; to: string }) => HTMLElement | null>();
  const focusContext: PageFocusContextValue = {
    pathname,
    pendingArrival: arrivalFrom
      ? { id: 1, from: arrivalFrom, to: pathname, resolveOverride: null }
      : null,
    getNavigationRevision: () => 0,
    registerTarget: (targetPathname, resolve) => {
      targets.set(targetPathname, resolve);
      return () => {
        if (targets.get(targetPathname) === resolve) targets.delete(targetPathname);
      };
    },
    resolveCurrentTarget: (from) => targets.get(pathname)?.({ from, to: pathname }) ?? null,
    override: () => () => {},
    consumeArrival: vi.fn(),
  };
  const createEditor = () => (
    <NoteEditorPage
      routeNoteId={routeNoteId}
      ownerId={12}
      onBack={state.onBack}
      onCreated={vi.fn()}
    />
  );
  const createTree = () =>
    arrivalFrom ? (
      <PageFocusContext.Provider value={focusContext}>{createEditor()}</PageFocusContext.Provider>
    ) : (
      createEditor()
    );
  const view = render(createTree());
  return {
    ...view,
    resolveCurrentTarget: (from: string) => focusContext.resolveCurrentTarget?.(from, null) ?? null,
    rerenderEditor: () => view.rerender(createTree()),
  };
}

describe('NoteEditorPage', () => {
  afterEach(() => {
    state.session = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 0,
      verifySession: vi.fn(),
    };
    state.note = null;
    state.noteQueryError = false;
    state.noteQueryPending = false;
    state.attachments = [];
    state.imageEntries = [];
    state.snapshot = {
      draft: { title: '', content: null as NoteDraft['content'] } as NoteDraft,
      phase: 'clean',
      replacementRevision: 0,
      hasUnsavedChanges: false,
      tagValidationError: null,
      requestIdError: null,
      knownTags: [],
      persisted: null,
      writeInFlight: false,
      outcomeUncertain: false,
      resolvingConflict: false,
      lifecycleBusy: false,
      imageMutationBusy: false,
    };
    state.onBack.mockReset();
    state.prepareLifecycleMutation.mockReset().mockResolvedValue(null);
    state.lifecycleCheckStatus.mockReset();
    state.lifecycleRun.mockReset().mockResolvedValue(null);
    state.resolveConflict.mockReset();
    state.lifecycleState = {
      pending: false,
      error: null,
      note: undefined,
      outcomeUnknown: false,
      recoveryRequired: false,
      retryOperation: undefined,
      retryTarget: undefined,
      retry: vi.fn(),
    };
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts with an empty accessible title and rich text editor without adding a fallback title', () => {
    renderEditor();
    const title = screen.getByRole('textbox', { name: 'Note title' });
    expect(title).toHaveValue('');
    expect(title).toHaveAttribute('placeholder', 'Untitled note');
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Files 0' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note content')).toBeInTheDocument();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
  });

  it('keeps the toolbar File button focused but blocks it during lifecycle work', () => {
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const { rerender } = renderEditor();
    const fileButton = screen.getByRole('button', { name: 'Attach file' });
    fileButton.focus();
    state.snapshot.lifecycleBusy = true;
    rerender(
      <NoteEditorPage routeNoteId={null} ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );

    expect(fileButton).toHaveAttribute('aria-disabled', 'true');
    expect((fileButton as HTMLButtonElement).disabled).toBe(false);
    expect(fileButton).toHaveFocus();
    fireEvent.click(fileButton);
    expect(inputClick).not.toHaveBeenCalled();
  });

  it('keeps the Note title focus and caret while the image commit lock blocks edits', () => {
    state.snapshot = { ...state.snapshot, draft: { title: 'Keep this title', content, tags: [] } };
    const rendered = renderEditor();
    const title = screen.getByRole('textbox', { name: 'Note title' }) as HTMLInputElement;
    title.focus();
    title.setSelectionRange(5, 5);

    state.snapshot = { ...state.snapshot, imageMutationBusy: true };
    rendered.rerender(
      <NoteEditorPage routeNoteId={null} ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );

    expect(title).toHaveAttribute('aria-disabled', 'true');
    expect(title).toHaveProperty('readOnly', true);
    expect(title).toHaveProperty('disabled', false);
    expect(title.selectionStart).toBe(5);
    expect(screen.getByLabelText('Note Tags')).toHaveAttribute('data-editor-locked', 'true');
    expect(screen.getByLabelText('Note content')).toHaveAttribute('data-editor-locked', 'true');

    fireEvent.change(title, { target: { value: 'Rejected edit' } });

    expect(state.edit).not.toHaveBeenCalled();
    expect(title).toHaveValue('Keep this title');
    expect(title).toHaveFocus();
  });

  it('moves Save Retry to the Note title and does not return to Retry after another failure', async () => {
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Retry this save', content },
      phase: 'failed',
      hasUnsavedChanges: true,
    };
    const rendered = renderEditor();
    const retry = screen.getByRole('button', { name: 'Retry' });
    const title = screen.getByRole('textbox', { name: 'Note title' });
    state.retry.mockImplementationOnce(() => {
      state.snapshot = { ...state.snapshot, phase: 'saving' };
      rendered.rerender(
        <NoteEditorPage routeNoteId={null} ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
      );
    });

    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(title).toHaveFocus());
    state.snapshot = { ...state.snapshot, phase: 'failed' };
    rendered.rerender(
      <NoteEditorPage routeNoteId={null} ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );

    expect(title).toHaveFocus();
  });

  it('focuses the title field for a New note page arrival', async () => {
    renderEditor(null, '/notes');

    expect(await screen.findByRole('textbox', { name: 'Note title' })).toHaveFocus();
  });

  it('focuses Back to Notes for an existing Note page arrival', async () => {
    state.note = { ...archivedNote, title: 'Existing Note' };
    renderEditor(String(archivedNote.id), '/notes');

    expect(await screen.findByRole('button', { name: 'Back to Notes' })).toHaveFocus();
  });

  it('waits for a held existing Note response before resolving its page target', async () => {
    state.noteQueryPending = true;
    const view = renderEditor(String(archivedNote.id), '/notes');

    const loadingBackButton = screen.getByRole('button', { name: 'Back to Notes' });
    expect(view.resolveCurrentTarget('/notes')).toBeNull();
    expect(loadingBackButton).not.toHaveFocus();

    state.note = { ...archivedNote, title: 'Loaded held Note' };
    state.noteQueryPending = false;
    view.rerenderEditor();

    const loadedBackButton = await screen.findByRole('button', { name: 'Back to Notes' });
    expect(view.resolveCurrentTarget('/notes')).toBe(loadedBackButton);
    expect(loadedBackButton).toHaveFocus();
  });

  it('focuses Back to Notes when loading an existing Note fails', async () => {
    state.noteQueryError = true;
    renderEditor(String(archivedNote.id), '/notes');

    expect(await screen.findByRole('button', { name: 'Back to Notes' })).toHaveFocus();
  });

  it('returns editor notice Undo focus to Back to Notes', async () => {
    state.note = { ...archivedNote, title: 'Editor Note' };
    function NoticeFocusHarness() {
      const noteFocus = useNoteFocus();
      return (
        <>
          <button
            type="button"
            onClick={(event) =>
              noteFocus?.requestNoticeFocus(
                { kind: 'restored-note', noteId: archivedNote.id, waitForNote: false },
                event.currentTarget
              )
            }
          >
            Undo notice
          </button>
          <NoteEditorPage
            routeNoteId={String(archivedNote.id)}
            ownerId={12}
            onBack={state.onBack}
            onCreated={vi.fn()}
          />
        </>
      );
    }

    render(
      <NoteFocusProvider>
        <NoticeFocusHarness />
      </NoteFocusProvider>
    );

    const undoNotice = screen.getByRole('button', { name: 'Undo notice' });
    undoNotice.focus();
    fireEvent.click(undoNotice);

    expect(await screen.findByRole('button', { name: 'Back to Notes' })).toHaveFocus();
  });

  it('explains when secure random generation blocks creation of an idempotency key', () => {
    state.snapshot = {
      ...state.snapshot,
      phase: 'failed',
      requestIdError:
        'Secure random generation is unavailable. Use a browser with crypto.getRandomValues support and try again.',
    };

    renderEditor();

    expect(screen.getByRole('alert')).toHaveTextContent(/secure random generation is unavailable/i);
  });

  it('places shared Tags after the title and stages changes in the note draft', () => {
    renderEditor();

    const title = screen.getByRole('textbox', { name: 'Note title' });
    const tags = screen.getByLabelText('Note Tags');
    const contentEditor = screen.getByLabelText('Note content');
    expect(tags).toHaveAttribute('data-user-id', '12');
    expect(tags).toHaveTextContent('Add tag');
    expect(title.compareDocumentPosition(tags) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      tags.compareDocumentPosition(contentEditor) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    expect(state.edit).toHaveBeenCalledWith({
      title: '',
      content: null,
      tags: [{ name: 'Ideas' }],
    });
  });

  it('shows dirty and saving states before a new Note is confirmed by the server', () => {
    state.snapshot = {
      ...state.snapshot,
      phase: 'dirty',
      draft: { title: 'Draft', content: null },
      hasUnsavedChanges: true,
    };
    const rendered = renderEditor();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    state.snapshot = { ...state.snapshot, phase: 'saving' };
    rendered.rerender(
      <NoteEditorPage routeNoteId={null} ownerId={12} onBack={vi.fn()} onCreated={vi.fn()} />
    );
    expect(screen.getByText('Saving…')).toBeInTheDocument();
  });

  it('passes the user-entered title as a draft without inserting a display fallback', () => {
    renderEditor();
    fireEvent.change(screen.getByRole('textbox', { name: 'Note title' }), {
      target: { value: 'A real title' },
    });
    expect(state.edit).toHaveBeenCalledWith({ title: 'A real title', content: null });
  });

  it('shows Retry on an initial Note load failure with no cached data', () => {
    state.note = null;
    state.noteQueryError = true;

    renderEditor('6');

    expect(screen.getByRole('alert')).toHaveTextContent(/couldn.t load this note/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('keeps the Note editor and an active image upload after a failed background refresh', () => {
    state.note = { ...archivedNote, title: 'Current server Note', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Unsaved Note title', content, tags: [] },
      persisted: { id: archivedNote.id, version: 2 },
    };
    state.noteQueryError = true;
    state.imageEntries = [
      {
        id: 'active-image',
        filename: 'progress.png',
        phase: 'transferring',
        progress: 45,
        placeholderVisible: true,
        retryable: false,
        requiresFile: false,
        error: null,
      },
    ] as never[];

    renderEditor(String(archivedNote.id));

    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Unsaved Note title');
    expect(screen.getByLabelText('Uploading progress.png')).toHaveValue(45);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows Archive and More actions only after a Note is persisted', () => {
    renderEditor();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();

    state.note = { ...archivedNote, title: 'An active note', archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: 6, version: 2 } };
    renderEditor('6');
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'More actions for An active note' })
    ).toBeInTheDocument();
  });

  it('keeps lifecycle controls aria-disabled and natively enabled during an autosave', () => {
    state.note = { ...archivedNote, title: 'Autosaving note', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      phase: 'saving',
      lifecycleBusy: true,
      persisted: { id: archivedNote.id, version: 2 },
    };
    renderEditor(String(archivedNote.id));

    const archive = screen.getByRole('button', { name: 'Archive' });
    const moreActions = screen.getByRole('button', { name: 'More actions for Autosaving note' });
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    expect((archive as HTMLButtonElement).disabled).toBe(false);
    expect(moreActions).toHaveAttribute('aria-disabled', 'true');
    expect((moreActions as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(archive);
    fireEvent.click(archive);
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
  });

  it('opens the Trash dialog from an open menu during autosave and guards its buttons', () => {
    state.note = { ...archivedNote, title: 'Pending trash', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      persisted: { id: archivedNote.id, version: 2 },
    };
    const view = renderEditor(String(archivedNote.id));
    const trigger = screen.getByRole('button', { name: 'More actions for Pending trash' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(trigger);
    const moveToTrash = screen.getByRole('menuitem', { name: 'Move to Trash' });

    state.snapshot = { ...state.snapshot, phase: 'saving' };
    view.rerender(
      <NoteEditorPage
        routeNoteId={String(archivedNote.id)}
        ownerId={12}
        onBack={state.onBack}
        onCreated={vi.fn()}
      />
    );
    fireEvent.click(moveToTrash);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Move to Trash' });
    expect(cancel).not.toHaveAttribute('aria-disabled');
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(cancel).toHaveProperty('disabled', false);
    expect(confirm).toHaveProperty('disabled', false);
    expect(screen.queryByText('Moving note to Trash…')).not.toBeInTheDocument();
    fireEvent.click(confirm);
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps Trash Cancel guarded only after the confirmed delete starts', async () => {
    state.note = { ...archivedNote, title: 'Held delete', archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
    let resolvePreparation!: (target: { id: number; version: number } | null) => void;
    state.prepareLifecycleMutation.mockImplementationOnce(
      () => new Promise((resolve) => (resolvePreparation = resolve))
    );
    renderEditor(String(archivedNote.id));
    const moreActions = screen.getByRole('button', { name: 'More actions for Held delete' });
    fireEvent.keyDown(moreActions, { key: 'Enter' });
    fireEvent.click(moreActions);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    await waitFor(() => expect(state.prepareLifecycleMutation).toHaveBeenCalledOnce());

    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(cancel);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    await act(async () => resolvePreparation(null));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('sends one lifecycle request when Archive is activated twice while preparation is held', async () => {
    state.note = { ...archivedNote, title: 'Held archive', archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
    let releasePreparation!: (target: { id: number; version: number } | null) => void;
    state.prepareLifecycleMutation.mockImplementationOnce(
      () => new Promise((resolve) => (releasePreparation = resolve))
    );
    state.lifecycleRun.mockResolvedValueOnce({ kind: 'note', note: state.note });
    renderEditor(String(archivedNote.id));

    const archive = screen.getByRole('button', { name: 'Archive' });
    fireEvent.click(archive);
    fireEvent.click(archive);

    await waitFor(() => expect(state.prepareLifecycleMutation).toHaveBeenCalledOnce());
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    expect((archive as HTMLButtonElement).disabled).toBe(false);
    releasePreparation({ id: archivedNote.id, version: 3 });
    await waitFor(() => expect(state.lifecycleRun).toHaveBeenCalledOnce());
  });

  it.each(['failed', 'conflict'] as const)(
    'keeps lifecycle controls focused and inert when autosave is %s',
    (phase) => {
      state.note = { ...archivedNote, title: 'Blocked archive', archivedAt: null };
      state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
      const view = renderEditor(String(archivedNote.id));
      const archive = screen.getByRole('button', { name: 'Archive' });
      const moreActions = screen.getByRole('button', {
        name: 'More actions for Blocked archive',
      });

      archive.focus();
      state.snapshot = { ...state.snapshot, phase };
      view.rerender(
        <NoteEditorPage
          routeNoteId={String(archivedNote.id)}
          ownerId={12}
          onBack={state.onBack}
          onCreated={vi.fn()}
        />
      );

      expect(archive).toHaveAttribute('aria-disabled', 'true');
      expect((archive as HTMLButtonElement).disabled).toBe(false);
      expect(archive).toHaveFocus();
      fireEvent.click(archive);
      expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();

      moreActions.focus();
      expect(moreActions).toHaveAttribute('aria-disabled', 'true');
      expect((moreActions as HTMLButtonElement).disabled).toBe(false);
      for (const key of ['Enter', ' ', 'ArrowDown']) {
        fireEvent.keyDown(moreActions, { key });
        fireEvent.click(moreActions);
      }
      expect(moreActions).toHaveFocus();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
      expect(state.lifecycleRun).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['failed', { phase: 'failed' as const }],
    ['conflict', { phase: 'conflict' as const }],
    ['uncertain outcome', { outcomeUncertain: true }],
    ['unknown attachment outcome', { attachmentOutcomeUnknown: true }],
    ['attachment mutation', { attachmentMutationBusy: true }],
    ['recovery required', { recoveryRequired: true }],
  ])('does not run small Restore while lifecycle work is blocked by %s', (_name, override) => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      persisted: { id: archivedNote.id, version: 2 },
      ...override,
    };
    if ('recoveryRequired' in override) {
      state.lifecycleState = { ...state.lifecycleState, recoveryRequired: true };
    }
    renderEditor(String(archivedNote.id));

    const restore = screen.getByRole('button', { name: /^Restore$/ });
    expect(restore).toHaveAttribute('aria-disabled', 'true');
    expect((restore as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(restore);
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
  });

  it.each(['failed', 'conflict'] as const)(
    'keeps Trash dialog controls natively enabled and blocked while autosave is %s',
    (phase) => {
      state.note = { ...archivedNote, title: 'Blocked trash', archivedAt: null };
      state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
      const view = renderEditor(String(archivedNote.id));
      const trigger = screen.getByRole('button', { name: 'More actions for Blocked trash' });
      fireEvent.keyDown(trigger, { key: 'Enter' });
      fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));

      state.snapshot = { ...state.snapshot, phase };
      view.rerender(
        <NoteEditorPage
          routeNoteId={String(archivedNote.id)}
          ownerId={12}
          onBack={state.onBack}
          onCreated={vi.fn()}
        />
      );

      const cancel = screen.getByRole('button', { name: 'Cancel' });
      const confirm = screen.getByRole('button', { name: 'Move to Trash' });
      expect(cancel).not.toHaveAttribute('aria-disabled');
      expect((cancel as HTMLButtonElement).disabled).toBe(false);
      expect(confirm).toHaveAttribute('aria-disabled', 'true');
      expect((confirm as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(confirm);
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
      expect(state.lifecycleRun).not.toHaveBeenCalled();
      fireEvent.click(cancel);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    }
  );

  it('keeps blocked lifecycle Retry natively enabled and ignores activation', () => {
    state.note = { ...archivedNote, title: 'Blocked retry', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      phase: 'failed',
      persisted: { id: archivedNote.id, version: 2 },
    };
    state.lifecycleState = {
      ...state.lifecycleState,
      error: 'Request timed out.',
      retryOperation: 'archive',
      retryTarget: { id: archivedNote.id, version: 2, archivedAt: null },
    };
    renderEditor(String(archivedNote.id));

    const retry = within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' });
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
    expect(state.lifecycleState.retry).not.toHaveBeenCalled();
  });

  it('keeps Check note status aria-disabled and ignores a second activation while checking', async () => {
    state.note = { ...archivedNote, title: 'Recovering note', archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
    state.lifecycleState = {
      pending: false,
      error: 'Editing remains paused.',
      note: undefined,
      outcomeUnknown: false,
      recoveryRequired: true,
      retryOperation: undefined,
      retryTarget: undefined,
      retry: vi.fn(),
    };
    let resolveCheck!: (succeeded: boolean) => void;
    state.lifecycleCheckStatus.mockReturnValueOnce(
      new Promise((resolve) => (resolveCheck = resolve))
    );
    renderEditor(String(archivedNote.id));

    const checkStatus = screen.getByRole('button', { name: 'Check note status' });
    fireEvent.click(checkStatus);
    fireEvent.click(checkStatus);

    await waitFor(() => expect(state.lifecycleCheckStatus).toHaveBeenCalledOnce());
    expect(checkStatus).toHaveAttribute('aria-disabled', 'true');
    expect((checkStatus as HTMLButtonElement).disabled).toBe(false);
    await act(async () => resolveCheck(true));
    await waitFor(() => expect(checkStatus).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('keeps small Restore available while a plain autosave finishes', async () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      phase: 'saving',
      writeInFlight: true,
      persisted: { id: archivedNote.id, version: 2 },
    };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 2 });
    state.lifecycleRun.mockResolvedValueOnce({
      kind: 'note',
      note: { ...archivedNote, version: 3, archivedAt: null },
    });
    renderEditor(String(archivedNote.id));

    const restore = screen.getByRole('button', { name: /^Restore$/ });
    expect(restore).not.toHaveAttribute('aria-disabled');
    expect((restore as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(restore, { key: 'Enter' });
    fireEvent.click(restore);

    await waitFor(() => expect(state.prepareLifecycleMutation).toHaveBeenCalledOnce());
    await waitFor(() => expect(state.lifecycleRun).toHaveBeenCalledOnce());
  });

  it('moves focus from the small Restore control to More actions when Restore removes it', async () => {
    state.note = archivedNote;
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 2 });
    const restored = { ...archivedNote, version: 3, archivedAt: null };
    state.lifecycleRun.mockResolvedValueOnce({ kind: 'note', note: restored });
    renderEditor(String(archivedNote.id));

    fireEvent.click(screen.getByRole('button', { name: /^Restore$/ }));

    const moreActions = screen.getByRole('button', {
      name: 'More actions for Untitled note',
    });
    await waitFor(() => expect(moreActions).toHaveFocus());
    expect(screen.queryByRole('button', { name: /^Restore$/ })).not.toBeInTheDocument();
  });

  it('requires Trash confirmation and Cancel dispatches no lifecycle request', async () => {
    state.note = { ...archivedNote, title: 'Recoverable note' };
    state.snapshot = { ...state.snapshot, persisted: { id: 6, version: 2 } };
    renderEditor('6');
    const trigger = screen.getByRole('button', { name: 'More actions for Recoverable note' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('contents remain recoverable');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
    expect(state.onBack).not.toHaveBeenCalled();
  });

  it('lets the page focus override own focus after deleting the editor Note', async () => {
    state.note = { ...archivedNote, title: 'Delete from editor' };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 2 } };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 2 });
    state.lifecycleRun.mockResolvedValueOnce({
      kind: 'deleted',
      receipt: { id: archivedNote.id, version: 3 },
    });
    const requestAnimationFrame = vi.fn(() => 0);
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame);
    const view = renderEditor(String(archivedNote.id));
    state.onBack.mockImplementation(async () => view.unmount());

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Delete from editor' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Move to Trash' }));

    await waitFor(() => expect(state.onBack).toHaveBeenCalledWith({ focusCollection: true }));
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  // @covers AC-71.3
  // @covers AC-73.5
  it('allows archived notes to be edited and keeps retry visible after a save failure', () => {
    state.note = archivedNote;
    state.snapshot = {
      draft: { title: '', content },
      phase: 'failed',
      replacementRevision: 0,
      hasUnsavedChanges: true,
      tagValidationError: null,
      requestIdError: null,
      knownTags: [],
      persisted: { id: 6, version: 2 },
      writeInFlight: false,
      outcomeUncertain: false,
      resolvingConflict: false,
      lifecycleBusy: false,
      imageMutationBusy: false,
    };
    renderEditor('6');

    expect(screen.getByRole('textbox', { name: 'Note title' })).toBeInTheDocument();
    expect(screen.getByText(/Archived/)).toBeInTheDocument();
    expect(screen.getByText('Save failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.retry).toHaveBeenCalledOnce();
  });

  it('flushes before restoring an archived note and uses the prepared server version', async () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      persisted: { id: archivedNote.id, version: archivedNote.version },
    };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 7 });
    const restored = { ...archivedNote, version: 8, archivedAt: null };
    state.lifecycleRun.mockResolvedValueOnce({ kind: 'note', note: restored });
    renderEditor(String(archivedNote.id));

    fireEvent.click(screen.getByRole('button', { name: 'Restore from Archive' }));

    await waitFor(() =>
      expect(state.lifecycleRun).toHaveBeenCalledWith(
        12,
        {
          id: archivedNote.id,
          version: 7,
          archivedAt: archivedNote.archivedAt,
        },
        'restore'
      )
    );
    expect(state.prepareLifecycleMutation).toHaveBeenCalledOnce();
    expect(state.completeLifecycleMutation).toHaveBeenCalledWith(restored, {
      id: archivedNote.id,
      version: 7,
    });
  });

  it('retries the actual failed editor lifecycle operation through the prepared version', async () => {
    state.note = { ...archivedNote, archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 4 } };
    state.lifecycleState = {
      pending: false,
      error: 'Request timed out.',
      note: undefined,
      outcomeUnknown: false,
      recoveryRequired: false,
      retryOperation: 'archive',
      retryTarget: { id: archivedNote.id, version: 4, archivedAt: null },
      retry: vi.fn(),
    };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 4 });
    const archived = { ...archivedNote, version: 5, archivedAt: '2026-11-21T11:00:00Z' };
    state.lifecycleRun.mockResolvedValueOnce({ kind: 'note', note: archived });
    renderEditor(String(archivedNote.id));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() =>
      expect(state.lifecycleRun).toHaveBeenCalledWith(
        12,
        { id: archivedNote.id, version: 4, archivedAt: null },
        'archive'
      )
    );
    expect(state.completeLifecycleMutation).toHaveBeenCalledWith(archived, {
      id: archivedNote.id,
      version: 4,
    });
    expect(state.lifecycleState.retry).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More actions for Untitled note' })).toHaveFocus()
    );
  });

  it('returns focus to editor Retry after a repeated lifecycle failure', async () => {
    state.note = { ...archivedNote, archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 4 } };
    state.lifecycleState = {
      pending: false,
      error: 'Request timed out.',
      note: undefined,
      outcomeUnknown: false,
      recoveryRequired: false,
      retryOperation: 'archive',
      retryTarget: { id: archivedNote.id, version: 4, archivedAt: null },
      retry: vi.fn(),
    };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: archivedNote.id, version: 4 });
    state.lifecycleRun.mockResolvedValueOnce(null);
    renderEditor(String(archivedNote.id));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus());
  });

  it('keeps unknown Delete retry on the provider receipt path, never archive or restore', async () => {
    state.note = { ...archivedNote, archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      persisted: { id: archivedNote.id, version: 4 },
      outcomeUncertain: true,
      lifecycleBusy: true,
    };
    let resolveDeleteRetry!: (result: {
      kind: 'deleted';
      receipt: { id: number; version: number };
    }) => void;
    const pendingDeleteRetry = new Promise<{
      kind: 'deleted';
      receipt: { id: number; version: number };
    }>((resolve) => (resolveDeleteRetry = resolve));
    const retryDelete = vi.fn(() => pendingDeleteRetry);
    state.lifecycleState = {
      pending: false,
      error: 'Could not confirm delete.',
      note: undefined,
      outcomeUnknown: true,
      recoveryRequired: false,
      retryOperation: 'delete',
      retryTarget: { id: archivedNote.id, version: 4, archivedAt: null },
      retry: retryDelete,
    };
    renderEditor(String(archivedNote.id));

    const lifecycleRetry = within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' });
    const archive = screen.getByRole('button', { name: 'Archive' });
    const moreActions = screen.getByRole('button', { name: 'More actions for Untitled note' });
    expect(lifecycleRetry).not.toHaveAttribute('aria-disabled', 'true');
    expect((lifecycleRetry as HTMLButtonElement).disabled).toBe(false);
    expect(archive).toHaveAttribute('aria-disabled', 'true');
    expect(moreActions).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Saving note action…')).not.toBeInTheDocument();
    expect(screen.queryByText('Moving note to Trash…')).not.toBeInTheDocument();

    fireEvent.click(lifecycleRetry);
    fireEvent.click(lifecycleRetry);
    await waitFor(() => expect(retryDelete).toHaveBeenCalledOnce());
    expect(lifecycleRetry).toHaveAttribute('aria-disabled', 'true');
    expect(state.lifecycleRun).not.toHaveBeenCalled();

    await act(async () => {
      resolveDeleteRetry({ kind: 'deleted', receipt: { id: archivedNote.id, version: 5 } });
      await pendingDeleteRetry;
    });
    expect(retryDelete).toHaveBeenCalledOnce();
  });

  it('does not announce a held Delete dialog as a request in progress', () => {
    state.note = { ...archivedNote, title: 'Held delete', archivedAt: null };
    state.snapshot = { ...state.snapshot, persisted: { id: archivedNote.id, version: 4 } };
    const view = renderEditor(String(archivedNote.id));
    const trigger = screen.getByRole('button', { name: 'More actions for Held delete' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to Trash' }));

    state.snapshot = { ...state.snapshot, lifecycleBusy: true };
    view.rerender(
      <NoteEditorPage
        routeNoteId={String(archivedNote.id)}
        ownerId={12}
        onBack={state.onBack}
        onCreated={vi.fn()}
      />
    );

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const dialogButtons = within(screen.getByRole('alertdialog')).getAllByRole('button');
    const confirm = dialogButtons[1]!;
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveTextContent('Move to Trash');
    expect(screen.queryByText('Saving note action…')).not.toBeInTheDocument();
    expect(screen.queryByText('Moving note to Trash…')).not.toBeInTheDocument();
  });

  it('keeps lifecycle Retry aria-disabled and natively enabled while the editor is saving', () => {
    state.note = { ...archivedNote, archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      phase: 'saving',
      writeInFlight: true,
      persisted: { id: archivedNote.id, version: 4 },
    };
    state.lifecycleState = {
      ...state.lifecycleState,
      error: 'Request timed out.',
      retryOperation: 'archive',
      retryTarget: { id: archivedNote.id, version: 4, archivedAt: null },
    };
    renderEditor(String(archivedNote.id));
    const retryButton = screen.getByRole('button', { name: 'Retry' });
    expect(retryButton).toHaveAttribute('aria-disabled', 'true');
    expect((retryButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retryButton);
    expect(state.lifecycleState.retry).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
  });

  it('disables title, Tags, and content while the lifecycle preparation is pending', async () => {
    state.note = { ...archivedNote, title: 'Pending save', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Pending save', content },
      persisted: { id: 6, version: 2 },
    };
    let releasePreparation!: (target: { id: number; version: number } | null) => void;
    state.prepareLifecycleMutation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePreparation = resolve;
        })
    );
    renderEditor('6');

    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => {
      const title = screen.getByRole('textbox', { name: 'Note title' }) as HTMLInputElement;
      expect(title).toHaveAttribute('aria-disabled', 'true');
      expect(title).toHaveProperty('readOnly', true);
      expect(title).toHaveProperty('disabled', false);
    });
    expect(screen.getByLabelText('Note Tags')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByLabelText('Note content')).toHaveAttribute('aria-disabled', 'true');

    releasePreparation({ id: 6, version: 3 });
    await waitFor(() => expect(state.lifecycleRun).toHaveBeenCalledOnce());
    await waitFor(() => {
      const title = screen.getByRole('textbox', { name: 'Note title' }) as HTMLInputElement;
      expect(title).not.toHaveAttribute('aria-disabled', 'true');
      expect(title).toHaveProperty('readOnly', false);
      expect(title).toHaveProperty('disabled', false);
    });
  });

  // @covers AC-73.5
  it('keeps the editor mounted after Archive and displays returned lifecycle metadata', async () => {
    state.note = { ...archivedNote, title: 'Keep editing', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Keep editing', content },
      persisted: { id: 6, version: 2 },
    };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: 6, version: 3 });
    const archived = { ...state.note, version: 4, archivedAt: '2026-11-21T12:00:00Z' };
    state.lifecycleRun.mockResolvedValueOnce({ kind: 'note', note: archived });
    renderEditor('6');
    const title = screen.getByRole('textbox', { name: 'Note title' });

    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Restore from Archive' })).toBeInTheDocument()
    );
    expect(screen.getByRole('textbox', { name: 'Note title' })).toBe(title);
    expect(title).toHaveValue('Keep editing');
    expect(state.completeLifecycleMutation).toHaveBeenCalledWith(archived, {
      id: 6,
      version: 3,
    });
  });

  // @covers AC-73.5
  it('does not dispatch after a failed save and retains the draft after lifecycle conflict', async () => {
    state.note = { ...archivedNote, title: 'Preserved draft', archivedAt: null };
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Preserved draft', content },
      phase: 'failed',
      persisted: { id: 6, version: 2 },
      hasUnsavedChanges: true,
    };
    const failedEditor = renderEditor('6');
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(state.prepareLifecycleMutation).not.toHaveBeenCalled();
    expect(state.lifecycleRun).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Preserved draft');
    failedEditor.unmount();

    state.snapshot = { ...state.snapshot, phase: 'saved', hasUnsavedChanges: false };
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: 6, version: 2 });
    state.lifecycleRun.mockResolvedValueOnce(null);
    const rendered = renderEditor('6');
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(state.cancelLifecycleMutation).toHaveBeenCalled());
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Preserved draft');
    expect(state.onBack).not.toHaveBeenCalled();
    rendered.unmount();
  });

  it('navigates back only after a confirmed Trash receipt', async () => {
    state.note = { ...archivedNote, title: 'Trash me' };
    state.snapshot = { ...state.snapshot, persisted: { id: 6, version: 2 } };
    renderEditor('6');
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Trash me' }), {
      key: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Trash' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('contents remain recoverable');
    expect(state.onBack).not.toHaveBeenCalled();
    state.prepareLifecycleMutation.mockResolvedValueOnce({ id: 6, version: 2 });
    state.lifecycleRun.mockResolvedValueOnce({
      kind: 'deleted',
      receipt: { id: 6, version: 3 },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    await waitFor(() => expect(state.onBack).toHaveBeenCalledOnce());
    expect(state.completeLifecycleMutation).toHaveBeenCalledWith(null, { id: 6, version: 2 });
  });

  it('shows Tag validation feedback beside the Tag selector without losing the draft', () => {
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Keep this note', content, tags: [{ id: 42 }] },
      phase: 'failed',
      tagValidationError: 'Tag no longer exists',
    };
    renderEditor();

    expect(screen.getByRole('alert')).toHaveTextContent('Tag no longer exists');
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Keep this note');
    expect(screen.getByLabelText('Note Tags')).toHaveTextContent('Tag 42');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('uses canonical Tag metadata published by the save coordinator', () => {
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Tagged note', content: null, tags: [{ id: 42 }] },
      knownTags: [{ id: 42, name: 'Planning' }],
    };
    renderEditor();

    expect(screen.getByLabelText('Note Tags')).toHaveTextContent('Planning');
    expect(screen.getByLabelText('Note Tags')).not.toHaveTextContent('Tag 42');
  });

  it('requires confirmation before either conflict choice is applied', async () => {
    state.note = archivedNote;
    state.snapshot = {
      draft: { title: 'Local', content },
      phase: 'conflict',
      replacementRevision: 0,
      hasUnsavedChanges: true,
      tagValidationError: null,
      requestIdError: null,
      knownTags: [],
      persisted: { id: 6, version: 2 },
      writeInFlight: false,
      outcomeUncertain: false,
      resolvingConflict: false,
      lifecycleBusy: false,
      imageMutationBusy: false,
    };
    renderEditor('6');

    fireEvent.click(screen.getByRole('button', { name: 'Load latest version' }));
    expect(state.resolveConflict).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('replaces your current draft');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect(state.resolveConflict).toHaveBeenCalledWith('load-server');
  });

  it('returns a successful conflict confirmation to the Note title', async () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Local', content },
      phase: 'conflict',
      hasUnsavedChanges: true,
      persisted: { id: 6, version: 2 },
    };
    const rendered = renderEditor('6');
    state.resolveConflict.mockImplementationOnce(async () => {
      state.snapshot = { ...state.snapshot, phase: 'saved' };
      rendered.rerender(
        <NoteEditorPage routeNoteId="6" ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Keep my version' }));
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    confirm.focus();

    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveFocus());
  });

  it('keeps the conflict dialog through session verification, then clears a stale choice', async () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Local', content },
      phase: 'conflict',
      hasUnsavedChanges: true,
      persisted: { id: 6, version: 2 },
    };
    const rendered = renderEditor('6');
    const keepMyVersion = screen.getByRole('button', { name: 'Keep my version' });
    keepMyVersion.focus();
    fireEvent.click(keepMyVersion);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    state.session = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 0,
      verifySession: vi.fn(),
    };
    state.snapshot = { ...state.snapshot, phase: 'clean' };
    rendered.rerender(
      <NoteEditorPage routeNoteId="6" ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const confirmDuringCheck = screen.getByRole('button', { name: 'Confirm' });
    expect(confirmDuringCheck).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(confirmDuringCheck);
    expect(state.resolveConflict).not.toHaveBeenCalled();

    state.session = {
      phase: 'retryable-error',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    state.snapshot = { ...state.snapshot, phase: 'failed', requestIdError: 'Save failed.' };
    rendered.rerender(
      <NoteEditorPage routeNoteId="6" ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed.');

    state.session = {
      phase: 'verified',
      verifiedUserId: 12,
      ownerRevision: 0,
      epoch: 1,
      verifySession: vi.fn(),
    };
    state.snapshot = { ...state.snapshot, phase: 'conflict', requestIdError: null };
    rendered.rerender(
      <NoteEditorPage routeNoteId="6" ownerId={12} onBack={state.onBack} onCreated={vi.fn()} />
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['Load latest version', 'Load the latest version?'],
    ['Keep my version', 'Keep your version?'],
  ])('closes a failed %s conflict confirmation and returns focus to its choice', async (choice) => {
    state.note = archivedNote;
    const localDraft: NoteDraft = { title: 'Local', content, tags: [] };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: localDraft,
      initialNote: archivedNote,
      recovery: { persistedVersion: { id: archivedNote.id, version: archivedNote.version - 1 } },
      transport: {
        create: vi.fn(),
        update: vi.fn(),
        get: vi.fn().mockRejectedValue({ response: { status: 500 } }),
      },
      onChange: (snapshot) => {
        state.snapshot = snapshot;
      },
    });
    state.snapshot = coordinator.snapshot();
    state.resolveConflict.mockImplementationOnce((selectedChoice) =>
      coordinator.resolveConflict(selectedChoice)
    );
    renderEditor(String(archivedNote.id));
    const pressedChoice = screen.getByRole('button', { name: choice });
    pressedChoice.focus();
    fireEvent.click(pressedChoice);
    expect(screen.getByRole('dialog')).toHaveTextContent(
      choice === 'Load latest version' ? 'Load the latest version?' : 'Keep your version?'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(pressedChoice).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the latest version. Try again."
    );
    expect(coordinator.snapshot()).toMatchObject({ phase: 'conflict', requestIdError: null });
    coordinator.dispose();
  });

  it('keeps a repeated conflict on the pressed confirmation choice without double resolving', async () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Local', content },
      phase: 'conflict',
      hasUnsavedChanges: true,
      persisted: { id: 6, version: 2 },
    };
    let finishResolution!: () => void;
    state.resolveConflict.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishResolution = resolve))
    );
    renderEditor('6');
    const choice = screen.getByRole('button', { name: 'Keep my version' });
    choice.focus();
    fireEvent.click(choice);
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    confirm.focus();

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(state.resolveConflict).toHaveBeenCalledOnce();
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveProperty('disabled', false);
    expect(confirm).toHaveFocus();
    await act(async () => {
      state.snapshot = { ...state.snapshot, phase: 'conflict', resolvingConflict: false };
      finishResolution();
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(choice).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the latest version. Try again."
    );
  });

  it('keeps the same editor mounted during same-owner session verification', () => {
    state.note = archivedNote;
    const rendered = renderEditor('6');
    const editor = screen.getByLabelText('Note content');
    state.session = {
      phase: 'verifying',
      verifiedUserId: null,
      ownerRevision: 0,
      epoch: 0,
      verifySession: vi.fn(),
    };
    rendered.rerender(
      <NoteEditorPage routeNoteId="6" ownerId={12} onBack={vi.fn()} onCreated={vi.fn()} />
    );

    expect(screen.getByLabelText('Note content')).toBe(editor);
  });

  it('opens an archived note attachment without changing route, version, draft, scroll, or history', async () => {
    const { noteAttachmentApi } = await import('./attachments/attachmentApi');
    vi.spyOn(noteAttachmentApi, 'preview').mockResolvedValue({
      data: new Blob([new Uint8Array(archivedAttachment.sizeBytes)], { type: 'text/plain' }),
      headers: { 'content-type': 'text/plain; charset=UTF-8' },
    } as never);
    state.note = { ...archivedNote, title: 'Archived note', attachmentCount: 1 };
    state.attachments = [archivedAttachment];
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Unsaved draft title', content },
      phase: 'dirty',
      hasUnsavedChanges: true,
      persisted: { id: archivedNote.id, version: archivedNote.version },
    };
    const route = window.location.href;
    const historyLength = window.history.length;
    const pushState = vi.spyOn(window.history, 'pushState');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    const scrollY = window.scrollY;
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    renderEditor(String(archivedNote.id));
    state.edit.mockClear();
    state.flush.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Preview archive-notes.md' }));
    expect(
      await screen.findByRole('dialog', { name: archivedAttachment.originalFilename })
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(window.location.href).toBe(route);
    expect(window.history.length).toBe(historyLength);
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(scrollY);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Note title' })).toHaveValue('Unsaved draft title');
    expect(screen.getByRole('button', { name: 'Restore from Archive' })).toBeInTheDocument();
    expect(state.edit).not.toHaveBeenCalled();
    expect(state.flush).not.toHaveBeenCalled();
    expect(state.note?.version).toBe(archivedNote.version);
    expect(state.lifecycleRun).not.toHaveBeenCalled();
  });

  it('closes the conflict confirmation with Escape', () => {
    state.note = archivedNote;
    state.snapshot = {
      ...state.snapshot,
      draft: { title: 'Local', content },
      phase: 'conflict',
      persisted: { id: 6, version: 2 },
      hasUnsavedChanges: true,
    };
    renderEditor('6');
    fireEvent.click(screen.getByRole('button', { name: 'Load latest version' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
