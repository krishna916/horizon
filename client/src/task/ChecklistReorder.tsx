import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFocusHandoff } from '../lib/useFocusHandoff';
import type { ChecklistItem } from './types';

export interface ChecklistReorderDraftState {
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly save: () => Promise<boolean>;
  readonly discard: () => void;
}

interface ReorderFocusReconciliation {
  readonly previousIds: number[];
  readonly reconciledIds: number[];
}

interface ChecklistReorderProps {
  readonly items: ChecklistItem[];
  readonly onSave: (orderedIds: number[]) => Promise<boolean>;
  readonly onCancel: () => void;
  readonly onRequestReturnFocus: () => void;
  readonly takeRestoredItemFocus?: () => number | null;
  readonly onSessionChange: (active: boolean) => void;
  readonly onDraftStateChange: (state: ChecklistReorderDraftState | null) => void;
}

function moveItem(ids: number[], from: number, to: number): number[] {
  if (to < 0 || to >= ids.length || from === to) return ids;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return ids;
  next.splice(to, 0, moved);
  return next;
}

type ReorderFocus =
  | { readonly itemId: number; readonly kind: 'grip' }
  | { readonly itemId: number; readonly kind: 'move'; readonly direction: 'up' | 'down' };

type ReconcileFocusTarget =
  | { readonly kind: 'move'; readonly itemId: number; readonly direction: 'up' | 'down' }
  | { readonly kind: 'grip'; readonly itemId: number }
  | { readonly kind: 'save' }
  | { readonly kind: 'return' };

function reconcileOrder(currentIds: number[], items: ChecklistItem[]): number[] {
  const activeIds = new Set(items.map((item) => item.id));
  const nextIds = currentIds.filter((id) => activeIds.has(id));
  const includedIds = new Set(nextIds);

  items.forEach((item, index) => {
    if (includedIds.has(item.id)) return;
    nextIds.splice(Math.min(index, nextIds.length), 0, item.id);
    includedIds.add(item.id);
  });

  return nextIds;
}

