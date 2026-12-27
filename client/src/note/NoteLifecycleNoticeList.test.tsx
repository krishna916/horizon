import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import type { AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteLifecycleNoticeList } from './NoteLifecycleNoticeList';
import { NoteLifecycleProvider, useNoteLifecycle } from './NoteLifecycleProvider';
import { noteApi } from './api';
import { NoteLifecycleActions } from './NoteLifecycleActions';
import type { NoteDetail } from './types';
import { NoteFocusProvider, useNoteFocus } from './NoteFocusContext';
import { useFocusHandoff } from '@/lib/useFocusHandoff';

const note = (id: number, version = 4, archivedAt: string | null = null): NoteDetail => ({
  id,
  title: `Planning ${id}`,
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version,
  inbox: false,
  archivedAt,
  createdAt: '2026-11-21T10:00:00Z',
  updatedAt: '2026-11-21T10:00:00Z',
  content: null,
});

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => (resolve = resolvePromise));
  return { promise, resolve };
}

function setup(includeActions = false, actionNoteId = 7) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Harness() {
    const lifecycle = useNoteLifecycle();
    const noteFocus = useNoteFocus();
    const { request } = useFocusHandoff();
    useLayoutEffect(
      () =>
        noteFocus?.registerNoticeFocus((intent, origin) => {
          if (
            document.activeElement !== origin &&
            !(document.activeElement === document.body && origin?.isConnected === false)
          )
            return;
          request(() => {
            const target =
              intent.kind === 'delete-retry'
                ? document.querySelector<HTMLElement>(
                    `[data-note-notice-note-id="${intent.noteId}"] [data-note-notice-action="undo"]`
                  )
                : document.querySelector<HTMLElement>('[data-note-focus-target="back"]');
            return target;
          });
        }),
      [noteFocus, request]
    );
    return (
      <>
        <button data-note-focus-target="back">Back to Notes</button>
        <button
          onClick={() => void lifecycle.run(1, { id: 7, version: 4, archivedAt: null }, 'archive')}
        >
          Archive 7
        </button>
        <button
          onClick={() => void lifecycle.run(1, { id: 8, version: 6, archivedAt: null }, 'delete')}
        >
          Delete 8
        </button>
        {includeActions && (
          <NoteLifecycleActions
            target={{ id: actionNoteId, version: 4, archivedAt: null }}
            label={`Note ${actionNoteId}`}
            placement="list"
          />
        )}
        <NoteLifecycleNoticeList />
      </>
    );
  }
  function App({ ownerId = 1 }: { ownerId?: number }) {
    return (
      <QueryClientProvider client={queryClient}>
        <NoteLifecycleProvider ownerId={ownerId}>
          <NoteFocusProvider>
            <Harness />
          </NoteFocusProvider>
        </NoteLifecycleProvider>
      </QueryClientProvider>
    );
  }
  const view = render(<App />);
  return { queryClient, view, App };
}

afterEach(() => vi.restoreAllMocks());

