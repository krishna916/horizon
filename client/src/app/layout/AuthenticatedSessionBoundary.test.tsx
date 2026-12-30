import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { userApi } from '@/user/api';
import { PageFocusContext } from '@/lib/PageFocusContext';
import type { PageFocusContextValue } from '@/lib/PageFocusContext';
import { isValidFocusTarget } from '@/lib/focus';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import { SESSION_MARKER_KEY } from '@/user/session/sessionMarker';
import {
  preventPrivateLayerDismissal,
  useSessionPrivatePortal,
} from '@/user/session/SessionPrivatePortalContext';
import { AuthSessionProvider, useAuthSession } from '@/user/session/AuthSessionProvider';
import { AuthenticatedSessionBoundary } from './AuthenticatedSessionBoundary';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
}));

vi.mock('@/user/api', () => ({
  userApi: { getCurrentUser: vi.fn() },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function changeSessionMarker(marker: string) {
  localStorage.setItem(SESSION_MARKER_KEY, marker);
  window.dispatchEvent(new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: marker }));
}

let fullCheckMarker = 0;

function startFullVerification() {
  fullCheckMarker += 1;
  changeSessionMarker(`full-check-${fullCheckMarker}`);
}

function renderBoundary(children: ReactNode, strictMode = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (
    <QueryClientProvider client={queryClient}>
      <AuthSessionProvider>
        <AuthenticatedSessionBoundary>{children}</AuthenticatedSessionBoundary>
      </AuthSessionProvider>
    </QueryClientProvider>
  );
  return render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);
}

beforeEach(() => {
  vi.mocked(userApi.getCurrentUser).mockReset();
  navigate.mockReset();
  localStorage.clear();
  fullCheckMarker = 0;
});

