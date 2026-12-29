import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import { RichTextEditor } from '@/components/rich-text/RichTextEditor';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '@/user/api';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import { SESSION_MARKER_KEY } from '@/user/session/sessionMarker';
import { NoteDraftRecoveryProvider } from './NoteDraftRecoveryProvider';
import { NoteSaveCoordinator } from './NoteSaveCoordinator';
import { noteApi } from './api';
import { noteAttachmentApi } from './attachments/attachmentApi';
import { useNoteAutosave } from './useNoteAutosave';
import type { NoteDraft } from './noteDraft';
import type { NoteDetail } from './types';

vi.mock('@/user/api', () => ({
  userApi: { getCurrentUser: vi.fn(), login: vi.fn(), register: vi.fn(), logout: vi.fn() },
}));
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
  },
}));
vi.mock('./images/noteImageApi', () => ({
  noteImageApi: {
    policy: vi.fn(),
    prepare: vi.fn(),
    transfer: vi.fn(),
    finalize: vi.fn(),
    remove: vi.fn(),
  },
}));

const owner = { id: 1, email: 'one@example.com' };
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

function documentWithText(text: string): RichTextDocument {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

const initial: NoteDetail = {
  id: 7,
  title: 'Server title',
  content: documentWithText('Server body'),
  tags: [],
  version: 2,
  inbox: false,
  attachmentCount: 0,
  imageCount: 0,
  archivedAt: null,
  createdAt: '2026-11-09T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
};

function SessionDiscardEditor({ note }: { readonly note: NoteDetail | null }) {
  const session = useAuthSession();
  const [draft] = useState<NoteDraft>(() => ({
    title: note?.title ?? '',
    content: note?.content ?? null,
    tags: note?.tags.map(({ id }) => ({ id })) ?? [],
  }));
  const autosave = useNoteAutosave({
    ownerId: 1,
    initialNote: note,
    initialDraft: draft,
    editorRoute: note ? `/notes/${note.id}` : '/notes/new',
    onCreated: vi.fn(),
  });

  return (
    <div>
      <output data-testid="phase">{`${session.phase}:${autosave.snapshot.phase}`}</output>
      <label>
        Note title
        <input
          aria-label="Note title"
          value={autosave.snapshot.draft.title}
          onChange={(event) =>
            autosave.edit({ ...autosave.snapshot.draft, title: event.currentTarget.value })
          }
        />
      </label>
      <RichTextEditor
        ariaLabel="Note body"
        value={autosave.snapshot.draft.content}
        externalReplacementKey={autosave.snapshot.replacementRevision}
        onChange={(content) => autosave.edit({ ...autosave.snapshot.draft, content })}
      />
      <output data-testid="tags">
        {autosave.snapshot.draft.tags
          ?.map((tag) => ('name' in tag ? tag.name : tag.id))
          .join(',') ?? ''}
      </output>
      <button
        type="button"
        onClick={() =>
          autosave.edit({ ...autosave.snapshot.draft, tags: [{ name: 'Private tag' }] })
        }
      >
        Add private tag
      </button>
      <button type="button" onClick={() => void autosave.flush()}>
        Flush
      </button>
    </div>
  );
}

function renderEditor(note: NoteDetail | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <NoteDraftRecoveryProvider>{children}</NoteDraftRecoveryProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return render(<SessionDiscardEditor note={note} />, { wrapper });
}

function dispatchSessionMarker(marker: string) {
  localStorage.setItem(SESSION_MARKER_KEY, marker);
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker }));
}

async function returnAsSameOwner(flow: 'paired-markers' | 'failed-check') {
  if (flow === 'paired-markers') {
    const verification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(verification.promise);
    act(() => {
      dispatchSessionMarker('logout:paired-rich-editor');
      dispatchSessionMarker('change:paired-rich-editor');
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => verification.resolve({ data: owner } as never));
  } else {
    vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
    act(() => dispatchSessionMarker('logout:failed-rich-editor-check'));
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent(/^retryable-error:/));
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({ data: owner } as never);
    act(() => dispatchSessionMarker('change:after-rich-editor-check'));
  }
  await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent(/^verified:/));
}

function pasteText(editor: HTMLElement, text: string) {
  fireEvent.focus(editor);
  fireEvent.keyDown(editor, { key: 'a', code: 'KeyA', ctrlKey: true });
  fireEvent.paste(editor, {
    clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') },
  });
}

