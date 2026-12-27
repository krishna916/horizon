/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getCurrentOwnerRevision } from '@/user/session/sessionRuntime';
import type { TaskDetail, TaskListResponse, TaskSummary } from './types';
import { taskApi } from './api';

export type LifecycleOperation = 'archive' | 'restore' | 'delete';

interface LifecycleNoticeFields {
  id: string;
  userId: number;
  taskId: number;
  taskKey: string;
  error: string | null;
  retrying: boolean;
}

export type LifecycleNotice =
  | (LifecycleNoticeFields & { kind: 'undo'; action: 'archive' | 'delete' })
  | (LifecycleNoticeFields & { kind: 'delete-unconfirmed'; action: 'delete' });

interface LifecycleState {
  pending: boolean;
  error: string | null;
}

interface RetryIntent {
  task: TaskSummary;
  operation: LifecycleOperation;
}

interface TaskLifecycleApi {
  run: (userId: number, task: TaskSummary, operation: LifecycleOperation) => Promise<boolean>;
  undo: (noticeId: string) => Promise<boolean>;
  retryDelete: (noticeId: string) => Promise<boolean>;
  dismiss: (noticeId: string) => void;
  notices: readonly LifecycleNotice[];
  stateFor: (
    userId: number,
    taskId: number
  ) => {
    pending: boolean;
    error: string | null;
    retryOperation: LifecycleOperation | undefined;
    retry: () => Promise<boolean>;
  };
}

const LifecycleContext = createContext<TaskLifecycleApi | null>(null);

function operationKey(userId: number, taskId: number) {
  return `${userId}:${taskId}`;
}

function summaryFromDetail(task: TaskDetail): TaskSummary {
  const {
    description: _description,
    deletedAt: _deletedAt,
    checklist: _checklist,
    ...summary
  } = task;
  return summary;
}

function responseError(operation: LifecycleOperation | 'undo') {
  return operation === 'undo'
    ? "Couldn't restore this task. Try again."
    : `Couldn't ${operation === 'delete' ? 'move this task to Trash' : `${operation} this task`}. Try again.`;
}