function sameOrder(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function availableMoveDirection(
  ids: number[],
  itemId: number,
  preferred: 'up' | 'down'
): 'up' | 'down' | null {
  const index = ids.indexOf(itemId);
  if (index < 0 || ids.length < 2) return null;
  if (preferred === 'up') return index === 0 ? 'down' : 'up';
  return index === ids.length - 1 ? 'up' : 'down';
}

function adjacentSurvivingItem(previousIds: number[], currentIds: number[], itemId: number) {
  const index = previousIds.indexOf(itemId);
  if (index < 0) return undefined;
  const activeIds = new Set(currentIds);
  return (
    previousIds.slice(index + 1).find((id) => activeIds.has(id)) ??
    previousIds
      .slice(0, index)
      .reverse()
      .find((id) => activeIds.has(id))
  );
}

function restoredItemFocusTarget(
  reconciledIds: number[],
  restoredItemId: number
): ReconcileFocusTarget {
  const direction = availableMoveDirection(reconciledIds, restoredItemId, 'down');
  if (reconciledIds.includes(restoredItemId) && direction !== null) {
    return { kind: 'move', itemId: restoredItemId, direction };
  }
  return { kind: 'return' };
}

function disappearingGripFocusTarget(
  previousIds: number[],
  reconciledIds: number[],
  itemId: number
): ReconcileFocusTarget | null {
  if (reconciledIds.includes(itemId)) return null;
  const neighborId = adjacentSurvivingItem(previousIds, reconciledIds, itemId);
  if (neighborId === undefined) return { kind: 'save' };
  return { kind: 'grip', itemId: neighborId };
}

function survivingMoveFocusTarget(
  reconciledIds: number[],
  itemId: number,
  preferredDirection: 'up' | 'down',
  focusIsBody: boolean
): ReconcileFocusTarget | null {
  const direction = availableMoveDirection(reconciledIds, itemId, preferredDirection);
  if (direction === null) return { kind: 'save' };
  if (direction !== preferredDirection || focusIsBody) {
    return { kind: 'move', itemId, direction };
  }
  return null;
}

function disappearingMoveFocusTarget(
  previousIds: number[],
  reconciledIds: number[],
  itemId: number,
  preferredDirection: 'up' | 'down'
): ReconcileFocusTarget {
  const neighborId = adjacentSurvivingItem(previousIds, reconciledIds, itemId);
  if (neighborId === undefined) return { kind: 'save' };
  const direction = availableMoveDirection(reconciledIds, neighborId, preferredDirection);
  if (direction === null) return { kind: 'save' };
  return { kind: 'move', itemId: neighborId, direction };
}

function moveFocusTarget(
  previousIds: number[],
  reconciledIds: number[],
  focusedControl: Extract<ReorderFocus, { kind: 'move' }>,
  focusIsBody: boolean
): ReconcileFocusTarget | null {
  if (!reconciledIds.includes(focusedControl.itemId)) {
    return disappearingMoveFocusTarget(
      previousIds,
      reconciledIds,
      focusedControl.itemId,
      focusedControl.direction
    );
  }
  return survivingMoveFocusTarget(
    reconciledIds,
    focusedControl.itemId,
    focusedControl.direction,
    focusIsBody
  );
}

function focusTargetForReconciliation(
  previousIds: number[],
  reconciledIds: number[],
  restoredItemId: number | null,
  focusedControl: ReorderFocus | null,
  focusIsOwned: boolean,
  focusIsBody: boolean
): ReconcileFocusTarget | null {
  if (!focusIsOwned) return null;
  if (restoredItemId !== null) return restoredItemFocusTarget(reconciledIds, restoredItemId);
  if (focusedControl === null) return null;
  if (focusedControl.kind === 'grip') {
    return disappearingGripFocusTarget(previousIds, reconciledIds, focusedControl.itemId);
  }
  return moveFocusTarget(previousIds, reconciledIds, focusedControl, focusIsBody);
}

export function ChecklistReorder({
  items,
  onSave,
  onCancel,
  onRequestReturnFocus,
  takeRestoredItemFocus,
  onSessionChange,
  onDraftStateChange,
}: ChecklistReorderProps) {
  const baselineIds = useMemo(() => items.map((item) => item.id), [items]);
  const initialFirstIdRef = useRef<number | undefined>(baselineIds[0]);
  const [orderedIds, setOrderedIds] = useState(baselineIds);
  const [pending, setPending] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [itemsAtDraft, setItemsAtDraft] = useState(items);
  const [focusReconciliation, setFocusReconciliation] = useState<ReorderFocusReconciliation | null>(
    null
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const draggedId = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const lastFocusedElementRef = useRef<HTMLElement | null>(null);
  const lastFocusedControlRef = useRef<ReorderFocus | null>(null);
  const handledFocusReconciliationRef = useRef<ReorderFocusReconciliation | null>(null);
  const previousSaveFailedRef = useRef(saveFailed);
  const focusHandoff = useFocusHandoff();
  const requestFocus = focusHandoff.request;
  const itemById = new Map(items.map((item) => [item.id, item]));
  const dirty =
    orderedIds.length !== baselineIds.length ||
    orderedIds.some((id, index) => id !== baselineIds[index]);

  if (!pending && itemsAtDraft !== items) {
    const draftWasClean = sameOrder(
      orderedIds,
      itemsAtDraft.map((item) => item.id)
    );
    const reconciledIds = draftWasClean
      ? items.map((item) => item.id)
      : reconcileOrder(orderedIds, items);
    setItemsAtDraft(items);
    if (!sameOrder(orderedIds, reconciledIds)) {
      setOrderedIds(reconciledIds);
      setFocusReconciliation({ previousIds: orderedIds, reconciledIds });
    }
    if (sameOrder(reconciledIds, baselineIds) && saveFailed) setSaveFailed(false);
  }

  const resolveMoveButton = useCallback((itemId: number, direction: 'up' | 'down') => {
    return (
      rootRef.current?.querySelector<HTMLElement>(
        `[data-checklist-reorder-item="${itemId}"] [data-checklist-move="${direction}"]`
      ) ?? null
    );
  }, []);

  const resolveGripButton = useCallback((itemId: number) => {
    return (
      rootRef.current?.querySelector<HTMLElement>(
        `[data-checklist-reorder-item="${itemId}"] button[aria-label^="Reorder checklist item "]`
      ) ?? null
    );
  }, []);

  useLayoutEffect(() => {
    if (!focusReconciliation || handledFocusReconciliationRef.current === focusReconciliation) {
      return;
    }
    handledFocusReconciliationRef.current = focusReconciliation;
    const { previousIds, reconciledIds } = focusReconciliation;

    const activeElement = document.activeElement;
    const focusIsOwned =
      activeElement === document.body || Boolean(rootRef.current?.contains(activeElement));
    const restoredItemId = takeRestoredItemFocus?.() ?? null;
    const focusTarget = focusTargetForReconciliation(
      previousIds,
      reconciledIds,
      restoredItemId,
      lastFocusedControlRef.current,
      focusIsOwned,
      activeElement === document.body
    );

    switch (focusTarget?.kind) {
      case 'move':
        requestFocus(() => resolveMoveButton(focusTarget.itemId, focusTarget.direction));
        break;
      case 'grip':
        requestFocus(() => resolveGripButton(focusTarget.itemId));
        break;
      case 'save':
        requestFocus(() => saveButtonRef.current);
        break;
      case 'return':
        onRequestReturnFocus();
        break;
    }
  }, [
    focusReconciliation,
    onRequestReturnFocus,
    requestFocus,
    resolveGripButton,
    resolveMoveButton,
    takeRestoredItemFocus,
  ]);

  useLayoutEffect(() => {
    const saveFailureWasCleared = previousSaveFailedRef.current && !saveFailed;
    previousSaveFailedRef.current = saveFailed;
    const lastFocusedElement = lastFocusedElementRef.current;
    if (
      saveFailureWasCleared &&
      document.activeElement === document.body &&
      lastFocusedElement?.matches('[data-checklist-order-retry]') &&
      !lastFocusedElement.isConnected
    ) {
      requestFocus(() => saveButtonRef.current);
    }
  }, [requestFocus, saveFailed]);

  useLayoutEffect(() => {
    const firstId = initialFirstIdRef.current;
    if (firstId === undefined) return;
    requestFocus(() => resolveMoveButton(firstId, 'down'));
  }, [requestFocus, resolveMoveButton]);

  const cancel = useCallback(
    (returnFocus = false) => {
      if (pendingRef.current) return;
      setOrderedIds(baselineIds);
      setSaveFailed(false);
      onDraftStateChange(null);
      onSessionChange(false);
      if (returnFocus) onRequestReturnFocus();
      onCancel();
    },
    [baselineIds, onCancel, onDraftStateChange, onRequestReturnFocus, onSessionChange]
  );

  const persistOrder = useCallback(
    async (preserveSession: boolean): Promise<boolean> => {
      if (!dirty || pendingRef.current) return !dirty;
      pendingRef.current = true;
      setPending(true);
      setSaveFailed(false);
      try {
        const saved = await onSave([...orderedIds]);
        if (!saved) {
          pendingRef.current = false;
          setSaveFailed(true);
          setPending(false);
          return false;
        }
        pendingRef.current = false;
        setPending(false);
        if (!preserveSession) {
          if (saveButtonRef.current === document.activeElement) onRequestReturnFocus();
          onDraftStateChange(null);
          onSessionChange(false);
          onCancel();
        }
        return true;
      } catch {
        pendingRef.current = false;
        setSaveFailed(true);
        setPending(false);
        return false;
      }
    },
    [dirty, onCancel, onDraftStateChange, onRequestReturnFocus, onSave, onSessionChange, orderedIds]
  );

  const saveForGuard = useCallback(() => persistOrder(true), [persistOrder]);
  const discardForGuard = useCallback(() => cancel(), [cancel]);

  useEffect(() => {
    onSessionChange(true);
    return () => onSessionChange(false);
  }, [onSessionChange]);

  useEffect(() => {
    onDraftStateChange({ dirty, pending, save: saveForGuard, discard: discardForGuard });
  }, [dirty, discardForGuard, onDraftStateChange, pending, saveForGuard]);

  function announceMove(itemId: number, nextIds: number[]) {
    if (pendingRef.current) return;
    const item = itemById.get(itemId);
    const position = nextIds.indexOf(itemId);
    if (!item || position < 0) return;
    setOrderedIds(nextIds);
    if (sameOrder(nextIds, baselineIds)) setSaveFailed(false);
    setAnnouncement(`Moved ${item.title} to position ${position + 1} of ${nextIds.length}`);
  }

  function dropOn(targetId: number) {
    if (pendingRef.current) return;
    const sourceId = draggedId.current;
    draggedId.current = null;
    if (sourceId === null || sourceId === targetId) return;
    announceMove(
      sourceId,
      moveItem(orderedIds, orderedIds.indexOf(sourceId), orderedIds.indexOf(targetId))
    );
  }

  async function saveFromButton() {
    await persistOrder(false);
  }

  function moveWithKeyboard(itemId: number, direction: 'up' | 'down') {
    if (pendingRef.current) return;
    const from = orderedIds.indexOf(itemId);
    const nextIds = moveItem(orderedIds, from, from + (direction === 'up' ? -1 : 1));
    if (nextIds === orderedIds) return;

    const nextIndex = nextIds.indexOf(itemId);
    let focusDirection: 'up' | 'down' = direction;
    if (direction === 'up' && nextIndex === 0) {
      focusDirection = 'down';
    } else if (direction === 'down' && nextIndex === nextIds.length - 1) {
      focusDirection = 'up';
    }
    requestFocus(() => resolveMoveButton(itemId, focusDirection));
    announceMove(itemId, nextIds);
  }

  function retryOrder() {
    if (pendingRef.current) return;
    requestFocus(() => saveButtonRef.current);
    void persistOrder(false);
  }

  return (
    <div
      ref={rootRef}
      className="space-y-3"
      aria-label="Reorder checklist"
      onFocusCapture={(event) => {
        if (!(event.target instanceof HTMLElement)) {
          lastFocusedElementRef.current = null;
          lastFocusedControlRef.current = null;
          return;
        }
        lastFocusedElementRef.current = event.target;
        const row = event.target.closest<HTMLElement>('[data-checklist-reorder-item]');
        const itemId = Number(row?.dataset.checklistReorderItem);
        if (!row || !Number.isInteger(itemId)) {
          lastFocusedControlRef.current = null;
          return;
        }
        const direction =
          event.target.closest<HTMLElement>('[data-checklist-move]')?.dataset.checklistMove;
        if (direction === 'up' || direction === 'down') {
          lastFocusedControlRef.current = { itemId, kind: 'move', direction };
        } else if (event.target.closest('button[aria-label^="Reorder checklist item "]')) {
          lastFocusedControlRef.current = { itemId, kind: 'grip' };
        } else {
          lastFocusedControlRef.current = null;
        }
      }}
      onBlurCapture={(event) => {
        const nextTarget = event.relatedTarget;
        const nextRow =
          nextTarget instanceof Element
            ? nextTarget.closest<HTMLElement>('[data-checklist-reorder-item]')
            : null;
        if (!nextRow || !rootRef.current?.contains(nextRow)) {
          lastFocusedControlRef.current = null;
        }
        if (nextTarget !== null) {
          if (!(nextTarget instanceof Node) || !rootRef.current?.contains(nextTarget)) {
            lastFocusedElementRef.current = null;
          }
        } else if (event.target === lastFocusedElementRef.current && event.target.isConnected) {
          lastFocusedElementRef.current = null;
        }
      }}
    >
      <ul className="divide-y divide-border" aria-label="Checklist reorder draft">
        {orderedIds.map((id, index) => {
          const item = itemById.get(id);
          if (!item) return null;
          return (
            <li
              key={id}
              aria-label={item.title}
              data-checklist-reorder-item={id}
              draggable={!pending}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                dropOn(id);
              }}
              className="flex min-h-11 items-center gap-2 rounded-md px-1 py-1"
            >
              <button
                type="button"
                aria-label={`Reorder checklist item ${item.title}`}
                aria-disabled={pending || undefined}
                draggable={!pending}
                onDragStart={(event) => {
                  if (pendingRef.current) {
                    event.preventDefault();
                    return;
                  }
                  draggedId.current = id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', String(id));
                }}
                onDragEnd={() => {
                  draggedId.current = null;
                }}
                className="inline-flex size-8 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <GripVertical aria-hidden="true" className="size-4" />
              </button>
              <span className="min-w-0 flex-1 break-words text-base leading-6 text-foreground">
                {item.title}
              </span>
              <button
                type="button"
                aria-label={`Move ${item.title} up`}
                data-checklist-move="up"
                aria-disabled={pending || undefined}
                disabled={index === 0}
                onClick={() => moveWithKeyboard(id, 'up')}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <ArrowUp aria-hidden="true" className="size-4" />
              </button>
              <button
                type="button"
                aria-label={`Move ${item.title} down`}
                data-checklist-move="down"
                aria-disabled={pending || undefined}
                disabled={index === orderedIds.length - 1}
                onClick={() => moveWithKeyboard(id, 'down')}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
      <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
        {announcement}
      </p>
      {saveFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>Could not save checklist order.</p>
          <button
            type="button"
            data-checklist-order-retry
            aria-disabled={pending || undefined}
            onClick={retryOrder}
            className="rounded-md border border-border px-3 py-1.5 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            Retry checklist order
          </button>
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          ref={saveButtonRef}
          type="button"
          aria-disabled={!dirty || pending || undefined}
          onClick={() => void saveFromButton()}
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          {pending ? 'Saving…' : 'Save checklist order'}
        </button>
        <button
          type="button"
          aria-disabled={pending || undefined}
          onClick={() => cancel(true)}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          Cancel checklist order
        </button>
      </div>
    </div>
  );
}