function makeCoordinator(
  options: {
    readonly get?: () => Promise<NoteDetail>;
    readonly update?: ConstructorParameters<typeof NoteSaveCoordinator>[0]['transport']['update'];
  } = {}
) {
  const defaultUpdate: ConstructorParameters<
    typeof NoteSaveCoordinator
  >[0]['transport']['update'] = async (_id, body) => ({
    ...initial,
    title: body.title,
    content: body.content,
    version: 3,
  });
  const update = vi.fn(options.update ?? defaultUpdate);
  const coordinator = new NoteSaveCoordinator({
    initialNote: initial,
    initialDraft: {
      title: initial.title ?? '',
      content: initial.content,
      tags: [],
    },
    transport: {
      create: async () => initial,
      update,
      get: options.get ?? (async () => initial),
    },
    canDispatch: () => true,
    isCurrentSessionConfirmed: () => true,
    onChange: vi.fn(),
  });
  return { coordinator, update };
}

afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe('Note session discard with the real rich text editor', () => {
  it.each([
    { flow: 'paired-markers' as const, noteKind: 'existing' as const },
    { flow: 'paired-markers' as const, noteKind: 'new' as const },
    { flow: 'failed-check' as const, noteKind: 'existing' as const },
    { flow: 'failed-check' as const, noteKind: 'new' as const },
  ])('$flow resets $noteKind content before accepting fresh typing', async ({ flow, noteKind }) => {
    const note: NoteDetail | null =
      noteKind === 'existing' ? { ...initial, tags: [{ id: 9, name: 'Server tag' }] } : null;
    const created: NoteDetail = {
      ...initial,
      id: 8,
      title: 'Fresh title',
      content: documentWithText('Fresh body'),
      version: 1,
    };
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({ data: owner } as never);
    vi.mocked(noteAttachmentApi.list).mockResolvedValue(response({ items: [] }));
    vi.mocked(noteApi.get).mockResolvedValue(response(note ?? initial));
    vi.mocked(noteApi.update).mockImplementation(async (_id, body) =>
      response({ ...(note ?? initial), title: body.title, content: body.content, version: 3 })
    );
    vi.mocked(noteApi.create).mockResolvedValue(response(created));

    renderEditor(note);
    await waitFor(() => expect(screen.getByTestId('phase')).toHaveTextContent('verified:saved'));
    const title = screen.getByRole('textbox', { name: 'Note title' });
    const body = screen.getByRole('textbox', { name: 'Note body editor' });
    fireEvent.change(title, { target: { value: 'Old private title' } });
    pasteText(body, 'Old private body');
    fireEvent.click(screen.getByRole('button', { name: 'Add private tag' }));
    expect(title).toHaveValue('Old private title');
    expect(body).toHaveTextContent('Old private body');
    expect(screen.getByTestId('tags')).toHaveTextContent('Private tag');

    await returnAsSameOwner(flow);

    expect(title).toHaveValue(note?.title ?? '');
    expect(body.textContent).toBe(note?.content ? 'Server body' : '');
    expect(screen.getByTestId('tags').textContent).toBe(note?.tags[0]?.id.toString() ?? '');

    fireEvent.change(title, { target: { value: 'Fresh title' } });
    pasteText(body, 'Fresh body');
    expect(title).toHaveValue('Fresh title');
    expect(body).toHaveTextContent('Fresh body');
    fireEvent.click(screen.getByRole('button', { name: 'Flush' }));

    if (note) {
      await waitFor(() => expect(noteApi.update).toHaveBeenCalledTimes(1));
      expect(noteApi.update).toHaveBeenCalledWith(
        note.id,
        expect.objectContaining({
          title: 'Fresh title',
          content: documentWithText('Fresh body'),
          tags: [{ id: 9 }],
        })
      );
    } else {
      await waitFor(() => expect(noteApi.create).toHaveBeenCalledTimes(1));
      expect(noteApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Fresh title',
          content: documentWithText('Fresh body'),
          tags: [],
        }),
        expect.any(String)
      );
    }
  });
});

