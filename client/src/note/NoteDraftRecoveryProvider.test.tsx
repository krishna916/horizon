import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import { notifySessionUnauthorized, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { NoteDraftRecoveryProvider, useNoteDraftRecovery } from './NoteDraftRecoveryProvider';
import type { NoteDraft } from './noteDraft';
import { userApi } from '@/user/api';
import { publishSessionMarker, SESSION_MARKER_KEY } from '@/user/session/sessionMarker';
import type { NoteImageRecoveryState } from './images/noteImageRecovery';

vi.mock('@/user/api', () => ({
  userApi: {
    getCurrentUser: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  },
}));

const draft: NoteDraft = {
  title: 'Memory only',
  content: { type: 'doc', content: [{ type: 'paragraph' }] },
  tags: [],
};
const draftWithTags: NoteDraft = { ...draft, tags: [{ name: 'Planning' }] };
const tagOnlyDraft: NoteDraft = { title: '', content: null, tags: [{ name: 'Planning' }] };
const imageRecovery: NoteImageRecoveryState = {
  generation: 1,
  noteId: 42,
  stages: [
    {
      id: 'note-image-1-0',
      filename: 'photo.png',
      sizeBytes: 4,
      fileId: null,
      uploadKey: 'upload-key',
      descriptor: {
        originalFilename: 'photo.png',
        declaredContentType: 'image/png',
        expectedSize: 4,
        expectedSha256: 'a'.repeat(64),
      },
      anchor: { from: 1, to: 1, revision: 0 },
      editorDocument: { type: 'doc', content: [{ type: 'paragraph' }] },
    },
  ],
};

function RecoveryProbe() {
  const session = useAuthSession();
  const recovery = useNoteDraftRecovery();
  const available = recovery.peekForVerifiedOwner(1);
  return (
    <div>
      <output data-testid="session">{`${session.phase}:${session.verifiedUserId ?? 'none'}`}</output>
      <output data-testid="check-pending">{String(session.sessionCheckPending)}</output>
      <output data-testid="recovery">{available?.draft.title ?? 'hidden'}</output>
      <output data-testid="recovery-key">{available?.frozenCreateRequest?.key ?? 'none'}</output>
      <output data-testid="recovery-tags">
        {available?.draft.tags?.map((tag) => ('name' in tag ? tag.name : tag.id)).join(',') ??
          'hidden'}
      </output>
      <output data-testid="recovery-images">
        {available?.imageRecovery?.stages.length ?? 'hidden'}
      </output>
      <output data-testid="recovery-frozen-update">
        {available?.frozenUpdateRequest ? 'present' : 'none'}
      </output>
      <button
        type="button"
        onClick={() =>
          recovery.stash(1, '/notes/new', draft, undefined, {
            body: { title: 'Memory only', content: draft.content, tags: [] },
            key: '79c95e5a-c4e8-47f3-a4a0-bbc7fd0c3241',
          })
        }
      >
        Stash
      </button>
      <button type="button" onClick={() => recovery.stash(1, '/notes/new', tagOnlyDraft)}>
        Stash tags only
      </button>
      <button
        type="button"
        onClick={() =>
          recovery.stash(
            1,
            '/notes/42',
            draft,
            { id: 42, version: 8 },
            undefined,
            undefined,
            imageRecovery
          )
        }
      >
        Stash image recovery
      </button>
      <button
        type="button"
        onClick={() =>
          recovery.stash(
            1,
            '/notes/42',
            draftWithTags,
            { id: 42, version: 8 },
            undefined,
            {
              id: 42,
              body: {
                expectedVersion: 8,
                title: 'Memory only',
                content: draft.content,
                tags: [],
              },
              draft: draftWithTags,
              revision: 3,
            },
            imageRecovery
          )
        }
      >
        Stash full update recovery
      </button>
      <button
        type="button"
        onClick={() =>
          recovery.stash(
            1,
            '/notes/new',
            draftWithTags,
            undefined,
            {
              body: { title: 'Memory only', content: draft.content, tags: [] },
              key: '79c95e5a-c4e8-47f3-a4a0-bbc7fd0c3241',
            },
            undefined,
            imageRecovery
          )
        }
      >
        Stash full create recovery
      </button>
      <button type="button" onClick={() => void session.verifySession()}>
        Verify
      </button>
      <button type="button" onClick={session.acceptLocalLogout}>
        Logout
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 1, email: 'one@example.com' })}
      >
        Sign in owner one
      </button>
      <button
        type="button"
        onClick={() => session.acceptLocalAuthentication({ id: 2, email: 'two@example.com' })}
      >
        Sign in owner two
      </button>
    </div>
  );
}

