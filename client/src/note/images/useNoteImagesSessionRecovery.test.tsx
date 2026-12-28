import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import { userApi } from '@/user/api';
import { getCurrentSessionEpoch, notifySessionUnauthorized } from '@/user/session/sessionRuntime';
import { NoteDraftRecoveryProvider, useNoteDraftRecovery } from '../NoteDraftRecoveryProvider';
import { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import { NoteSaveCoordinator } from '../NoteSaveCoordinator';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { NoteDraft } from '../noteDraft';
import type { NoteDetail } from '../types';
import type { NoteImageRecoveryState } from './noteImageRecovery';
import { noteImageApi } from './noteImageApi';
import { useNoteImages } from './useNoteImages';
import type { NoteImageEditorAdapter } from './noteImageMechanics';

vi.mock('@/user/api', () => ({
  userApi: { getCurrentUser: vi.fn(), login: vi.fn(), register: vi.fn(), logout: vi.fn() },
}));

vi.mock('./noteImageApi', () => ({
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const existingNote: NoteDetail = {
  id: 42,
  title: 'Recovery note',
  content: { type: 'doc', content: [{ type: 'paragraph' }] },
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version: 4,
  inbox: false,
  archivedAt: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
};

const initialDraft: NoteDraft = {
  title: 'Recovery note',
  content: existingNote.content,
  tags: [],
};

function createRecoveryAdapter() {
  let document = existingNote.content as RichTextDocument;
  const result = {
    getDocument: () => document,
    captureAnchor: () => ({ from: 1, to: 1, revision: 0 }),
    resolveAnchor: () => 1,
    insertPlaceholder: vi.fn(),
    removePlaceholder: vi.fn(),
    updatePlaceholder: vi.fn(),
    buildInsertionCandidate: (_id: string, fileId: string) => ({
      type: 'doc',
      content: [
        ...((existingNote.content as RichTextDocument).content as unknown[]),
        { type: 'image', attrs: { fileId } },
      ],
    }),
    isCurrentRemovalCandidate: () => false,
    applyCommittedInsertion: (
      _id: string,
      _fileId: string,
      _revision: number,
      _original: unknown,
      _proposed: unknown,
      committed: typeof document | null
    ) => {
      if (committed) document = committed;
      return 'applied';
    },
    applyConfirmedDocument: () => 'invalid',
    applyAuthoritativeDocument: () => 'invalid',
  } as unknown as NoteImageEditorAdapter;
  return result;
}

function recoveredImages(...ids: string[]): NoteImageRecoveryState {
  return {
    generation: 1,
    noteId: existingNote.id,
    stages: ids.map((id) => ({
      id,
      filename: `${id}.png`,
      sizeBytes: 5,
      fileId: `file-${id}`,
      uploadKey: `upload-${id}`,
      descriptor: null,
      anchor: { from: 1, to: 1, revision: 0 },
      editorDocument: existingNote.content!,
    })),
  };
}

function uploadSnapshot(fileId: string, lifecycle: 'PREPARED' | 'VERIFIED' = 'VERIFIED') {
  return { fileId, lifecycle, expiresAt: null, attachedAt: null, removedAt: null };
}

function ImageRecoveryProbe({
  onRecoverySnapshot,
  initialRecovery,
}: {
  onRecoverySnapshot: ReturnType<typeof vi.fn>;
  initialRecovery?: NoteImageRecoveryState;
}) {
  const session = useAuthSession();
  const recovery = useNoteDraftRecovery();
  const [saveLane] = useState(
    () =>
      new NoteSaveCoordinator({
        initialDraft,
        initialNote: existingNote,
        transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
        onChange: vi.fn(),
      })
  );
  const [uploadQueue] = useState(() => new NoteFileUploadQueue());
  const [editorAdapter] = useState(createRecoveryAdapter);
  const images = useNoteImages({
    ownerId: 1,
    saveLane,
    saveSnapshot: saveLane.snapshot(),
    uploadQueue,
    recovery: initialRecovery,
    onRecoverySnapshot,
  });
  const available = recovery.peekForVerifiedOwner(1);

  return (
    <div>
      <output data-testid="session">{`${session.phase}:${session.verifiedUserId ?? 'none'}`}</output>
      <output data-testid="recovered-images">{available?.imageRecovery?.stages.length ?? 0}</output>
      <output data-testid="image-entries">{JSON.stringify(images.entries)}</output>
      <button type="button" onClick={() => images.noteImages.onEditorReady(editorAdapter)}>
        Ready image editor
      </button>
      <button
        type="button"
        onClick={() =>
          images.noteImages.onImageFiles?.(
            [new File(['image'], 'photo.png', { type: 'image/png' })],
            1,
            editorAdapter
          )
        }
      >
        Add image
      </button>
      <button type="button" onClick={() => void session.verifySession()}>
        Reverify session
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 1, email: 'one@example.com' })}
      >
        Sign in owner one
      </button>
      <button
        type="button"
        onClick={() =>
          images.noteImages.onImageFiles?.(
            [
              new File(['first'], 'first.png', { type: 'image/png' }),
              new File(['second'], 'second.png', { type: 'image/png' }),
            ],
            1,
            editorAdapter
          )
        }
      >
        Add two images
      </button>
      <button type="button" onClick={session.acceptLocalLogout}>
        Sign out
      </button>
    </div>
  );
}

function renderImageRecovery(
  onRecoverySnapshot: ReturnType<typeof vi.fn>,
  initialRecovery?: NoteImageRecoveryState
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <NoteDraftRecoveryProvider>{children}</NoteDraftRecoveryProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return render(
    <ImageRecoveryProbe
      onRecoverySnapshot={onRecoverySnapshot}
      initialRecovery={initialRecovery}
    />,
    { wrapper }
  );
}

describe('useNoteImages session recovery', () => {
  afterEach(() => vi.resetAllMocks());

  it.each(['quiet check 401', 'request 401 during quiet check'])(
    'publishes current image recovery when the session ends from a %s',
    async (trigger) => {
      const quietCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      const policy = deferred<Awaited<ReturnType<typeof noteImageApi.policy>>>();
      const onRecoverySnapshot = vi.fn();
      vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
        data: { id: 1, email: 'one@example.com' },
      } as never);
      if (trigger === 'quiet check 401') {
        vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
      } else {
        vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(quietCheck.promise);
      }
      vi.mocked(noteImageApi.policy).mockReturnValueOnce(policy.promise);

      renderImageRecovery(onRecoverySnapshot);
      await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
      fireEvent.click(screen.getByRole('button', { name: 'Ready image editor' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
      await waitFor(() => expect(noteImageApi.policy).toHaveBeenCalledOnce());
      await waitFor(() => expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1));
      const previousCaptureCount = onRecoverySnapshot.mock.calls.length;

      act(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
      if (trigger === 'request 401 during quiet check') {
        await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
        act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
      }

      await waitFor(() =>
        expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
      );
      await waitFor(() =>
        expect(onRecoverySnapshot.mock.calls.length).toBeGreaterThan(previousCaptureCount)
      );
      expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1);

      policy.resolve({ data: { maxFileSizeBytes: 10_000, supportedFormats: ['PNG'] } } as never);
      if (trigger === 'request 401 during quiet check') {
        quietCheck.resolve({ data: { id: 1, email: 'one@example.com' } } as never);
      }
    }
  );

  it('clears image recovery on explicit sign-out', async () => {
    const policy = deferred<Awaited<ReturnType<typeof noteImageApi.policy>>>();
    const onRecoverySnapshot = vi.fn();
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 1, email: 'one@example.com' },
    } as never);
    vi.mocked(noteImageApi.policy).mockReturnValueOnce(policy.promise);

    renderImageRecovery(onRecoverySnapshot);
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Ready image editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    await waitFor(() => expect(noteImageApi.policy).toHaveBeenCalledOnce());
    await waitFor(() => expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() =>
      expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
    );
    await waitFor(() => expect(onRecoverySnapshot.mock.lastCall?.[0]).toBeUndefined());
  });

  it('does not republish or restore a completed image after the session ends', async () => {
    const onRecoverySnapshot = vi.fn();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockRejectedValueOnce({ response: { status: 401 } });
    vi.mocked(noteImageApi.inspect).mockResolvedValue({
      data: uploadSnapshot('file-image-a'),
    } as never);
    vi.mocked(noteImageApi.finalize).mockImplementation(
      async (_noteId, _fileId, _key, version, content) =>
        ({
          data: {
            committedVersion: version + 1,
            note: { ...existingNote, version: version + 1, content },
          },
        }) as never
    );

    renderImageRecovery(onRecoverySnapshot, recoveredImages('image-a'));
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Ready image editor' }));
    await waitFor(() => expect(noteImageApi.inspect).toHaveBeenCalledOnce());
    await waitFor(() => expect(noteImageApi.finalize).toHaveBeenCalledOnce());
    await waitFor(() => expect(onRecoverySnapshot.mock.lastCall?.[0]).toBeUndefined());

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
    );
    expect(onRecoverySnapshot.mock.lastCall?.[0]).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one' }));
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    expect(noteImageApi.finalize).toHaveBeenCalledOnce();
  });

  it.each(['verifying', 'retryable-error'] as const)(
    'keeps unfinished image recovery through verified to %s to unauthenticated',
    async (intermediatePhase) => {
      const onRecoverySnapshot = vi.fn();
      const firstVerification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      const failedVerification = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
      vi.mocked(userApi.getCurrentUser)
        .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
        .mockReturnValueOnce(firstVerification.promise)
        .mockReturnValueOnce(failedVerification.promise);
      const policy = deferred<Awaited<ReturnType<typeof noteImageApi.policy>>>();
      vi.mocked(noteImageApi.policy).mockReturnValueOnce(policy.promise);

      renderImageRecovery(onRecoverySnapshot);
      await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
      fireEvent.click(screen.getByRole('button', { name: 'Ready image editor' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
      await waitFor(() => expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: 'Reverify session' }));
      await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByTestId('session')).toHaveTextContent('verifying:none')
      );
      if (intermediatePhase === 'retryable-error') {
        await act(async () => firstVerification.reject(new Error('temporary outage')));
        await waitFor(() =>
          expect(screen.getByTestId('session')).toHaveTextContent('retryable-error:none')
        );
        fireEvent.click(screen.getByRole('button', { name: 'Reverify session' }));
        await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(3));
      }
      await act(async () =>
        (intermediatePhase === 'verifying' ? firstVerification : failedVerification).reject({
          response: { status: 401 },
        })
      );
      await waitFor(() =>
        expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
      );
      expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1);
      expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages[0]?.filename).toBe('photo.png');

      policy.resolve({ data: { maxFileSizeBytes: 10_000, supportedFormats: ['PNG'] } } as never);
    }
  );

  it('keeps only the unfinished image when another recovered image finishes', async () => {
    const onRecoverySnapshot = vi.fn();
    const secondTransfer = deferred<Awaited<ReturnType<typeof noteImageApi.transfer>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as never)
      .mockRejectedValueOnce({ response: { status: 401 } });
    vi.mocked(noteImageApi.policy).mockResolvedValue({
      data: { maxFileSizeBytes: 10_000, supportedFormats: ['PNG'] },
    } as never);
    vi.mocked(noteImageApi.prepare)
      .mockResolvedValueOnce({ data: uploadSnapshot('file-first', 'PREPARED') } as never)
      .mockResolvedValueOnce({ data: uploadSnapshot('file-second', 'PREPARED') } as never);
    vi.mocked(noteImageApi.transfer)
      .mockResolvedValueOnce({
        data: { disposition: 'VERIFIED', upload: uploadSnapshot('file-first') },
      } as never)
      .mockReturnValueOnce(secondTransfer.promise);
    vi.mocked(noteImageApi.finalize).mockImplementation(
      async (_noteId, _fileId, _key, version, content) =>
        ({
          data: {
            committedVersion: version + 1,
            note: { ...existingNote, version: version + 1, content },
          },
        }) as never
    );

    renderImageRecovery(onRecoverySnapshot);
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Ready image editor' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add two images' }));
    await waitFor(() => expect(noteImageApi.finalize).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        onRecoverySnapshot.mock.lastCall?.[0]?.stages.map((stage: { id: string }) => stage.id)
      ).toEqual([expect.any(String)])
    );

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
    );
    expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages).toHaveLength(1);
    expect(onRecoverySnapshot.mock.lastCall?.[0]?.stages[0]?.filename).toBe('second.png');

    secondTransfer.resolve({
      data: { disposition: 'VERIFIED', upload: uploadSnapshot('file-second') },
    } as never);
  });
});