export function TaskLifecycleProvider({
  userId,
  children,
}: {
  userId: number | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [notices, setNotices] = useState<LifecycleNotice[]>([]);
  const [states, setStates] = useState<Map<string, LifecycleState>>(() => new Map());
  const noticesRef = useRef(notices);
  const statesRef = useRef(states);
  const retryIntentsRef = useRef(new Map<string, RetryIntent>());
  const runningRef = useRef(new Map<string, Promise<boolean>>());
  const currentUserIdRef = useRef(userId);
  const mountedRef = useRef(true);

  useEffect(() => {
    const retryIntents = retryIntentsRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      currentUserIdRef.current = undefined;
      retryIntents.clear();
    };
  }, []);

  useEffect(() => {
    currentUserIdRef.current = userId;
  }, [userId]);

  const isCurrentOperation = useCallback(
    (ownerId: number, ownerRevision: number) =>
      mountedRef.current &&
      currentUserIdRef.current === ownerId &&
      getCurrentOwnerRevision() === ownerRevision,
    []
  );

  const publishNotices = useCallback(
    (update: (current: LifecycleNotice[]) => LifecycleNotice[]) => {
      const next = update(noticesRef.current);
      noticesRef.current = next;
      setNotices(next);
    },
    []
  );

  const publishState = useCallback((key: string, state: LifecycleState | null) => {
    const next = new Map(statesRef.current);
    if (state) next.set(key, state);
    else next.delete(key);
    statesRef.current = next;
    setStates(next);
  }, []);

  const reconcileTask = useCallback(
    async (
      ownerId: number,
      ownerRevision: number,
      task: TaskDetail,
      mode: 'lifecycle' | 'restore-deleted'
    ) => {
      const listKey = ['tasks', ownerId] as const;
      const detailKey = ['tasks', ownerId, 'detail', task.id] as const;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: listKey, exact: true }),
        queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
      ]);
      if (!isCurrentOperation(ownerId, ownerRevision)) return;
      if (mode === 'restore-deleted') {
        queryClient.setQueryData<TaskDetail>(detailKey, task);
        queryClient.setQueryData<TaskListResponse>(listKey, (current) => {
          if (!current) return current;
          const items = current.items.filter((item) => item.id !== task.id);
          items.push(summaryFromDetail(task));
          items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
          return { ...current, items };
        });
      } else {
        queryClient.setQueryData<TaskDetail>(detailKey, (current) =>
          current ? { ...current, archivedAt: task.archivedAt, updatedAt: task.updatedAt } : task
        );
        queryClient.setQueryData<TaskListResponse>(listKey, (current) =>
          current
            ? {
                ...current,
                items: current.items.map((item) =>
                  item.id === task.id
                    ? { ...item, archivedAt: task.archivedAt, updatedAt: task.updatedAt }
                    : item
                ),
              }
            : current
        );
      }
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    },
    [isCurrentOperation, queryClient]
  );

  const removeDeletedTask = useCallback(
    async (ownerId: number, ownerRevision: number, taskId: number) => {
      const listKey = ['tasks', ownerId] as const;
      const detailKey = ['tasks', ownerId, 'detail', taskId] as const;
      await Promise.all([
        queryClient.cancelQueries({ queryKey: listKey, exact: true }),
        queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
      ]);
      if (!isCurrentOperation(ownerId, ownerRevision)) return;
      queryClient.setQueryData<TaskListResponse>(listKey, (current) =>
        current
          ? { ...current, items: current.items.filter((item) => item.id !== taskId) }
          : current
      );
      queryClient.removeQueries({ queryKey: detailKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
    },
    [isCurrentOperation, queryClient]
  );

  const publishRunFailure = useCallback(
    (ownerId: number, task: TaskSummary, operation: LifecycleOperation, key: string) => {
      publishState(key, { pending: false, error: responseError(operation) });
      if (operation !== 'delete') return;
      publishNotices((current) => {
        const existing = current.find(
          (notice) =>
            notice.kind === 'delete-unconfirmed' &&
            notice.userId === ownerId &&
            notice.taskId === task.id
        );
        if (existing) {
          return current.map((notice) =>
            notice.id === existing.id
              ? {
                  ...notice,
                  error: 'Retry failed. Deletion is still unconfirmed.',
                  retrying: false,
                }
              : notice
          );
        }
        return [
          ...current.filter((notice) => notice.userId !== ownerId || notice.taskId !== task.id),
          {
            id: `${ownerId}:${task.id}:delete-unconfirmed`,
            userId: ownerId,
            taskId: task.id,
            taskKey: task.key,
            kind: 'delete-unconfirmed',
            action: 'delete',
            error: null,
            retrying: false,
          },
        ];
      });
    },
    [publishNotices, publishState]
  );

  const run = useCallback(
    (ownerId: number, task: TaskSummary, operation: LifecycleOperation): Promise<boolean> => {
      const ownerRevision = getCurrentOwnerRevision();
      if (!isCurrentOperation(ownerId, ownerRevision)) return Promise.resolve(false);
      const key = operationKey(ownerId, task.id);
      const inFlight = runningRef.current.get(key);
      if (inFlight) return inFlight;

      const request = (async () => {
        retryIntentsRef.current.set(key, { task, operation });
        publishState(key, { pending: true, error: null });
        const listKey = ['tasks', ownerId] as const;
        const detailKey = ['tasks', ownerId, 'detail', task.id] as const;
        await Promise.all([
          queryClient.cancelQueries({ queryKey: listKey, exact: true }),
          queryClient.cancelQueries({ queryKey: detailKey, exact: true }),
        ]);
        if (!isCurrentOperation(ownerId, ownerRevision)) return false;
        try {
          if (operation === 'delete') {
            await taskApi.softDelete(task.id);
            if (!isCurrentOperation(ownerId, ownerRevision)) return false;
            await removeDeletedTask(ownerId, ownerRevision, task.id);
          } else {
            const response =
              operation === 'archive'
                ? await taskApi.archive(task.id)
                : await taskApi.restoreArchive(task.id);
            if (!isCurrentOperation(ownerId, ownerRevision)) return false;
            await reconcileTask(ownerId, ownerRevision, response.data, 'lifecycle');
          }
          if (!isCurrentOperation(ownerId, ownerRevision)) return false;
          retryIntentsRef.current.delete(key);
          if (isCurrentOperation(ownerId, ownerRevision)) {
            publishState(key, null);
            publishNotices((current) => {
              const remaining = current.filter(
                (notice) => notice.userId !== ownerId || notice.taskId !== task.id
              );
              if (operation === 'archive' || operation === 'delete') {
                remaining.push({
                  id: `${ownerId}:${task.id}:${Date.now()}`,
                  userId: ownerId,
                  taskId: task.id,
                  taskKey: task.key,
                  kind: 'undo',
                  action: operation,
                  error: null,
                  retrying: false,
                });
              }
              return remaining;
            });
          }
          return true;
        } catch {
          if (isCurrentOperation(ownerId, ownerRevision)) {
            publishRunFailure(ownerId, task, operation, key);
          }
          return false;
        }
      })();
      runningRef.current.set(key, request);
      void request.finally(() => {
        if (runningRef.current.get(key) === request) runningRef.current.delete(key);
      });
      return request;
    },
    [
      isCurrentOperation,
      publishRunFailure,
      publishNotices,
      publishState,
      queryClient,
      reconcileTask,
      removeDeletedTask,
    ]
  );

  const undo = useCallback(
    async (noticeId: string): Promise<boolean> => {
      const notice = noticesRef.current.find((item) => item.id === noticeId);
      if (!notice || notice.kind !== 'undo' || currentUserIdRef.current !== notice.userId) {
        return false;
      }
      const ownerRevision = getCurrentOwnerRevision();
      if (!isCurrentOperation(notice.userId, ownerRevision)) return false;
      const key = operationKey(notice.userId, notice.taskId);
      publishNotices((current) =>
        current.map((item) =>
          item.id === noticeId ? { ...item, error: null, retrying: true } : item
        )
      );
      try {
        if (notice.action === 'archive') {
          const response = await taskApi.restoreArchive(notice.taskId);
          if (!isCurrentOperation(notice.userId, ownerRevision)) return false;
          await reconcileTask(notice.userId, ownerRevision, response.data, 'lifecycle');
        } else {
          const response = await taskApi.restoreDeleted(notice.taskId);
          if (!isCurrentOperation(notice.userId, ownerRevision)) return false;
          await reconcileTask(notice.userId, ownerRevision, response.data, 'restore-deleted');
        }
        if (!isCurrentOperation(notice.userId, ownerRevision)) return false;
        publishNotices((current) => current.filter((item) => item.id !== noticeId));
        publishState(key, null);
        retryIntentsRef.current.delete(key);
        return true;
      } catch {
        if (isCurrentOperation(notice.userId, ownerRevision)) {
          publishNotices((current) =>
            current.map((item) =>
              item.id === noticeId
                ? { ...item, error: responseError('undo'), retrying: false }
                : item
            )
          );
        }
        return false;
      }
    },
    [isCurrentOperation, publishNotices, publishState, reconcileTask]
  );

  const retryDelete = useCallback(
    (noticeId: string): Promise<boolean> => {
      const notice = noticesRef.current.find((item) => item.id === noticeId);
      if (
        !notice ||
        notice.kind !== 'delete-unconfirmed' ||
        currentUserIdRef.current !== notice.userId ||
        !isCurrentOperation(notice.userId, getCurrentOwnerRevision())
      ) {
        return Promise.resolve(false);
      }
      const key = operationKey(notice.userId, notice.taskId);
      const intent = retryIntentsRef.current.get(key);
      if (!intent || intent.operation !== 'delete') return Promise.resolve(false);

      publishNotices((current) =>
        current.map((item) =>
          item.id === noticeId ? { ...item, error: null, retrying: true } : item
        )
      );
      return run(notice.userId, intent.task, 'delete');
    },
    [isCurrentOperation, publishNotices, run]
  );

  const dismiss = useCallback(
    (noticeId: string) => {
      const notice = noticesRef.current.find((item) => item.id === noticeId);
      if (notice?.kind === 'delete-unconfirmed') {
        if (notice.retrying) return;
        const key = operationKey(notice.userId, notice.taskId);
        retryIntentsRef.current.delete(key);
        publishState(key, null);
      }
      publishNotices((current) => current.filter((item) => item.id !== noticeId));
    },
    [publishNotices, publishState]
  );

  const stateFor = useCallback(
    (ownerId: number, taskId: number) => {
      const key = operationKey(ownerId, taskId);
      const state = states.get(key);
      return {
        pending: state?.pending ?? false,
        error: state?.error ?? null,
        retryOperation: retryIntentsRef.current.get(key)?.operation,
        retry: () => {
          const intent = retryIntentsRef.current.get(key);
          return intent ? run(ownerId, intent.task, intent.operation) : Promise.resolve(false);
        },
      };
    },
    [run, states]
  );

  return (
    <LifecycleContext.Provider value={{ run, undo, retryDelete, dismiss, notices, stateFor }}>
      {children}
    </LifecycleContext.Provider>
  );
}

export function useTaskLifecycle(): TaskLifecycleApi {
  const lifecycle = useContext(LifecycleContext);
  if (!lifecycle) throw new Error('useTaskLifecycle must be used inside TaskLifecycleProvider.');
  return lifecycle;
}
