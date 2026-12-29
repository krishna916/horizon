import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import { userApi } from '@/user/api';
import { noteApi } from './api';
import { noteAttachmentApi } from './attachments/attachmentApi';
import { getCurrentSessionEpoch, notifySessionUnauthorized } from '@/user/session/sessionRuntime';
import { SESSION_MARKER_KEY } from '@/user/session/sessionMarker';
import { noteQueryKeys } from './queries';
import { NoteDraftRecoveryProvider, useNoteDraftRecovery } from './NoteDraftRecoveryProvider';
import type { NoteDraftRecoveryEntry } from './NoteDraftRecoveryProvider';
import { noteImageApi } from './images/noteImageApi';
import type { NoteImageRecoveryState } from './images/noteImageRecovery';
import type { NoteImageEditorAdapter } from './images/noteImageMechanics';
import { useNoteAutosave } from './useNoteAutosave';
import type { NoteDraft } from './noteDraft';
import type { NoteDetail } from './types';

vi.mock('./api', () => ({
  noteApi: { create: vi.fn(), update: vi.fn(), get: vi.fn(), list: vi.fn() },
}));
vi.mock('./attachments/attachmentApi', () => ({
  noteAttachmentApi: {
    policy: vi.fn(),
    list: vi.fn(),
    prepare: vi.fn(),
    transfer: vi.fn(),
    inspect: vi.fn(),
    finalize: vi.fn(),
    remove: vi.fn(),
    download: vi.fn(),
  },
}));
vi.mock('./images/noteImageApi', () => ({
  noteImageApi: {
    policy: vi.fn(),
    prepare: vi.fn(),
    transfer: vi.fn(),
    inspect: vi.fn(),
    finalize: vi.fn(),
    remove: vi.fn(),
    getNote: vi.fn(),
  },
}));
vi.mock('@/user/api', () => ({
  userApi: { getCurrentUser: vi.fn(), login: vi.fn(), register: vi.fn(), logout: vi.fn() },
}));

const initial: NoteDetail = {
  id: 7,
  title: 'Existing',
  content: null,
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version: 2,
  inbox: false,
  archivedAt: null,
  createdAt: '2026-11-09T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
};
const localDraft: NoteDraft = {
  title: 'Existing',
  content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Local' }] }],
  },
};
const response = <T,>(data: T) => ({ data }) as never;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const imageDocument = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

function imageRecovery(): NoteImageRecoveryState {
  return {
    generation: 1,
    noteId: initial.id,
    stages: [
      {
        id: 'image-a',
        filename: 'image-a.png',
        sizeBytes: 5,
        fileId: 'file-image-a',
        uploadKey: 'upload-image-a',
        descriptor: null,
        anchor: { from: 1, to: 1, revision: 0 },
        editorDocument: imageDocument,
      },
    ],
  };
}

function unfinishedImageRecovery(): NoteImageRecoveryState {
  const recovery = imageRecovery();
  return {
    ...recovery,
    stages: recovery.stages.map((stage) => ({
      ...stage,
      fileId: null,
      uploadKey: null,
      descriptor: null,
    })),
  };
}

function createImageAdapter(): NoteImageEditorAdapter {
  let document = imageDocument as RichTextDocument;
  return {
    getDocument: () => document,
    captureAnchor: () => ({ from: 1, to: 1, revision: 0 }),
    resolveAnchor: () => 1,
    insertPlaceholder: vi.fn(),
    removePlaceholder: vi.fn(),
    updatePlaceholder: vi.fn(),
    buildInsertionCandidate: (_id: string, fileId: string) => ({
      type: 'doc',
      content: [...imageDocument.content, { type: 'image', attrs: { fileId } }],
    }),
    isCurrentRemovalCandidate: () => false,
    applyCommittedInsertion: (
      _id: string,
      _fileId: string,
      _revision: number,
      _original: RichTextDocument | null,
      _proposed: RichTextDocument | null,
      committed: RichTextDocument | null
    ) => {
      if (committed) document = committed;
      return 'applied';
    },
    applyConfirmedDocument: () => 'invalid',
    applyAuthoritativeDocument: () => 'invalid',
  } as unknown as NoteImageEditorAdapter;
}

function AutosaveProbe({ note = initial }: { readonly note?: NoteDetail }) {
  const queryClient = useQueryClient();
  const session = useAuthSession();
  const recovery = useNoteDraftRecovery();
  const [draft, setDraft] = useState<NoteDraft>(() => ({
    title: note.title ?? '',
    content: note.content,
    tags: note.tags?.map(({ id }) => ({ id })) ?? [],
  }));
  const autosave = useNoteAutosave({
    ownerId: 1,
    initialNote: note,
    initialDraft: draft,
    editorRoute: '/notes/7',
    onCreated: vi.fn(),
  });
  return (
    <div>
      <output data-testid="phase">{`${session.phase}:${autosave.snapshot.phase}`}</output>
      <output data-testid="draft">{autosave.snapshot.draft.content ? 'body' : 'empty'}</output>
      <output data-testid="draft-content">{JSON.stringify(autosave.snapshot.draft.content)}</output>
      <output data-testid="existing-tags">
        {autosave.snapshot.draft.tags
          ?.map((tag) => ('name' in tag ? tag.name : tag.id))
          .join(',') ?? ''}
      </output>
      <output data-testid="existing-recovery-title">
        {recovery.peekForVerifiedOwner(1)?.draft.title ?? ''}
      </output>
      <output data-testid="unsaved">{String(autosave.snapshot.hasUnsavedChanges)}</output>
      <label>
        Existing Note title
        <input
          aria-label="Existing Note title"
          value={autosave.snapshot.draft.title}
          onChange={(event) => {
            const next = { ...autosave.snapshot.draft, title: event.currentTarget.value };
            setDraft(next);
            autosave.edit(next);
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          setDraft(localDraft);
          autosave.edit(localDraft);
        }}
      >
        Edit
      </button>
      <button
        type="button"
        onClick={() => {
          const next = { ...autosave.snapshot.draft, tags: [{ name: 'Before sign-out' }] };
          setDraft(next);
          autosave.edit(next);
        }}
      >
        Stage private tag
      </button>
      <button type="button" onClick={() => void autosave.flush()}>
        Flush
      </button>
      <button type="button" onClick={() => autosave.holdQueuedWritesForNavigation()}>
        Hold queued writes
      </button>
      <button type="button" onClick={() => autosave.releaseQueuedWritesForNavigation()}>
        Release queued writes
      </button>
      <button type="button" onClick={() => void session.verifySession()}>
        Reverify
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 2, email: 'two@example.com' })}
      >
        Switch owner
      </button>
      <button
        type="button"
        onClick={() =>
          queryClient.setQueryData(
            noteQueryKeys.detail(1, 7),
            response({ ...initial, content: localDraft.content })
          )
        }
      >
        Refresh cache
      </button>
    </div>
  );
}

