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

interface ChecklistReorderProps {
  readonly items: ChecklistItem[];
  readonly onSave: (orderedIds: number[]) => Promise<boolean>;
  readonly onCancel: () => void;
  readonly onRequestReturnFocus: () => void;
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

export function ChecklistReorder({
  items,
  onSave,
  onCancel,
  onRequestReturnFocus,
  onSessionChange,
  onDraftStateChange,
}: ChecklistReorderProps) {
  const baselineIds = useMemo(() => items.map((item) => item.id), [items]);
  const initialFirstIdRef = useRef<number | undefined>(baselineIds[0]);
  const [orderedIds, setOrderedIds] = useState(baselineIds);
  const [pending, setPending] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const draggedId = useRef<number | null>(null);
  const pendingRef = useRef(false);
  const focusHandoff = useFocusHandoff();
  const requestFocus = focusHandoff.request;
  const itemById = new Map(items.map((item) => [item.id, item]));
  const dirty =
    orderedIds.length !== baselineIds.length ||
    orderedIds.some((id, index) => id !== baselineIds[index]);

  const resolveMoveButton = useCallback((itemId: number, direction: 'up' | 'down') => {
    return (
      rootRef.current?.querySelector<HTMLElement>(
        `[data-checklist-reorder-item="${itemId}"] [data-checklist-move="${direction}"]`
      ) ?? null
    );
  }, []);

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
    <div ref={rootRef} className="space-y-3" aria-label="Reorder checklist">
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
          aria-disabled={pending || undefined}
          onClick={() => void saveFromButton()}
          disabled={!dirty}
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
