import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, JSX, SetStateAction } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/user/hooks/useCurrentUser';
import { isValidFocusTarget } from '@/lib/focus';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import type { PageArrival } from '@/lib/PageFocusContext';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { classifyTasks } from './task-view';
import { sortTaskSections } from './task-sort';
import type { TaskSortMode } from './task-sort';
import { useLocalDay } from './useLocalDay';
import { TaskSection } from './TaskSection';
import { useTaskList } from './useTaskList';
import type { TaskSelection } from './taskNavigation';
import { TaskDetailSurface } from './TaskDetailSurface';
import { TaskSplitView } from './TaskSplitView';
import { TaskCreateSurface } from './TaskCreateSurface';
import { TaskPanelShell } from './TaskPanelShell';
import { Button } from '@/components/ui/button';
import type { TaskDetail, TaskListResponse } from './types';
import { DEFAULT_TASK_VIEW_STATE } from './TasksRouteLayout';
import type { TaskViewState } from './TasksRouteLayout';
import {
  useTaskCompletionReopenSnapshot,
  useTaskCompletionSnapshot,
} from './TaskCompletionProvider';
import { TaskListFocusContext } from './TaskListFocusContext';
import { useTaskNoticeFocus } from './TaskNoticeFocusContext';
import type { TaskDeletedFocusOptions } from './TaskNoticeFocusContext';
import { findFirstFullyVisibleTaskOpener, isTaskElementPartlyVisible } from './taskListFocusTarget';

interface TaskWorkspaceProps {
  readonly selection?: TaskSelection;
  readonly onSelectTask?: (id: number) => void;
  readonly onOpenCreate?: () => void;
  readonly onClosePanel?: () => void;
  readonly onDeleted?: () => void;
  readonly onOpenFullPage?: (id: number) => void;
  readonly onCreationDirtyChange?: (dirty: boolean) => void;
  readonly onCreationSubmittingChange?: (pending: boolean) => void;
  readonly onCancelCreate?: () => void;
  readonly onCreated?: (task: TaskDetail) => void;
  readonly listRatio?: number;
  readonly onListRatioChange?: (ratio: number) => void;
  readonly getListScrollTop?: () => number;
  readonly onListScrollChange?: (scrollTop: number) => void;
  readonly viewState?: TaskViewState;
  readonly setViewState?: Dispatch<SetStateAction<TaskViewState>>;
}

interface PendingRemovalFocus {
  readonly resolveTarget: () => HTMLElement | null;
  readonly shouldScroll: () => boolean;
  dialogClosed: boolean;
  succeeded: boolean;
}

interface PanelTitleReady {
  readonly taskId: number;
  readonly target: HTMLElement;
}

interface PanelFocusOutcome {
  readonly unavailable: boolean;
  readonly retrySucceeded: boolean;
}

interface PanelFocusState {
  readonly taskId: number;
  readonly target: HTMLElement;
  readonly panel: HTMLElement;
  readonly outcome: PanelFocusOutcome | null;
}

interface CreatedTaskFocusState {
  readonly origin: Element | null;
  moved: boolean;
  createdTaskId: number | null;
}

function captureTaskNeighbour(taskId: number): {
  sectionTitle: string | null;
  resolveNeighbour: () => HTMLElement | null;
} {
  const row = document.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
  const section = row?.closest<HTMLElement>('[data-task-section]') ?? null;
  const sectionTitle = section?.dataset.taskSection ?? null;
  const sectionRows = section
    ? Array.from(section.querySelectorAll<HTMLElement>('[data-task-row]'))
    : [];
  const rowIndex = row ? sectionRows.indexOf(row) : -1;
  const neighbourIds = [
    ...sectionRows.slice(rowIndex + 1).map((neighbor) => neighbor.dataset.taskRow),
    ...sectionRows
      .slice(0, rowIndex)
      .reverse()
      .map((neighbor) => neighbor.dataset.taskRow),
  ].filter((id): id is string => id !== undefined);

  return {
    sectionTitle,
    resolveNeighbour: () => {
      for (const neighbourId of neighbourIds) {
        const neighbour = document.querySelector<HTMLElement>(
          `[data-task-section="${sectionTitle}"] [data-task-row="${neighbourId}"] [data-task-open]`
        );
        if (neighbour) return neighbour;
      }

      if (sectionTitle) {
        const sectionToggle = document.querySelector<HTMLElement>(
          `[data-task-section="${sectionTitle}"] [data-task-section-toggle]`
        );
        if (sectionToggle) return sectionToggle;
      }

      return (
        findFirstFullyVisibleTaskOpener(
          document.querySelector<HTMLElement>('[data-testid="task-list-pane"]')
        ) ?? document.querySelector<HTMLElement>('[data-task-list-heading]')
      );
    },
  };
}