function renderRecovery() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <NoteDraftRecoveryProvider>
          <RecoveryProbe />
        </NoteDraftRecoveryProvider>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
}

describe('NoteDraftRecoveryProvider', () => {
  it('hides an expired draft and restores it only after same-owner verification', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));

    fireEvent.click(screen.getByRole('button', { name: 'Stash' }));
    expect(screen.getByTestId('recovery')).toHaveTextContent('Memory only');
    act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
    await waitFor(() =>
      expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
    );
    expect(screen.getByTestId('recovery')).toHaveTextContent('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    expect(screen.getByTestId('recovery')).toHaveTextContent('Memory only');
    expect(screen.getByTestId('recovery-key')).toHaveTextContent(
      '79c95e5a-c4e8-47f3-a4a0-bbc7fd0c3241'
    );
  });

  it('retains tag-only selections in memory through auth expiry and hides them until the same owner verifies', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));

    fireEvent.click(screen.getByRole('button', { name: 'Stash tags only' }));
    expect(screen.getByTestId('recovery-tags')).toHaveTextContent('Planning');
    act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
    await waitFor(() => expect(screen.getByTestId('recovery-tags')).toHaveTextContent('hidden'));

    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    expect(screen.getByTestId('recovery-tags')).toHaveTextContent('Planning');
  });

  it('retains safe image recovery metadata only for the same verified owner', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));

    fireEvent.click(screen.getByRole('button', { name: 'Stash image recovery' }));
    expect(screen.getByTestId('recovery-images')).toHaveTextContent('1');
    act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
    await waitFor(() => expect(screen.getByTestId('recovery-images')).toHaveTextContent('hidden'));

    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    expect(screen.getByTestId('recovery-images')).toHaveTextContent('1');
  });

  it('discards memory after explicit logout', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Stash tags only' }));

    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));

    await waitFor(() => expect(screen.getByTestId('recovery')).toHaveTextContent('hidden'));
    expect(screen.getByTestId('recovery-tags')).toHaveTextContent('hidden');
    expect(screen.getByTestId('recovery-images')).toHaveTextContent('hidden');
  });

  it('discards memory when a different owner is verified', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 2, email: 'two@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Stash tags only' }));

    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:2'));
    expect(screen.getByTestId('recovery')).toHaveTextContent('hidden');
    expect(screen.getByTestId('recovery-tags')).toHaveTextContent('hidden');
    expect(screen.getByTestId('recovery-images')).toHaveTextContent('hidden');
  });

  it('discards memory on an explicit cross-tab logout marker', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Stash' }));
    const marker = publishSessionMarker('logout');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker })
      );
    });

    await waitFor(() => expect(screen.getByTestId('recovery')).toHaveTextContent('hidden'));
    await waitFor(() =>
      expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
    );
  });

  it.each([
    { trigger: 'quiet check 401', nextOwner: 1, expectedOwner: 'same', frozenKind: 'create' },
    { trigger: 'quiet check 401', nextOwner: 2, expectedOwner: 'different', frozenKind: 'create' },
    {
      trigger: 'request 401 during quiet check',
      nextOwner: 1,
      expectedOwner: 'same',
      frozenKind: 'create',
    },
    {
      trigger: 'request 401 during quiet check',
      nextOwner: 2,
      expectedOwner: 'different',
      frozenKind: 'create',
    },
    { trigger: 'quiet check 401', nextOwner: 1, expectedOwner: 'same', frozenKind: 'update' },
    { trigger: 'quiet check 401', nextOwner: 2, expectedOwner: 'different', frozenKind: 'update' },
    {
      trigger: 'request 401 during quiet check',
      nextOwner: 1,
      expectedOwner: 'same',
      frozenKind: 'update',
    },
    {
      trigger: 'request 401 during quiet check',
      nextOwner: 2,
      expectedOwner: 'different',
      frozenKind: 'update',
    },
  ] as const)(
    'keeps full Note recovery after a $trigger only for the $expectedOwner owner',
    async ({ trigger, nextOwner, frozenKind }) => {
      let resolveCheck!: (value: Awaited<ReturnType<typeof userApi.getCurrentUser>>) => void;
      const check = new Promise<Awaited<ReturnType<typeof userApi.getCurrentUser>>>((resolve) => {
        resolveCheck = resolve;
      });
      vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
        data: { id: 1, email: 'one@example.com' },
      } as never);
      if (trigger === 'quiet check 401') {
        vi.mocked(userApi.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
      } else {
        vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(check);
      }
      renderRecovery();
      await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
      fireEvent.click(
        screen.getByRole('button', {
          name:
            frozenKind === 'create' ? 'Stash full create recovery' : 'Stash full update recovery',
        })
      );
      expect(screen.getByTestId('recovery-tags')).toHaveTextContent('Planning');
      expect(screen.getByTestId('recovery-images')).toHaveTextContent('1');
      expect(screen.getByTestId('recovery-frozen-update')).toHaveTextContent(
        frozenKind === 'update' ? 'present' : 'none'
      );
      expect(screen.getByTestId('recovery-key')).toHaveTextContent(
        frozenKind === 'create' ? '79c95e5a-c4e8-47f3-a4a0-bbc7fd0c3241' : 'none'
      );

      act(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
      if (trigger === 'request 401 during quiet check') {
        await waitFor(() => expect(screen.getByTestId('check-pending')).toHaveTextContent('true'));
        act(() => notifySessionUnauthorized(getCurrentSessionEpoch()));
        await act(async () => {
          resolveCheck({ data: { id: 1, email: 'one@example.com' } } as never);
        });
      }
      await waitFor(() =>
        expect(screen.getByTestId('session')).toHaveTextContent('unauthenticated:none')
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: nextOwner === 1 ? 'Sign in owner one' : 'Sign in owner two',
        })
      );
      await waitFor(() =>
        expect(screen.getByTestId('session')).toHaveTextContent(`verified:${nextOwner}`)
      );
      if (nextOwner === 1) {
        expect(screen.getByTestId('recovery')).toHaveTextContent('Memory only');
        expect(screen.getByTestId('recovery-tags')).toHaveTextContent('Planning');
        expect(screen.getByTestId('recovery-images')).toHaveTextContent('1');
        if (frozenKind === 'create') {
          expect(screen.getByTestId('recovery-key')).toHaveTextContent(
            '79c95e5a-c4e8-47f3-a4a0-bbc7fd0c3241'
          );
          expect(screen.getByTestId('recovery-frozen-update')).toHaveTextContent('none');
        } else {
          expect(screen.getByTestId('recovery-key')).toHaveTextContent('none');
          expect(screen.getByTestId('recovery-frozen-update')).toHaveTextContent('present');
        }
      } else {
        expect(screen.getByTestId('recovery')).toHaveTextContent('hidden');
        expect(screen.getByTestId('recovery-tags')).toHaveTextContent('hidden');
        expect(screen.getByTestId('recovery-images')).toHaveTextContent('hidden');
        expect(screen.getByTestId('recovery-frozen-update')).toHaveTextContent('none');
        fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one' }));
        await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
        expect(screen.getByTestId('recovery')).toHaveTextContent('hidden');
      }
    }
  );

  it('discards full Note recovery on explicit sign-out before the same user signs in again', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderRecovery();
    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    fireEvent.click(screen.getByRole('button', { name: 'Stash full update recovery' }));

    fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
    await waitFor(() => expect(screen.getByTestId('recovery')).toHaveTextContent('hidden'));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in owner one' }));

    await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('verified:1'));
    expect(screen.getByTestId('recovery')).toHaveTextContent('hidden');
    expect(screen.getByTestId('recovery-images')).toHaveTextContent('hidden');
  });
});
