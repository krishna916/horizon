import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AxiosResponse } from 'axios';
import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskApi } from './api';
import { TaskLifecycleNoticeList } from './TaskLifecycleNoticeList';
import { TaskLifecycleProvider, useTaskLifecycle } from './TaskLifecycleProvider';
import { TaskNoticeFocusProvider, useTaskNoticeFocus } from './TaskNoticeFocusContext';
import type { TaskDetail, TaskSummary } from './types';

vi.mock('./api', async (importOriginal) => {
  const original = await importOriginal<typeof import('./api')>();
  return {
    ...original,
    taskApi: {
      ...original.taskApi,
      archive: vi.fn(),
      restoreArchive: vi.fn(),
      softDelete: vi.fn(),
      restoreDeleted: vi.fn(),
    },
  };
});

const task = (id: number, fields: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  key: `TASK-${id}`,
  title: `Task ${id}`,
  priority: null,
  dueDate: null,
  inbox: false,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-10-24T08:00:00Z',
  updatedAt: '2026-10-24T08:00:00Z',
  tags: [],
  ...fields,
});

const taskDetail = (id: number, fields: Partial<TaskDetail> = {}): TaskDetail => ({
  ...task(id),
  description: null,
  deletedAt: null,
  checklist: [],
  ...fields,
  tags: fields.tags ?? [],
});

const response = <T,>(data: T) => ({ data }) as AxiosResponse<T>;

