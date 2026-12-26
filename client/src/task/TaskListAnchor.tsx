import { Component } from 'react';
import type { ReactNode } from 'react';

const TASK_LIST_FOCUS_CLEARANCE_PX = 4;

interface TaskListAnchorProps {
  readonly children: ReactNode;
  readonly isOpen: boolean;
  readonly anchorTaskId: number | null;
  readonly preserveAnchor: boolean;
  readonly listPaneRef: { readonly current: HTMLDivElement | null };
}

interface TaskListAnchorSnapshot {
  readonly listPane: HTMLDivElement;
  readonly row: HTMLElement;
  readonly top: number;
}

function findVisibleTaskRow(listPane: HTMLElement, taskId: number): HTMLElement | null {
  const paneRect = listPane.getBoundingClientRect();
  const visibleTop = paneRect.top + listPane.clientTop;
  const visibleBottom = visibleTop + listPane.clientHeight;
  const selectedRow = listPane.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
  const selectedRect = selectedRow?.getBoundingClientRect();
  if (selectedRect && selectedRect.bottom > visibleTop && selectedRect.top < visibleBottom) {
    return selectedRow;
  }

  return findFirstFullyVisibleTaskRow(listPane, visibleTop, visibleBottom);
}

function findFirstFullyVisibleTaskRow(
  listPane: HTMLElement,
  visibleTop?: number,
  visibleBottom?: number
): HTMLElement | null {
  const paneRect = listPane.getBoundingClientRect();
  const top = visibleTop ?? paneRect.top + listPane.clientTop;
  const bottom = visibleBottom ?? top + listPane.clientHeight;
  return (
    Array.from(listPane.querySelectorAll<HTMLElement>('[data-task-row]')).find((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= top && rect.bottom <= bottom;
    }) ?? null
  );
}

function getScrollPadding(listPane: HTMLElement, side: 'Top' | 'Bottom'): number {
  const computedStyle = window.getComputedStyle(listPane);
  const value = side === 'Top' ? computedStyle.scrollPaddingTop : computedStyle.scrollPaddingBottom;
  const padding = Number.parseFloat(value);
  return Number.isFinite(padding) ? padding : 0;
}

function restoreTaskRowPosition(snapshot: TaskListAnchorSnapshot): void {
  const { listPane, row, top } = snapshot;
  const paneRect = listPane.getBoundingClientRect();
  const contentTop = paneRect.top + listPane.clientTop;
  const currentTop = row.getBoundingClientRect().top - contentTop;
  listPane.scrollTop += currentTop - top;

  const topLimit =
    contentTop + Math.max(TASK_LIST_FOCUS_CLEARANCE_PX, getScrollPadding(listPane, 'Top'));
  const bottomLimit =
    contentTop +
    listPane.clientHeight -
    Math.max(TASK_LIST_FOCUS_CLEARANCE_PX, getScrollPadding(listPane, 'Bottom'));
  const rowRect = row.getBoundingClientRect();
  if (rowRect.top < topLimit) {
    listPane.scrollTop -= topLimit - rowRect.top;
  } else if (rowRect.bottom > bottomLimit) {
    listPane.scrollTop += rowRect.bottom - bottomLimit;
  }
}

export class TaskListAnchor extends Component<
  TaskListAnchorProps,
  object,
  TaskListAnchorSnapshot | null
> {
  override getSnapshotBeforeUpdate(
    previousProps: Readonly<TaskListAnchorProps>
  ): TaskListAnchorSnapshot | null {
    const anchorChanged =
      previousProps.isOpen !== this.props.isOpen ||
      previousProps.anchorTaskId !== this.props.anchorTaskId;
    if (!anchorChanged || !previousProps.preserveAnchor || !this.props.preserveAnchor) return null;

    const listPane = this.props.listPaneRef.current;
    if (!listPane) return null;
    let row: HTMLElement | null = null;
    if (!this.props.isOpen && previousProps.isOpen && previousProps.anchorTaskId !== null) {
      row = findVisibleTaskRow(listPane, previousProps.anchorTaskId);
    } else if (this.props.anchorTaskId !== null) {
      row = findVisibleTaskRow(listPane, this.props.anchorTaskId);
    } else if (listPane.scrollTop > 0) {
      row = findFirstFullyVisibleTaskRow(listPane);
    }
    if (!row) return null;
    const contentTop = listPane.getBoundingClientRect().top + listPane.clientTop;
    return {
      listPane,
      row,
      top: row.getBoundingClientRect().top - contentTop,
    };
  }

  override componentDidUpdate(
    _previousProps: Readonly<TaskListAnchorProps>,
    _previousState: Readonly<object>,
    snapshot: TaskListAnchorSnapshot | null
  ): void {
    if (!snapshot || !snapshot.listPane.isConnected || !snapshot.row.isConnected) return;
    restoreTaskRowPosition(snapshot);
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
