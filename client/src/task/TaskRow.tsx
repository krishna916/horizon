import { useContext, useEffect, useRef } from 'react';
import { Calendar } from 'lucide-react';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { formatTaskDueDate } from './task-view';
import { useTaskCompletion } from './TaskCompletionProvider';
import { TaskCompletionToggle } from './TaskCompletionToggle';
import { TaskCompletionFeedback } from './TaskCompletionFeedback';
import { TaskCompletionGateControls, useTaskCompletionGate } from './TaskCompletionGate';
import { TaskLifecycleActions } from './TaskLifecycleActions';
import { TaskListFocusContext } from './TaskListFocusContext';
import type { TaskPriority, TaskSummary } from './types';

interface TaskRowProps {
  readonly task: TaskSummary;
  readonly now: Date;
  readonly userId: number;
  readonly onCompletionIntent?: (taskId: number, completed: boolean) => void;
  readonly onOpen: (taskId: number) => void;
  readonly onDeleted?: (taskId: number) => void;
  readonly selected: boolean;
}

const priorityLabels: Record<TaskPriority, string> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
};

export function TaskRow({
  task,
  now,
  userId,
  onCompletionIntent,
  onOpen,
  onDeleted,
  selected,
}: TaskRowProps) {
  const listFocus = useContext(TaskListFocusContext);
  const { request: requestCompletionFocus } = useFocusHandoff();
  const completionCheckPendingRef = useRef(false);
  const retrySavePendingRef = useRef(false);
  const completionOriginRef = useRef<HTMLElement | null>(null);
  const departureRef = useRef<(() => void) | null>(null);
  const completion = useTaskCompletion(userId, task);
  const gate = useTaskCompletionGate(userId, task, completion.completed, (fromConfirmation) => {
    const shouldFocus = fromConfirmation || document.activeElement === completionOriginRef.current;
    const departure = departureRef.current;
    const completed = completion.toggle();
    onCompletionIntent?.(task.id, completed);
    if (shouldFocus) {
      if (departure) {
        departure();
      } else {
        requestCompletionFocus(() =>
          document.querySelector<HTMLElement>(
            `[data-task-row="${task.id}"] [data-task-completion-toggle]`
          )
        );
      }
    }
    completionOriginRef.current = null;
    departureRef.current = null;
  });

  useEffect(() => {
    if (!gate.checking) completionCheckPendingRef.current = false;
    if (!completion.saving) retrySavePendingRef.current = false;
  }, [completion.saving, gate.checking]);

  function requestCompletion(trigger: HTMLElement) {
    if (completionCheckPendingRef.current || gate.checking) return;
    if (!completion.completed) completionCheckPendingRef.current = true;
    completionOriginRef.current = trigger;
    departureRef.current = listFocus?.captureDeparture(task.id) ?? null;
    gate.requestToggle(trigger);
  }

  function retryChecklistCheck() {
    if (completionCheckPendingRef.current || gate.checking) return;
    completionCheckPendingRef.current = true;
    departureRef.current = listFocus?.captureDeparture(task.id) ?? null;
    gate.retry();
  }

  function retryCompletionSave() {
    if (retrySavePendingRef.current || completion.saving) return;
    retrySavePendingRef.current = true;
    const departure = listFocus?.captureDeparture(task.id);
    completion.retry();
    if (departure) {
      departure();
    } else {
      requestCompletionFocus(() =>
        document.querySelector<HTMLElement>(
          `[data-task-row="${task.id}"] [data-task-completion-toggle]`
        )
      );
    }
  }

  return (
    <li
      data-task-row={task.id}
      className="flex items-start gap-3 border-b border-border px-4 py-4 last:border-b-0 sm:px-6"
    >
      <TaskCompletionToggle
        taskKey={task.key}
        completed={completion.completed}
        pending={gate.checking}
        onToggle={requestCompletion}
      />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-task-open
          aria-pressed={selected}
          onClick={() => onOpen(task.id)}
          className={`relative block w-full min-w-0 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? 'bg-muted/70' : ''}`}
        >
          <span className="sr-only">Open </span>
          <div className="min-w-0">
            <p
              className={
                completion.completed
                  ? 'break-words text-base text-muted-foreground line-through'
                  : 'break-words text-base text-foreground'
              }
            >
              {task.title}
            </p>
            <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span>{task.key}</span>
              {task.dueDate && (
                <span className="inline-flex items-center gap-1">
                  <Calendar aria-hidden="true" className="size-3.5" />
                  {formatTaskDueDate(task.dueDate, now)}
                </span>
              )}
              {task.priority && (
                <span
                  className={
                    task.priority === 'CRITICAL'
                      ? 'rounded px-1.5 py-0.5 font-medium text-primary-foreground bg-primary'
                      : 'rounded px-1.5 py-0.5 font-medium bg-muted text-muted-foreground'
                  }
                >
                  {priorityLabels[task.priority]}
                </span>
              )}
              {task.tags.slice(0, 2).map((tag) => (
                <span
                  key={tag.id}
                  className="rounded px-1.5 py-0.5 font-medium bg-muted text-muted-foreground"
                >
                  {tag.name}
                </span>
              ))}
              {task.tags.length > 2 && (
                <>
                  <span>+{task.tags.length - 2}</span>
                  <span className="sr-only">
                    {` more tags: ${task.tags
                      .slice(2)
                      .map((tag) => tag.name)
                      .join(', ')}`}
                  </span>
                </>
              )}
            </div>
          </div>
        </button>
        <TaskCompletionFeedback
          taskKey={task.key}
          saving={completion.saving}
          error={completion.error}
          onRetry={retryCompletionSave}
        />
        <TaskCompletionGateControls taskKey={task.key} gate={gate} onRetry={retryChecklistCheck} />
      </div>
      <TaskLifecycleActions
        task={task}
        userId={userId}
        placement="row"
        onDeleted={() => onDeleted?.(task.id)}
      />
    </li>
  );
}