function NewNoteAutosaveProbe() {
  const session = useAuthSession();
  const recovery = useNoteDraftRecovery();
  const [draft, setDraft] = useState<NoteDraft>({ title: '', content: null, tags: [] });
  const [editorRoute, setEditorRoute] = useState('/notes/new');
  const autosave = useNoteAutosave({
    ownerId: 1,
    initialNote: null,
    initialDraft: draft,
    editorRoute,
    onCreated: (note) => setEditorRoute(`/notes/${note.id}`),
  });
  return (
    <div>
      <output data-testid="new-phase">{`${session.phase}:${autosave.snapshot.phase}`}</output>
      <output data-testid="new-check-pending">{String(session.sessionCheckPending)}</output>
      <output data-testid="new-tag-only">{String(autosave.snapshot.hasTagOnlyDraft)}</output>
      <output data-testid="new-tags">
        {autosave.snapshot.draft.tags
          ?.map((tag) => ('name' in tag ? tag.name : tag.id))
          .join(',') ?? ''}
      </output>
      <output data-testid="new-unsaved">{String(autosave.snapshot.hasUnsavedChanges)}</output>
      <output data-testid="new-can-leave">{String(autosave.canLeave)}</output>
      <output data-testid="new-recovery">{String(recovery.hasRecoveryForVerifiedOwner(1))}</output>
      <output data-testid="new-frozen-create">
        {String(Boolean(recovery.peekForVerifiedOwner(1)?.frozenCreateRequest))}
      </output>
      <output data-testid="new-attachments">
        {autosave.attachments.entries.map((entry) => entry.phase).join(',')}
      </output>
      <output data-testid="new-route">{editorRoute}</output>
      <label>
        New Note title
        <input
          aria-label="New Note title"
          value={autosave.snapshot.draft.title}
          onChange={(event) => {
            const next = { ...autosave.snapshot.draft, title: event.currentTarget.value };
            setDraft(next);
            autosave.edit(next);
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          const next = { ...draft, tags: [{ name: 'Planning' }] };
          setDraft(next);
          autosave.edit(next);
        }}
      >
        Stage Tags
      </button>
      <button type="button" onClick={() => void autosave.flush()}>
        Flush new note
      </button>
      <button
        type="button"
        onClick={() => {
          window.dispatchEvent(new Event('blur'));
          window.dispatchEvent(new Event('focus'));
          const next = { ...draft, title: 'Typed on return' };
          setDraft(next);
          autosave.edit(next);
          void autosave.flush();
        }}
      >
        Return and flush new note
      </button>
      <button type="button" onClick={() => void autosave.retry()}>
        Retry new note
      </button>
      <button
        type="button"
        onClick={() =>
          autosave.attachments.addFiles([
            new File([new Uint8Array([1, 2, 3])], 'report.pdf', { type: 'application/pdf' }),
          ])
        }
      >
        Add attachment
      </button>
      <button
        type="button"
        onClick={() => {
          const next = { ...draft, title: 'Typed during file-first create' };
          setDraft(next);
          autosave.edit(next);
        }}
      >
        Type during create
      </button>
      <button type="button" onClick={() => void session.verifySession()}>
        Reverify new note
      </button>
      <button type="button" onClick={session.acceptLocalLogout}>
        Sign out new note
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 1, email: 'one@example.com' })}
      >
        Sign in owner one new note
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 2, email: 'two@example.com' })}
      >
        Switch owner new note
      </button>
      <button type="button" onClick={autosave.discardDraft}>
        Discard new draft
      </button>
    </div>
  );
}

function ImageRecoveryAutosaveProbe({ recovery }: { recovery: NoteDraftRecoveryEntry }) {
  const session = useAuthSession();
  const autosave = useNoteAutosave({
    ownerId: 1,
    initialNote: { ...initial, content: imageDocument },
    initialDraft: recovery.draft,
    editorRoute: recovery.editorRoute,
    recovery,
    onCreated: vi.fn(),
  });
  return (
    <div>
      <output data-testid="image-session">{`${session.phase}:${session.verifiedUserId ?? 'none'}`}</output>
      <button
        type="button"
        onClick={() => autosave.images.noteImages.onEditorReady(createImageAdapter())}
      >
        Ready recovered image editor
      </button>
      <button
        type="button"
        onClick={() =>
          autosave.edit({ title: 'Before explicit sign-out', content: imageDocument, tags: [] })
        }
      >
        Stage recovery draft
      </button>
      <button
        type="button"
        onClick={() =>
          autosave.edit({
            title: 'Late edit after explicit sign-out',
            content: imageDocument,
            tags: [],
          })
        }
      >
        Edit after explicit sign-out
      </button>
    </div>
  );
}

