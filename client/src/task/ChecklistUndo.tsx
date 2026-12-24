import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChecklistItem } from './types';

interface ChecklistUndoProps {
  readonly removedItem: ChecklistItem | null;
  readonly pending: boolean;
  readonly onUndo: () => Promise<boolean>;
  readonly onDismiss: () => void;
  readonly onExpire: (focusAddField: boolean) => void;
}

type UndoPhase = 'idle' | 'restoring' | 'failed' | 'resolved';

export function ChecklistUndo({
  removedItem,
  pending,
  onUndo,
  onDismiss,
  onExpire,
}: ChecklistUndoProps) {
  const [phase, setPhase] = useState<UndoPhase>('idle');
  const phaseRef = useRef<UndoPhase>('idle');
  const attemptRef = useRef(0);
  const timeoutRef = useRef<number | null>(null);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const onDismissRef = useRef(onDismiss);
  const onExpireRef = useRef(onExpire);
  const onUndoRef = useRef(onUndo);
  const removedItemId = removedItem?.id;

  const armExpiry = useCallback((delay: number) => {
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null;
      if (phaseRef.current === 'idle') {
        onExpireRef.current(document.activeElement === undoButtonRef.current);
      }
    }, delay);
  }, []);

  useEffect(() => {
    onDismissRef.current = onDismiss;
    onExpireRef.current = onExpire;
    onUndoRef.current = onUndo;
  }, [onDismiss, onExpire, onUndo]);

  useEffect(() => {
    if (removedItemId === undefined) return;
    armExpiry(8_000);
    return () => {
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
      attemptRef.current += 1;
    };
  }, [armExpiry, removedItemId]);

  async function undo() {
    if (
      pending ||
      !removedItem ||
      phaseRef.current === 'restoring' ||
      phaseRef.current === 'resolved'
    ) {
      return;
    }
    const previousPhase = phaseRef.current;
    phaseRef.current = 'restoring';
    setPhase('restoring');
    const attempt = ++attemptRef.current;
    try {
      const restored = await onUndoRef.current();
      if (attempt !== attemptRef.current) return;
      if (!restored) {
        phaseRef.current = previousPhase;
        setPhase(previousPhase);
        if (timeoutRef.current === null && previousPhase === 'idle') armExpiry(0);
        return;
      }
      phaseRef.current = 'resolved';
      setPhase('resolved');
      onDismissRef.current();
    } catch {
      if (attempt !== attemptRef.current) return;
      phaseRef.current = 'failed';
      setPhase('failed');
    }
  }

  if (!removedItem) return null;

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground">
      <p>Removed {removedItem.title}</p>
      <button
        type="button"
        ref={undoButtonRef}
        data-checklist-undo
        aria-label={`Undo removing ${removedItem.title}`}
        aria-disabled={pending || phase === 'restoring' || phase === 'resolved' || undefined}
        onClick={() => void undo()}
        className="rounded-md px-2 py-1 font-medium underline underline-offset-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        Undo
      </button>
      {phase === 'failed' && (
        <div role="alert" className="flex items-center gap-2">
          <p>Could not undo checklist removal.</p>
          <button
            type="button"
            aria-disabled={pending || undefined}
            onClick={() => void undo()}
            className="rounded-md border border-border px-2 py-1 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            Retry undo checklist removal
          </button>
        </div>
      )}
    </div>
  );
}
