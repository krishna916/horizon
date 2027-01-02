import type { PointerEvent as ReactPointerEvent, ReactNode, KeyboardEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { findOpenModal, focusFirstInScope, focusTargetSafely } from '@/lib/focus';
import { useShellNavigation } from '@/lib/ShellNavigationContext';
import { TaskListAnchor } from './TaskListAnchor';
import { useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { TaskOverlay } from './TaskOverlay';

export const SPLITTER_PX = 5;
export const LIST_MIN_PX = 480;
export const DETAIL_MIN_PX = 360;
export const OVERLAY_BELOW_PX = 845;
export const DEFAULT_LIST_PERCENT = 60;

interface TaskSplitViewProps {
  readonly list: ReactNode;
  readonly detail: ReactNode;
  readonly isOpen: boolean;
  readonly anchorTaskId?: number | null;
  readonly listRatio: number;
  readonly onListRatioChange: (ratio: number) => void;
  readonly getListScrollTop?: () => number;
  readonly onListScrollChange?: (scrollTop: number) => void;
  readonly onOverlayWidthChange?: (isOverlay: boolean) => void;
  readonly onCloseOverlay?: () => void;
  readonly focusTaskTitle?: boolean;
  readonly focusCreateTitle?: boolean;
  readonly onRestoreFocus?: () => boolean;
  readonly overlayLabel?: string;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const toPercent = (pixels: number, innerWidth: number) =>
  Number(((pixels / innerWidth) * 100).toFixed(2));

interface ScrollPosition {
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
}

interface ContentEditableSelection {
  readonly root: HTMLElement;
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  readonly focusNode: Node;
  readonly focusOffset: number;
}

interface LayoutTransitionSnapshot {
  readonly id: number;
  readonly activeElement: HTMLElement | null;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  readonly selectionDirection: 'forward' | 'backward' | 'none' | null;
  readonly contentEditableSelection: ContentEditableSelection | null;
  readonly scrollPositions: ScrollPosition[];
  readonly previousDetailSlot: HTMLElement | null;
}

interface MutableRefValue<T> {
  current: T;
}

interface WorkspaceWidthContext {
  readonly onOverlayWidthChange?: (isOverlay: boolean) => void;
  readonly previousMeasuredWidthRef: MutableRefValue<number | null>;
  readonly taskDraftGuardTokenRef: MutableRefValue<object | null>;
  readonly setTaskGuardTransitionToken: (token: object | null) => void;
  readonly isOpenRef: MutableRefValue<boolean>;
  readonly detailHostRef: MutableRefValue<HTMLDivElement | null>;
  readonly workspaceRef: MutableRefValue<HTMLDivElement | null>;
  readonly lastDetailFocusRef: MutableRefValue<HTMLElement | null>;
  readonly transitionIdRef: MutableRefValue<number>;
  readonly layoutTransitionRef: MutableRefValue<LayoutTransitionSnapshot | null>;
  readonly setLayoutTransition: (snapshot: LayoutTransitionSnapshot) => void;
  readonly setWorkspaceWidth: (width: number) => void;
}

function isOverlayWidth(width: number): boolean {
  return width > 0 && width < OVERLAY_BELOW_PX;
}

function handleWorkspaceWidthEntry(
  width: number | undefined,
  context: WorkspaceWidthContext
): void {
  if (width === undefined) return;

  context.onOverlayWidthChange?.(isOverlayWidth(width));

  const previousWidth = context.previousMeasuredWidthRef.current;
  context.previousMeasuredWidthRef.current = width;
  const crossedOverlayBoundary =
    previousWidth !== null && isOverlayWidth(previousWidth) !== isOverlayWidth(width);
  if (crossedOverlayBoundary) {
    const guardToken = isOverlayWidth(width) ? context.taskDraftGuardTokenRef.current : null;
    context.setTaskGuardTransitionToken(guardToken);
  }

  const detailHost = context.detailHostRef.current;
  const workspace = context.workspaceRef.current;
  if (crossedOverlayBoundary && context.isOpenRef.current && detailHost && workspace) {
    const activeElement = document.activeElement;
    const activeGuard =
      activeElement instanceof HTMLElement &&
      activeElement.closest('[role="alertdialog"][data-state="open"]') !== null;
    const snapshot = captureLayoutTransition(
      ++context.transitionIdRef.current,
      detailHost,
      workspace,
      activeGuard ? context.lastDetailFocusRef.current : undefined
    );
    context.layoutTransitionRef.current = snapshot;
    context.setLayoutTransition(snapshot);
  }

  context.setWorkspaceWidth(width);
}

function isScrollContainer(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  return (
    /auto|scroll|overlay/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`) ||
    element.scrollHeight > element.clientHeight ||
    element.scrollWidth > element.clientWidth
  );
}

function captureLayoutTransition(
  id: number,
  host: HTMLElement,
  workspace: HTMLElement,
  preferredActiveElement?: HTMLElement | null
): LayoutTransitionSnapshot {
  let activeElement: HTMLElement | null = null;
  if (preferredActiveElement && host.contains(preferredActiveElement)) {
    activeElement = preferredActiveElement;
  } else if (
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body
  ) {
    activeElement = document.activeElement;
  }
  let selectionStart: number | null = null;
  let selectionEnd: number | null = null;
  let selectionDirection: 'forward' | 'backward' | 'none' | null = null;
  let contentEditableSelection: ContentEditableSelection | null = null;
  if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement) {
    try {
      selectionStart = activeElement.selectionStart;
      selectionEnd = activeElement.selectionEnd;
      selectionDirection = activeElement.selectionDirection;
    } catch {
      // Some input types do not expose a text selection.
    }
  } else if (activeElement) {
    const root = activeElement.closest<HTMLElement>('[contenteditable="true"]');
    const selection = window.getSelection();
    if (
      root &&
      host.contains(root) &&
      selection?.anchorNode &&
      selection.focusNode &&
      root.contains(selection.anchorNode) &&
      root.contains(selection.focusNode)
    ) {
      contentEditableSelection = {
        root,
        anchorNode: selection.anchorNode,
        anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode,
        focusOffset: selection.focusOffset,
      };
    }
  }

  const previousDetailSlot = host.parentElement;
  const candidates = new Set<HTMLElement>();
  if (previousDetailSlot) candidates.add(previousDetailSlot);
  host.querySelectorAll<HTMLElement>('*').forEach((element) => {
    if (isScrollContainer(element)) candidates.add(element);
  });
  for (
    let ancestor = previousDetailSlot?.parentElement ?? null;
    ancestor;
    ancestor = ancestor.parentElement
  ) {
    if (isScrollContainer(ancestor)) candidates.add(ancestor);
    if (ancestor === workspace) break;
  }

  return {
    id,
    activeElement,
    selectionStart,
    selectionEnd,
    selectionDirection,
    contentEditableSelection,
    scrollPositions: Array.from(candidates, (element) => ({
      element,
      top: element.scrollTop,
      left: element.scrollLeft,
    })),
    previousDetailSlot,
  };
}

function restoreScrollPositions(snapshot: LayoutTransitionSnapshot, host: HTMLElement): void {
  for (const position of snapshot.scrollPositions) {
    const element =
      position.element === snapshot.previousDetailSlot ? host.parentElement : position.element;
    if (!element?.isConnected) continue;
    element.scrollTop = clamp(
      position.top,
      0,
      Math.max(0, element.scrollHeight - element.clientHeight)
    );
    element.scrollLeft = clamp(
      position.left,
      0,
      Math.max(0, element.scrollWidth - element.clientWidth)
    );
  }
}

function keepFocusedListControlVisible(
  listPane: HTMLElement | null,
  activeElement: Element | null
): void {
  if (
    activeElement instanceof HTMLElement &&
    listPane?.contains(activeElement) &&
    typeof activeElement.scrollIntoView === 'function'
  ) {
    activeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function isPartlyVisibleInListPane(listPane: HTMLElement, element: HTMLElement): boolean {
  const paneRect = listPane.getBoundingClientRect();
  const paneTop = paneRect.top + listPane.clientTop;
  const paneBottom = paneTop + listPane.clientHeight;
  const elementRect = element.getBoundingClientRect();
  return elementRect.bottom > paneTop && elementRect.top < paneBottom;
}

export function TaskSplitView({
  list,
  detail,
  isOpen,
  anchorTaskId = null,
  listRatio,
  onListRatioChange,
  getListScrollTop,
  onListScrollChange,
  onOverlayWidthChange,
  onCloseOverlay = () => {},
  focusTaskTitle = false,
  focusCreateTitle = false,
  onRestoreFocus,
  overlayLabel = 'Task details',
}: TaskSplitViewProps): React.JSX.Element {
  const { drawerOpen: navigationDrawerOpen, closeDrawer: closeNavigationDrawer } =
    useShellNavigation();
  const taskDraftGuard = useTaskDraftGuard();
  const taskDraftGuardToken = taskDraftGuard?.dialogToken ?? null;
  const taskDraftGuardTokenRef = useRef(taskDraftGuardToken);
  const [taskGuardTransitionToken, setTaskGuardTransitionToken] = useState<object | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const listPaneRef = useRef<HTMLDivElement>(null);
  const focusedListControlRef = useRef<{ element: HTMLElement; isVisible: boolean } | null>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  const dragPointerRef = useRef<number | null>(null);
  const inlineDetailSlotRef = useRef<HTMLDivElement | null>(null);
  const overlayDetailSlotRef = useRef<HTMLDivElement | null>(null);
  const overlayContentRef = useRef<HTMLDivElement | null>(null);
  const previousMeasuredWidthRef = useRef<number | null>(null);
  const transitionIdRef = useRef(0);
  const restoredTransitionIdRef = useRef(0);
  const layoutTransitionRef = useRef<LayoutTransitionSnapshot | null>(null);
  const lastDetailFocusRef = useRef<HTMLElement | null>(null);
  const [workspaceHost, setWorkspaceHost] = useState<HTMLDivElement | null>(null);
  const [detailHost] = useState(() => {
    const host = document.createElement('div');
    host.dataset.testid = 'task-detail-host';
    host.className = 'h-full min-h-0';
    return host;
  });
  const [, setOverlayDetailSlotState] = useState<HTMLDivElement | null>(null);
  const [, setOverlayContentState] = useState<HTMLDivElement | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [layoutTransition, setLayoutTransition] = useState<LayoutTransitionSnapshot | null>(null);
  const detailHostRef = useRef(detailHost);
  const isOpenRef = useRef(isOpen);
  const previousIsOpenRef = useRef(isOpen);

  const refreshFocusedListControl = useCallback((target: EventTarget | null) => {
    const listPane = listPaneRef.current;
    if (!(target instanceof HTMLElement) || !listPane?.contains(target)) {
      focusedListControlRef.current = null;
      return;
    }
    focusedListControlRef.current = {
      element: target,
      isVisible: isPartlyVisibleInListPane(listPane, target),
    };
  }, []);

  useEffect(() => {
    const handleDocumentFocusIn = (event: FocusEvent) => {
      refreshFocusedListControl(event.target);
    };
    document.addEventListener('focusin', handleDocumentFocusIn);
    return () => document.removeEventListener('focusin', handleDocumentFocusIn);
  }, [refreshFocusedListControl]);

  useLayoutEffect(() => {
    const listPane = listPaneRef.current;
    const listScrollTop = getListScrollTop?.();
    if (listPane && listScrollTop !== undefined && listPane.scrollTop !== listScrollTop) {
      listPane.scrollTop = listScrollTop;
    }
  }, [getListScrollTop]);

  useLayoutEffect(() => {
    taskDraftGuardTokenRef.current = taskDraftGuardToken;
  }, [taskDraftGuardToken]);

  useEffect(() => {
    const rememberDetailFocus = (event: FocusEvent) => {
      const target = event.target;
      const host = detailHostRef.current;
      if (target instanceof HTMLElement && host?.contains(target)) {
        lastDetailFocusRef.current = target;
      }
    };
    document.addEventListener('focusin', rememberDetailFocus);
    return () => document.removeEventListener('focusin', rememberDetailFocus);
  }, []);

  useLayoutEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const setWorkspaceRoot = useCallback((element: HTMLDivElement | null) => {
    workspaceRef.current = element;
    setWorkspaceHost(element);
    if (!element) detailHostRef.current?.remove();
  }, []);

  const setInlineDetailSlot = useCallback((element: HTMLDivElement | null) => {
    inlineDetailSlotRef.current = element;
  }, []);

  const setOverlayDetailSlot = useCallback((element: HTMLDivElement | null) => {
    overlayDetailSlotRef.current = element;
    setOverlayDetailSlotState(element);
    if (element && isOpenRef.current && detailHostRef.current) {
      element.append(detailHostRef.current);
    }
  }, []);

  const setOverlayContent = useCallback((element: HTMLDivElement | null) => {
    overlayContentRef.current = element;
    setOverlayContentState(element);
  }, []);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const activeElement = document.activeElement;
      const listPane = listPaneRef.current;
      const listPaneResized = entries.some((entry) => entry.target === listPane);
      const trackedFocus = focusedListControlRef.current;
      if (listPaneResized && trackedFocus?.element === activeElement && trackedFocus.isVisible) {
        keepFocusedListControlVisible(listPane, activeElement);
      }

      const workspaceWidthEntry = entries.find((entry) => entry.target === workspace);
      handleWorkspaceWidthEntry(workspaceWidthEntry?.contentRect.width, {
        onOverlayWidthChange,
        previousMeasuredWidthRef,
        taskDraftGuardTokenRef,
        setTaskGuardTransitionToken,
        isOpenRef,
        detailHostRef,
        workspaceRef,
        lastDetailFocusRef,
        transitionIdRef,
        layoutTransitionRef,
        setLayoutTransition,
        setWorkspaceWidth,
      });

      refreshFocusedListControl(activeElement);
    });
    observer.observe(workspace);
    if (listPaneRef.current) observer.observe(listPaneRef.current);
    return () => observer.disconnect();
  }, [onOverlayWidthChange, refreshFocusedListControl]);

  useEffect(() => {
    if (!layoutTransition) return;
    const transitionId = layoutTransition.id;
    const timeout = window.setTimeout(() => {
      setLayoutTransition((current) => (current?.id === transitionId ? null : current));
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [layoutTransition]);

  const innerWidth = Math.max(0, workspaceWidth - SPLITTER_PX);
  const minimumListRatio = innerWidth ? toPercent(LIST_MIN_PX, innerWidth) : 0;
  const maximumListRatio = innerWidth ? toPercent(innerWidth - DETAIL_MIN_PX, innerWidth) : 100;
  const listPixels = innerWidth
    ? clamp((innerWidth * listRatio) / 100, LIST_MIN_PX, innerWidth - DETAIL_MIN_PX)
    : 0;
  const actualListRatio = innerWidth ? toPercent(listPixels, innerWidth) : listRatio;
  const atOverlayWidth = isOverlayWidth(workspaceWidth);
  useLayoutEffect(() => {
    const wasOpen = previousIsOpenRef.current;
    previousIsOpenRef.current = isOpen;
    if (wasOpen && !isOpen && !atOverlayWidth) onRestoreFocus?.();
  }, [atOverlayWidth, isOpen, onRestoreFocus]);

  const overlayIsModal =
    taskDraftGuardToken === null
      ? !navigationDrawerOpen
      : taskGuardTransitionToken !== taskDraftGuardToken;
  let onOverlayGuardEscape: ((event: Event) => void) | undefined;
  if (taskDraftGuardToken !== null) {
    onOverlayGuardEscape = taskDraftGuard?.handleEscape;
  } else if (navigationDrawerOpen) {
    onOverlayGuardEscape = closeNavigationDrawer;
  }

  const restoreLayoutTransitionFocus = useCallback(() => {
    const snapshot = layoutTransitionRef.current;
    const host = detailHostRef.current;
    const destination = atOverlayWidth ? overlayDetailSlotRef.current : inlineDetailSlotRef.current;
    if (!snapshot || !host) return;
    if (!isOpenRef.current) {
      onRestoreFocus?.();
      return;
    }
    if (!destination || host.parentElement !== destination) return;
    const activeModal = findOpenModal(overlayContentRef.current);
    if (activeModal) {
      if (!activeModal.contains(document.activeElement)) focusFirstInScope(activeModal);
      return;
    }
    if (snapshot.id <= restoredTransitionIdRef.current) return;

    restoredTransitionIdRef.current = snapshot.id;
    restoreScrollPositions(snapshot, host);

    if (atOverlayWidth) {
      const target = snapshot.activeElement;
      if (target && host.contains(target)) {
        if (!focusTargetSafely(target, overlayContentRef.current)) focusFirstInScope(host);
      } else {
        focusFirstInScope(host);
      }
    } else {
      const target = snapshot.activeElement;
      if (target && host.contains(target)) {
        if (!focusTargetSafely(target, workspaceRef.current)) focusFirstInScope(host);
      } else if (target && focusScopeContains(target, overlayContentRef.current)) {
        focusFirstInScope(host);
      }
    }

    const activeTarget = snapshot.activeElement;
    if (
      activeTarget &&
      host.contains(activeTarget) &&
      document.activeElement === activeTarget &&
      (activeTarget instanceof HTMLInputElement || activeTarget instanceof HTMLTextAreaElement) &&
      snapshot.selectionStart !== null &&
      snapshot.selectionEnd !== null
    ) {
      try {
        activeTarget.setSelectionRange(
          snapshot.selectionStart,
          snapshot.selectionEnd,
          snapshot.selectionDirection ?? 'none'
        );
      } catch {
        // Some input types do not expose a text selection.
      }
    }

    const contentEditableSelection = snapshot.contentEditableSelection;
    if (
      contentEditableSelection &&
      activeTarget &&
      document.activeElement === activeTarget &&
      contentEditableSelection.root.isConnected &&
      host.contains(contentEditableSelection.root) &&
      contentEditableSelection.root.contains(contentEditableSelection.anchorNode) &&
      contentEditableSelection.root.contains(contentEditableSelection.focusNode)
    ) {
      const selection = window.getSelection();
      if (selection) {
        try {
          if (typeof selection.setBaseAndExtent === 'function') {
            selection.setBaseAndExtent(
              contentEditableSelection.anchorNode,
              contentEditableSelection.anchorOffset,
              contentEditableSelection.focusNode,
              contentEditableSelection.focusOffset
            );
          } else {
            const range = document.createRange();
            range.setStart(
              contentEditableSelection.anchorNode,
              contentEditableSelection.anchorOffset
            );
            range.setEnd(contentEditableSelection.focusNode, contentEditableSelection.focusOffset);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        } catch {
          // A changed editor document may invalidate the captured text offsets.
        }
      }
    }

    if (layoutTransitionRef.current?.id === snapshot.id) {
      layoutTransitionRef.current = null;
    }
  }, [atOverlayWidth, onRestoreFocus]);

  const updateFromPointer = useCallback(
    (clientX: number) => {
      const left = workspaceRef.current?.getBoundingClientRect().left ?? 0;
      if (!innerWidth) return;
      const pixels = clamp(clientX - left, LIST_MIN_PX, innerWidth - DETAIL_MIN_PX);
      const currentPixels = clamp(
        (innerWidth * listRatio) / 100,
        LIST_MIN_PX,
        innerWidth - DETAIL_MIN_PX
      );
      if (pixels === currentPixels) return;
      onListRatioChange(toPercent(pixels, innerWidth));
    },
    [innerWidth, listRatio, onListRatioChange]
  );
  const updateFromPointerRef = useRef(updateFromPointer);

  useEffect(() => {
    updateFromPointerRef.current = updateFromPointer;
  }, [updateFromPointer]);

  const cancelDrag = useCallback(() => {
    const pointerId = dragPointerRef.current;
    if (pointerId === null) return;
    dragPointerRef.current = null;
    try {
      separatorRef.current?.releasePointerCapture(pointerId);
    } catch {
      // Pointer capture may already have been released by the browser.
    }
  }, []);

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      if (event.pointerId === dragPointerRef.current) {
        updateFromPointerRef.current(event.clientX);
      }
    };
    const stopDrag = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerRef.current) return;
      cancelDrag();
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', stopDrag);
      window.removeEventListener('pointercancel', stopDrag);
      cancelDrag();
    };
  }, [cancelDrag]);

  useEffect(() => {
    if (atOverlayWidth) cancelDrag();
  }, [atOverlayWidth, cancelDrag]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (atOverlayWidth) return;
    dragPointerRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Some browsers do not allow capture during synthetic or interrupted input.
    }
    event.preventDefault();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (!innerWidth) return;
    const delta = event.key === 'ArrowLeft' ? -2 : 2;
    const next = clamp(actualListRatio + delta, minimumListRatio, maximumListRatio);
    const nextPixels = clamp((innerWidth * next) / 100, LIST_MIN_PX, innerWidth - DETAIL_MIN_PX);
    if (nextPixels === listPixels) return;
    onListRatioChange(Number(next.toFixed(2)));
  };

  useLayoutEffect(() => {
    const host = detailHostRef.current;
    const destination = atOverlayWidth ? overlayDetailSlotRef.current : inlineDetailSlotRef.current;
    if (host) {
      if (!isOpen) {
        host.remove();
      } else if (destination && host.parentElement !== destination) {
        destination.append(host);
      }
    }
  });

  return (
    <div
      ref={setWorkspaceRoot}
      data-testid="task-split-view"
      data-layout={atOverlayWidth ? 'overlay' : 'split'}
      className={`relative flex h-full min-h-0 w-full${atOverlayWidth ? '' : ' overflow-hidden'}`}
    >
      <div
        ref={listPaneRef}
        data-testid="task-list-pane"
        onScroll={(event) => {
          refreshFocusedListControl(document.activeElement);
          onListScrollChange?.(event.currentTarget.scrollTop);
        }}
        className={`min-h-0 min-w-0 overflow-y-auto ${atOverlayWidth || !isOpen ? 'flex-1' : 'shrink-0'}`}
        style={{ width: atOverlayWidth || !isOpen ? undefined : `${listPixels}px` }}
      >
        <TaskListAnchor
          anchorTaskId={anchorTaskId}
          isOpen={isOpen}
          listPaneRef={listPaneRef}
          preserveAnchor={!atOverlayWidth}
        >
          {list}
        </TaskListAnchor>
      </div>
      {!atOverlayWidth && isOpen && (
        // A focusable separator is the ARIA pattern for keyboard-operable split panes.
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions
        <div
          ref={separatorRef}
          role="separator"
          aria-label="Resize task list and details"
          aria-orientation="vertical"
          aria-valuemin={Math.floor(minimumListRatio)}
          aria-valuemax={Math.ceil(maximumListRatio)}
          aria-valuenow={Math.round(actualListRatio)}
          // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          className="relative z-(--z-raised) h-full w-[5px] shrink-0 cursor-col-resize touch-none bg-border before:absolute before:inset-y-0 before:-left-2 before:w-[21px] before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      <div
        ref={setInlineDetailSlot}
        data-testid="task-detail-pane"
        hidden={atOverlayWidth || !isOpen}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto scroll-py-3"
      />
      {/* The draft guard owns focus and modality until its action is resolved. */}
      {workspaceHost && (
        <TaskOverlay
          open={atOverlayWidth && isOpen}
          modal={overlayIsModal}
          onGuardEscape={onOverlayGuardEscape}
          onClose={onCloseOverlay}
          focusTaskTitle={focusTaskTitle}
          focusCreateTitle={focusCreateTitle}
          onRestoreFocus={onRestoreFocus}
          ariaLabel={overlayLabel}
          workspaceHost={workspaceHost}
          layoutTransition={layoutTransition !== null}
          onLayoutTransitionFocus={restoreLayoutTransitionFocus}
          onContentChange={setOverlayContent}
          onDetailSlotChange={setOverlayDetailSlot}
        />
      )}
      {detailHost && isOpen ? createPortal(detail, detailHost) : null}
    </div>
  );
}

function focusScopeContains(target: HTMLElement, scope: HTMLElement | null): boolean {
  return Boolean(scope && (target === scope || scope.contains(target)));
}