function RecoveryStateProbe() {
  const recovery = useNoteDraftRecovery();
  const available = recovery.peekForVerifiedOwner(1);
  return (
    <>
      <output data-testid="remaining-image-recovery">
        {available?.imageRecovery?.stages.map((stage) => stage.id).join(',') ?? ''}
      </output>
      <output data-testid="remaining-draft-title">{available?.draft.title ?? ''}</output>
    </>
  );
}

function ImageRecoveryAutosaveHarness({ recovery }: { recovery: NoteDraftRecoveryEntry }) {
  const session = useAuthSession();
  const [editorMounted, setEditorMounted] = useState(true);
  return (
    <div>
      <output data-testid="image-harness-session">
        {`${session.phase}:${session.verifiedUserId ?? 'none'}`}
      </output>
      <button type="button" onClick={session.acceptLocalLogout}>
        Sign out image editor
      </button>
      <button type="button" onClick={() => setEditorMounted(false)}>
        Unmount image editor
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 1, email: 'one@example.com' })}
      >
        Re-sign in owner one
      </button>
      {editorMounted ? <ImageRecoveryAutosaveProbe recovery={recovery} /> : null}
      <RecoveryStateProbe />
    </div>
  );
}

function renderAutosave(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  strict = false,
  note = initial
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <NoteDraftRecoveryProvider>{children}</NoteDraftRecoveryProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return {
    ...render(
      strict ? (
        <StrictMode>
          <AutosaveProbe note={note} />
        </StrictMode>
      ) : (
        <AutosaveProbe note={note} />
      ),
      { wrapper }
    ),
    queryClient,
  };
}

function renderNewNoteAutosave() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <NoteDraftRecoveryProvider>{children}</NoteDraftRecoveryProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return { ...render(<NewNoteAutosaveProbe />, { wrapper }), queryClient };
}

function dispatchSessionMarker(marker: string) {
  localStorage.setItem(SESSION_MARKER_KEY, marker);
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker }));
}