function captureTaskListScrollPreference(
  taskId: number,
  activatedControl?: HTMLElement | null
): () => boolean {
  const listPane = document.querySelector<HTMLElement>('[data-testid="task-list-pane"]');
  const row = document.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
  if (!listPane || !row) return () => true;

  const activeListControl =
    (activatedControl && listPane.contains(activatedControl) ? activatedControl : null) ??
    (document.activeElement instanceof HTMLElement && listPane.contains(document.activeElement)
      ? document.activeElement
      : null) ??
    row;

  const startScrollTop = listPane.scrollTop;
  const startRect = row.getBoundingClientRect();
  const controlRect = activeListControl.getBoundingClientRect();
  const controlTopWithinRow = controlRect.top - startRect.top;
  const controlBottomWithinRow = controlRect.bottom - startRect.top;
  const wasVisibleAtStart = isTaskElementPartlyVisible(listPane, activeListControl);
  if (!wasVisibleAtStart) return () => true;

  return () => {
    const paneRect = listPane.getBoundingClientRect();
    const paneTop = paneRect.top + listPane.clientTop;
    const paneBottom = paneTop + listPane.clientHeight;
    const currentRowRect = row.isConnected
      ? row.getBoundingClientRect()
      : {
          top: startRect.top - (listPane.scrollTop - startScrollTop),
          bottom: startRect.bottom - (listPane.scrollTop - startScrollTop),
        };
    const currentControlRect = activeListControl.isConnected
      ? activeListControl.getBoundingClientRect()
      : {
          top: currentRowRect.top + controlTopWithinRow,
          bottom: currentRowRect.top + controlBottomWithinRow,
        };
    return currentControlRect.bottom > paneTop && currentControlRect.top < paneBottom;
  };
}

function taskIdFromPath(pathname: string): number | null {
  const match = /^\/tasks\/(\d+)\/?$/.exec(pathname);
  if (!match) return null;
  const taskId = Number(match[1]);
  return Number.isSafeInteger(taskId) && taskId > 0 ? taskId : null;
}

function scrollTaskTargetIntoView(target: HTMLElement | null): HTMLElement | null {
  if (!target || !isValidFocusTarget(target)) return null;
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  return target;
}

function getReadyPanelTitleTarget(
  panelTitleReady: PanelTitleReady | null,
  taskId: number
): HTMLElement | null {
  return panelTitleReady?.taskId === taskId && isValidFocusTarget(panelTitleReady.target)
    ? panelTitleReady.target
    : null;
}

function getValidPanelTitleTarget(panelTitleReady: PanelTitleReady | null): HTMLElement | null {
  return panelTitleReady && isValidFocusTarget(panelTitleReady.target)
    ? panelTitleReady.target
    : null;
}

function isPageFocusReady(
  selection: TaskSelection,
  listFocusReady: boolean,
  currentUserIsError: boolean,
  panelLayoutIsOverlay: boolean | null,
  selectedTaskVisibleInList: boolean,
  panelTitleReady: PanelTitleReady | null,
  selectedTaskUnavailable: boolean
): boolean {
  if (!listFocusReady) return false;
  if (selection.kind !== 'valid' || currentUserIsError) return true;
  const readyPanelTitleTarget = getReadyPanelTitleTarget(panelTitleReady, selection.id);
  if (panelLayoutIsOverlay === true)
    return readyPanelTitleTarget !== null || selectedTaskUnavailable;
  return (
    panelLayoutIsOverlay === false &&
    (selectedTaskVisibleInList || readyPanelTitleTarget !== null || selectedTaskUnavailable)
  );
}

function getVisibleTaskOpener(taskId: number): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(`[data-task-row="${taskId}"] [data-task-open]`);
  return row && isValidFocusTarget(row) ? row : null;
}

function resolveSelectedTaskPageFocusTarget(
  taskId: number,
  panelLayoutIsOverlay: boolean | null,
  panelTitleReady: PanelTitleReady | null,
  listHeading: HTMLElement | null,
  selectedTaskUnavailable: boolean
): HTMLElement | null {
  if (panelLayoutIsOverlay === true) {
    if (selectedTaskUnavailable) {
      const close = document.querySelector<HTMLElement>('[aria-label="Close task details"]');
      return (close && isValidFocusTarget(close) ? close : null) ?? listHeading;
    }
    return document.querySelector<HTMLElement>('[data-task-field-read="title"]');
  }
  const visibleRow = getVisibleTaskOpener(taskId);
  if (visibleRow && panelLayoutIsOverlay === false) return scrollTaskTargetIntoView(visibleRow);
  if (selectedTaskUnavailable) {
    const close = document.querySelector<HTMLElement>('[aria-label="Close task details"]');
    return (close && isValidFocusTarget(close) ? close : null) ?? listHeading;
  }
  return getValidPanelTitleTarget(panelTitleReady) ?? listHeading;
}

function isSelectedTaskFocusTargetReady(
  taskId: number,
  panelLayoutIsOverlay: boolean | null,
  panelTitleReady: PanelTitleReady | null,
  listHeading: HTMLElement | null,
  selectedTaskUnavailable: boolean,
  listFocusReady: boolean,
  retrySucceeded: boolean
): boolean {
  if (panelLayoutIsOverlay === null) return false;
  if (retrySucceeded && !selectedTaskUnavailable) {
    if (panelLayoutIsOverlay) {
      const title = document.querySelector<HTMLElement>('[data-task-field-read="title"]');
      return title !== null && isValidFocusTarget(title);
    }
    return getReadyPanelTitleTarget(panelTitleReady, taskId) !== null;
  }
  if (panelLayoutIsOverlay) {
    const selector = selectedTaskUnavailable
      ? '[aria-label="Close task details"]'
      : '[data-task-field-read="title"]';
    const target = document.querySelector<HTMLElement>(selector);
    return target !== null && isValidFocusTarget(target);
  }
  if (!listFocusReady) return false;
  if (getVisibleTaskOpener(taskId)) return true;
  if (!selectedTaskUnavailable) return getReadyPanelTitleTarget(panelTitleReady, taskId) !== null;
  const close = document.querySelector<HTMLElement>('[aria-label="Close task details"]');
  return (
    (close !== null && isValidFocusTarget(close)) ||
    Boolean(listHeading && isValidFocusTarget(listHeading))
  );
}