describe('AuthenticatedSessionBoundary', () => {
  it('keeps Task and Note controls usable during a slow return check', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(
      <>
        <input aria-label="Task title" defaultValue="" />
        <textarea aria-label="Note body" defaultValue="" />
      </>
    );
    const taskTitle = (await screen.findByRole('textbox', {
      name: 'Task title',
    })) as HTMLInputElement;
    const noteBody = (await screen.findByRole('textbox', {
      name: 'Note body',
    })) as HTMLTextAreaElement;

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 2000));

    expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert');
    fireEvent.change(taskTitle, { target: { value: 'Keep working on the task' } });
    fireEvent.change(noteBody, { target: { value: 'Keep writing the note' } });
    expect(taskTitle).toHaveValue('Keep working on the task');
    expect(noteBody).toHaveValue('Keep writing the note');

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
  });

  it('leaves focus and selection untouched after a successful return check', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(<input aria-label="Task title" defaultValue="First title" />);
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    title.focus();
    title.setSelectionRange(2, 7);

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert');
    expect(title).toHaveFocus();
    expect(title.selectionStart).toBe(2);
    expect(title.selectionEnd).toBe(7);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    expect(title).toHaveFocus();
    expect(title.selectionStart).toBe(2);
    expect(title.selectionEnd).toBe(7);
  });

  it('captures focus just before a stale refetch removes the focused Note card', async () => {
    const quietCheck = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const notes = vi.fn(async () => [{ id: 40, title: 'First focused note' }]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      ['notes', 1, 'list'],
      [
        { id: 40, title: 'First focused note' },
        { id: 41, title: 'Focused during check' },
      ],
      { updatedAt: Date.now() - 5 * 60 * 1000 - 1 }
    );
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(quietCheck.promise);
    let heading: HTMLHeadingElement | null = null;
    function NotesSurface() {
      const query = useQuery({
        queryKey: ['notes', 1, 'list'],
        queryFn: notes,
        staleTime: 5 * 60 * 1000,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
      });
      return (
        <>
          <h1
            ref={(element) => {
              heading = element;
            }}
            tabIndex={-1}
          >
            Notes page target
          </h1>
          {query.data?.map((note) => (
            <a
              key={note.id}
              href={`/notes/${note.id}`}
              data-note-id={note.id}
              data-session-focus-key="note-card"
            >
              {note.title}
            </a>
          ))}
        </>
      );
    }
    const resolveCurrentTarget = vi.fn(() => heading);
    const pageFocus: PageFocusContextValue = {
      pathname: '/notes',
      pendingArrival: null,
      getNavigationRevision: () => 0,
      resolveCurrentTarget,
      override: () => () => undefined,
      consumeArrival: () => undefined,
    };
    render(
      <PageFocusContext.Provider value={pageFocus}>
        <QueryClientProvider client={queryClient}>
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              <NotesSurface />
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const firstCard = await screen.findByRole('link', { name: 'First focused note' });
    const cardRemovedByRefetch = screen.getByRole('link', { name: 'Focused during check' });
    firstCard.focus();

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    cardRemovedByRefetch.focus();
    expect(cardRemovedByRefetch).toHaveFocus();
    await act(async () =>
      quietCheck.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() => expect(notes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(resolveCurrentTarget).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Notes page target' })).toHaveFocus()
    );
    expect(screen.queryByRole('link', { name: 'Focused during check' })).not.toBeInTheDocument();
  });

  it('hides private content from visual and accessibility navigation while verifying', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(pending.promise);
    renderBoundary(<button>Account A task</button>);

    expect(screen.getByRole('status')).toHaveTextContent(/verifying session/i);
    expect(screen.queryByRole('button', { name: 'Account A task' })).not.toBeInTheDocument();
    expect(screen.getByTestId('private-content')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('private-content')).toHaveAttribute('inert');

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Account A task' })).toBeVisible()
    );
  });

  it('does not add a separate portal host inside private content', async () => {
    vi.mocked(userApi.getCurrentUser).mockResolvedValueOnce({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderBoundary(<button>Task control</button>);
    await screen.findByRole('button', { name: 'Task control' });

    const privateContent = screen.getByTestId('private-content');
    const portalHost = privateContent.querySelector('[data-session-private-portal-host]');
    expect(portalHost).toBeNull();
  });

  it('keeps mounted drafts through same-owner verification and offers retry on failure', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(retry.promise)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);
    function Draft() {
      const [value, setValue] = useState('draft');
      return <button onClick={() => setValue('changed draft')}>{value}</button>;
    }
    renderBoundary(<Draft />);
    fireEvent.click(await screen.findByRole('button', { name: 'draft' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'changed draft' })).toBeVisible()
    );

    act(() => {
      localStorage.setItem(SESSION_MARKER_KEY, 'same-owner');
      window.dispatchEvent(
        new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: 'same-owner' })
      );
    });
    expect(screen.queryByRole('button', { name: 'changed draft' })).not.toBeInTheDocument();
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'changed draft' })).toBeVisible()
    );

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByRole('button', { name: /retry/i })).toBeVisible());
    const retryButton = screen.getByRole('button', { name: /retry/i });
    expect(retryButton.closest('.pointer-events-auto')).not.toBeNull();
    fireEvent.click(retryButton);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'changed draft' })).toBeVisible()
    );
  });

  it('keeps a private dialog reachable from its portal container through session failure', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);

    function PrivateDialog() {
      const { portalContainer, portalContainerReady, privateContentHidden } =
        useSessionPrivatePortal();
      const [open, setOpen] = useState(false);
      const [draft, setDraft] = useState('Private draft');
      return (
        <>
          <Dialog.Root open>
            <Dialog.Content
              aria-label="Task details"
              aria-describedby={undefined}
              data-testid="private-task-dialog"
            >
              <Dialog.Title>Task details</Dialog.Title>
              <label>
                Task draft
                <input value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
              </label>
              <button type="button" onClick={() => setOpen(true)}>
                Open Task prompt
              </button>
            </Dialog.Content>
          </Dialog.Root>
          <Dialog.Root open={open}>
            {portalContainerReady && (
              <Dialog.Portal container={portalContainer ?? undefined}>
                <Dialog.Overlay />
                <Dialog.Content
                  aria-label="Task prompt"
                  aria-describedby={undefined}
                  data-testid="private-session-dialog"
                  onInteractOutside={(event) =>
                    preventPrivateLayerDismissal(event, privateContentHidden)
                  }
                  onPointerDownOutside={(event) =>
                    preventPrivateLayerDismissal(event, privateContentHidden)
                  }
                  onFocusOutside={(event) =>
                    preventPrivateLayerDismissal(event, privateContentHidden)
                  }
                  onEscapeKeyDown={(event) =>
                    preventPrivateLayerDismissal(event, privateContentHidden)
                  }
                >
                  <Dialog.Title>Task prompt</Dialog.Title>
                  <button type="button">Stay here</button>
                </Dialog.Content>
              </Dialog.Portal>
            )}
          </Dialog.Root>
        </>
      );
    }

    renderBoundary(<PrivateDialog />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Task prompt' }));
    const privateContent = screen.getByTestId('private-content');
    const dialog = document.querySelector('[data-testid="private-session-dialog"]');
    expect(dialog).not.toBeNull();
    expect(privateContent.contains(dialog)).toBe(true);
    expect(dialog?.parentElement).toBe(privateContent);
    expect(privateContent.querySelector('[data-session-private-portal-host]')).toBeNull();
    expect(dialog?.closest('[aria-hidden="true"]')).toBeNull();
    const stayHere = screen.getByRole('button', { name: 'Stay here' });
    stayHere.focus();

    act(() => startFullVerification());
    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    expect(privateContent).toHaveAttribute('inert');
    expect(privateContent.contains(dialog)).toBe(true);
    expect(retryButton.closest('.pointer-events-auto')).not.toBeNull();

    fireEvent.keyDown(retryButton, { key: 'Escape', code: 'Escape' });
    expect(document.querySelector('[data-testid="private-session-dialog"]')).toHaveAttribute(
      'data-state',
      'open'
    );
    fireEvent.pointerDown(retryButton, { pointerType: 'mouse' });
    expect(document.querySelector('[data-testid="private-session-dialog"]')).toHaveAttribute(
      'data-state',
      'open'
    );

    fireEvent.click(retryButton);
    await waitFor(() => expect(privateContent).not.toHaveAttribute('inert'));
    expect(document.querySelector('[data-testid="private-session-dialog"]')).toBe(dialog);
    expect(privateContent.querySelector<HTMLInputElement>('input')?.value).toBe('Private draft');
    await waitFor(() => expect(stayHere).toHaveFocus());
  });

  it('restores a focused text selection after a full same-owner verification', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(<input aria-label="Task title" defaultValue="First " />);
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    title.focus();
    title.setSelectionRange(6, 6);

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    expect(document.activeElement).toBe(document.body);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(title).toHaveFocus());
    expect(title.value).toBe('First ');
    expect(title.selectionStart).toBe(6);
    expect(title.selectionEnd).toBe(6);
  });

  it('does not restore a previously focused control when a check starts from body', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(<input aria-label="Task title" defaultValue="First" />);
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    title.focus();
    title.blur();
    expect(document.activeElement).toBe(document.body);

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    expect(document.activeElement).toBe(document.body);
    expect(title).not.toHaveFocus();
  });

  it('captures the current control when a quiet return check fails', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >);
    renderBoundary(
      <>
        <input aria-label="Earlier title" defaultValue="Earlier" />
        <input aria-label="Current title" defaultValue="Current" />
      </>
    );
    const earlier = (await screen.findByRole('textbox', {
      name: 'Earlier title',
    })) as HTMLInputElement;
    const current = screen.getByRole('textbox', { name: 'Current title' }) as HTMLInputElement;
    earlier.focus();
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    current.focus();
    current.setSelectionRange(3, 7);
    await act(async () => pending.reject(new Error('network')));
    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());
    fireEvent.click(retryButton);

    await waitFor(() => expect(current).toHaveFocus());
    expect(current.selectionStart).toBe(3);
    expect(current.selectionEnd).toBe(7);
    expect(earlier).not.toHaveFocus();
  });

  it('focuses Retry when a check from body fails and leaves body after retry succeeds', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce(new Error('network'))
      .mockReturnValueOnce(retry.promise);
    renderBoundary(<button>Private control</button>);
    await screen.findByRole('button', { name: 'Private control' });

    act(() => window.dispatchEvent(new Event('focus')));
    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());

    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('button', { name: 'Private control' })).not.toHaveFocus();
  });

  it('keeps the first focus capture when a marker starts a newer full verification', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    const superseding = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(superseding.promise);
    renderBoundary(<input aria-label="Note title" defaultValue="First " />);
    const title = (await screen.findByRole('textbox', { name: 'Note title' })) as HTMLInputElement;
    title.focus();
    title.setSelectionRange(6, 6);

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    act(() => startFullVerification());
    await waitFor(() => expect(vi.mocked(userApi.getCurrentUser)).toHaveBeenCalledTimes(3));

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );
    await act(async () =>
      superseding.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(title).toHaveFocus());
    expect(title.selectionStart).toBe(6);
    expect(vi.mocked(userApi.getCurrentUser)).toHaveBeenCalledTimes(3);
  });

  it('focuses Retry session verification on failure and restores the original input after retry', async () => {
    const retry = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce(new Error('network'))
      .mockReturnValueOnce(retry.promise);
    renderBoundary(<input aria-label="Note title" defaultValue="First" />);
    const title = (await screen.findByRole('textbox', { name: 'Note title' })) as HTMLInputElement;
    title.focus();
    title.setSelectionRange(5, 5);

    act(() => window.dispatchEvent(new Event('focus')));
    const retryButton = await screen.findByRole('button', {
      name: 'Retry session verification',
    });
    await waitFor(() => expect(retryButton).toHaveFocus());

    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    await act(async () =>
      retry.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(title).toHaveFocus());
    expect(title.selectionStart).toBe(5);
  });

  it('centres and pads the failed-check message at narrow widths', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce(new Error('network'));
    renderBoundary(<button>Private control</button>);
    await screen.findByRole('button', { name: 'Private control' });

    act(() => startFullVerification());

    const alert = await screen.findByRole('alert');
    const failedCheckScreen = alert.parentElement;
    expect(failedCheckScreen).not.toBeNull();
    expect(failedCheckScreen).toHaveClass('px-6', 'text-center');
  });

  it('restores the TipTap selection after the verified app is exposed again', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(
      <div
        role="textbox"
        aria-label="Note content editor"
        contentEditable
        suppressContentEditableWarning
      >
        <p>before after</p>
      </div>
    );
    const editor = await screen.findByRole('textbox', { name: 'Note content editor' });
    const text = editor.querySelector('p')?.firstChild;
    expect(text).not.toBeNull();
    editor.focus();
    const selection = document.getSelection();
    const range = document.createRange();
    range.setStart(text!, 6);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    expect(document.getSelection()?.anchorNode).toBe(text);
    expect(document.getSelection()?.anchorOffset).toBe(6);

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    editor.blur();

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(editor).toHaveFocus());
    expect(document.getSelection()?.anchorNode).toBe(text);
    expect(document.getSelection()?.anchorOffset).toBe(6);
  });

  it('remains StrictMode-safe when a tab return restores the focused field', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser).mockResolvedValue({
      data: { id: 1, email: 'one@example.com' },
    } as Awaited<ReturnType<typeof userApi.getCurrentUser>>);
    renderBoundary(<input aria-label="StrictMode title" defaultValue="Draft" />, true);
    const title = (await screen.findByRole('textbox', {
      name: 'StrictMode title',
    })) as HTMLInputElement;
    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    vi.mocked(userApi.getCurrentUser).mockReturnValueOnce(pending.promise);
    title.focus();
    title.setSelectionRange(5, 5);

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(title).toHaveFocus());
    expect(title.selectionStart).toBe(5);
  });

  it('does not steal focus after the user moves to a control outside private content', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <AuthenticatedSessionBoundary>
            <input aria-label="Task title" defaultValue="Draft" />
          </AuthenticatedSessionBoundary>
          <button type="button">Outside private content</button>
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    const outside = screen.getByRole('button', { name: 'Outside private content' });
    title.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    outside.focus();
    expect(outside).toHaveFocus();

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    expect(outside).toHaveFocus();
  });

  it('finds a replaced Note card by id after restoring the Notes list', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let replaceCard: () => void = () => undefined;
    function NoteCard() {
      const [version, setVersion] = useState(0);
      replaceCard = () => setVersion((current) => current + 1);
      return (
        <article data-note-id="41" key={version}>
          <a href="/notes/41">Note card</a>
        </article>
      );
    }
    const pageFocus: PageFocusContextValue = {
      pathname: '/notes',
      pendingArrival: null,
      getNavigationRevision: () => 0,
      override: () => () => undefined,
      consumeArrival: () => undefined,
      resolveCurrentTarget: (_from, noteId) =>
        document.querySelector<HTMLElement>(`[data-note-id="${noteId}"] a[href]`),
    };
    render(
      <PageFocusContext.Provider value={pageFocus}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              <NoteCard />
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const originalCard = await screen.findByRole('link', { name: 'Note card' });
    originalCard.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    originalCard.blur();
    act(() => replaceCard());
    const returnedCard = document.querySelector('[data-note-id="41"] a[href]');
    expect(returnedCard).not.toBeNull();
    expect(returnedCard).not.toBe(originalCard);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(returnedCard).toHaveFocus());
  });

  it('falls back to the Notes heading when the captured Note card is gone', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let removeCard: () => void = () => undefined;
    function NotesSurface() {
      const [cardIsPresent, setCardIsPresent] = useState(true);
      removeCard = () => setCardIsPresent(false);
      return (
        <>
          {cardIsPresent && (
            <article data-note-id="41">
              <a href="/notes/41">Note card</a>
            </article>
          )}
          <h1 id="notes-heading" tabIndex={-1}>
            Notes
          </h1>
        </>
      );
    }
    const pageFocus: PageFocusContextValue = {
      pathname: '/notes',
      pendingArrival: null,
      getNavigationRevision: () => 0,
      override: () => () => undefined,
      consumeArrival: () => undefined,
      resolveCurrentTarget: () => document.querySelector<HTMLElement>('#notes-heading'),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <PageFocusContext.Provider value={pageFocus}>
        <QueryClientProvider client={queryClient}>
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              <NotesSurface />
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const card = await screen.findByRole('link', { name: 'Note card' });
    card.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    card.blur();
    act(() => removeCard());

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Notes' })).toHaveFocus());
  });

  it('returns focus from a closed navigation drawer to its trigger', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    function DrawerSurface() {
      const { phase } = useAuthSession();
      return (
        <>
          <button type="button" aria-label="Open navigation">
            Open navigation
          </button>
          <h1 tabIndex={-1}>Tasks</h1>
          {phase === 'verified' && (
            <div role="dialog" aria-label="Navigation" data-navigation-drawer>
              <button type="button">Close navigation</button>
            </div>
          )}
        </>
      );
    }
    renderBoundary(<DrawerSurface />);
    const close = await screen.findByRole('button', { name: 'Close navigation' });
    close.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    await waitFor(() => expect(close).not.toBeInTheDocument());
    expect(document.activeElement).toBe(document.body);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveFocus()
    );
  });

  it('uses the page target when the closed navigation drawer trigger is unavailable', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    function DrawerSurface() {
      const { phase } = useAuthSession();
      return (
        <>
          <button type="button" aria-label="Open navigation" hidden>
            Open navigation
          </button>
          <h1 id="tasks-heading" tabIndex={-1}>
            Tasks
          </h1>
          {phase === 'verified' && (
            <div role="dialog" aria-label="Navigation" data-navigation-drawer>
              <button type="button">Close navigation</button>
            </div>
          )}
        </>
      );
    }
    const pageFocus: PageFocusContextValue = {
      pathname: '/tasks',
      pendingArrival: null,
      getNavigationRevision: () => 0,
      override: () => () => undefined,
      consumeArrival: () => undefined,
      resolveCurrentTarget: () => document.querySelector<HTMLElement>('#tasks-heading'),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <PageFocusContext.Provider value={pageFocus}>
        <QueryClientProvider client={queryClient}>
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              <DrawerSurface />
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const close = await screen.findByRole('button', { name: 'Close navigation' });
    close.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    await waitFor(() => expect(close).not.toBeInTheDocument());

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Tasks' })).toHaveFocus());
  });

  it('uses the current page target when the captured element is gone', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let pageTarget: HTMLHeadingElement | null = null;
    let removeOriginal: () => void = () => undefined;
    const pageFocus: PageFocusContextValue = {
      pathname: '/tasks/41',
      pendingArrival: null,
      getNavigationRevision: () => 0,
      override: () => () => undefined,
      consumeArrival: () => undefined,
      resolveCurrentTarget: () => pageTarget,
    };
    function Surface() {
      const [originalIsPresent, setOriginalIsPresent] = useState(true);
      removeOriginal = () => setOriginalIsPresent(false);
      return (
        <>
          {originalIsPresent && <input aria-label="Task title" defaultValue="Draft" />}
          <h1
            ref={(element) => {
              pageTarget = element;
            }}
            tabIndex={-1}
          >
            Current page target
          </h1>
        </>
      );
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <PageFocusContext.Provider value={pageFocus}>
        <QueryClientProvider client={queryClient}>
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              <Surface />
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    title.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    act(() => removeOriginal());

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(pageTarget).toHaveFocus());
  });

  it('does not restore the previous owner element after the verified owner changes', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(<input aria-label="Account A title" defaultValue="Private draft A" />);
    const title = (await screen.findByRole('textbox', {
      name: 'Account A title',
    })) as HTMLInputElement;
    title.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    await act(async () =>
      pending.resolve({ data: { id: 2, email: 'two@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    expect(title).not.toHaveFocus();
  });

  it('leaves focus alone when the app had no focused control before a tab return', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(<button>Task row</button>);
    await screen.findByRole('button', { name: 'Task row' });
    expect(document.activeElement).toBe(document.body);

    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(userApi.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert');
    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    expect(document.activeElement).toBe(document.body);
  });

  it('keeps return focus inside an open modal when the captured page control is outside it', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let openDialog: () => void = () => undefined;
    function DialogPortal() {
      const [open, setOpen] = useState(false);
      openDialog = () => setOpen(true);
      return open ? (
        <div role="dialog" aria-label="Confirmation" data-state="open">
          <button type="button">Dialog first control</button>
        </div>
      ) : null;
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthSessionProvider>
          <AuthenticatedSessionBoundary>
            <input aria-label="Task title" defaultValue="Draft" />
          </AuthenticatedSessionBoundary>
          <DialogPortal />
        </AuthSessionProvider>
      </QueryClientProvider>
    );
    const title = (await screen.findByRole('textbox', { name: 'Task title' })) as HTMLInputElement;
    title.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    title.blur();
    act(() => openDialog());

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Dialog first control' })).toHaveFocus()
    );
  });

  it('drops tab-return focus when a page change starts during the session check', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let navigationRevision = 0;
    const valueFor = (pathname: string): PageFocusContextValue => ({
      pathname,
      pendingArrival:
        pathname === '/today'
          ? { id: 1, from: '/tasks/41', to: '/today', resolveOverride: null }
          : null,
      getNavigationRevision: () => navigationRevision,
      override: () => () => undefined,
      consumeArrival: () => undefined,
      resolveCurrentTarget: () => null,
    });
    function TodayPage() {
      const [heading, setHeading] = useState<HTMLHeadingElement | null>(null);
      usePageFocusTarget('/today', () => heading);
      return (
        <h1 ref={setHeading} tabIndex={-1}>
          Today destination
        </h1>
      );
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const boundary = (pathname: string) => (
      <PageFocusContext.Provider value={valueFor(pathname)}>
        <QueryClientProvider client={queryClient}>
          <AuthSessionProvider>
            <AuthenticatedSessionBoundary>
              {pathname === '/today' ? (
                <TodayPage />
              ) : (
                <input aria-label="Old page field" defaultValue="Old draft" />
              )}
            </AuthenticatedSessionBoundary>
          </AuthSessionProvider>
        </QueryClientProvider>
      </PageFocusContext.Provider>
    );
    const rendered = render(boundary('/tasks/41'));
    const oldField = (await screen.findByRole('textbox', {
      name: 'Old page field',
    })) as HTMLInputElement;
    oldField.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    oldField.blur();
    navigationRevision = 1;
    rendered.rerender(boundary('/today'));

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(screen.getByTestId('private-content')).not.toHaveAttribute('inert'));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Today destination' })).toHaveFocus()
    );
  });

  it('settles private transitions before restoring a rebuilt control by its stable key', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let replaceTarget = () => {};
    let focusSawTransitionSuppression = false;
    function RebuiltTarget() {
      const [generation, setGeneration] = useState(0);
      replaceTarget = () => setGeneration((current) => current + 1);
      return (
        <button
          key={generation}
          data-session-focus-key="notes-new"
          style={{ transition: 'all 250ms' }}
          onFocus={() => {
            focusSawTransitionSuppression = Boolean(
              document
                .querySelector('[data-testid="private-content"]')
                ?.hasAttribute('data-session-focus-settling')
            );
          }}
        >
          New note
        </button>
      );
    }
    renderBoundary(<RebuiltTarget />);
    const original = await screen.findByRole('button', { name: 'New note' });
    original.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    original.blur();
    act(() => replaceTarget());
    const replacement = screen
      .getByTestId('private-content')
      .querySelector<HTMLButtonElement>('[data-session-focus-key="notes-new"]');
    expect(replacement).not.toBeNull();
    expect(replacement).not.toBe(original);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(replacement).toHaveFocus());
    expect(focusSawTransitionSuppression).toBe(true);
    expect(screen.getByTestId('private-content')).not.toHaveAttribute(
      'data-session-focus-settling'
    );
  });

  it('restores focus to the captured opacity-zero switch but not to other hidden candidates', async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    renderBoundary(
      <>
        <input type="checkbox" role="switch" aria-label="Archived tasks" style={{ opacity: 0 }} />
        <button aria-label="Other hidden candidate" style={{ opacity: 0 }} />
      </>
    );
    const privateContent = screen.getByTestId('private-content');
    await waitFor(() => expect(privateContent).not.toHaveAttribute('inert'));
    const archivedSwitch = screen
      .getByTestId('private-content')
      .querySelector<HTMLInputElement>('[role="switch"][aria-label="Archived tasks"]');
    if (!archivedSwitch) throw new Error('The Archived tasks switch must be rendered.');
    expect(isValidFocusTarget(archivedSwitch, undefined, { allowOpacityZero: true })).toBe(true);
    archivedSwitch.focus();

    act(() => startFullVerification());
    await waitFor(() => expect(screen.getByTestId('private-content')).toHaveAttribute('inert'));
    archivedSwitch.blur();

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    expect(isValidFocusTarget(archivedSwitch, undefined, { allowOpacityZero: true })).toBe(true);
    await waitFor(() => expect(archivedSwitch).toHaveFocus());
    expect(isValidFocusTarget(screen.getByRole('button', { name: 'Other hidden candidate' }))).toBe(
      false
    );
  });

  it("restores a rebuilt Note action only for the same Note's stable key", async () => {
    const pending = deferred<Awaited<ReturnType<typeof userApi.getCurrentUser>>>();
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockReturnValueOnce(pending.promise);
    let replaceTarget = () => {};
    function RebuiltNoteActions() {
      const [generation, setGeneration] = useState(0);
      replaceTarget = () => setGeneration((current) => current + 1);
      return (
        <>
          <div data-note-id="41">
            <button
              key={generation}
              data-session-focus-key="notes-more-actions"
              aria-label="More actions for first Note"
            />
          </div>
          <div data-note-id="42">
            <button
              data-session-focus-key="notes-more-actions"
              aria-label="More actions for another Note"
            />
          </div>
        </>
      );
    }
    renderBoundary(<RebuiltNoteActions />);
    const privateContent = screen.getByTestId('private-content');
    await waitFor(() => expect(privateContent).not.toHaveAttribute('inert'));
    const original = privateContent.querySelector<HTMLButtonElement>(
      '[data-note-id="41"] [data-session-focus-key]'
    );
    const otherNoteAction = privateContent.querySelector<HTMLButtonElement>(
      '[data-note-id="42"] [data-session-focus-key]'
    );
    expect(original).not.toBeNull();
    expect(otherNoteAction).not.toBeNull();
    original?.focus();
    expect(original).toHaveFocus();

    act(() => startFullVerification());
    await waitFor(() => expect(privateContent).toHaveAttribute('inert'));
    original?.blur();
    act(() => replaceTarget());
    const replacement = privateContent.querySelector<HTMLButtonElement>(
      '[data-note-id="41"] [data-session-focus-key]'
    );
    expect(replacement).not.toBe(original);

    await act(async () =>
      pending.resolve({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
    );

    await waitFor(() => expect(replacement).toHaveFocus());
    expect(otherNoteAction).not.toHaveFocus();
  });

  it('navigates to Login when the session is confirmed unauthenticated', async () => {
    vi.mocked(userApi.getCurrentUser)
      .mockResolvedValueOnce({ data: { id: 1, email: 'one@example.com' } } as Awaited<
        ReturnType<typeof userApi.getCurrentUser>
      >)
      .mockRejectedValueOnce({ response: { status: 401 } });
    renderBoundary(<button>Private</button>);
    await screen.findByRole('button', { name: 'Private' });

    act(() => {
      localStorage.setItem(SESSION_MARKER_KEY, 'logged-out');
      window.dispatchEvent(
        new StorageEvent('storage', { key: SESSION_MARKER_KEY, newValue: 'logged-out' })
      );
    });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/login', replace: true }));
    expect(screen.queryByRole('button', { name: 'Private' })).not.toBeInTheDocument();
  });
});
