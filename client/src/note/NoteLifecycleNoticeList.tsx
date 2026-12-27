import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { useNoteFocus } from './NoteFocusContext';
import { useNoteLifecycle } from './NoteLifecycleProvider';
import type { NoteLifecycleNotice } from './NoteLifecycleProvider';

type NoticeAction = 'undo' | 'retry' | 'dismiss';

function stillOwnsFocus(source: HTMLElement): boolean {
  return (
    document.activeElement === source ||
    (!source.isConnected && document.activeElement === document.body)
  );
}

function findNoticeAction(noticeId: string, action: NoticeAction): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-note-notice-id="${noticeId}"] [data-note-notice-action="${action}"]`
  );
}

function isRetryableUndo(notice: NoteLifecycleNotice): boolean {
  return notice.kind === 'undo' && Boolean(notice.error) && notice.canRetry !== false;
}

function getNoticeMessage(notice: NoteLifecycleNotice): string {
  if (notice.kind === 'delete-unconfirmed')
    return `Couldn't confirm moving Note ${notice.noteId} to Trash`;
  const operationMessage = notice.operation === 'archive' ? 'archived' : 'moved to Trash';
  return `Note ${notice.noteId} ${operationMessage}`;
}

export function NoteLifecycleNoticeList(): React.JSX.Element | null {
  const lifecycle = useNoteLifecycle();
  const noteFocus = useNoteFocus();
  const { request } = useFocusHandoff();
  const pendingIdsRef = useRef(new Set<string>());
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<string>>(() => new Set());
  const visibleNotices = lifecycle.notices.filter((notice) => notice.ownerId === lifecycle.ownerId);

  function beginNoticeAction(notice: NoteLifecycleNotice): boolean {
    if (notice.pending || pendingIdsRef.current.has(notice.id)) return false;
    pendingIdsRef.current.add(notice.id);
    setPendingIds((current) => new Set(current).add(notice.id));
    return true;
  }

  function finishNoticeAction(noticeId: string): void {
    pendingIdsRef.current.delete(noticeId);
    setPendingIds((current) => {
      const next = new Set(current);
      next.delete(noticeId);
      return next;
    });
  }

  async function undoNotice(
    notice: NoteLifecycleNotice,
    source: HTMLElement,
    retry = false
  ): Promise<void> {
    if (!beginNoticeAction(notice)) return;
    if (retry) {
      setRetryingIds((current) => new Set(current).add(notice.id));
    }
    try {
      const succeeded = await lifecycle.undo(notice.id);
      if (!stillOwnsFocus(source)) return;
      if (succeeded) {
        const restoredArchived = notice.operation === 'archive' ? false : notice.archivedBefore;
        noteFocus?.requestNoticeFocus(
          {
            kind: 'restored-note',
            noteId: notice.noteId,
            waitForNote:
              restoredArchived ===
              (document.querySelector(
                '[data-session-focus-key="notes-collection-archived"][aria-pressed="true"]'
              ) !==
                null),
          },
          source
        );
      } else {
        request(() => (source.isConnected ? source : findNoticeAction(notice.id, 'dismiss')));
      }
    } finally {
      finishNoticeAction(notice.id);
      if (retry) {
        setRetryingIds((current) => {
          const next = new Set(current);
          next.delete(notice.id);
          return next;
        });
      }
    }
  }

  async function retryDelete(notice: NoteLifecycleNotice, source: HTMLElement): Promise<void> {
    if (!beginNoticeAction(notice)) return;
    try {
      const succeeded = await lifecycle.retryDelete(notice.id);
      if (!succeeded) {
        if (lifecycle.ownerId !== notice.ownerId || !stillOwnsFocus(source)) return;
        if (lifecycle.stateFor(notice.ownerId, notice.noteId).outcomeUnknown) {
          request(() => findNoticeAction(notice.id, 'retry'));
        } else {
          noteFocus?.requestNoticeFocus({ kind: 'page' }, source);
        }
        return;
      }
      if (!stillOwnsFocus(source)) {
        return;
      }
      noteFocus?.requestNoticeFocus({ kind: 'delete-retry', noteId: notice.noteId }, source);
    } finally {
      finishNoticeAction(notice.id);
    }
  }

  function dismissNotice(notice: NoteLifecycleNotice, source: HTMLElement): void {
    if (!beginNoticeAction(notice)) return;
    finishNoticeAction(notice.id);
    const index = visibleNotices.findIndex((item) => item.id === notice.id);
    const nextNotice = visibleNotices[index + 1];
    const previousNotice = visibleNotices[index - 1];
    lifecycle.dismiss(notice.id);
    if (!stillOwnsFocus(source)) return;
    if (nextNotice || previousNotice) {
      request(() => {
        if (nextNotice) {
          const nextDismiss = findNoticeAction(nextNotice.id, 'dismiss');
          if (nextDismiss) return nextDismiss;
        }
        return previousNotice ? findNoticeAction(previousNotice.id, 'dismiss') : null;
      });
      return;
    }
    noteFocus?.requestNoticeFocus({ kind: 'page' }, source);
  }

  if (visibleNotices.length === 0) return null;

  return (
    <div aria-label="Note updates" className="space-y-2" role="region">
      {visibleNotices.map((notice) => {
        const pending = notice.pending || pendingIds.has(notice.id);
        const message = getNoticeMessage(notice);
        const retryVisible =
          (notice.kind === 'delete-unconfirmed' && notice.canRetry !== false) ||
          isRetryableUndo(notice) ||
          (notice.kind === 'undo' && retryingIds.has(notice.id));
        return (
          <div
            key={notice.id}
            data-note-notice-id={notice.id}
            data-note-notice-note-id={notice.noteId}
            className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-background px-3 py-2 text-sm"
            role={notice.error ? 'alert' : 'status'}
          >
            <p className="min-w-0 flex-1">{message}</p>
            {notice.error && <p className="w-full text-destructive">{notice.error}</p>}
            {notice.kind === 'undo' && notice.canRetry !== false && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                aria-disabled={pending}
                data-note-notice-action="undo"
                onClick={(event) => void undoNotice(notice, event.currentTarget)}
                aria-label={`Undo Note ${notice.noteId} ${notice.operation}`}
              >
                {pending ? 'Restoring…' : 'Undo'}
              </Button>
            )}
            {retryVisible && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                aria-disabled={pending}
                data-note-notice-action="retry"
                onClick={(event) => {
                  if (notice.kind === 'delete-unconfirmed') {
                    void retryDelete(notice, event.currentTarget);
                  } else {
                    void undoNotice(notice, event.currentTarget, true);
                  }
                }}
                aria-label={
                  notice.kind === 'delete-unconfirmed'
                    ? `Retry delete for Note ${notice.noteId}`
                    : `Retry undo for Note ${notice.noteId}`
                }
              >
                {pending ? 'Retrying…' : 'Retry'}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-disabled={pending}
              data-note-notice-action="dismiss"
              onClick={(event) => dismissNotice(notice, event.currentTarget)}
              aria-label={`Dismiss Note ${notice.noteId} notice`}
            >
              Dismiss
            </Button>
          </div>
        );
      })}
    </div>
  );
}