function resolveTaskArrivalFocusTarget(
  from: string,
  listHeading: HTMLElement | null
): HTMLElement | null {
  const departingTaskId = taskIdFromPath(from);
  if (departingTaskId === null) return listHeading;
  const visibleRow = getVisibleTaskOpener(departingTaskId);
  return visibleRow ? scrollTaskTargetIntoView(visibleRow) : listHeading;
}

export function TaskWorkspace({
  selection = { kind: 'none' },
  onSelectTask = () => {},
  onOpenCreate = () => {},
  onClosePanel,
  onDeleted,
  onOpenFullPage,
  onCreationDirtyChange = () => {},
  onCreationSubmittingChange = () => {},
  onCancelCreate = () => {},
  onCreated = () => {},
  listRatio = 60,
  onListRatioChange = () => {},
  getListScrollTop,
  onListScrollChange,
  viewState: controlledViewState,
  setViewState: setControlledViewState,
}: TaskWorkspaceProps = {}) {
  const [localViewState, setLocalViewState] = useState(DEFAULT_TASK_VIEW_STATE);
  const viewState = controlledViewState ?? localViewState;
  const updateViewState = setControlledViewState ?? setLocalViewState;
  const currentUser = useCurrentUser();
  const { request: requestTaskFocus } = useFocusHandoff();
  const [panelLayoutIsOverlay, setPanelLayoutIsOverlay] = useState<boolean | null>(null);
  const [panelTitleReady, setPanelTitleReady] = useState<PanelTitleReady | null>(null);
  const [unavailablePanelTaskId, setUnavailablePanelTaskId] = useState<number | null>(null);
  const [trackCreatedTaskFocus, setTrackCreatedTaskFocus] = useState(false);
  const [createdTaskFocusId, setCreatedTaskFocusId] = useState<number | null>(null);
  const createdTaskFocusStateRef = useRef<CreatedTaskFocusState | null>(null);
  const createdTaskFocusIdRef = useRef<number | null>(null);
  const panelFocusRef = useRef<PanelFocusState | null>(null);
  const lastOpenPanelKindRef = useRef<'none' | 'create' | 'valid' | 'invalid'>('none');
  const taskNoticeFocus = useTaskNoticeFocus();
  const queryClient = useQueryClient();
  const userId = currentUser.isPending || currentUser.isError ? undefined : currentUser.data?.id;

  useEffect(() => {
    if (!trackCreatedTaskFocus) return;
    const onFocusIn = (event: FocusEvent) => {
      const pending = createdTaskFocusStateRef.current;
      if (!pending || event.target === pending.origin || event.target === document.body) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[data-task-draft-navigation-dialog]')
      ) {
        return;
      }
      const originDialog =
        pending.origin instanceof Element
          ? pending.origin.closest<HTMLElement>('[role="dialog"][data-state="open"]')
          : null;
      if (event.target === originDialog) return;
      pending.moved = true;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [trackCreatedTaskFocus]);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const panelFocus = panelFocusRef.current;
      const target = event.target;
      if (!panelFocus || target === document.body || !(target instanceof Node)) return;
      if (!panelFocus.panel.contains(target)) panelFocusRef.current = null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  const handleCreationSubmittingChange = (pending: boolean) => {
    if (pending) {
      createdTaskFocusStateRef.current = {
        origin: document.activeElement,
        moved: false,
        createdTaskId: null,
      };
      createdTaskFocusIdRef.current = null;
      setCreatedTaskFocusId(null);
      setTrackCreatedTaskFocus(true);
    } else if (createdTaskFocusIdRef.current === null) {
      createdTaskFocusStateRef.current = null;
      setTrackCreatedTaskFocus(false);
    }
    onCreationSubmittingChange(pending);
  };

  const handleTaskCreated = (createdTask: TaskDetail) => {
    const pending = createdTaskFocusStateRef.current;
    if (pending) pending.createdTaskId = createdTask.id;
    createdTaskFocusIdRef.current = createdTask.id;
    setCreatedTaskFocusId(createdTask.id);
    onCreated(createdTask);
  };

  const handleCreatedTaskTitleAvailable = useCallback(
    (taskId: number, target: HTMLElement) => {
      setPanelTitleReady({ taskId, target });
      const pending = createdTaskFocusStateRef.current;
      if (pending?.createdTaskId !== taskId) return;
      const activeElement = document.activeElement;
      const originDialog =
        pending.origin instanceof Element
          ? pending.origin.closest<HTMLElement>('[role="dialog"][data-state="open"]')
          : null;
      const focusStillOwned =
        !pending.moved &&
        (activeElement === pending.origin ||
          activeElement === document.body ||
          activeElement === originDialog);
      createdTaskFocusStateRef.current = null;
      createdTaskFocusIdRef.current = null;
      setCreatedTaskFocusId(null);
      setTrackCreatedTaskFocus(false);
      if (focusStillOwned) requestTaskFocus(() => (target.isConnected ? target : null));
    },
    [requestTaskFocus]
  );

  useLayoutEffect(() => {
    const createdTaskId = createdTaskFocusIdRef.current;
    if (
      createdTaskId === null ||
      selection.kind === 'create' ||
      (selection.kind === 'valid' && selection.id === createdTaskId)
    ) {
      return;
    }
    createdTaskFocusStateRef.current = null;
    createdTaskFocusIdRef.current = null;
    setCreatedTaskFocusId(null);
    setTrackCreatedTaskFocus(false);
  }, [selection]);

  const verifiedUserId = useRef<number | undefined>(undefined);
  const taskQuery = useTaskList(userId);
  const now = useLocalDay();
  const [retention, setRetention] = useState<{
    ownerId: number | undefined;
    completionReopenRevisions: Map<number, number>;
  }>({ ownerId: undefined, completionReopenRevisions: new Map() });
  const completionSnapshot = useTaskCompletionSnapshot(userId ?? 0);
  const reopenRevisionSnapshot = useTaskCompletionReopenSnapshot(userId ?? 0);
  if (retention.ownerId !== userId) {
    setRetention({ ownerId: userId, completionReopenRevisions: new Map() });
  }
  const retainedCompletedIds = useMemo(
    () =>
      new Set(
        retention.ownerId === userId
          ? [...retention.completionReopenRevisions]
              .filter(
                ([taskId, revision]) => revision === (reopenRevisionSnapshot.get(taskId) ?? 0)
              )
              .map(([taskId]) => taskId)
          : []
      ),
    [reopenRevisionSnapshot, retention, userId]
  );

  useLayoutEffect(() => {
    if (currentUser.isError) {
      if (verifiedUserId.current !== undefined) {
        onCreationDirtyChange(false);
        onCreationSubmittingChange(false);
      }
      verifiedUserId.current = undefined;
      return;
    }

    if (currentUser.isPending || currentUser.isFetching || userId === undefined) return;

    if (verifiedUserId.current !== undefined && verifiedUserId.current !== userId) {
      onCreationDirtyChange(false);
      onCreationSubmittingChange(false);
    }
    verifiedUserId.current = userId;
  }, [
    currentUser.isError,
    currentUser.isFetching,
    currentUser.isPending,
    onCreationDirtyChange,
    onCreationSubmittingChange,
    userId,
  ]);

  const sections = taskQuery.data
    ? classifyTasks(taskQuery.data.items, now, retainedCompletedIds, completionSnapshot, {
        showCompletedHistory: viewState.showCompletedHistory,
        showArchivedTasks: viewState.showArchivedTasks,
      })
    : undefined;
  const sortedSections = sections ? sortTaskSections(sections, viewState.sortMode) : undefined;
  const taskItems = taskQuery.data?.items;
  const selectedTaskVisibleInList =
    selection.kind === 'valid' &&
    Boolean(
      sortedSections &&
      ((viewState.expanded.Active &&
        sortedSections.active.some((task) => task.id === selection.id)) ||
        (viewState.expanded.Completed &&
          sortedSections.completed.some((task) => task.id === selection.id)) ||
        (viewState.showArchivedTasks &&
          viewState.expanded.Archived &&
          sortedSections.archived.some((task) => task.id === selection.id)))
    );
  const listFocusReady = !currentUser.isPending && (currentUser.isError || !taskQuery.isPending);
  const pageFocusReady = isPageFocusReady(
    selection,
    listFocusReady,
    currentUser.isError,
    panelLayoutIsOverlay,
    selectedTaskVisibleInList,
    panelTitleReady,
    selection.kind === 'valid' && unavailablePanelTaskId === selection.id
  );
  const resolvePageFocusTarget = useCallback(
    (arrival: PageArrival) => {
      if (!pageFocusReady) return null;
      const listHeading = document.querySelector<HTMLElement>('[data-task-list-heading]');
      if (selection.kind === 'valid') {
        return resolveSelectedTaskPageFocusTarget(
          selection.id,
          panelLayoutIsOverlay,
          panelTitleReady,
          listHeading,
          unavailablePanelTaskId === selection.id || currentUser.isError
        );
      }
      return resolveTaskArrivalFocusTarget(arrival.from, listHeading);
    },
    [
      currentUser.isError,
      pageFocusReady,
      panelLayoutIsOverlay,
      panelTitleReady,
      selection,
      unavailablePanelTaskId,
    ]
  );
  usePageFocusTarget('/tasks', resolvePageFocusTarget, pageFocusReady);

  const handlePanelFocusChange = useCallback(
    (taskId: number, target: HTMLElement, panel: HTMLElement) => {
      panelFocusRef.current = { taskId, target, panel, outcome: null };
    },
    []
  );

  useLayoutEffect(() => {
    const panelFocus = panelFocusRef.current;
    if (panelFocus && (selection.kind !== 'valid' || selection.id !== panelFocus.taskId)) {
      panelFocusRef.current = null;
    }
  }, [selection]);

  const requestSelectedTaskFocus = useCallback(
    (taskId: number, unavailable: boolean, retrySucceeded: boolean) => {
      const listHeading = document.querySelector<HTMLElement>('[data-task-list-heading]');
      requestTaskFocus(() => {
        if (retrySucceeded && !unavailable) {
          return panelLayoutIsOverlay
            ? document.querySelector<HTMLElement>('[data-task-field-read="title"]')
            : getReadyPanelTitleTarget(panelTitleReady, taskId);
        }
        return resolveSelectedTaskPageFocusTarget(
          taskId,
          panelLayoutIsOverlay,
          panelTitleReady,
          listHeading,
          unavailable
        );
      });
    },
    [panelLayoutIsOverlay, panelTitleReady, requestTaskFocus]
  );

  const handleTaskFocusSettled = useCallback(
    (taskId: number, unavailable: boolean, retrySucceeded: boolean) => {
      setUnavailablePanelTaskId((current) => {
        if (unavailable) return taskId;
        if (current === taskId) return null;
        return current;
      });
      const panelFocus = panelFocusRef.current;
      if (panelFocus?.taskId !== taskId) return;
      const activeElement = document.activeElement;
      if (activeElement !== document.body) return;
      if (panelFocus.target.isConnected && !panelFocus.target.matches(':disabled')) return;

      const outcome = { unavailable, retrySucceeded };
      panelFocusRef.current = { ...panelFocus, outcome };
      const listHeading = document.querySelector<HTMLElement>('[data-task-list-heading]');
      if (
        !isSelectedTaskFocusTargetReady(
          taskId,
          panelLayoutIsOverlay,
          panelTitleReady,
          listHeading,
          unavailable,
          listFocusReady,
          retrySucceeded
        )
      ) {
        return;
      }

      panelFocusRef.current = null;
      requestSelectedTaskFocus(taskId, unavailable, retrySucceeded);
    },
    [
      listFocusReady,
      requestSelectedTaskFocus,
      panelLayoutIsOverlay,
      panelTitleReady,
      setUnavailablePanelTaskId,
    ]
  );

  useLayoutEffect(() => {
    const panelFocus = panelFocusRef.current;
    const outcome = panelFocus?.outcome;
    if (!panelFocus || !outcome) return;
    if (selection.kind !== 'valid' || selection.id !== panelFocus.taskId) {
      panelFocusRef.current = null;
      return;
    }
    if (document.activeElement !== document.body) {
      panelFocusRef.current = null;
      return;
    }
    const listHeading = document.querySelector<HTMLElement>('[data-task-list-heading]');
    if (
      !isSelectedTaskFocusTargetReady(
        panelFocus.taskId,
        panelLayoutIsOverlay,
        panelTitleReady,
        listHeading,
        outcome.unavailable,
        listFocusReady,
        outcome.retrySucceeded
      )
    ) {
      return;
    }
    panelFocusRef.current = null;
    requestSelectedTaskFocus(panelFocus.taskId, outcome.unavailable, outcome.retrySucceeded);
  }, [listFocusReady, panelLayoutIsOverlay, panelTitleReady, requestSelectedTaskFocus, selection]);

  const handleOverlayWidthChange = useCallback(
    (isOverlay: boolean) => {
      setPanelLayoutIsOverlay(isOverlay);
    },
    [setPanelLayoutIsOverlay]
  );
  const previousTaskIdRef = useRef<number | null>(null);
  const lastSelectedTaskIdRef = useRef<number | null>(null);
  const deletedTaskClosingRef = useRef<number | null>(null);
  const suppressDeletedPanelFocusRef = useRef<number | null>(null);
  const removalFocusTargetsRef = useRef(new Map<number, PendingRemovalFocus>());
  const removalFocusAfterCloseRef = useRef(new Map<number, PendingRemovalFocus>());

  const focusTask = useCallback(
    (taskId: number | null, shouldScroll = true) => {
      if (taskId === null) {
        const visibleTask = findFirstFullyVisibleTaskOpener(
          document.querySelector<HTMLElement>('[data-testid="task-list-pane"]')
        );
        requestTaskFocus(
          () => visibleTask ?? document.querySelector<HTMLElement>('[data-task-list-heading]'),
          { scroll: visibleTask ? false : shouldScroll }
        );
        return;
      }

      const currentItems =
        (userId === undefined
          ? undefined
          : queryClient.getQueryData<TaskListResponse>(['tasks', userId])?.items) ?? taskItems;
      const currentSections = currentItems
        ? sortTaskSections(
            classifyTasks(currentItems, now, retainedCompletedIds, completionSnapshot, {
              showCompletedHistory: viewState.showCompletedHistory,
              showArchivedTasks: viewState.showArchivedTasks,
            }),
            viewState.sortMode
          )
        : undefined;

      let section: 'Active' | 'Completed' | 'Archived' | null = null;
      if (currentSections?.active.some((task) => task.id === taskId)) section = 'Active';
      else if (currentSections?.completed.some((task) => task.id === taskId)) section = 'Completed';
      else if (currentSections?.archived.some((task) => task.id === taskId)) section = 'Archived';

      const rowsCanRender =
        currentSections !== undefined &&
        !currentUser.isPending &&
        !currentUser.isError &&
        !taskQuery.isPending;
      if (!rowsCanRender || section === null || !viewState.expanded[section]) {
        const visibleTask = findFirstFullyVisibleTaskOpener(
          document.querySelector<HTMLElement>('[data-testid="task-list-pane"]')
        );
        requestTaskFocus(
          () => visibleTask ?? document.querySelector<HTMLElement>('[data-task-list-heading]'),
          { scroll: visibleTask ? false : shouldScroll }
        );
        return;
      }

      requestTaskFocus(
        () => document.querySelector<HTMLElement>(`[data-task-row="${taskId}"] [data-task-open]`),
        { scroll: shouldScroll }
      );
    },
    [
      currentUser.isError,
      currentUser.isPending,
      requestTaskFocus,
      taskQuery.isPending,
      taskItems,
      viewState.expanded,
      viewState.showArchivedTasks,
      viewState.showCompletedHistory,
      viewState.sortMode,
      userId,
      queryClient,
      now,
      retainedCompletedIds,
      completionSnapshot,
    ]
  );

  const latestFocusTaskRef = useRef(focusTask);
  useLayoutEffect(() => {
    latestFocusTaskRef.current = focusTask;
  }, [focusTask]);
  const registeredFocusTask = useCallback((taskId: number | null) => {
    latestFocusTaskRef.current(taskId);
  }, []);

  useLayoutEffect(
    () => taskNoticeFocus?.registerWorkspaceFocus(registeredFocusTask),
    [registeredFocusTask, taskNoticeFocus]
  );

  const captureDeparture = useCallback(
    (taskId: number, activatedControl?: HTMLElement | null) => {
      const { sectionTitle, resolveNeighbour } = captureTaskNeighbour(taskId);
      const shouldScroll = captureTaskListScrollPreference(taskId, activatedControl);

      return () => {
        requestTaskFocus(
          () => {
            const currentRow = document.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
            const currentSection = currentRow?.closest<HTMLElement>('[data-task-section]');
            if (currentRow && currentSection?.dataset.taskSection === sectionTitle) {
              return currentRow.querySelector<HTMLElement>('[data-task-completion-toggle]');
            }

            return resolveNeighbour();
          },
          { scroll: shouldScroll() }
        );
      };
    },
    [requestTaskFocus]
  );

  const captureRemovalDeparture = useCallback(
    (taskId: number, activatedControl?: HTMLElement | null) => {
      const { resolveNeighbour } = captureTaskNeighbour(taskId);
      removalFocusTargetsRef.current.set(taskId, {
        resolveTarget: resolveNeighbour,
        shouldScroll: captureTaskListScrollPreference(taskId, activatedControl),
        dialogClosed: false,
        succeeded: false,
      });
    },
    []
  );

  const deliverRemovalDeparture = useCallback(
    (taskId: number, pending: PendingRemovalFocus) => {
      if (!pending.dialogClosed || !pending.succeeded) return;
      removalFocusTargetsRef.current.delete(taskId);

      if (deletedTaskClosingRef.current === taskId) {
        removalFocusAfterCloseRef.current.set(taskId, pending);
        return;
      }

      requestTaskFocus(pending.resolveTarget, { scroll: pending.shouldScroll() });
    },
    [requestTaskFocus]
  );

  const markRemovalDialogClosed = useCallback(
    (taskId: number) => {
      const pending = removalFocusTargetsRef.current.get(taskId);
      if (!pending) return;
      pending.dialogClosed = true;
      deliverRemovalDeparture(taskId, pending);
    },
    [deliverRemovalDeparture]
  );

  const requestRemovalDeparture = useCallback(
    (taskId: number) => {
      const pending = removalFocusTargetsRef.current.get(taskId);
      if (!pending) return;
      pending.succeeded = true;
      deliverRemovalDeparture(taskId, pending);
    },
    [deliverRemovalDeparture]
  );

  const cancelRemovalDeparture = useCallback((taskId: number) => {
    removalFocusTargetsRef.current.delete(taskId);
    removalFocusAfterCloseRef.current.delete(taskId);
  }, []);

  const finishRemovalDepartureAfterClose = useCallback(
    (taskId: number) => {
      const pending = removalFocusAfterCloseRef.current.get(taskId);
      if (!pending) return;
      removalFocusAfterCloseRef.current.delete(taskId);
      requestTaskFocus(pending.resolveTarget, { scroll: pending.shouldScroll() });
    },
    [requestTaskFocus]
  );

  const focusCreateOpener = useCallback(() => {
    requestTaskFocus(() => document.querySelector<HTMLElement>('[data-task-create-opener]'));
  }, [requestTaskFocus]);

  const restoreTaskFocus = useCallback(() => {
    const taskId = lastSelectedTaskIdRef.current;
    if (taskId !== null && suppressDeletedPanelFocusRef.current === taskId) {
      suppressDeletedPanelFocusRef.current = null;
      deletedTaskClosingRef.current = null;
      return false;
    }
    const panelKind = lastOpenPanelKindRef.current;
    const panelFocus = panelFocusRef.current;
    const activeElement = document.activeElement;
    const currentRow =
      taskId === null ? null : document.querySelector<HTMLElement>(`[data-task-row="${taskId}"]`);
    const currentPanel = document.querySelector<HTMLElement>(
      `[aria-label="${panelKind === 'create' ? 'Create task' : 'Task details'}"]`
    );
    const isTrackedPanel = panelKind !== 'none';
    const focusStillOwned =
      !isTrackedPanel ||
      activeElement === document.body ||
      (activeElement instanceof Node && currentRow?.contains(activeElement)) ||
      (activeElement instanceof Node && currentPanel?.contains(activeElement)) ||
      (panelFocus !== null && taskId !== null && panelFocus.taskId === taskId);
    if (!focusStillOwned) return false;

    if (lastOpenPanelKindRef.current === 'create') {
      lastOpenPanelKindRef.current = 'none';
      focusCreateOpener();
      return true;
    }
    if (lastOpenPanelKindRef.current === 'invalid') {
      lastOpenPanelKindRef.current = 'none';
      focusTask(null, false);
      return true;
    }
    if (taskId === null) return false;
    if (deletedTaskClosingRef.current === taskId) {
      markRemovalDialogClosed(taskId);
      requestRemovalDeparture(taskId);
      finishRemovalDepartureAfterClose(taskId);
      return true;
    }
    focusTask(taskId, panelLayoutIsOverlay === true);
    return true;
  }, [
    focusCreateOpener,
    finishRemovalDepartureAfterClose,
    focusTask,
    markRemovalDialogClosed,
    panelLayoutIsOverlay,
    requestRemovalDeparture,
  ]);

  useLayoutEffect(() => {
    if (selection.kind === 'valid') {
      lastOpenPanelKindRef.current = 'valid';
      if (previousTaskIdRef.current !== selection.id) {
        deletedTaskClosingRef.current = null;
        suppressDeletedPanelFocusRef.current = null;
      }
      previousTaskIdRef.current = selection.id;
      lastSelectedTaskIdRef.current = selection.id;
    } else if (selection.kind === 'create') {
      lastOpenPanelKindRef.current = 'create';
      previousTaskIdRef.current = null;
      lastSelectedTaskIdRef.current = null;
    } else if (selection.kind === 'invalid') {
      lastOpenPanelKindRef.current = 'invalid';
      previousTaskIdRef.current = null;
      lastSelectedTaskIdRef.current = null;
    } else {
      previousTaskIdRef.current = null;
    }
  }, [selection]);

  function updateSectionExpanded(title: 'Active' | 'Completed' | 'Archived', expanded: boolean) {
    updateViewState((current) => ({
      ...current,
      expanded: { ...current.expanded, [title]: expanded },
    }));
  }

  const visibilityControls = (
    <div
      role="group"
      aria-label="Task visibility"
      className="mb-7 flex flex-wrap items-center gap-x-6 gap-y-3"
    >
      <div className="inline-flex items-center gap-2 text-sm text-foreground">
        <label htmlFor="task-sort">Sort</label>
        <select
          id="task-sort"
          aria-label="Sort"
          value={viewState.sortMode}
          onChange={(event) => {
            const sortMode = event.currentTarget.value as TaskSortMode;
            updateViewState((current) => ({ ...current, sortMode }));
          }}
          className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="due-earliest">Due date: earliest first</option>
          <option value="due-latest">Due date: latest first</option>
          <option value="priority-highest">Priority: highest first</option>
          <option value="priority-lowest">Priority: lowest first</option>
        </select>
      </div>
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <span className="relative inline-flex h-5 w-9 items-center">
          <input
            type="checkbox"
            role="switch"
            checked={viewState.showCompletedHistory}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              updateViewState((current) => ({ ...current, showCompletedHistory: checked }));
            }}
            className="peer absolute inset-0 z-10 m-0 h-5 w-9 cursor-pointer opacity-0"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-muted transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-background after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
          />
        </span>
        Completed history
      </label>
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
        <span className="relative inline-flex h-5 w-9 items-center">
          <input
            type="checkbox"
            role="switch"
            checked={viewState.showArchivedTasks}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              updateViewState((current) => ({ ...current, showArchivedTasks: checked }));
            }}
            className="peer absolute inset-0 z-10 m-0 h-5 w-9 cursor-pointer opacity-0"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-muted transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-background after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
          />
        </span>
        Archived tasks
      </label>
    </div>
  );

  const onCompletionIntent = useCallback(
    (taskId: number, completed: boolean) => {
      setRetention((current) => {
        const completionReopenRevisions =
          current.ownerId === userId
            ? new Map(current.completionReopenRevisions)
            : new Map<number, number>();
        if (completed && sections?.active.some((task) => task.id === taskId)) {
          completionReopenRevisions.set(taskId, reopenRevisionSnapshot.get(taskId) ?? 0);
        }
        return { ownerId: userId, completionReopenRevisions };
      });
    },
    [reopenRevisionSnapshot, sections, setRetention, userId]
  );
  const handleRowDeleted = useCallback(
    (taskId: number, preserveFocus = false) => {
      if (selection.kind === 'valid' && selection.id === taskId) {
        const close = onDeleted ?? onClosePanel;
        if (!close) return false;
        if (preserveFocus) {
          suppressDeletedPanelFocusRef.current = taskId;
          deletedTaskClosingRef.current = null;
        } else {
          suppressDeletedPanelFocusRef.current = null;
          deletedTaskClosingRef.current = taskId;
        }
        close();
        return true;
      }
      return false;
    },
    [onClosePanel, onDeleted, selection]
  );
  const handleRegisteredTaskDeleted = useCallback(
    (options: TaskDeletedFocusOptions, taskId: number) =>
      handleRowDeleted(taskId, options.preserveFocus),
    [handleRowDeleted]
  );
  useLayoutEffect(() => {
    if (selection.kind !== 'valid') return;
    return taskNoticeFocus?.registerTaskDeletedHandler(selection.id, (options) =>
      handleRegisteredTaskDeleted(options, selection.id)
    );
  }, [handleRegisteredTaskDeleted, selection, taskNoticeFocus]);
  const listFocusContext = useMemo(
    () => ({
      captureDeparture,
      captureRemovalDeparture,
      markRemovalDialogClosed,
      requestRemovalDeparture,
      cancelRemovalDeparture,
    }),
    [
      cancelRemovalDeparture,
      captureDeparture,
      captureRemovalDeparture,
      markRemovalDialogClosed,
      requestRemovalDeparture,
    ]
  );
  let workspaceContent;

  if (currentUser.isPending) {
    workspaceContent = (
      <output className="py-8 text-sm text-muted-foreground">Loading your Tasks workspace…</output>
    );
  } else if (currentUser.isError || !currentUser.data) {
    workspaceContent = (
      <div role="alert" className="flex flex-wrap items-center gap-3 py-8 text-sm">
        <p className="text-muted-foreground">
          We couldn&apos;t verify your session. Please try again.
        </p>
        <button
          type="button"
          onClick={() => void currentUser.refetch()}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Retry
        </button>
      </div>
    );
  } else if (taskQuery.isPending) {
    workspaceContent = (
      <output className="py-8 text-sm text-muted-foreground">Loading tasks…</output>
    );
  } else if (taskQuery.isError && !taskQuery.data) {
    workspaceContent = (
      <div role="alert" className="flex flex-wrap items-center gap-3 py-8 text-sm">
        <p className="text-muted-foreground">We couldn&apos;t load your tasks. Please try again.</p>
        <button
          type="button"
          onClick={() => void taskQuery.refetch()}
          className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Retry
        </button>
      </div>
    );
  } else if (sortedSections) {
    workspaceContent = (
      <>
        <TaskSection
          title="Active"
          tasks={sortedSections.active}
          expanded={viewState.expanded.Active}
          onExpandedChange={(expanded) => updateSectionExpanded('Active', expanded)}
          now={now}
          userId={userId ?? 0}
          onCompletionIntent={onCompletionIntent}
          onOpen={onSelectTask}
          onDeleted={handleRowDeleted}
          selectedTaskId={selection.kind === 'valid' ? selection.id : null}
        />
        {sortedSections.completed.length > 0 && (
          <TaskSection
            title="Completed"
            tasks={sortedSections.completed}
            expanded={viewState.expanded.Completed}
            onExpandedChange={(expanded) => updateSectionExpanded('Completed', expanded)}
            now={now}
            userId={userId ?? 0}
            onCompletionIntent={onCompletionIntent}
            onOpen={onSelectTask}
            onDeleted={handleRowDeleted}
            selectedTaskId={selection.kind === 'valid' ? selection.id : null}
          />
        )}
        {viewState.showArchivedTasks && sortedSections.archived.length > 0 && (
          <TaskSection
            title="Archived"
            tasks={sortedSections.archived}
            expanded={viewState.expanded.Archived}
            onExpandedChange={(expanded) => updateSectionExpanded('Archived', expanded)}
            now={now}
            userId={userId ?? 0}
            onCompletionIntent={onCompletionIntent}
            onOpen={onSelectTask}
            onDeleted={handleRowDeleted}
            selectedTaskId={selection.kind === 'valid' ? selection.id : null}
          />
        )}
      </>
    );
  }

  const taskHeader = (
    <header className="mb-9 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1
          data-task-list-heading
          tabIndex={-1}
          className="!m-0 scroll-m-2 !text-5xl font-medium !leading-[1.15] !tracking-[-0.03em] text-foreground max-[1250px]:!text-[40px]"
        >
          All Tasks
        </h1>
        <p className="mt-2 text-base text-muted-foreground">
          Stay organized and clear the path ahead.
        </p>
      </div>
      <Button type="button" data-task-create-opener onClick={onOpenCreate}>
        Add a task to Active…
      </Button>
    </header>
  );

  let taskPanel: JSX.Element | null = null;
  if (selection.kind !== 'none') {
    taskPanel =
      selection.kind === 'create' ? (
        userId !== undefined ? (
          <TaskCreateSurface
            key={userId}
            userId={userId}
            onCreated={handleTaskCreated}
            onDirtyChange={onCreationDirtyChange}
            onSubmittingChange={handleCreationSubmittingChange}
            onCancel={onCancelCreate}
            onDismiss={onClosePanel ?? (() => {})}
          />
        ) : (
          <TaskPanelShell ariaLabel="Create task">
            <div className="flex h-full items-center px-6">
              {currentUser.isError ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                  <p className="text-muted-foreground">
                    We couldn&apos;t verify your session. Please try again.
                  </p>
                  <button
                    type="button"
                    onClick={() => void currentUser.refetch()}
                    className="rounded-md border border-border px-3 py-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Retry session
                  </button>
                </div>
              ) : (
                <output className="text-sm text-muted-foreground">Loading task creation…</output>
              )}
            </div>
          </TaskPanelShell>
        )
      ) : (
        <TaskDetailSurface
          taskId={selection.kind === 'valid' ? selection.id : null}
          surface="panel"
          focusTitleOnMount={selection.kind === 'valid' && createdTaskFocusId === selection.id}
          onTitleAvailable={handleCreatedTaskTitleAvailable}
          onFocusSettled={handleTaskFocusSettled}
          onPanelFocusChange={handlePanelFocusChange}
          onClose={onClosePanel}
          onDeleted={() => {
            if (selection.kind === 'valid') handleRowDeleted(selection.id);
          }}
          onCompletionIntent={onCompletionIntent}
          onOpenFullPage={
            selection.kind === 'valid' && onOpenFullPage
              ? () => onOpenFullPage(selection.id)
              : undefined
          }
        />
      );
  }

  return (
    <TaskListFocusContext.Provider value={listFocusContext}>
      <TaskSplitView
        list={
          <div
            className={
              selection.kind === 'none'
                ? 'mx-auto w-full max-w-5xl px-6 py-9 sm:px-8'
                : 'w-full px-6 py-9 sm:px-8'
            }
          >
            {taskHeader}
            {visibilityControls}
            {workspaceContent}
          </div>
        }
        detail={taskPanel ? <div className="h-full min-h-[360px] py-9">{taskPanel}</div> : null}
        isOpen={selection.kind !== 'none'}
        anchorTaskId={selection.kind === 'valid' ? selection.id : null}
        listRatio={listRatio}
        onListRatioChange={onListRatioChange}
        getListScrollTop={getListScrollTop}
        onListScrollChange={onListScrollChange}
        onOverlayWidthChange={handleOverlayWidthChange}
        onCloseOverlay={onClosePanel}
        focusTaskTitle={selection.kind === 'valid'}
        focusCreateTitle={selection.kind === 'create'}
        onRestoreFocus={restoreTaskFocus}
        overlayLabel={selection.kind === 'create' ? 'Create task' : 'Task details'}
      />
    </TaskListFocusContext.Provider>
  );
}