describe('Note save coordinator session discard', () => {
  it.each([
    { flow: 'paired-markers' as const, kind: 'finalize' as const, image: false },
    { flow: 'paired-markers' as const, kind: 'remove' as const, image: false },
    { flow: 'paired-markers' as const, kind: 'image-finalize' as const, image: true },
    { flow: 'paired-markers' as const, kind: 'image-remove' as const, image: true },
    { flow: 'failed-check' as const, kind: 'finalize' as const, image: false },
    { flow: 'failed-check' as const, kind: 'remove' as const, image: false },
    { flow: 'failed-check' as const, kind: 'image-finalize' as const, image: true },
    { flow: 'failed-check' as const, kind: 'image-remove' as const, image: true },
  ])('$flow clears a stale $kind hold without releasing a newer one', async ({ kind, image }) => {
    const { coordinator, update } = makeCoordinator();
    const firstOwner = {
      id: `${kind}-old`,
      kind,
      noteId: initial.id,
      ...(kind === 'image-finalize' || kind === 'image-remove' ? {} : { fileId: 'old-file' }),
      generation: 1,
    } as const;
    const nextOwner = { ...firstOwner, id: `${kind}-new`, generation: 2 };
    const prepare = image
      ? coordinator.prepareImageMutation.bind(coordinator)
      : coordinator.prepareAttachmentMutation.bind(coordinator);
    const firstTarget = await prepare(firstOwner as never);
    expect(firstTarget).toEqual({ id: initial.id, version: initial.version });

    coordinator.discardLocalChanges();
    expect(coordinator.snapshot().attachmentMutationBusy).toBe(false);
    expect(coordinator.snapshot().imageMutationBusy).toBe(false);
    expect(coordinator.snapshot().imageMutationConflictNeedsServer).toBe(false);

    await coordinator.resume();
    const nextTarget = await prepare(nextOwner as never);
    expect(nextTarget).toEqual({ id: initial.id, version: initial.version });
    const lateNote = { ...initial, version: 3, title: 'Late old mutation' };
    const lateResponse = deferred<NoteDetail>();
    const lateCompletion = lateResponse.promise.then((note) =>
      image
        ? coordinator.completeImageMutation(note, 3, 2, initial.content, firstOwner as never)
        : coordinator.completeAttachmentMutation(note, firstOwner as never)
    );
    lateResponse.resolve(lateNote);
    const lateAccepted = await lateCompletion;
    expect(lateAccepted).toBe(false);
    expect(coordinator.snapshot().attachmentMutationBusy).toBe(true);
    expect(coordinator.snapshot().draft.title).toBe(initial.title);

    if (image) coordinator.cancelImageMutation(nextOwner as never);
    else coordinator.cancelAttachmentMutation(nextOwner as never);
    coordinator.edit({ title: 'Fresh title', content: documentWithText('Fresh body'), tags: [] });
    await coordinator.flush();
    expect(update).toHaveBeenCalledTimes(1);
    expect(coordinator.snapshot().draft).toMatchObject({
      title: 'Fresh title',
      content: documentWithText('Fresh body'),
    });
  });

  it.each(['paired-markers', 'failed-check'] as const)(
    '%s ignores an applied save response and enters the normal conflict state',
    async () => {
      const oldSave = deferred<NoteDetail>();
      const latest = { ...initial, title: 'Old save applied', version: 3 };
      const { coordinator, update } = makeCoordinator({
        update: vi.fn(() => oldSave.promise),
        get: async () => latest,
      });
      coordinator.edit({ title: 'Old local edit', content: initial.content, tags: [] });
      const saving = coordinator.flush();
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));

      coordinator.discardLocalChanges();
      oldSave.resolve(latest);
      await act(async () => saving);
      await coordinator.resume();

      expect(coordinator.snapshot().phase).toBe('conflict');
      expect(coordinator.snapshot().draft.title).toBe(initial.title);
      expect(update).toHaveBeenCalledTimes(1);
      coordinator.edit({ title: 'Fresh title', content: initial.content, tags: [] });
      await coordinator.flush();
      expect(update).toHaveBeenCalledTimes(1);
      expect(coordinator.snapshot().draft.title).toBe('Fresh title');
    }
  );

  it('ignores a failed version refresh that settles after the session is discarded', async () => {
    const oldRefresh = deferred<NoteDetail>();
    const get = vi.fn<() => Promise<NoteDetail>>().mockReturnValueOnce(oldRefresh.promise);
    const { coordinator } = makeCoordinator({ get });
    coordinator.pause();

    const oldResume = coordinator.resume();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    coordinator.discardLocalChanges();
    get.mockResolvedValueOnce(initial);
    await coordinator.resume();
    expect(coordinator.snapshot().phase).toBe('saved');

    oldRefresh.reject(new Error('old session refresh failed'));
    await oldResume;
    expect(coordinator.snapshot().phase).toBe('saved');
    expect(coordinator.snapshot().draft.title).toBe(initial.title);
  });

  it.each([
    { flow: 'paired-markers' as const, image: false },
    { flow: 'paired-markers' as const, image: true },
    { flow: 'failed-check' as const, image: false },
    { flow: 'failed-check' as const, image: true },
  ])('$flow treats an applied old $image finalize as a conflict', async ({ image }) => {
    const latest = { ...initial, title: 'Old finalize applied', version: 3 };
    const { coordinator } = makeCoordinator({ get: async () => latest });
    const mutationOwner = image
      ? { id: 'old-image-finalize', kind: 'image-finalize', noteId: initial.id, generation: 1 }
      : {
          id: 'old-file-finalize',
          kind: 'finalize',
          noteId: initial.id,
          fileId: 'old-file',
          generation: 1,
        };
    const target = image
      ? await coordinator.prepareImageMutation(mutationOwner as never)
      : await coordinator.prepareAttachmentMutation(mutationOwner as never);
    expect(target?.version).toBe(initial.version);

    coordinator.discardLocalChanges();
    const lateAccepted = image
      ? coordinator.completeImageMutation(latest, 3, 2, initial.content, mutationOwner as never)
      : coordinator.completeAttachmentMutation(latest, mutationOwner as never);
    expect(lateAccepted).toBe(false);
    await coordinator.resume();

    expect(coordinator.snapshot().phase).toBe('conflict');
    expect(coordinator.snapshot().draft.title).toBe(initial.title);
  });

  it('invalidates lifecycle holds and ignores an older completion after a new hold starts', async () => {
    const { coordinator } = makeCoordinator();
    const oldTarget = await coordinator.prepareLifecycleMutation();
    expect(oldTarget).not.toBeNull();
    coordinator.discardLocalChanges();
    expect(coordinator.snapshot().lifecycleBusy).toBe(false);

    await coordinator.resume();
    const newTarget = await coordinator.prepareLifecycleMutation();
    expect(newTarget).not.toBeNull();
    coordinator.completeLifecycleMutation(
      { ...initial, title: 'Late lifecycle result', version: 3 },
      oldTarget!
    );
    expect(coordinator.snapshot().lifecycleBusy).toBe(true);
    expect(coordinator.snapshot().draft.title).toBe(initial.title);
    coordinator.completeLifecycleMutation(initial, newTarget!);
    expect(coordinator.snapshot().lifecycleBusy).toBe(false);
  });

  it('does not let a discarded lifecycle preparation clear a newer lifecycle hold', async () => {
    const oldSave = deferred<NoteDetail>();
    const { coordinator, update } = makeCoordinator({ update: vi.fn(() => oldSave.promise) });
    coordinator.edit({ title: 'Old local edit', content: initial.content, tags: [] });
    const saving = coordinator.flush();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const oldPreparation = coordinator.prepareLifecycleMutation();
    expect(coordinator.snapshot().lifecycleBusy).toBe(true);

    coordinator.discardLocalChanges();
    expect(coordinator.snapshot().lifecycleBusy).toBe(false);
    await coordinator.resume();
    const newPreparation = coordinator.prepareLifecycleMutation();
    expect(coordinator.snapshot().lifecycleBusy).toBe(true);
    oldSave.resolve({ ...initial, title: 'Old save applied', version: 3 });
    await saving;
    await expect(oldPreparation).resolves.toBeNull();
    const newTarget = await newPreparation;
    expect(newTarget).toEqual({ id: initial.id, version: initial.version });
    coordinator.completeLifecycleMutation(initial, newTarget!);
    expect(coordinator.snapshot().lifecycleBusy).toBe(false);
  });

  it('clears a navigation hold when the local session is discarded', async () => {
    const { coordinator, update } = makeCoordinator();
    coordinator.holdQueuedWritesForNavigation();
    coordinator.discardLocalChanges();
    await coordinator.resume();
    coordinator.edit({ title: 'Fresh title', content: initial.content, tags: [] });
    await coordinator.flush();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('does not let an old conflict request clear a newer resolution state', async () => {
    const oldFetch = deferred<NoteDetail>();
    const newFetch = deferred<NoteDetail>();
    const latest = { ...initial, title: 'Remote edit', version: 3 };
    const get = vi
      .fn<() => Promise<NoteDetail>>()
      .mockResolvedValueOnce(latest)
      .mockReturnValueOnce(oldFetch.promise)
      .mockResolvedValueOnce(latest)
      .mockReturnValueOnce(newFetch.promise);
    const { coordinator } = makeCoordinator({ get });
    coordinator.pause();
    await coordinator.resume();
    expect(coordinator.snapshot().phase).toBe('conflict');

    const oldResolution = coordinator.resolveConflict('load-server');
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    coordinator.discardLocalChanges();
    await coordinator.resume();
    expect(coordinator.snapshot().phase).toBe('conflict');
    const newResolution = coordinator.resolveConflict('load-server');
    await waitFor(() => expect(get).toHaveBeenCalledTimes(4));

    oldFetch.resolve(latest);
    await oldResolution;
    expect(coordinator.snapshot().resolvingConflict).toBe(true);
    newFetch.resolve(latest);
    await newResolution;
    expect(coordinator.snapshot().resolvingConflict).toBe(false);
    expect(coordinator.snapshot().draft.title).toBe('Remote edit');
  });
});
