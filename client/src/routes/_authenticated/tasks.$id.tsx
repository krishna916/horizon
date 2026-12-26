import { createFileRoute, useNavigate, useRouter } from '@tanstack/react-router';
import { useCallback, useLayoutEffect } from 'react';
import { usePageFocus } from '@/lib/usePageFocusTarget';
import { TaskDetailPage } from '@/task/TaskDetailPage';
import { parseTaskSelection } from '@/task/taskNavigation';
import { useTaskNoticeFocus } from '@/task/TaskNoticeFocusContext';
import type { TaskDeletedFocusOptions } from '@/task/TaskNoticeFocusContext';

export const Route = createFileRoute('/_authenticated/tasks/$id')({
  component: TaskDetailRoute,
});

function TaskDetailRoute() {
  const { id } = Route.useParams();
  const router = useRouter();
  const navigate = useNavigate({ from: '/tasks/$id' });
  const { override } = usePageFocus();
  const taskNoticeFocus = useTaskNoticeFocus();
  const selection = parseTaskSelection(id);
  const taskId = selection.kind === 'valid' ? selection.id : null;
  const trustedPanelOrigin =
    selection.kind === 'valid' &&
    router.state.location.state.horizonTaskNavigation?.kind === 'page-from-panel' &&
    router.state.location.state.horizonTaskNavigation.taskId === selection.id;

  function backToTasks() {
    if (trustedPanelOrigin) {
      router.history.back();
      return;
    }

    void navigate({
      to: '/tasks',
      search: { task: undefined, create: undefined },
      replace: true,
      state: { horizonTaskNavigation: undefined },
    });
  }

  const returnToListAfterDelete = useCallback(() => {
    void navigate({
      to: '/tasks',
      search: { task: undefined, create: undefined },
      replace: true,
      state: { horizonTaskNavigation: undefined },
    });
  }, [navigate]);

  const handleRegisteredTaskDeleted = useCallback(
    (options: TaskDeletedFocusOptions) => {
      if (taskId === null) return false;
      const clearOverride = options.preserveFocus
        ? override(() => options.resolveFocusTarget?.() ?? null)
        : undefined;
      const navigation = navigate({
        to: '/tasks',
        search: { task: undefined, create: undefined },
        replace: true,
        state: { horizonTaskNavigation: undefined },
      });
      if (clearOverride) void navigation.catch(clearOverride);
      return true;
    },
    [navigate, override, taskId]
  );

  useLayoutEffect(() => {
    if (taskId === null) return;
    return taskNoticeFocus?.registerTaskDeletedHandler(taskId, handleRegisteredTaskDeleted);
  }, [handleRegisteredTaskDeleted, taskId, taskNoticeFocus]);

  return <TaskDetailPage rawId={id} onBack={backToTasks} onDeleted={returnToListAfterDelete} />;
}