function renderNotices(extra?: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Controls() {
    const lifecycle = useTaskLifecycle();
    return (
      <div>
        <button data-task-field-read="title">Task title: Notice focus target</button>
        <button onClick={() => void lifecycle.run(1, task(1), 'archive')}>Archive first</button>
        <button onClick={() => void lifecycle.run(1, task(2), 'delete')}>Delete second</button>
        <button onClick={() => void lifecycle.run(1, task(3), 'archive')}>Archive third</button>
      </div>
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskNoticeFocusProvider>
        {extra}
        <TaskLifecycleProvider userId={1}>
          <Controls />
          <TaskLifecycleNoticeList />
        </TaskLifecycleProvider>
      </TaskNoticeFocusProvider>
    </QueryClientProvider>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('TaskLifecycleNoticeList', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows multiple task-specific notices until each is undone or dismissed', async () => {
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.softDelete).mockResolvedValue(response(undefined));
    vi.mocked(taskApi.restoreArchive).mockResolvedValue(response(taskDetail(1)));
    vi.mocked(taskApi.restoreDeleted).mockResolvedValue(response(taskDetail(2)));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));

    expect(await screen.findByText('TASK-1 archived')).toBeInTheDocument();
    expect(screen.getByText('TASK-2 moved to Trash')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Undo/ })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Undo TASK-1 archive' }));
    await waitFor(() => expect(screen.queryByText('TASK-1 archived')).not.toBeInTheDocument());
    expect(screen.getByText('TASK-2 moved to Trash')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss TASK-2 notice' }));
    expect(screen.queryByText('TASK-2 moved to Trash')).not.toBeInTheDocument();
  });

  it('keeps a failed Undo notice visible with an in-place Retry action', async () => {
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response(taskDetail(1)));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    expect(await screen.findByText('TASK-1 archived')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo TASK-1 archive' }));

    expect(await screen.findByText("Couldn't restore this task. Try again.")).toBeInTheDocument();
    expect(screen.getByText('TASK-1 archived')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry undo for TASK-1' }));
    await waitFor(() => expect(screen.queryByText('TASK-1 archived')).not.toBeInTheDocument());
    expect(taskApi.restoreArchive).toHaveBeenCalledTimes(2);
  });

  it('shows Retry without Undo for an unconfirmed delete, then offers Undo only after confirmation', async () => {
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(response(undefined));
    vi.mocked(taskApi.restoreDeleted).mockResolvedValue(response(taskDetail(2)));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));

    expect(await screen.findByText("Couldn't confirm moving TASK-2 to Trash")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry delete for TASK-2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo TASK-2 delete' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry delete for TASK-2' }));

    expect(await screen.findByText('TASK-2 moved to Trash')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo TASK-2 delete' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry delete for TASK-2' })
    ).not.toBeInTheDocument();
  });

  it('does not expire notices automatically', async () => {
    vi.useFakeTimers();
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    try {
      renderNotices();
      fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(screen.getByText('TASK-1 archived')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Undo focused while pending, sends one request, and focuses the full-page title on success', async () => {
    const undoRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive).mockReturnValue(undoRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() => expect(taskApi.restoreArchive).toHaveBeenCalledOnce());

    expect(undo).toHaveAttribute('aria-disabled', 'true');
    expect(undo).toHaveProperty('disabled', false);
    expect(undo).toHaveFocus();
    expect(undo).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');
    fireEvent.click(undo);
    expect(taskApi.restoreArchive).toHaveBeenCalledOnce();

    await act(async () => undoRequest.resolve(response(taskDetail(1))));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Task title: Notice focus target' })).toHaveFocus()
    );
  });

  it('keeps Retry undo focused while pending and after a failed retry', async () => {
    const retryRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive)
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(retryRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    undo.focus();
    fireEvent.click(undo);
    const retry = await screen.findByRole('button', { name: 'Retry undo for TASK-1' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(taskApi.restoreArchive).toHaveBeenCalledTimes(2));

    const retrying = screen.getByRole('button', { name: 'Retry undo for TASK-1' });
    expect(retrying).toBe(retry);
    expect(retrying).toHaveAttribute('aria-disabled', 'true');
    expect(retrying).toHaveProperty('disabled', false);
    expect(retrying).toHaveFocus();
    expect(retrying).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');
    fireEvent.click(retrying);
    expect(taskApi.restoreArchive).toHaveBeenCalledTimes(2);

    await act(async () => retryRequest.reject(new Error('still offline')));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Retry undo for TASK-1' })).toBe(retry);
      expect(retry).toHaveFocus();
    });
  });

  it('keeps Retry delete focused while pending and after failure', async () => {
    const retryRequest = deferred<AxiosResponse<void>>();
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));

    const retrying = screen.getByRole('button', { name: 'Retry delete for TASK-2' });
    expect(retrying).toBe(retry);
    expect(retrying).toHaveAttribute('aria-disabled', 'true');
    expect(retrying).toHaveProperty('disabled', false);
    expect(retrying).toHaveFocus();
    expect(retrying).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');
    fireEvent.click(retrying);
    expect(taskApi.softDelete).toHaveBeenCalledTimes(2);

    await act(async () => retryRequest.reject(new Error('still unconfirmed')));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Retry delete for TASK-2' })).toBe(retry);
      expect(retry).toHaveFocus();
    });
  });

  it('focuses the replacement Undo after Retry delete succeeds', async () => {
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(response(undefined));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    retry.focus();
    fireEvent.click(retry);

    const undo = await screen.findByRole('button', { name: 'Undo TASK-2 delete' });
    await waitFor(() => expect(undo).toHaveFocus());
  });

  // @covers BUG-144.31
  it('keeps the failed Undo Retry focused and the error notice inside its scroll region', async () => {
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive).mockRejectedValue(new Error('offline'));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    const region = screen.getByRole('region', { name: 'Task updates' });
    const notice = undo.closest<HTMLElement>('[data-task-notice-id]');
    if (!notice) throw new Error('The notice containing Undo is missing.');
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(region, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(region, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(0, 0, 240, 100),
    });
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === notice) return new DOMRect(0, 40 - region.scrollTop, 240, 90);
        if (this.matches('[role="alert"]')) {
          return new DOMRect(0, 55 - region.scrollTop, 240, 16);
        }
        if (
          this.closest('[data-task-notice-id]') === notice &&
          this.hasAttribute('data-task-notice-action')
        ) {
          return new DOMRect(0, 75 - region.scrollTop, 120, 24);
        }
        return originalRect.call(this);
      });
    try {
      undo.focus();
      fireEvent.click(undo);

      const retry = await screen.findByRole('button', { name: 'Retry undo for TASK-1' });
      await waitFor(() => expect(undo).toHaveFocus());
      expectNoticeAndActionInsideRegion(region, notice, undo);
      const error = screen.getByRole('alert');
      expect(error).toHaveTextContent("Couldn't restore this task. Try again.");
      expectElementInsideRegion(region, error);

      region.scrollTop = 0;
      retry.focus();
      fireEvent.click(retry);
      fireEvent.click(retry);
      await waitFor(() => expect(taskApi.restoreArchive).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(retry).toHaveFocus());
      expectNoticeAndActionInsideRegion(region, notice, retry);
      expectElementInsideRegion(region, screen.getByRole('alert'));
    } finally {
      rectSpy.mockRestore();
    }
  });

  // @covers BUG-144.31
  it('keeps failed delete Retry focused and scrolls its fitting error notice into view', async () => {
    const retryRequest = deferred<AxiosResponse<void>>();
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    const region = screen.getByRole('region', { name: 'Task updates' });
    const notice = retry.closest<HTMLElement>('[data-task-notice-id]');
    if (!notice) throw new Error('The notice containing Retry is missing.');
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(region, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(region, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(0, 0, 240, 100),
    });
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this === notice) return new DOMRect(0, 40 - region.scrollTop, 240, 90);
        if (this.matches('[role="alert"]')) return new DOMRect(0, 55 - region.scrollTop, 240, 16);
        if (
          this.closest('[data-task-notice-id]') === notice &&
          this.hasAttribute('data-task-notice-action')
        ) {
          return new DOMRect(0, 75 - region.scrollTop, 120, 24);
        }
        return originalRect.call(this);
      });
    try {
      retry.focus();
      fireEvent.click(retry);
      fireEvent.click(retry);
      await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));

      await act(async () => retryRequest.reject(new Error('still offline')));

      await waitFor(() => expect(retry).toHaveFocus());
      expectNoticeAndActionInsideRegion(region, notice, retry);
      const error = screen.getByRole('alert');
      expect(error).toHaveTextContent('Retry failed. Deletion is still unconfirmed.');
      expectElementInsideRegion(region, error);
      expect(taskApi.softDelete).toHaveBeenCalledTimes(2);
    } finally {
      rectSpy.mockRestore();
    }
  });

  // @covers BUG-144.31
  it('does not scroll after delete Retry fails when focus moved elsewhere', async () => {
    const retryRequest = deferred<AxiosResponse<void>>();
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    const region = screen.getByRole('region', { name: 'Task updates' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));
    const elsewhere = screen.getByRole('button', { name: 'Archive third' });
    elsewhere.focus();

    await act(async () => retryRequest.reject(new Error('still offline')));

    expect(elsewhere).toHaveFocus();
    expect(region.scrollTop).toBe(0);
  });

  // @covers BUG-144.31
  it('does not scroll the notice region when Undo fails after focus moved elsewhere', async () => {
    const undoRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive).mockReturnValue(undoRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    const region = screen.getByRole('region', { name: 'Task updates' });
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() => expect(taskApi.restoreArchive).toHaveBeenCalledOnce());
    const elsewhere = screen.getByRole('button', { name: 'Archive third' });
    elsewhere.focus();

    await act(async () => undoRequest.reject(new Error('still offline')));

    expect(elsewhere).toHaveFocus();
    expect(region.scrollTop).toBe(0);
  });

  // @covers BUG-144.32
  it('closes the registered full-page Task after notice Retry succeeds and focuses its new Undo', async () => {
    const retryRequest = deferred<AxiosResponse<void>>();
    const onDeleted = vi.fn();
    let resolveFullPageFocus: (() => HTMLElement | null) | undefined;
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);

    function FullPageRouteRegistration() {
      const focus = useTaskNoticeFocus();
      useLayoutEffect(
        () =>
          focus?.registerTaskDeletedHandler(2, (options) => {
            onDeleted(options);
            resolveFullPageFocus = options.resolveFocusTarget;
            return true;
          }),
        [focus]
      );
      return (
        <button type="button" data-task-field-read="title">
          Full-page task title
        </button>
      );
    }

    renderNotices(<FullPageRouteRegistration />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));

    await act(async () => retryRequest.resolve(response(undefined)));

    const undo = await screen.findByRole('button', { name: 'Undo TASK-2 delete' });
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ preserveFocus: true, resolveFocusTarget: expect.any(Function) })
    );
    expect(undo).toHaveFocus();
    expect(resolveFullPageFocus?.()).toBe(undo);
    expect(taskApi.softDelete).toHaveBeenCalledTimes(2);
  });

  // @covers BUG-144.32
  it('keeps a different registered Task open after notice Retry deletes another Task', async () => {
    const retryRequest = deferred<AxiosResponse<void>>();
    const onOtherTaskDeleted = vi.fn();
    vi.mocked(taskApi.softDelete)
      .mockRejectedValueOnce(new Error('response lost'))
      .mockReturnValueOnce(retryRequest.promise);

    function OtherTaskRouteRegistration() {
      const focus = useTaskNoticeFocus();
      useLayoutEffect(
        () =>
          focus?.registerTaskDeletedHandler(1, () => {
            onOtherTaskDeleted();
            return true;
          }),
        [focus]
      );
      return <button type="button">Other Task remains open</button>;
    }

    renderNotices(<OtherTaskRouteRegistration />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    const retry = await screen.findByRole('button', { name: 'Retry delete for TASK-2' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(taskApi.softDelete).toHaveBeenCalledTimes(2));

    await act(async () => retryRequest.resolve(response(undefined)));

    expect(await screen.findByRole('button', { name: 'Undo TASK-2 delete' })).toBeInTheDocument();
    expect(onOtherTaskDeleted).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Other Task remains open' })).toBeInTheDocument();
  });

  it('does not steal focus after a slow Undo when the user moves elsewhere', async () => {
    const undoRequest = deferred<AxiosResponse<TaskDetail>>();
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive).mockReturnValue(undoRequest.promise);
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    undo.focus();
    fireEvent.click(undo);
    await waitFor(() => expect(taskApi.restoreArchive).toHaveBeenCalledOnce());
    const elsewhere = screen.getByRole('button', { name: 'Archive third' });
    elsewhere.focus();

    await act(async () => undoRequest.resolve(response(taskDetail(1))));
    expect(elsewhere).toHaveFocus();
  });

  it('does not move focus when a notice appears, changes, or disappears elsewhere', async () => {
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.restoreArchive).mockRejectedValue(new Error('offline'));
    renderNotices();

    const elsewhere = screen.getByRole('button', { name: 'Archive third' });
    elsewhere.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
    expect(elsewhere).toHaveFocus();

    fireEvent.click(undo);
    await screen.findByText("Couldn't restore this task. Try again.");
    expect(elsewhere).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss TASK-1 notice' }));
    expect(screen.queryByText('TASK-1 archived')).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  it('scrolls new notices into view without moving an in-area focused action out of view', async () => {
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView'
    );
    const scrollTargets: Element[] = [];
    let focusedUndoIsVisible = true;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: HTMLElement) {
        scrollTargets.push(this);
        if (this.closest('[data-task-notice-task="2"]')) focusedUndoIsVisible = false;
        if (this.getAttribute('aria-label') === 'Undo TASK-1 archive') {
          focusedUndoIsVisible = true;
        }
      },
    });

    try {
      vi.mocked(taskApi.archive).mockResolvedValue(
        response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
      );
      vi.mocked(taskApi.softDelete).mockResolvedValue(response(undefined));
      renderNotices();

      fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
      const undo = await screen.findByRole('button', { name: 'Undo TASK-1 archive' });
      const notices = screen.getByRole('region', { name: 'Task updates' });
      Object.defineProperty(notices, 'clientHeight', { configurable: true, value: 100 });
      Object.defineProperty(notices, 'getBoundingClientRect', {
        configurable: true,
        value: () => new DOMRect(0, 0, 200, 100),
      });
      await waitFor(() => expect(scrollTargets).toContain(undo));
      undo.focus();
      Object.defineProperty(undo, 'getBoundingClientRect', {
        configurable: true,
        value: () =>
          focusedUndoIsVisible ? new DOMRect(10, 10, 40, 24) : new DOMRect(10, -24, 40, 24),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
      const newestUndo = await screen.findByRole('button', { name: 'Undo TASK-2 delete' });

      await waitFor(() => {
        expect(scrollTargets.slice(-2)).toEqual([newestUndo, undo]);
      });
      expect(notices).not.toHaveAttribute('tabindex');
      expect(undo).toHaveFocus();
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    }
  });

  it('moves Dismiss focus to the next notice, previous notice, then the full-page title', async () => {
    vi.mocked(taskApi.archive).mockResolvedValue(
      response(taskDetail(1, { archivedAt: '2026-10-24T09:00:00Z' }))
    );
    vi.mocked(taskApi.softDelete).mockResolvedValue(response(undefined));
    renderNotices();

    fireEvent.click(screen.getByRole('button', { name: 'Archive first' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete second' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive third' }));
    await screen.findByRole('button', { name: 'Dismiss TASK-3 notice' });

    const firstDismiss = screen.getByRole('button', { name: 'Dismiss TASK-1 notice' });
    firstDismiss.focus();
    fireEvent.click(firstDismiss);
    expect(screen.getByRole('button', { name: 'Dismiss TASK-2 notice' })).toHaveFocus();

    const lastDismiss = screen.getByRole('button', { name: 'Dismiss TASK-3 notice' });
    lastDismiss.focus();
    fireEvent.click(lastDismiss);
    expect(screen.getByRole('button', { name: 'Dismiss TASK-2 notice' })).toHaveFocus();

    const onlyDismiss = screen.getByRole('button', { name: 'Dismiss TASK-2 notice' });
    onlyDismiss.focus();
    fireEvent.click(onlyDismiss);
    expect(screen.getByRole('button', { name: 'Task title: Notice focus target' })).toHaveFocus();
  });
});

function expectNoticeAndActionInsideRegion(
  region: HTMLElement,
  notice: HTMLElement,
  action: HTMLElement
): void {
  const regionRect = region.getBoundingClientRect();
  const noticeRect = notice.getBoundingClientRect();
  const actionRect = action.getBoundingClientRect();
  expect(noticeRect.top).toBeGreaterThanOrEqual(regionRect.top + 2);
  expect(noticeRect.bottom).toBeLessThanOrEqual(regionRect.bottom - 2);
  expect(actionRect.top).toBeGreaterThanOrEqual(regionRect.top + 2);
  expect(actionRect.bottom).toBeLessThanOrEqual(regionRect.bottom - 2);
}

function expectElementInsideRegion(region: HTMLElement, element: HTMLElement): void {
  const regionRect = region.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  expect(elementRect.top).toBeGreaterThanOrEqual(regionRect.top + 2);
  expect(elementRect.bottom).toBeLessThanOrEqual(regionRect.bottom - 2);
}
