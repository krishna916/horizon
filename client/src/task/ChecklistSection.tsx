import { Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusHandoff } from '../lib/useFocusHandoff';
import { ChecklistItemRow } from './ChecklistItemRow';
import { ChecklistReorder } from './ChecklistReorder';
import type { ChecklistReorderDraftState } from './ChecklistReorder';
import { ChecklistUndo } from './ChecklistUndo';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import type { ChecklistItem } from './types';
import { useTaskChecklist } from './useTaskChecklist';

interface ChecklistSectionProps {
  readonly taskId: number;
  readonly userId: number;
  readonly items: ChecklistItem[];
  readonly editBlocked: boolean;
  readonly onEditSessionChange: (active: boolean) => void;
}

interface TitleEdit {
  itemId: number;
  originalTitle: string;
  draft: string;
}

export function ChecklistSection({
  taskId,
  userId,
  items,
  editBlocked,
  onEditSessionChange,
}: ChecklistSectionProps) {
  const checklist = useTaskChecklist(userId, taskId);
  const draftGuard = useTaskDraftGuard();
  const [quickAddTitle, setQuickAddTitle] = useState('');
  const [titleEdit, setTitleEdit] = useState<TitleEdit | null>(null);
  const [reordering, setReordering] = useState(false);
  const [reorderDraft, setReorderDraft] = useState<ChecklistReorderDraftState | null>(null);
  const [actionError, setActionError] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [hiddenItemIds, setHiddenItemIds] = useState<Set<number>>(() => new Set());
  const [removedItem, setRemovedItem] = useState<ChecklistItem | null>(null);
  const restoredReorderItemIdRef = useRef<number | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const actionPendingRef = useRef(false);
  const retryRef = useRef<(() => Promise<unknown>) | null>(null);
  const retryingTitleIdRef = useRef<number | null>(null);
  const reorderActionRef = useRef(checklist.reorderItems);
  const focusHandoff = useFocusHandoff();
  const requestFocus = focusHandoff.request;
  const pending = actionPending || checklist.isPending;
  const blocked = editBlocked || Boolean(reorderDraft?.dirty || reorderDraft?.pending);
  const isTitleEditing = titleEdit !== null;
  const isChecklistEditing = isTitleEditing || reordering;
  const checklistDraftId = `checklist:${userId}:${taskId}`;
  const registerDraft = draftGuard?.register;
  const clearDraft = draftGuard?.clear;
  const titleIsDirty = Boolean(titleEdit && titleEdit.draft.trim() !== titleEdit.originalTitle);
  const draftIsDirty = titleIsDirty || Boolean(reorderDraft?.dirty);
  const draftIsPending = pending || Boolean(reorderDraft?.pending);

  useEffect(() => {
    reorderActionRef.current = checklist.reorderItems;
  }, [checklist.reorderItems]);

  useEffect(() => {
    onEditSessionChange(isChecklistEditing);
    return () => onEditSessionChange(false);
  }, [isChecklistEditing, onEditSessionChange]);

  const saveGuardDraftRef = useRef<() => Promise<boolean>>(async () => false);
  const discardGuardDraftRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    saveGuardDraftRef.current = async () => {
      if (titleEdit && titleIsDirty) {
        try {
          await checklist.patchItem(titleEdit.itemId, { title: titleEdit.draft.trim() });
          return true;
        } catch {
          return false;
        }
      }
      if (reorderDraft?.dirty) return reorderDraft.save();
      return true;
    };
    discardGuardDraftRef.current = () => {
      if (titleEdit) setTitleEdit(null);
      if (reorderDraft) reorderDraft.discard();
    };
  }, [checklist, reorderDraft, titleEdit, titleIsDirty]);

  useEffect(() => {
    if (!registerDraft || !clearDraft) return;
    if (!isChecklistEditing) {
      clearDraft(checklistDraftId);
      return;
    }
    registerDraft({
      id: checklistDraftId,
      kind: 'checklist',
      dirty: draftIsDirty,
      pending: draftIsPending,
      save: () => saveGuardDraftRef.current(),
      discard: () => discardGuardDraftRef.current(),
    });
  }, [
    checklistDraftId,
    clearDraft,
    draftIsDirty,
    draftIsPending,
    isChecklistEditing,
    registerDraft,
  ]);

  useEffect(() => {
    if (!clearDraft) return;
    return () => clearDraft(checklistDraftId);
  }, [checklistDraftId, clearDraft]);

  const orderedItems = useMemo(
    () =>
      [...items]
        .filter((item) => !hiddenItemIds.has(item.id))
        .sort((left, right) => left.position - right.position),
    [hiddenItemIds, items]
  );

  function mutationIsPending() {
    return actionPendingRef.current || checklist.isPending;
  }

  function resolveEditButton(itemId: number): HTMLElement | null {
    return (
      sectionRef.current?.querySelector<HTMLElement>(
        `[data-checklist-item="${itemId}"] [data-checklist-edit]`
      ) ?? null
    );
  }

  function resolveTitleInput(itemId: number): HTMLInputElement | null {
    return (
      sectionRef.current?.querySelector<HTMLInputElement>(
        `[data-checklist-item="${itemId}"] input[aria-label="Checklist item title"]`
      ) ?? null
    );
  }

  function resolveChecklistFallback(): HTMLElement | null {
    const titleInput = sectionRef.current?.querySelector<HTMLInputElement>(
      'input[aria-label="Checklist item title"]'
    );
    return (
      titleInput ??
      sectionRef.current?.querySelector<HTMLElement>('#task-checklist-heading') ??
      null
    );
  }

  function resolveAvailableEditButton(itemId: number): HTMLElement | null {
    const editButton = resolveEditButton(itemId);
    if (editButton && !editButton.matches(':disabled')) return editButton;
    return resolveChecklistFallback();
  }

  function resolveAddOrFallback(): HTMLElement | null {
    const addInput = addInputRef.current;
    if (addInput && !addInput.disabled) return addInput;
    return resolveChecklistFallback();
  }

  function resolveUndoButton(): HTMLElement | null {
    return sectionRef.current?.querySelector<HTMLElement>('[data-checklist-undo]') ?? null;
  }

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    if (mutationIsPending()) return false;
    actionPendingRef.current = true;
    setActionPending(true);
    retryRef.current = action;
    setActionError(false);
    try {
      await action();
      retryRef.current = null;
      return true;
    } catch {
      setActionError(true);
      focusHandoff.cancel();
      return false;
    } finally {
      actionPendingRef.current = false;
      setActionPending(false);
    }
  }

  function addItem() {
    const title = quickAddTitle.trim();
    if (!title || blocked || isTitleEditing || mutationIsPending()) return;
    focusHandoff.request(() => addInputRef.current);
    void run(async () => {
      await checklist.addItem(title);
      setQuickAddTitle('');
    });
  }

  function saveTitle() {
    if (!titleEdit?.draft.trim() || blocked || mutationIsPending()) return;
    const { itemId, draft } = titleEdit;
    focusHandoff.request(() => resolveEditButton(itemId));
    void run(async () => {
      await checklist.patchItem(itemId, { title: draft.trim() });
      if (
        retryingTitleIdRef.current === itemId &&
        document.activeElement === resolveTitleInput(itemId)
      ) {
        focusHandoff.request(() => resolveAvailableEditButton(itemId));
      }
      setTitleEdit(null);
    });
  }

  function beginTitleEdit(item: ChecklistItem) {
    if (blocked || mutationIsPending() || isTitleEditing) return;
    setTitleEdit({ itemId: item.id, originalTitle: item.title, draft: item.title });
  }

  function cancelTitleEdit(itemId: number) {
    if (blocked || mutationIsPending()) return;
    focusHandoff.request(() => resolveEditButton(itemId));
    setTitleEdit(null);
  }

  function changeDueDate(itemId: number, dueDate: string | null) {
    if (blocked || mutationIsPending() || isTitleEditing) return;
    void run(() => checklist.patchItem(itemId, { dueDate }));
  }

  function setCompletion(itemId: number, complete: boolean) {
    if (blocked || mutationIsPending() || isTitleEditing) return;
    focusHandoff.request(
      () =>
        sectionRef.current?.querySelector<HTMLElement>(
          `[data-checklist-item="${itemId}"] input[type="checkbox"]`
        ) ?? null
    );
    void run(() => (complete ? checklist.completeItem(itemId) : checklist.reopenItem(itemId)));
  }

  const saveReorder = useCallback(async (orderedIds: number[]) => {
    try {
      await reorderActionRef.current(orderedIds);
      return true;
    } catch {
      return false;
    }
  }, []);

  const requestReorderFocus = useCallback(() => {
    requestFocus(
      () =>
        sectionRef.current?.querySelector<HTMLElement>('[data-checklist-reorder]') ??
        sectionRef.current?.querySelector<HTMLElement>('#task-checklist-heading') ??
        null
    );
  }, [requestFocus]);

  const takeRestoredItemFocus = useCallback(() => {
    const itemId = restoredReorderItemIdRef.current;
    restoredReorderItemIdRef.current = null;
    return itemId;
  }, []);

  const cancelReorder = useCallback(() => {
    setReordering(false);
    setReorderDraft(null);
  }, []);

  function removeItem(item: ChecklistItem) {
    if (blocked || isTitleEditing || mutationIsPending()) return;
    const itemIndex = orderedItems.findIndex((candidate) => candidate.id === item.id);
    const nextItemId = orderedItems[itemIndex + 1]?.id ?? orderedItems[itemIndex - 1]?.id;
    const resolveNeighbor = () =>
      nextItemId === undefined ? addInputRef.current : resolveEditButton(nextItemId);
    focusHandoff.request(resolveNeighbor);
    let removeStarted = false;
    void run(async () => {
      removeStarted = true;
      setHiddenItemIds((current) => new Set(current).add(item.id));
      setRemovedItem(null);
      try {
        await checklist.removeItem(item.id);
        setRemovedItem(item);
      } catch (error) {
        setHiddenItemIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
        throw error;
      }
    }).then((saved) => {
      if (!saved && removeStarted && document.activeElement === resolveNeighbor()) {
        focusHandoff.request(() => resolveEditButton(item.id));
      }
    });
  }

  async function undoRemovedItem(): Promise<boolean> {
    if (!removedItem || mutationIsPending()) return false;
    const itemId = removedItem.id;
    if (!reordering) focusHandoff.request(resolveUndoButton);
    actionPendingRef.current = true;
    setActionPending(true);
    try {
      await checklist.restoreItem(itemId);
      if (reordering) restoredReorderItemIdRef.current = itemId;
      setHiddenItemIds((current) => {
        const next = new Set(current);
        next.delete(itemId);
        return next;
      });
      if (!reordering && document.activeElement === resolveUndoButton()) {
        focusHandoff.request(() => resolveAvailableEditButton(itemId));
      }
      return true;
    } catch (error) {
      focusHandoff.cancel();
      throw error;
    } finally {
      actionPendingRef.current = false;
      setActionPending(false);
    }
  }

  const dismissUndo = useCallback(() => setRemovedItem(null), []);
  function expireUndo(focusAddField: boolean) {
    if (focusAddField) focusHandoff.request(resolveAddOrFallback);
    setRemovedItem(null);
  }

  function retryChecklistAction() {
    if (blocked || mutationIsPending() || !retryRef.current) return;
    const retry = retryRef.current;
    const retryingItemId = titleEdit?.itemId;
    retryingTitleIdRef.current = retryingItemId ?? null;
    focusHandoff.request(() => {
      if (retryingItemId !== undefined) {
        return resolveTitleInput(retryingItemId) ?? resolveAvailableEditButton(retryingItemId);
      }
      return resolveAddOrFallback();
    });
    void run(async () => retry()).then(() => {
      retryingTitleIdRef.current = null;
    });
  }

  return (
    <section
      ref={sectionRef}
      aria-labelledby="task-checklist-heading"
      className="space-y-3"
      data-task-draft-scope={isChecklistEditing ? 'true' : undefined}
    >
      <header className="flex items-center justify-between gap-3">
        <h2
          id="task-checklist-heading"
          tabIndex={-1}
          className="text-base font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          Checklist
        </h2>
        {!reordering && orderedItems.length > 1 && (
          <button
            type="button"
            aria-label="Reorder checklist"
            data-checklist-reorder
            disabled={blocked || isTitleEditing || pending}
            onClick={() => setReordering(true)}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reorder
          </button>
        )}
      </header>
      {reordering ? (
        <ChecklistReorder
          items={orderedItems}
          onSave={saveReorder}
          onCancel={cancelReorder}
          onRequestReturnFocus={requestReorderFocus}
          takeRestoredItemFocus={takeRestoredItemFocus}
          onSessionChange={setReordering}
          onDraftStateChange={setReorderDraft}
        />
      ) : orderedItems.length > 0 ? (
        <ul className="divide-y divide-border" aria-label="Checklist items">
          {orderedItems.map((item) => {
            const editingTitle = titleEdit?.itemId === item.id;
            return (
              <ChecklistItemRow
                key={item.id}
                item={item}
                disabled={blocked || (isTitleEditing && !editingTitle)}
                pending={pending}
                editingTitle={editingTitle}
                titleDraft={editingTitle ? titleEdit.draft : ''}
                onTitleDraftChange={(draft) => {
                  if (blocked || mutationIsPending()) return;
                  setTitleEdit({ itemId: item.id, originalTitle: item.title, draft });
                }}
                onBeginTitleEdit={() => beginTitleEdit(item)}
                onSaveTitle={saveTitle}
                onCancelTitle={() => cancelTitleEdit(item.id)}
                onDueDateChange={(dueDate) => changeDueDate(item.id, dueDate)}
                onComplete={() => setCompletion(item.id, true)}
                onReopen={() => setCompletion(item.id, false)}
                onRemove={() => removeItem(item)}
              />
            );
          })}
        </ul>
      ) : null}
      {!reordering && (
        <div className="flex items-center gap-2">
          <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={addInputRef}
            type="text"
            aria-label="Add checklist item"
            value={quickAddTitle}
            maxLength={255}
            disabled={blocked || isTitleEditing}
            readOnly={pending}
            onChange={(event) => {
              if (mutationIsPending()) return;
              setQuickAddTitle(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (mutationIsPending()) {
                if (event.key === 'Enter') event.preventDefault();
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                addItem();
              }
            }}
            placeholder="Add an item…"
            className="min-h-10 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 read-only:cursor-not-allowed read-only:opacity-50"
          />
        </div>
      )}
      {actionError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-foreground">
          <p>Could not save checklist changes.</p>
          <button
            type="button"
            disabled={blocked}
            aria-disabled={pending || undefined}
            onClick={retryChecklistAction}
            className="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            Retry checklist change
          </button>
        </div>
      )}
      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          Saving checklist…
        </p>
      )}
      <ChecklistUndo
        key={removedItem?.id ?? 'none'}
        removedItem={removedItem}
        pending={pending}
        onUndo={undoRemovedItem}
        onDismiss={dismissUndo}
        onExpire={expireUndo}
      />
    </section>
  );
}
