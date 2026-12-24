import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTaskFieldEdit } from './useTaskFieldEdit';
import type { TaskFieldName } from './useTaskFieldEdit';
import { TaskFieldEditor } from './TaskFieldEditor';
import type { TaskDetail } from './types';
import { TaskDescriptionField } from './TaskDescriptionField';
import { useTaskDescriptionEdit } from './useTaskDescriptionEdit';
import {
  isSupportedRichTextDocument,
  normalizeRichTextDocument,
  type RichTextDocument,
} from '@/components/rich-text/richTextDocument';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { useTaskCompletion } from './TaskCompletionProvider';
import { TaskCompletionToggle } from './TaskCompletionToggle';
import { TaskCompletionFeedback } from './TaskCompletionFeedback';
import { ChecklistSection } from './ChecklistSection';
import { TaskCompletionGateControls, useTaskCompletionGate } from './TaskCompletionGate';
import { TaskTagsField } from './TaskTagsField';
import { useTaskTagsEdit } from './useTaskTagsEdit';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { focusTargetSafely } from '@/lib/focus';

interface TaskDetailViewProps {
  readonly task: TaskDetail;
  readonly userId: number;
  readonly onCompletionIntent?: (taskId: number, completed: boolean) => void;
}

export function TaskDetailView({ task, userId, onCompletionIntent }: TaskDetailViewProps) {
  const rawDescription = task.description as RichTextDocument | null;
  const unsupportedDescription =
    rawDescription !== null && !isSupportedRichTextDocument(rawDescription);
  const description = normalizeRichTextDocument(rawDescription);
  const edit = useTaskFieldEdit(task, userId);
  const descriptionEdit = useTaskDescriptionEdit(task, userId);
  const tagsEdit = useTaskTagsEdit(task, userId);
  const draftGuard = useTaskDraftGuard();
  const focusHandoff = useFocusHandoff();
  const detailRef = useRef<HTMLDivElement>(null);
  const userSavePendingRef = useRef(false);
  const completion = useTaskCompletion(userId, task);
  const completionCheckPendingRef = useRef(false);
  const retrySavePendingRef = useRef(false);
  const completionOriginRef = useRef<HTMLElement | null>(null);
  const [checklistEditing, setChecklistEditing] = useState(false);
  const gate = useTaskCompletionGate(userId, task, completion.completed, (fromConfirmation) => {
    const shouldFocus = fromConfirmation || document.activeElement === completionOriginRef.current;
    const completed = completion.toggle();
    onCompletionIntent?.(task.id, completed);
    if (shouldFocus) focusHandoff.request(resolveCompletionTarget);
    completionOriginRef.current = null;
  });
  const registerDraft = draftGuard?.register;
  const clearDraft = draftGuard?.clear;
  const saveRef = useRef<() => Promise<boolean>>(edit.save);
  const cancelRef = useRef<() => void>(edit.cancel);
  let activeSave = edit.save;
  let activeCancel = edit.cancel;
  let activeDirty = edit.dirty;
  let activePending = edit.pending;
  if (descriptionEdit.editing) {
    activeSave = descriptionEdit.save;
    activeCancel = descriptionEdit.cancel;
    activeDirty = descriptionEdit.dirty;
    activePending = descriptionEdit.pending;
  }
  if (tagsEdit.editing) {
    activeSave = tagsEdit.save;
    activeCancel = tagsEdit.cancel;
    activeDirty = tagsEdit.dirty;
    activePending = tagsEdit.pending;
  }
  useEffect(() => {
    saveRef.current = activeSave;
    cancelRef.current = activeCancel;
  });
  useEffect(() => {
    if (!gate.checking) completionCheckPendingRef.current = false;
    if (!completion.saving) retrySavePendingRef.current = false;
  }, [completion.saving, gate.checking]);
  useEffect(() => {
    completionCheckPendingRef.current = false;
    retrySavePendingRef.current = false;
    completionOriginRef.current = null;
  }, [task.id, userId]);
  useLayoutEffect(() => {
    const detail = detailRef.current;
    const dialog = detail?.closest<HTMLElement>('[role="dialog"][data-state="open"]');
    if (!detail || !dialog || document.activeElement !== dialog) return;
    const title = detail.querySelector<HTMLElement>('[data-task-field-read="title"]');
    if (title) focusTargetSafely(title, dialog);
  }, [task.id]);
  let fieldId: string | null = null;
  if (edit.activeField) fieldId = `field:${userId}:${task.id}:${edit.activeField}`;
  else if (descriptionEdit.editing) fieldId = `field:${userId}:${task.id}:description`;
  else if (tagsEdit.editing) fieldId = `field:${userId}:${task.id}:tags`;
  useEffect(() => {
    if (!fieldId) return;
    registerDraft?.({
      id: fieldId,
      kind: 'field',
      dirty: activeDirty,
      pending: activePending,
      save: () => saveRef.current(),
      discard: () => cancelRef.current(),
    });
  }, [registerDraft, fieldId, activeDirty, activePending]);
  useEffect(() => {
    if (!fieldId) return;
    return () => clearDraft?.(fieldId);
  }, [clearDraft, fieldId]);

  function resolveFieldTarget(field: TaskFieldName): HTMLElement | null {
    return (
      detailRef.current?.querySelector<HTMLElement>(`[data-task-field-read="${field}"]`) ?? null
    );
  }

  function resolveDescriptionTarget(): HTMLElement | null {
    return detailRef.current?.querySelector<HTMLElement>('[data-task-description-read]') ?? null;
  }

  function resolveTagsTarget(): HTMLElement | null {
    return detailRef.current?.querySelector<HTMLElement>('[data-task-tags-read]') ?? null;
  }

  function resolveCompletionTarget(): HTMLElement | null {
    return detailRef.current?.querySelector<HTMLElement>('[data-task-completion-toggle]') ?? null;
  }

  function requestCompletion(trigger: HTMLElement) {
    if (completionCheckPendingRef.current || gate.checking) return;
    if (!completion.completed) completionCheckPendingRef.current = true;
    completionOriginRef.current = trigger;
    gate.requestToggle(trigger);
  }

  function retryChecklistCheck() {
    if (completionCheckPendingRef.current || gate.checking) return;
    completionCheckPendingRef.current = true;
    gate.retry();
  }

  function retryCompletionSave() {
    if (retrySavePendingRef.current || completion.saving) return;
    retrySavePendingRef.current = true;
    focusHandoff.request(resolveCompletionTarget);
    completion.retry();
  }

  async function saveFromControl(
    save: () => Promise<boolean>,
    resolveTarget: () => HTMLElement | null
  ) {
    if (userSavePendingRef.current) return;
    userSavePendingRef.current = true;
    focusHandoff.request(resolveTarget);
    try {
      if (!(await save())) focusHandoff.cancel();
    } finally {
      userSavePendingRef.current = false;
    }
  }

  function cancelFromControl(cancel: () => void, resolveTarget: () => HTMLElement | null) {
    if (userSavePendingRef.current) return;
    focusHandoff.request(resolveTarget);
    cancel();
  }

  const editorProps = {
    completed: completion.completed,
    activeField: edit.activeField,
    draft: edit.draft,
    dirty: edit.dirty,
    pending: edit.pending,
    error: edit.error,
    onActivate: (field: 'title' | 'priority' | 'dueDate') => {
      if (
        !checklistEditing &&
        !descriptionEdit.editing &&
        !descriptionEdit.pending &&
        !tagsEdit.editing &&
        !tagsEdit.pending
      ) {
        edit.activate(field);
      }
    },
    onDraftChange: edit.setDraft,
    onSave: () =>
      void saveFromControl(edit.save, () => resolveFieldTarget(edit.activeField ?? 'title')),
    onCancel: () =>
      cancelFromControl(edit.cancel, () => resolveFieldTarget(edit.activeField ?? 'title')),
  };

  return (
    <div ref={detailRef} className="space-y-6 px-6 py-7">
      {edit.activeField === 'title' ? (
        <div
          role="heading"
          aria-level={1}
          aria-label={task.title}
          className="mt-[32px] mb-[32px] flex items-start gap-3 max-[1024px]:mt-[20px] max-[1024px]:mb-[20px] font-[family-name:var(--heading)] tracking-[-1.68px]"
        >
          <TaskCompletionToggle
            taskKey={task.key}
            completed={completion.completed}
            pending={gate.checking}
            onToggle={requestCompletion}
          />
          <div className="min-w-0 flex-1">
            <TaskFieldEditor field="title" value={task.title} {...editorProps} />
            <TaskCompletionFeedback
              taskKey={task.key}
              saving={completion.saving}
              error={completion.error}
              onRetry={retryCompletionSave}
            />
          </div>
        </div>
      ) : (
        <h1 aria-label={task.title} className="flex items-start gap-3">
          <TaskCompletionToggle
            taskKey={task.key}
            completed={completion.completed}
            pending={gate.checking}
            onToggle={requestCompletion}
          />
          <div className="min-w-0 flex-1">
            <TaskFieldEditor field="title" value={task.title} {...editorProps} />
            <TaskCompletionFeedback
              taskKey={task.key}
              saving={completion.saving}
              error={completion.error}
              onRetry={retryCompletionSave}
            />
          </div>
        </h1>
      )}
      <TaskDescriptionField
        value={unsupportedDescription ? rawDescription : description}
        unavailable={unsupportedDescription}
        editing={descriptionEdit.editing}
        draft={descriptionEdit.draft}
        dirty={descriptionEdit.dirty}
        pending={descriptionEdit.pending}
        blocked={
          Boolean(edit.activeField) ||
          edit.pending ||
          checklistEditing ||
          tagsEdit.editing ||
          tagsEdit.pending
        }
        error={descriptionEdit.error}
        onActivate={() => {
          if (!edit.activeField && !edit.pending && !checklistEditing) descriptionEdit.activate();
        }}
        onChange={descriptionEdit.change}
        onSave={() => void saveFromControl(descriptionEdit.save, resolveDescriptionTarget)}
        onCancel={() => cancelFromControl(descriptionEdit.cancel, resolveDescriptionTarget)}
      />
      <ChecklistSection
        taskId={task.id}
        userId={userId}
        items={task.checklist}
        editBlocked={
          Boolean(edit.activeField) ||
          edit.pending ||
          descriptionEdit.editing ||
          descriptionEdit.pending ||
          tagsEdit.editing ||
          tagsEdit.pending
        }
        onEditSessionChange={setChecklistEditing}
      />
      <TaskCompletionGateControls taskKey={task.key} gate={gate} onRetry={retryChecklistCheck} />
      <dl className="flex flex-wrap gap-x-6 gap-y-3 border-t border-border pt-5 text-sm">
        <div className="space-y-1">
          <dt className="text-xs text-muted-foreground">Priority</dt>
          <dd>
            <TaskFieldEditor field="priority" value={task.priority} {...editorProps} />
          </dd>
        </div>
        <div className="space-y-1">
          <dt className="text-xs text-muted-foreground">Due date</dt>
          <dd>
            <TaskFieldEditor field="dueDate" value={task.dueDate} {...editorProps} />
          </dd>
        </div>
        <div className="min-w-[18rem] space-y-1">
          <dt className="text-xs text-muted-foreground">Tags</dt>
          <dd>
            <TaskTagsField
              task={task}
              userId={userId}
              edit={tagsEdit}
              blocked={
                Boolean(edit.activeField) ||
                edit.pending ||
                descriptionEdit.editing ||
                descriptionEdit.pending ||
                checklistEditing
              }
              onSave={() => void saveFromControl(tagsEdit.save, resolveTagsTarget)}
              onCancel={() => cancelFromControl(tagsEdit.cancel, resolveTagsTarget)}
            />
          </dd>
        </div>
      </dl>
    </div>
  );
}