async function reverifySameOwnerAfterDiscard(
  flow: 'paired-markers' | 'failed-check',
  phaseTestId: string,
  titleName: string,
  clearedTitle: string,
  noteKind: 'existing' | 'new'
) {
  const owner = { id: 1, email: 'one@example.com' };
  const expectDiscardedDraft = () => {
    expect(screen.getByRole('textbox', { name: titleName })).toHaveValue(clearedTitle);
    if (noteKind === 'existing') {
      expect(screen.getByTestId('existing-recovery-title')).toBeEmptyDOMElement();
    } else {
      expect(screen.getByTestId('new-recovery')).toHaveTextContent('false');
    }
  };
  if (flow === 'paired-markers') {
    const latestCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(latestCheck.promise);
    act(() => {
      dispatchSessionMarker('logout:paired');
      dispatchSessionMarker('change:paired');
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId(phaseTestId).textContent).toMatch(/^verifying:/);
    expectDiscardedDraft();
    expect(noteApi.update).not.toHaveBeenCalled();
    expect(noteApi.create).not.toHaveBeenCalled();
    await act(async () => latestCheck.resolve({ data: owner } as never));
    await waitFor(() => expect(screen.getByTestId(phaseTestId).textContent).toMatch(/^verified:/));
    return;
  }

  vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
  act(() => dispatchSessionMarker('logout:failed-check'));
  await waitFor(() =>
    expect(screen.getByTestId(phaseTestId).textContent).toMatch(/^retryable-error:/)
  );
  expectDiscardedDraft();
  expect(noteApi.update).not.toHaveBeenCalled();
  expect(noteApi.create).not.toHaveBeenCalled();

  vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({ data: owner } as never);
  act(() => dispatchSessionMarker('change:after-failure'));
  await waitFor(() => expect(screen.getByTestId(phaseTestId).textContent).toMatch(/^verified:/));
}

describe('useNoteAutosave', () => {
  afterEach(() => vi.resetAllMocks());

  it('holds a new Note through a restarted return check and creates once from the latest draft', async () => {
    const firstCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const restartedCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const created: NoteDetail = { ...initial, id: 28, title: 'Typed during check', version: 1 };
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(firstCheck.promise)
      .mockReturnValueOnce(restartedCheck.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response(created));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved');
    expect(screen.getByTestId('new-check-pending')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-frozen-create')).toHaveTextContent('false');

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('new-check-pending')).toHaveTextContent('true');
    await act(async () =>
      firstCheck.resolve({ data: { id: 1, email: 'one@example.com' } } as never)
    );
    expect(noteApi.create).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-check-pending')).toHaveTextContent('true');

    await act(async () =>
      restartedCheck.resolve({ data: { id: 1, email: 'one@example.com' } } as never)
    );
    await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
    expect(noteApi.create).toHaveBeenCalledWith(
      {
        title: 'Typed during file-first create',
        content: null,
        tags: [{ name: 'Planning' }],
      },
      expect.stringMatching(/^[0-9a-f-]{36}$/)
    );
    await waitFor(() => expect(screen.getByTestId('new-route')).toHaveTextContent('/notes/28'));
  });

  it('waits when a return starts before the committed session snapshot updates', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const created: NoteDetail = { ...initial, id: 30, title: 'Typed on return', version: 1 };
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response(created));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    const observedPhases = ['saved'];
    const phaseObserver = new MutationObserver(() => {
      const phase = screen.getByTestId('new-phase').textContent?.split(':').at(-1);
      if (phase && observedPhases.at(-1) !== phase) observedPhases.push(phase);
    });
    phaseObserver.observe(screen.getByTestId('new-phase'), {
      childList: true,
      characterData: true,
      subtree: true,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Return and flush new note' }));
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('new-check-pending')).toHaveTextContent('true');
    expect(observedPhases).not.toContain('paused');
    expect(noteApi.create).not.toHaveBeenCalled();

    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));

    await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    phaseObserver.disconnect();
    expect(observedPhases).not.toContain('paused');
  });

  it('waits for confirmation before a file-first Note create and uploads after confirmation', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const created: NoteDetail = { ...initial, id: 29, title: null, version: 1 };
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response(created));
    vi.mocked(noteAttachmentApi.policy).mockResolvedValue(
      response({ maxFileSizeBytes: 10_000, supportedFormats: ['PDF'] })
    );
    vi.mocked(noteAttachmentApi.prepare).mockResolvedValue(
      response({
        fileId: '00000000-0000-4000-8000-000000000129',
        lifecycle: 'PREPARED',
        expiresAt: null,
        attachedAt: null,
        removedAt: null,
      })
    );
    vi.mocked(noteAttachmentApi.transfer).mockResolvedValue(
      response({
        disposition: 'VERIFIED',
        upload: {
          fileId: '00000000-0000-4000-8000-000000000129',
          lifecycle: 'VERIFIED',
          expiresAt: null,
          attachedAt: null,
          removedAt: null,
        },
      })
    );
    vi.mocked(noteAttachmentApi.finalize).mockResolvedValue(response({ ...created, version: 2 }));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
    await waitFor(() => expect(noteAttachmentApi.policy).toHaveBeenCalledOnce());
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();
    expect(noteAttachmentApi.prepare).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-frozen-create')).toHaveTextContent('false');
    expect(screen.getByTestId('new-can-leave')).toHaveTextContent('false');

    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await waitFor(() => expect(noteAttachmentApi.prepare).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('new-attachments')).toHaveTextContent('attached')
    );
    expect(noteApi.create).toHaveBeenCalledOnce();
    expect(noteApi.create).toHaveBeenCalledWith(
      { title: null, content: null, tags: [], creationIntent: 'FILE_FIRST' },
      expect.stringMatching(/^[0-9a-f-]{36}$/)
    );
  });

  it('keeps an attachment upload running across a quiet return', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const transfer = deferred<Awaited<ReturnType<typeof noteAttachmentApi.transfer>>>();
    const created: NoteDetail = { ...initial, id: 33, title: null, version: 1 };
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response(created));
    vi.mocked(noteApi.get).mockResolvedValue(response(created));
    vi.mocked(noteAttachmentApi.policy).mockResolvedValue(
      response({ maxFileSizeBytes: 10_000, supportedFormats: ['PDF'] })
    );
    vi.mocked(noteAttachmentApi.prepare).mockResolvedValue(
      response({
        fileId: '00000000-0000-4000-8000-000000000133',
        lifecycle: 'PREPARED',
        expiresAt: null,
        attachedAt: null,
        removedAt: null,
      })
    );
    vi.mocked(noteAttachmentApi.transfer).mockReturnValue(transfer.promise);
    vi.mocked(noteAttachmentApi.finalize).mockResolvedValue(response({ ...created, version: 2 }));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
    await waitFor(() => expect(noteAttachmentApi.transfer).toHaveBeenCalledOnce());

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(noteAttachmentApi.transfer).toHaveBeenCalledOnce();
    expect(screen.getByTestId('new-check-pending')).toHaveTextContent('true');

    await act(async () =>
      transfer.resolve(
        response({
          disposition: 'VERIFIED',
          upload: {
            fileId: '00000000-0000-4000-8000-000000000133',
            lifecycle: 'VERIFIED',
            expiresAt: null,
            attachedAt: null,
            removedAt: null,
          },
        }) as never
      )
    );
    await waitFor(() => expect(noteAttachmentApi.finalize).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('new-attachments')).toHaveTextContent('attached')
    );
    expect(noteAttachmentApi.transfer).toHaveBeenCalledOnce();
    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
  });

  it('cancels an unsent file-first create on sign out without freezing an uncertain request', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteAttachmentApi.policy).mockResolvedValue(
      response({ maxFileSizeBytes: 10_000, supportedFormats: ['PDF'] })
    );

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
    await waitFor(() => expect(noteAttachmentApi.policy).toHaveBeenCalledOnce());
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out new note' }));
    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one new note' }));
    await waitFor(() => expect(screen.getByTestId('new-phase').textContent).toMatch(/^verified:/));
    expect(screen.getByTestId('new-frozen-create')).toHaveTextContent('false');
    expect(screen.getByTestId('new-recovery')).toHaveTextContent('false');
  });

  it('discards the editor draft when the same owner signs out and back in', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    expect(screen.getByTestId('new-recovery')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Sign out new note' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one new note' }));

    await waitFor(() => expect(screen.getByTestId('new-phase').textContent).toMatch(/^verified:/));
    expect(screen.getByTestId('new-recovery')).toHaveTextContent('false');
    expect(screen.getByTestId('new-tags')).toHaveTextContent('');
  });

  // @covers BUG-144.70
  it.each([
    { flow: 'paired-markers', noteKind: 'existing' },
    { flow: 'paired-markers', noteKind: 'new' },
    { flow: 'failed-check', noteKind: 'existing' },
    { flow: 'failed-check', noteKind: 'new' },
  ] as const)(
    'accepts fresh typing in a $noteKind Note after same-owner return via $flow',
    async ({ flow, noteKind }) => {
      localStorage.clear();
      vi.mocked(userApi.getCurrentUser).mockReset();
      vi.mocked(noteApi.get).mockReset();
      vi.mocked(noteApi.update).mockReset();
      vi.mocked(noteApi.create).mockReset();
      vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
        data: { id: 1, email: 'one@example.com' },
      } as never);
      const serverNote = { ...initial, title: 'Server', version: 3, tags: [] };
      vi.mocked(noteApi.get).mockResolvedValue(response(serverNote));
      vi.mocked(noteApi.update).mockImplementation(async (_id, request) =>
        response({ ...serverNote, ...request, version: serverNote.version + 1 })
      );
      vi.mocked(noteApi.create).mockResolvedValue(
        response({ ...initial, id: 30, title: 'Freshabc', version: 1 })
      );

      const rendered =
        noteKind === 'existing'
          ? renderAutosave(undefined, false, serverNote)
          : renderNewNoteAutosave();
      const phaseTestId = noteKind === 'existing' ? 'phase' : 'new-phase';
      const titleName = noteKind === 'existing' ? 'Existing Note title' : 'New Note title';
      await waitFor(() =>
        expect(screen.getByTestId(phaseTestId).textContent).toMatch(/^verified:/)
      );
      const title = screen.getByRole('textbox', { name: titleName });
      if (noteKind === 'existing') {
        await waitFor(() => expect(title).toHaveValue('Server'));
      }
      fireEvent.change(title, { target: { value: 'Old private draft' } });
      fireEvent.click(
        screen.getByRole('button', {
          name: noteKind === 'existing' ? 'Stage private tag' : 'Stage Tags',
        })
      );
      expect(title).toHaveValue('Old private draft');
      expect(
        screen.getByTestId(noteKind === 'existing' ? 'existing-tags' : 'new-tags')
      ).toHaveTextContent(noteKind === 'existing' ? 'Before sign-out' : 'Planning');

      await reverifySameOwnerAfterDiscard(
        flow,
        phaseTestId,
        titleName,
        noteKind === 'existing' ? 'Server' : '',
        noteKind
      );

      expect(
        screen.getByTestId(noteKind === 'existing' ? 'existing-tags' : 'new-tags')
      ).toBeEmptyDOMElement();
      if (noteKind === 'existing') {
        expect(screen.getByTestId('existing-recovery-title')).toBeEmptyDOMElement();
      } else {
        expect(screen.getByTestId('new-recovery')).toHaveTextContent('false');
      }
      const serverTitle = noteKind === 'existing' ? 'Server' : '';
      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: titleName })).toHaveValue(serverTitle)
      );
      expect(noteApi.update).not.toHaveBeenCalled();
      expect(noteApi.create).not.toHaveBeenCalled();

      const suffix = noteKind === 'existing' ? 'abc' : 'Freshabc';
      const freshTitle = `${serverTitle}${suffix}`;
      for (const character of suffix) {
        const current = screen.getByRole('textbox', { name: titleName }) as HTMLInputElement;
        fireEvent.change(current, { target: { value: `${current.value}${character}` } });
      }
      expect(screen.getByRole('textbox', { name: titleName })).toHaveValue(freshTitle);
      fireEvent.click(
        screen.getByRole('button', {
          name: noteKind === 'existing' ? 'Flush' : 'Flush new note',
        })
      );

      if (noteKind === 'existing') {
        await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());
        expect(noteApi.update).toHaveBeenCalledWith(7, {
          expectedVersion: 3,
          title: 'Serverabc',
          content: null,
          tags: [],
        });
        expect(noteApi.create).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
        expect(noteApi.create).toHaveBeenCalledWith(
          { title: 'Freshabc', content: null, tags: [] },
          expect.any(String)
        );
        expect(noteApi.update).not.toHaveBeenCalled();
      }

      rendered.unmount();
      localStorage.clear();
    }
  );

  it('does not restore an old editor draft after a different owner signs in', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    expect(screen.getByTestId('new-recovery')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Switch owner new note' }));
    await waitFor(() => expect(screen.getByTestId('new-phase').textContent).toMatch(/^verified:/));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one new note' }));

    await waitFor(() => expect(screen.getByTestId('new-phase').textContent).toMatch(/^verified:/));
    expect(screen.getByTestId('new-recovery')).toHaveTextContent('false');
    expect(screen.getByTestId('new-tags')).toHaveTextContent('');
  });

  it('does not send a held new Note after the confirmed owner changes', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response({ ...initial, id: 30, version: 1 }));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Switch owner new note' }));
    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();
  });

  it('cancels the held create when the editor is disposed', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create).mockResolvedValue(response({ ...initial, id: 32, version: 1 }));

    const rendered = renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();

    rendered.unmount();
    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();
  });

  it('sends a held new Note once after Retry confirms the owner', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never);
    vi.mocked(noteApi.create).mockResolvedValue(response({ ...initial, id: 31, version: 1 }));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    await act(async () => Promise.resolve());
    expect(noteApi.create).not.toHaveBeenCalled();

    await act(async () => check.reject(new Error('offline')));
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('retryable-error:paused')
    );
    expect(noteApi.create).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-frozen-create')).toHaveTextContent('false');

    fireEvent.click(screen.getByRole('button', { name: 'Reverify new note' }));
    await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
    expect(noteApi.create).toHaveBeenCalledWith(
      { title: 'Typed during file-first create', content: null, tags: [] },
      expect.stringMatching(/^[0-9a-f-]{36}$/)
    );
  });

  it('holds a retry of an uncertain create through confirmation and reuses its frozen key', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.create)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(response({ ...initial, id: 34, version: 1 }));

    renderNewNoteAutosave();
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:failed')
    );
    const originalRequest = vi.mocked(noteApi.create).mock.calls[0];

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Retry new note' }));
    await act(async () => Promise.resolve());
    expect(noteApi.create).toHaveBeenCalledOnce();

    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await waitFor(() => expect(noteApi.create).toHaveBeenCalledTimes(2));
    expect(vi.mocked(noteApi.create).mock.calls[1]).toEqual(originalRequest);
  });

  it('checks the saved Note version after a quiet return without replacing local text', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.get)
      .mockResolvedValueOnce(response(initial))
      .mockResolvedValueOnce(
        response({
          ...initial,
          version: 3,
          content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Remote' }] }],
          },
        })
      );

    renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.mocked(noteApi.get).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(noteApi.get).not.toHaveBeenCalled();

    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await waitFor(() => expect(noteApi.get).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:conflict'));
    expect(screen.getByTestId('draft-content')).toHaveTextContent('Local');
    expect(screen.getByTestId('draft-content')).not.toHaveTextContent('Remote');
    expect(noteApi.update).not.toHaveBeenCalled();
  });

  it('ignores a failed saved Note version check after a quiet return', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.get)
      .mockResolvedValueOnce(response(initial))
      .mockRejectedValueOnce(new Error('offline'));

    renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.mocked(noteApi.get).mockClear();
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));

    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await waitFor(() => expect(noteApi.get).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    expect(screen.queryByText('Save failed')).not.toBeInTheDocument();
  });

  it('skips the return version check while an existing Note save is running', async () => {
    const check = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const update = deferred<Awaited<ReturnType<typeof noteApi.update>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(check.promise);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockReturnValue(update.promise);

    renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.mocked(noteApi.get).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));
    await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => check.resolve({ data: { id: 1, email: 'one@example.com' } } as never));
    await act(async () => Promise.resolve());
    expect(noteApi.get).not.toHaveBeenCalled();

    await act(async () =>
      update.resolve(response({ ...initial, version: 3, content: localDraft.content }) as never)
    );
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    expect(noteApi.get).not.toHaveBeenCalled();
  });

  it('holds its queued debounce during a navigation decision and resumes after release', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockResolvedValue(
      response({ ...initial, version: 3, content: localDraft.content })
    );
    renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hold queued writes' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1800);
    });
    expect(noteApi.update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Release queued writes' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(noteApi.update).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('retains tag-only new drafts in owner memory and hides them through auth expiry without creating a Note', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuthSessionProvider>
          <NoteDraftRecoveryProvider>
            <NewNoteAutosaveProbe />
          </NoteDraftRecoveryProvider>
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    await waitFor(() => expect(screen.getByTestId('new-recovery')).toHaveTextContent('true'));
    expect(screen.getByTestId('new-tag-only')).toHaveTextContent('true');
    expect(screen.getByTestId('new-unsaved')).toHaveTextContent('false');
    expect(screen.getByTestId('new-tags')).toHaveTextContent('Planning');
    act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
    await waitFor(() => expect(screen.getByTestId('new-tags')).toHaveTextContent(''));
    expect(screen.getByTestId('new-tag-only')).toHaveTextContent('false');
    fireEvent.click(screen.getByRole('button', { name: 'Reverify new note' }));
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    expect(screen.getByTestId('new-tags')).toHaveTextContent('Planning');
    fireEvent.click(screen.getByRole('button', { name: 'Discard new draft' }));
    await waitFor(() => expect(screen.getByTestId('new-recovery')).toHaveTextContent('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Flush new note' }));
    expect(noteApi.create).not.toHaveBeenCalled();
  });

  it('keeps staged tags and creates one FILE_FIRST Note before preparing the selected file', async () => {
    const events: string[] = [];
    const created: NoteDetail = {
      ...initial,
      id: 18,
      title: null,
      tags: [{ id: 31, name: 'Planning' }],
      version: 1,
    };
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.create).mockImplementation(async () => {
      events.push('create');
      return response(created);
    });
    vi.mocked(noteAttachmentApi.policy).mockResolvedValue(
      response({ maxFileSizeBytes: 10_000, supportedFormats: ['PDF'] })
    );
    vi.mocked(noteAttachmentApi.prepare).mockImplementation(async () => {
      events.push('prepare');
      return response({
        fileId: '00000000-0000-4000-8000-000000000118',
        lifecycle: 'PREPARED',
        expiresAt: null,
        attachedAt: null,
        removedAt: null,
      });
    });
    vi.mocked(noteAttachmentApi.transfer).mockResolvedValue(
      response({
        disposition: 'VERIFIED',
        upload: {
          fileId: '00000000-0000-4000-8000-000000000118',
          lifecycle: 'VERIFIED',
          expiresAt: null,
          attachedAt: null,
          removedAt: null,
        },
      })
    );
    vi.mocked(noteAttachmentApi.finalize).mockResolvedValue(response({ ...created, version: 2 }));

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuthSessionProvider>
          <NoteDraftRecoveryProvider>
            <NewNoteAutosaveProbe />
          </NoteDraftRecoveryProvider>
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
    await waitFor(() =>
      expect(screen.getByTestId('new-attachments')).toHaveTextContent('attached')
    );

    expect(events).toEqual(['create', 'prepare']);
    expect(noteApi.create).toHaveBeenCalledTimes(1);
    expect(noteApi.create).toHaveBeenCalledWith(
      { title: null, content: null, tags: [{ name: 'Planning' }], creationIntent: 'FILE_FIRST' },
      expect.stringMatching(/^[0-9a-f-]{36}$/)
    );
    expect(noteAttachmentApi.prepare).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('new-route')).toHaveTextContent('/notes/18');
  });

  it('keeps the frozen file-first body and saves a concurrent text edit before finalization', async () => {
    const creation = deferred<NoteDetail>();
    const created: NoteDetail = {
      ...initial,
      id: 19,
      title: null,
      tags: [{ id: 32, name: 'Planning' }],
      version: 1,
    };
    const events: string[] = [];
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.create).mockImplementation(async () => {
      events.push('create');
      return response(await creation.promise);
    });
    vi.mocked(noteApi.update).mockImplementation(async (_id, request) => {
      events.push(`update:${request.expectedVersion}`);
      return response({ ...created, title: request.title, version: request.expectedVersion + 1 });
    });
    vi.mocked(noteAttachmentApi.policy).mockResolvedValue(
      response({ maxFileSizeBytes: 10_000, supportedFormats: ['PDF'] })
    );
    vi.mocked(noteAttachmentApi.prepare).mockImplementation(async () => {
      events.push('prepare');
      return response({
        fileId: '00000000-0000-4000-8000-000000000119',
        lifecycle: 'PREPARED',
        expiresAt: null,
        attachedAt: null,
        removedAt: null,
      });
    });
    vi.mocked(noteAttachmentApi.transfer).mockResolvedValue(
      response({
        disposition: 'VERIFIED',
        upload: {
          fileId: '00000000-0000-4000-8000-000000000119',
          lifecycle: 'VERIFIED',
          expiresAt: null,
          attachedAt: null,
          removedAt: null,
        },
      })
    );
    vi.mocked(noteAttachmentApi.finalize).mockImplementation(async (_id, _fileId, version) => {
      events.push(`finalize:${version}`);
      return response({
        ...created,
        title: 'Typed during file-first create',
        version: version + 1,
      });
    });

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuthSessionProvider>
          <NoteDraftRecoveryProvider>
            <NewNoteAutosaveProbe />
          </NoteDraftRecoveryProvider>
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('new-phase')).toHaveTextContent('verified:saved')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stage Tags' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add attachment' }));
    await waitFor(() => expect(noteApi.create).toHaveBeenCalledOnce());
    const frozenBody = vi.mocked(noteApi.create).mock.calls[0]?.[0];
    const frozenKey = vi.mocked(noteApi.create).mock.calls[0]?.[1];
    fireEvent.click(screen.getByRole('button', { name: 'Type during create' }));
    creation.resolve(created);
    await waitFor(() =>
      expect(screen.getByTestId('new-attachments')).toHaveTextContent('attached')
    );

    expect(noteApi.create).toHaveBeenCalledTimes(1);
    expect(frozenBody).toEqual({
      title: null,
      content: null,
      tags: [{ name: 'Planning' }],
      creationIntent: 'FILE_FIRST',
    });
    expect(vi.mocked(noteApi.create).mock.calls[0]).toEqual([frozenBody, frozenKey]);
    expect(noteApi.update).toHaveBeenCalledWith(
      19,
      expect.objectContaining({ expectedVersion: 1, title: 'Typed during file-first create' })
    );
    expect(events.indexOf('update:1')).toBeLessThan(events.indexOf('finalize:2'));
    expect(screen.getByTestId('new-route')).toHaveTextContent('/notes/19');
  });

  it('keeps its coordinator alive across React Strict Mode effect replay', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockResolvedValue(
      response({ ...initial, version: 3, content: localDraft.content })
    );
    renderAutosave(undefined, true);
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByTestId('draft')).toHaveTextContent('body');
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));

    await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
  });

  it('updates only the owner list cache and writes the current detail without per-card refetch', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockResolvedValue(
      response({ ...initial, version: 3, content: localDraft.content })
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ownerOneList = noteQueryKeys.list(1, 'active', 'updated_desc');
    const ownerTwoList = noteQueryKeys.list(2, 'active', 'updated_desc');
    queryClient.setQueryData(ownerOneList, { pages: [], pageParams: [] });
    queryClient.setQueryData(ownerTwoList, { pages: [], pageParams: [] });
    queryClient.setQueryData(noteQueryKeys.detail(2, 7), response(initial));
    const rendered = renderAutosave(queryClient);
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.mocked(noteApi.get).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));

    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    await waitFor(() => expect(queryClient.getQueryState(ownerOneList)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(ownerTwoList)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(noteQueryKeys.detail(2, 7))?.isInvalidated).toBe(false);
    expect(noteApi.get).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(noteQueryKeys.detail(1, 7))).toMatchObject({
      data: { id: 7, version: 3, content: localDraft.content },
    });
    rendered.unmount();
  });

  it('does not replace a newer detail cache with an older save response', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockResolvedValue(
      response({ ...initial, version: 3, content: localDraft.content })
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      noteQueryKeys.detail(1, 7),
      response({ ...initial, version: 4, title: 'Newer server state' })
    );
    const rendered = renderAutosave(queryClient);
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));
    await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));

    expect(queryClient.getQueryData(noteQueryKeys.detail(1, 7))).toMatchObject({
      data: { version: 4, title: 'Newer server state' },
    });
    rendered.unmount();
  });

  it('keeps a dirty editor draft when its background detail cache changes', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    const rendered = renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh cache' }));

    expect(screen.getByTestId('draft')).toHaveTextContent('body');
    expect(screen.getByTestId('phase')).toHaveTextContent('verified:dirty');
    rendered.unmount();
  });

  it('reconciles an in-flight save after same-owner session re-verification', async () => {
    let resolveUpdate!: (value: never) => void;
    const updatePending = new Promise<never>((resolve) => {
      resolveUpdate = resolve;
    });
    let resolveVerification!: (value: never) => void;
    const verificationPending = new Promise<never>((resolve) => {
      resolveVerification = resolve;
    });
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(verificationPending);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockReturnValueOnce(updatePending);
    const rendered = renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.mocked(noteApi.get).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));
    await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());
    const committed = { ...initial, version: 3, content: localDraft.content };
    vi.mocked(noteApi.get).mockResolvedValue(response(committed));
    fireEvent.click(screen.getByRole('button', { name: 'Reverify' }));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verifying:paused'));
    expect(screen.getByTestId('draft')).toHaveTextContent('body');
    expect(screen.getByTestId('unsaved')).toHaveTextContent('true');

    resolveUpdate(response(committed));
    await act(async () => {
      await Promise.resolve();
      resolveVerification({ data: { id: 1, email: 'one@example.com' } } as never);
    });
    await waitFor(() => expect(noteApi.get).toHaveBeenCalledWith(7));

    expect(noteApi.update).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(rendered.queryClient.getQueryData(noteQueryKeys.detail(1, 7))).toMatchObject({
        data: { version: 3, content: localDraft.content },
      })
    );
    rendered.unmount();
  });

  it('does not mark a clean editor as a recoverable draft while verification pauses it', async () => {
    let resolveVerification!: (value: never) => void;
    const verificationPending = new Promise<never>((resolve) => {
      resolveVerification = resolve;
    });
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockReturnValueOnce(verificationPending);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Reverify' }));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verifying:paused'));
    expect(screen.getByTestId('unsaved')).toHaveTextContent('false');
    await act(async () => {
      resolveVerification({ data: { id: 1, email: 'one@example.com' } } as never);
    });
  });

  it('cancels pending autosave and ignores an old response after owner change', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    const rendered = renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch owner' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(noteApi.update).not.toHaveBeenCalled();
    expect(rendered.queryClient.getQueryData(noteQueryKeys.detail(1, 7))).toBeUndefined();
    rendered.unmount();
    vi.useRealTimers();
  });

  it('does not update either owner cache when an old save resolves after account switch', async () => {
    let resolveUpdate!: (value: never) => void;
    const updatePending = new Promise<never>((resolve) => {
      resolveUpdate = resolve;
    });
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteApi.get).mockResolvedValue(response(initial));
    vi.mocked(noteApi.update).mockReturnValueOnce(updatePending);
    const rendered = renderAutosave();
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    const oldDetailKey = noteQueryKeys.detail(1, 7);
    rendered.queryClient.setQueryData(oldDetailKey, response(initial));
    vi.mocked(noteApi.get).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));
    await waitFor(() => expect(noteApi.update).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Switch owner' }));
    resolveUpdate(response({ ...initial, version: 3, content: localDraft.content }));
    await act(async () => Promise.resolve());

    expect(rendered.queryClient.getQueryData(oldDetailKey)).toBeUndefined();
    expect(rendered.queryClient.getQueryData(noteQueryKeys.detail(2, 7))).toBeUndefined();
    expect(noteApi.get).not.toHaveBeenCalled();
    rendered.unmount();
  });

  it('does not stash a completed image again when the editor unmounts after a session 401', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockRejectedValueOnce({ response: { status: 401 } });
    vi.mocked(noteApi.get).mockResolvedValue(response({ ...initial, content: imageDocument }));
    vi.mocked(noteImageApi.inspect).mockResolvedValue({
      data: {
        fileId: 'file-image-a',
        lifecycle: 'VERIFIED',
        expiresAt: null,
        attachedAt: null,
        removedAt: null,
      },
    } as never);
    vi.mocked(noteImageApi.finalize).mockImplementation(
      async (_noteId, _fileId, _key, version, content) =>
        ({
          data: {
            committedVersion: version + 1,
            note: { ...initial, content, version: version + 1 },
          },
        }) as never
    );
    const recovery: NoteDraftRecoveryEntry = {
      ownerId: 1,
      editorRoute: '/notes/7',
      draft: { title: 'Existing', content: imageDocument, tags: [] },
      persistedVersion: { id: 7, version: 2 },
      imageRecovery: imageRecovery(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <NoteDraftRecoveryProvider>{children}</NoteDraftRecoveryProvider>
        </AuthSessionProvider>
      </QueryClientProvider>
    );

    render(<ImageRecoveryAutosaveHarness recovery={recovery} />, { wrapper });
    await waitFor(() =>
      expect(screen.getByTestId('image-session')).toHaveTextContent('verified:1')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ready recovered image editor' }));
    await waitFor(() => expect(noteImageApi.finalize).toHaveBeenCalledOnce());

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(screen.getByRole('button', { name: 'Unmount image editor' }));
    });
    await waitFor(() =>
      expect(screen.getByTestId('image-harness-session')).toHaveTextContent('unauthenticated:none')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Re-sign in owner one' }));
    await waitFor(() =>
      expect(screen.getByTestId('image-harness-session')).toHaveTextContent('verified:1')
    );
    expect(screen.getByTestId('remaining-image-recovery')).toBeEmptyDOMElement();
  });

  it('does not restash Note or image recovery after explicit sign-out and editor unmount', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    const recovery: NoteDraftRecoveryEntry = {
      ownerId: 1,
      editorRoute: '/notes/7',
      draft: { title: 'Existing', content: imageDocument, tags: [] },
      persistedVersion: { id: 7, version: 2 },
      imageRecovery: unfinishedImageRecovery(),
    };

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuthSessionProvider>
          <NoteDraftRecoveryProvider>
            <ImageRecoveryAutosaveHarness recovery={recovery} />
          </NoteDraftRecoveryProvider>
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    await waitFor(() =>
      expect(screen.getByTestId('image-harness-session')).toHaveTextContent('verified:1')
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ready recovered image editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stage recovery draft' }));
    await waitFor(() =>
      expect(screen.getByTestId('remaining-draft-title')).toHaveTextContent(
        'Before explicit sign-out'
      )
    );
    expect(screen.getByTestId('remaining-image-recovery')).toHaveTextContent('image-a');

    fireEvent.click(screen.getByRole('button', { name: 'Sign out image editor' }));
    await waitFor(() =>
      expect(screen.getByTestId('image-harness-session')).toHaveTextContent('unauthenticated:none')
    );
    expect(screen.getByTestId('remaining-draft-title')).toBeEmptyDOMElement();
    expect(screen.getByTestId('remaining-image-recovery')).toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole('button', { name: 'Edit after explicit sign-out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unmount image editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-sign in owner one' }));
    await waitFor(() =>
      expect(screen.getByTestId('image-harness-session')).toHaveTextContent('verified:1')
    );
    expect(screen.getByTestId('remaining-draft-title')).toBeEmptyDOMElement();
    expect(screen.getByTestId('remaining-image-recovery')).toBeEmptyDOMElement();
  });
});