describe('NoteLifecycleNoticeList', () => {
  it('keeps independent confirmed notices visible and dismisses only the selected note', async () => {
    vi.spyOn(noteApi, 'archive').mockImplementation(
      async (id) => ({ data: note(id, 9, '2026-11-21T11:00:00Z') }) as never
    );
    vi.spyOn(noteApi, 'softDelete').mockImplementation(
      async (id) => ({ data: { id, version: 10 } }) as never
    );
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 8' }));
    const status = await screen.findAllByRole('status');
    expect(status).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Undo Note 7 archive' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo Note 8 delete' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Note 7 notice' }));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Undo Note 8 delete' })).toBeVisible();
  });

  // @covers AC-73.5
  it('offers Retry but no Undo when delete outcome is unconfirmed', async () => {
    const remove = vi.spyOn(noteApi, 'softDelete').mockRejectedValueOnce(new Error('timeout'));
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Delete 8' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't move this note to Trash");
    expect(screen.queryByRole('button', { name: 'Undo Note 8 delete' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry delete for Note 8' })).toBeVisible();

    remove.mockResolvedValueOnce({ data: { id: 8, version: 10 } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry delete for Note 8' }));
    await screen.findByRole('button', { name: 'Undo Note 8 delete' });
    expect(remove).toHaveBeenNthCalledWith(1, 8, 6);
    expect(remove).toHaveBeenNthCalledWith(2, 8, 6);
  });

  it('keeps a delete Retry mounted and natively enabled while one request runs', async () => {
    const removeDeferred = deferred<AxiosResponse<{ id: number; version: number }>>();
    const remove = vi
      .spyOn(noteApi, 'softDelete')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(removeDeferred.promise);
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Delete 8' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for Note 8' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Retry delete for Note 8' })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    expect(retry).toHaveFocus();

    await act(async () => removeDeferred.resolve({ data: { id: 8, version: 10 } } as never));
    expect(await screen.findByRole('button', { name: 'Undo Note 8 delete' })).toBeVisible();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('hands a successful list delete Retry to the new Undo notice', async () => {
    const removeDeferred = deferred<AxiosResponse<{ id: number; version: number }>>();
    const remove = vi
      .spyOn(noteApi, 'softDelete')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(removeDeferred.promise);
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Delete 8' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for Note 8' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    await act(async () => removeDeferred.resolve({ data: { id: 8, version: 10 } } as never));

    const undo = await screen.findByRole('button', { name: 'Undo Note 8 delete' });
    await waitFor(() => expect(undo).toHaveFocus());
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('removes a definite failed delete Retry notice and focuses the page target', async () => {
    const remove = vi
      .spyOn(noteApi, 'softDelete')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(httpError(409));
    setup(true, 8);

    fireEvent.click(screen.getByRole('button', { name: 'Delete 8' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for Note 8' });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry delete for Note 8' })).toBeNull()
    );
    expect(screen.queryByRole('button', { name: 'Dismiss Note 8 notice' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/changed elsewhere/i);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Back to Notes' })).toHaveFocus()
    );
  });

  it('clears notices and their recovery controls when the owner changes', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const { view, App } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    await screen.findByRole('button', { name: 'Undo Note 7 archive' });

    view.rerender(<App ownerId={2} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo Note 7 archive' })).not.toBeInTheDocument();
  });

  it('retains failed Undo with an accessible Retry and does not expire success automatically', async () => {
    const archive = vi
      .spyOn(noteApi, 'archive')
      .mockResolvedValue({ data: note(7, 9, '2026-11-21T11:00:00Z') } as never);
    const restore = vi
      .spyOn(noteApi, 'restoreArchived')
      .mockRejectedValueOnce(new Error('conflict'));
    vi.spyOn(noteApi, 'get').mockRejectedValue(httpError(503));
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 7 archive' });
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(screen.getByRole('status')).toBeVisible();
    vi.useRealTimers();
    undo.focus();
    expect(undo).toHaveFocus();
    fireEvent.click(undo);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't restore this note");
    expect(screen.getByRole('button', { name: 'Retry undo for Note 7' })).toBeVisible();
    expect(archive).toHaveBeenCalledWith(7, 4);
    expect(restore).toHaveBeenCalledWith(7, 9);
  });

  it('does not offer a stale restore retry after 409 when verification GET fails', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const restore = vi.spyOn(noteApi, 'restoreArchived').mockRejectedValue(httpError(409));
    const get = vi.spyOn(noteApi, 'get').mockRejectedValue(httpError(503));
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 7 archive' });
    undo.focus();
    fireEvent.click(undo);

    expect(await screen.findByRole('alert')).toHaveTextContent(/changed elsewhere/);
    expect(screen.queryByRole('button', { name: 'Undo Note 7 archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry undo for Note 7' })).not.toBeInTheDocument();
    const dismiss = screen.getByRole('button', { name: 'Dismiss Note 7 notice' });
    expect(dismiss).toBeEnabled();
    await waitFor(() => expect(dismiss).toHaveFocus());
    expect(restore).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('keeps Undo mounted and natively enabled while one restore request is pending', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const restoreDeferred = deferred<AxiosResponse<NoteDetail>>();
    const restore = vi.spyOn(noteApi, 'restoreArchived').mockReturnValue(restoreDeferred.promise);
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 7 archive' });
    undo.focus();
    fireEvent.click(undo);
    fireEvent.click(undo);

    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Undo Note 7 archive' })).toBe(undo);
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    expect((undo as HTMLButtonElement).disabled).toBe(false);
    const undoDismiss = screen.getByRole('button', { name: 'Dismiss Note 7 notice' });
    expect(undoDismiss).toHaveAttribute('aria-disabled', 'true');
    expect((undoDismiss as HTMLButtonElement).disabled).toBe(false);
    expect(undo).toHaveFocus();

    await act(async () => restoreDeferred.resolve({ data: note(7, 10) } as never));
    await waitFor(() => expect(undo).not.toBeInTheDocument());
    expect(restore).toHaveBeenCalledOnce();
  });

  it('keeps a failed Undo retry mounted and focused while its retry is pending', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const retryDeferred = deferred<AxiosResponse<NoteDetail>>();
    const restore = vi
      .spyOn(noteApi, 'restoreArchived')
      .mockRejectedValueOnce(httpError(503))
      .mockReturnValueOnce(retryDeferred.promise);
    vi.spyOn(noteApi, 'get').mockRejectedValue(httpError(503));
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo Note 7 archive' }));
    const retry = await screen.findByRole('button', { name: 'Retry undo for Note 7' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);

    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Retry undo for Note 7' })).toBe(retry);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Undo Note 7 archive' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Dismiss Note 7 notice' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(retry).toHaveFocus();

    await act(async () => retryDeferred.resolve({ data: note(7, 10) } as never));
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it('keeps Retry undo focused after a second failed restore', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const restore = vi
      .spyOn(noteApi, 'restoreArchived')
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503));
    vi.spyOn(noteApi, 'get').mockRejectedValue(httpError(503));
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo Note 7 archive' }));
    const retry = await screen.findByRole('button', { name: 'Retry undo for Note 7' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("Couldn't restore this note")
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Retry undo for Note 7' })).toBe(retry)
    );
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'false');
  });

  // @covers AC-73.5
  it('marks same-Note Card/List actions aria-disabled while Undo is pending and re-enables them afterward', async () => {
    vi.spyOn(noteApi, 'archive').mockResolvedValue({
      data: note(7, 9, '2026-11-21T11:00:00Z'),
    } as never);
    const restoreDeferred = deferred<never>();
    const restore = vi.spyOn(noteApi, 'restoreArchived').mockReturnValue(restoreDeferred.promise);
    setup(true);

    fireEvent.click(screen.getByRole('button', { name: 'Archive 7' }));
    const undo = await screen.findByRole('button', { name: 'Undo Note 7 archive' });
    const actions = screen.getByRole('button', { name: 'More actions for Note 7' });
    expect(actions).toBeEnabled();

    fireEvent.click(undo);
    await waitFor(() => expect(restore).toHaveBeenCalledWith(7, 9));
    expect(actions).toHaveAttribute('aria-disabled', 'true');
    expect((actions as HTMLButtonElement).disabled).toBe(false);

    await act(async () => restoreDeferred.resolve({ data: note(10) } as never));
    await waitFor(() => expect(actions).toBeEnabled());
  });
});
