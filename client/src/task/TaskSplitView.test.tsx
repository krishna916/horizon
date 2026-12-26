import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { StrictMode } from 'react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppNavigationDrawer } from '@/app/layout/AppNavigationDrawer';
import { ShellNavigationContext } from '@/lib/ShellNavigationContext';
import { TaskDraftNavigationGuard, useTaskDraftGuard } from './TaskDraftNavigationGuard';
import { TaskSplitView } from './TaskSplitView';

class TestResizeObserver {
  static instances: TestResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets = new Set<Element>();
  target: Element | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
    this.target ??= target;
  }
  unobserve() {}
  disconnect() {}
  resize(width: number, height = 0, target = this.target) {
    if (!target) throw new Error('ResizeObserver has no target to resize.');
    this.callback(
      [
        {
          target,
          contentRect: { width, height } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver
    );
  }
}

class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}

function ControlledTaskSplitView({ initialRatio = 60 }: { initialRatio?: number }) {
  const [ratio, setRatio] = useState(initialRatio);
  return (
    <TaskSplitView
      list={<p>Task list</p>}
      detail={<p>Task details</p>}
      isOpen
      listRatio={ratio}
      onListRatioChange={setRatio}
    />
  );
}

function resizeTaskWorkspace(width: number) {
  const observer = TestResizeObserver.instances.find(
    (instance) => instance.target?.getAttribute('data-testid') === 'task-split-view'
  );
  if (!observer) throw new Error('TaskSplitView has not registered its workspace observer.');
  act(() => observer.resize(width));
}

function resizeTaskListPane(width: number, height = 0) {
  const observer = TestResizeObserver.instances.find(
    (instance) =>
      [...instance.targets].some(
        (target) => target.getAttribute('data-testid') === 'task-split-view'
      ) &&
      [...instance.targets].some(
        (target) => target.getAttribute('data-testid') === 'task-list-pane'
      )
  );
  const listPane = [...(observer?.targets ?? [])].find(
    (target) => target.getAttribute('data-testid') === 'task-list-pane'
  );
  if (!observer || !listPane) throw new Error('TaskSplitView has not observed its list pane.');
  act(() => observer.resize(width, height, listPane));
}

function pointerClick(element: HTMLElement): void {
  element.focus();
  fireEvent.pointerDown(element, { button: 0, pointerId: 1, pointerType: 'mouse' });
  fireEvent.pointerUp(element, { button: 0, pointerId: 1, pointerType: 'mouse' });
  fireEvent.click(element);
}

interface DetailMountEvents {
  readonly mounted: () => void;
  readonly unmounted: () => void;
}

function StatefulTaskDetail({ events }: { readonly events: DetailMountEvents }) {
  const [draft, setDraft] = useState('Original task draft');

  useEffect(() => {
    events.mounted();
    return events.unmounted;
  }, [events]);

  return (
    <section data-testid="stateful-task-detail">
      <label>
        Task title draft
        <textarea
          aria-label="Task title draft"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
      </label>
      <button type="button">Task detail action</button>
      <div
        data-testid="detail-scroll-region"
        className="h-64 overflow-y-auto"
        style={{ height: '16rem', overflowY: 'auto' }}
      >
        <div style={{ minHeight: '1000px' }}>Scrollable task detail</div>
      </div>
    </section>
  );
}

function StatefulTaskSplitHarness({ events }: { readonly events: DetailMountEvents }) {
  const [ratio, setRatio] = useState(60);
  const [selectedTaskId, setSelectedTaskId] = useState(7);

  return (
    <>
      <output data-testid="selected-task-route">/tasks/{selectedTaskId}</output>
      <TaskSplitView
        list={
          <div data-testid="task-list-scroll" className="h-64 overflow-y-auto">
            <button
              type="button"
              aria-pressed="true"
              data-testid="selected-task-button"
              onClick={() => setSelectedTaskId(7)}
            >
              Task 7
            </button>
            <div style={{ minHeight: '1000px' }}>Scrollable task list</div>
          </div>
        }
        detail={<StatefulTaskDetail key={selectedTaskId} events={events} />}
        isOpen
        listRatio={ratio}
        onListRatioChange={setRatio}
      />
    </>
  );
}

function renderAtRoot(component: ReactNode) {
  const rootRoute = createRootRoute({ component: () => component });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return { router, ...render(<RouterProvider router={router} />) };
}

function DrawerToOverlayHarness({ events }: { readonly events: DetailMountEvents }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mode, setMode] = useState<'hidden' | 'compact'>('hidden');
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const navigationTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [ratio, setRatio] = useState(60);

  return (
    <ShellNavigationContext.Provider
      value={{ drawerOpen, closeDrawer: () => setDrawerOpen(false) }}
    >
      <button
        ref={navigationTriggerRef}
        type="button"
        aria-label="Open navigation"
        data-shell-navigation-trigger
        onClick={() => setDrawerOpen(true)}
      >
        Menu
      </button>
      {portalContainer && (
        <AppNavigationDrawer
          open={drawerOpen}
          band="tablet"
          mode={mode}
          logoutError={null}
          logoutPending={false}
          triggerRef={navigationTriggerRef}
          portalContainer={portalContainer}
          onClearLogoutError={vi.fn()}
          onLogout={vi.fn()}
          onModeChange={(nextMode) => {
            setMode(nextMode as 'hidden' | 'compact');
            if (nextMode === 'compact') {
              setDrawerOpen(false);
              resizeTaskWorkspace(836);
            }
          }}
          onOpenChange={setDrawerOpen}
        />
      )}
      <TaskSplitView
        list={<button type="button">Task list action</button>}
        detail={<StatefulTaskDetail events={events} />}
        isOpen
        listRatio={ratio}
        onListRatioChange={setRatio}
      />
      <div ref={setPortalContainer} className="contents" />
    </ShellNavigationContext.Provider>
  );
}

function GuardedTaskDetail() {
  const guard = useTaskDraftGuard();
  const [draft, setDraft] = useState('Original guarded title');

  useEffect(() => {
    guard?.register({
      id: 'field:1:7:title',
      kind: 'field',
      dirty: draft !== 'Original guarded title',
      pending: false,
      discard: () => setDraft('Original guarded title'),
    });
  }, [draft, guard]);

  return (
    <div>
      <button type="button">Earlier task action</button>
      <label htmlFor="guarded-task-title">Guarded task title</label>
      <textarea
        id="guarded-task-title"
        aria-label="Guarded task title"
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
      />
      <Link to={'/away' as never}>Leave from task details</Link>
    </div>
  );
}

function GuardedTaskRoute() {
  const [ratio, setRatio] = useState(60);
  return (
    <TaskSplitView
      list={<Link to={'/away' as never}>Leave the task route</Link>}
      detail={<GuardedTaskDetail />}
      isOpen
      listRatio={ratio}
      onListRatioChange={setRatio}
    />
  );
}

function createGuardedTaskRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <TaskDraftNavigationGuard>
        <Outlet />
      </TaskDraftNavigationGuard>
    ),
  });
  const taskRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: GuardedTaskRoute,
  });
  const awayRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/away',
    component: () => <p>Other destination</p>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([taskRoute, awayRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
}

function GuardedNavigationShell() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
  const navigationTriggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <>
      <button
        ref={navigationTriggerRef}
        type="button"
        aria-label="Open navigation"
        onClick={() => setDrawerOpen(true)}
      >
        Menu
      </button>
      {portalContainer && (
        <AppNavigationDrawer
          open={drawerOpen}
          band="desktop"
          mode="hidden"
          user={{ email: 'owner@example.com' }}
          logoutError={null}
          logoutPending={false}
          triggerRef={navigationTriggerRef}
          portalContainer={portalContainer}
          onClearLogoutError={vi.fn()}
          onLogout={vi.fn()}
          onModeChange={vi.fn()}
          onOpenChange={setDrawerOpen}
        />
      )}
      <div ref={setPortalContainer} className="contents" />
      <Outlet />
    </>
  );
}

function GuardedDrawerTaskRoute() {
  const [ratio, setRatio] = useState(60);
  const [closeRequests, setCloseRequests] = useState(0);
  const navigate = useNavigate();

  return (
    <>
      <output data-testid="overlay-close-requests">{closeRequests}</output>
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<GuardedTaskDetail />}
        isOpen
        listRatio={ratio}
        onListRatioChange={setRatio}
        onCloseOverlay={() => {
          setCloseRequests((current) => current + 1);
          void navigate({ to: '/notes' });
        }}
      />
    </>
  );
}

function createGuardedDrawerTaskRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <TaskDraftNavigationGuard>
        <GuardedNavigationShell />
      </TaskDraftNavigationGuard>
    ),
  });
  const taskRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks',
    component: GuardedDrawerTaskRoute,
  });
  const notesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes',
    component: () => <p>Notes destination</p>,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([taskRoute, notesRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
}

describe('TaskSplitView', () => {
  beforeEach(() => {
    TestResizeObserver.instances = [];
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.stubGlobal('PointerEvent', TestPointerEvent);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('restores the remembered Task list scroll position on mount and reports later scrolling', () => {
    const getListScrollTop = vi.fn(() => 420);
    const onListScrollChange = vi.fn();
    const view = render(
      <TaskSplitView
        list={<div style={{ minHeight: '2000px' }}>Task list</div>}
        detail={null}
        isOpen={false}
        listRatio={60}
        onListRatioChange={vi.fn()}
        getListScrollTop={getListScrollTop}
        onListScrollChange={onListScrollChange}
      />
    );

    const listPane = screen.getByTestId('task-list-pane');
    expect(listPane.scrollTop).toBe(420);
    expect(getListScrollTop).toHaveBeenCalledTimes(1);
    view.rerender(
      <TaskSplitView
        list={<div style={{ minHeight: '2000px' }}>Task list</div>}
        detail={null}
        isOpen={false}
        listRatio={60}
        onListRatioChange={vi.fn()}
        getListScrollTop={getListScrollTop}
        onListScrollChange={onListScrollChange}
      />
    );
    expect(getListScrollTop).toHaveBeenCalledTimes(1);
    listPane.scrollTop = 510;
    fireEvent.scroll(listPane);
    expect(onListScrollChange).toHaveBeenCalledWith(510);
  });

  // @covers AC-19.2
  it('measures the workspace and renders a 60/40 split at desktop widths', async () => {
    render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    const list = await screen.findByTestId('task-list-pane');
    expect(list).toHaveStyle({ width: '611.4px' });
    expect(screen.getByRole('separator', { name: 'Resize task list and details' })).toHaveAttribute(
      'aria-orientation',
      'vertical'
    );
  });

  it('gives a closed list the full pane without waiting for a measured width', () => {
    render(
      <TaskSplitView
        list={
          <div
            data-testid="centred-task-list"
            className="mx-auto w-full max-w-5xl px-6 py-9 sm:px-8"
          >
            <p>Long list content</p>
          </div>
        }
        detail={<p>Task details</p>}
        isOpen={false}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );

    const listPane = screen.getByTestId('task-list-pane');
    expect(listPane).toHaveClass('flex-1', 'overflow-y-auto');
    expect(listPane.style.width).toBe('');
    expect(screen.getByTestId('centred-task-list')).toHaveClass(
      'mx-auto',
      'max-w-5xl',
      'px-6',
      'py-9'
    );
    expect(screen.queryByRole('separator', { name: 'Resize task list and details' })).toBeNull();
    expect(screen.getByTestId('task-detail-pane')).toHaveAttribute('hidden');
  });

  it('keeps a focused list control in view after the list pane resizes and ignores outside focus', () => {
    const scrollIntoView = vi.fn();
    const onOverlayWidthChange = vi.fn();
    render(
      <>
        <button type="button">Outside the Task list</button>
        <TaskSplitView
          list={<button type="button">Focused Task row</button>}
          detail={<p>Task details</p>}
          isOpen={false}
          listRatio={60}
          onListRatioChange={vi.fn()}
          onOverlayWidthChange={onOverlayWidthChange}
        />
      </>
    );

    const row = screen.getByRole('button', { name: 'Focused Task row' });
    const listPane = screen.getByTestId('task-list-pane');
    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 120 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 220, left: 0, right: 600, width: 600, height: 120 }),
    });
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 120, bottom: 160, left: 0, right: 600, width: 600, height: 40 }),
    });
    Object.defineProperty(row, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    row.focus();
    resizeTaskListPane(600, 120);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(onOverlayWidthChange).not.toHaveBeenCalled();

    screen.getByRole('button', { name: 'Outside the Task list' }).focus();
    resizeTaskListPane(600, 80);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    resizeTaskWorkspace(800);
    expect(onOverlayWidthChange).toHaveBeenCalledWith(true);
  });

  it('restores the Task row offset before ResizeObserver handles the resized pane', () => {
    const renderSplit = (isOpen: boolean) => (
      <TaskSplitView
        list={
          <div data-testid="anchor-layout" data-open={String(isOpen)}>
            <div data-task-row="7">
              <button type="button" data-task-open>
                Open Task 7
              </button>
            </div>
          </div>
        }
        detail={<p>Task details</p>}
        isOpen={isOpen}
        anchorTaskId={7}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    const { rerender } = render(renderSplit(false));
    const listPane = screen.getByTestId('task-list-pane');
    const row = screen.getByRole('button', { name: 'Open Task 7' });
    const rowContainer = screen.getByText('Open Task 7').parentElement;
    if (!rowContainer) throw new Error('Task row is missing its row container.');

    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 500, left: 0, right: 600, width: 600, height: 400 }),
    });
    const rowRect = () => {
      const open = screen.getByTestId('anchor-layout').getAttribute('data-open') === 'true';
      const contentTop = open ? 700 : 620;
      const top = 100 + contentTop - listPane.scrollTop;
      return { top, bottom: top + 40, left: 0, right: 600, width: 600, height: 40 };
    };
    Object.defineProperty(rowContainer, 'getBoundingClientRect', {
      configurable: true,
      value: rowRect,
    });
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: rowRect,
    });
    const scrollIntoView = vi.fn(() => {
      const rect = row.getBoundingClientRect();
      if (rect.top < 104) listPane.scrollTop -= 104 - rect.top;
      else if (rect.bottom > 496) listPane.scrollTop += rect.bottom - 496;
    });
    Object.defineProperty(row, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    listPane.scrollTop = 300;
    row.focus();
    const originalTop = rowContainer.getBoundingClientRect().top;

    rerender(renderSplit(true));

    expect(rowContainer.getBoundingClientRect().top).toBe(originalTop);
    const scrollTopAfterOpen = listPane.scrollTop;
    resizeTaskListPane(600, 400);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(listPane.scrollTop).toBe(scrollTopAfterOpen);

    rerender(renderSplit(false));

    expect(rowContainer.getBoundingClientRect().top).toBe(originalTop);
  });

  it('uses the first fully visible row when the selected Task is out of view', () => {
    const renderSplit = (isOpen: boolean) => (
      <TaskSplitView
        list={
          <div data-testid="fallback-anchor-layout" data-open={String(isOpen)}>
            <div data-task-row="7">
              <button type="button" data-task-open>
                Open off-screen Task
              </button>
            </div>
            <div data-task-row="8">
              <button type="button" data-task-open>
                Open visible Task
              </button>
            </div>
          </div>
        }
        detail={<p>Task details</p>}
        isOpen={isOpen}
        anchorTaskId={7}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    const { rerender } = render(renderSplit(false));
    const listPane = screen.getByTestId('task-list-pane');
    const visibleRow = screen.getByText('Open visible Task').parentElement;
    if (!visibleRow) throw new Error('Visible Task row is missing its row container.');

    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 400, left: 0, right: 600, width: 600, height: 300 }),
    });
    Object.defineProperty(visibleRow, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const open = screen.getByTestId('fallback-anchor-layout').getAttribute('data-open');
        const contentTop = open === 'true' ? 350 : 280;
        const top = 100 + contentTop - listPane.scrollTop;
        return { top, bottom: top + 40, left: 0, right: 600, width: 600, height: 40 };
      },
    });
    listPane.scrollTop = 200;
    const originalTop = visibleRow.getBoundingClientRect().top;

    rerender(renderSplit(true));

    expect(visibleRow.getBoundingClientRect().top).toBe(originalTop);
    expect(listPane.scrollTop).toBe(270);
  });

  it('does not reveal a focused list control that was already outside the pane before resize', () => {
    const scrollIntoView = vi.fn();
    render(
      <TaskSplitView
        list={<button type="button">Off-screen Task row</button>}
        detail={<p>Task details</p>}
        isOpen={false}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );

    const listPane = screen.getByTestId('task-list-pane');
    const row = screen.getByRole('button', { name: 'Off-screen Task row' });
    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 120 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 220, left: 0, right: 600, width: 600, height: 120 }),
    });
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 260, bottom: 300, left: 0, right: 600, width: 600, height: 40 }),
    });
    Object.defineProperty(row, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });

    row.focus();
    resizeTaskListPane(600, 100);

    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('still reveals the focused row on a real resize after switching Tasks', () => {
    const scrollIntoView = vi.fn();
    const renderSplit = (anchorTaskId: number) => (
      <TaskSplitView
        list={
          <>
            <div data-task-row="7">
              <button type="button" data-task-open>
                Focused Task row
              </button>
            </div>
            <div data-task-row="8">
              <button type="button" data-task-open>
                Selected Task row
              </button>
            </div>
          </>
        }
        detail={<p>Task details</p>}
        isOpen
        anchorTaskId={anchorTaskId}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    const { rerender } = render(renderSplit(7));
    const listPane = screen.getByTestId('task-list-pane');
    const row = screen.getByRole('button', { name: 'Focused Task row' });
    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 120 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 220, left: 0, right: 600, width: 600, height: 120 }),
    });
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 120, bottom: 160, left: 0, right: 600, width: 600, height: 40 }),
    });
    Object.defineProperty(row, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    row.focus();

    rerender(renderSplit(8));
    resizeTaskListPane(600, 100);

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('uses the first fully visible row as the Create panel anchor when the list is scrolled', () => {
    const renderSplit = (isOpen: boolean) => (
      <TaskSplitView
        list={
          <div data-testid="create-anchor-layout" data-open={String(isOpen)}>
            <div data-task-row="7">
              <button type="button" data-task-open>
                Open visible Task
              </button>
            </div>
          </div>
        }
        detail={<p>Create task</p>}
        isOpen={isOpen}
        anchorTaskId={null}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    const { rerender } = render(renderSplit(false));
    const listPane = screen.getByTestId('task-list-pane');
    const row = screen.getByText('Open visible Task').parentElement;
    if (!row) throw new Error('Visible Task row is missing its row container.');
    Object.defineProperty(listPane, 'clientTop', { configurable: true, value: 0 });
    Object.defineProperty(listPane, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(listPane, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 400, left: 0, right: 600, width: 600, height: 300 }),
    });
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const open = screen.getByTestId('create-anchor-layout').getAttribute('data-open');
        const contentTop = open === 'true' ? 380 : 310;
        const top = 100 + contentTop - listPane.scrollTop;
        return { top, bottom: top + 40, left: 0, right: 600, width: 600, height: 40 };
      },
    });
    listPane.scrollTop = 200;
    const originalTop = row.getBoundingClientRect().top;

    rerender(renderSplit(true));

    expect(row.getBoundingClientRect().top).toBe(originalTop);
    expect(listPane.scrollTop).toBe(270);
  });

  it('keeps the Task list at the top when opening the Create panel', () => {
    const renderSplit = (isOpen: boolean) => (
      <TaskSplitView
        list={
          <div data-testid="top-create-anchor-layout" data-open={String(isOpen)}>
            <div data-task-row="7">
              <button type="button" data-task-open>
                Open first Task
              </button>
            </div>
          </div>
        }
        detail={<p>Create task</p>}
        isOpen={isOpen}
        anchorTaskId={null}
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );
    const { rerender } = render(renderSplit(false));
    const listPane = screen.getByTestId('task-list-pane');
    listPane.scrollTop = 0;

    rerender(renderSplit(true));

    expect(listPane.scrollTop).toBe(0);
  });

  it('uses the overlay below 845px and returns to the retained split ratio at 845px', async () => {
    const onListRatioChange = vi.fn();
    render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={onListRatioChange}
      />
    );
    act(() => TestResizeObserver.instances[0]!.resize(844));
    expect(await screen.findByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
    expect(await screen.findByRole('dialog', { name: 'Task details' })).toBeInTheDocument();
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getByText('Task list')).toBeInTheDocument();
    expect(onListRatioChange).not.toHaveBeenCalled();
    act(() => TestResizeObserver.instances[0]!.resize(845));
    const separator = await screen.findByRole('separator', {
      name: 'Resize task list and details',
    });
    expect(separator).toHaveClass('w-[5px]');
    expect(separator).toHaveAttribute('aria-valuemin', '57');
    expect(separator).toHaveAttribute('aria-valuemax', '58');
    const list = screen.getByTestId('task-list-pane');
    expect(list).toHaveStyle({ width: '480px' });
    expect(screen.queryByRole('dialog', { name: 'Task details' })).not.toBeInTheDocument();
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    await waitFor(() => expect(list).toHaveStyle({ width: '611.4px' }));
    expect(onListRatioChange).not.toHaveBeenCalled();
  });

  it('keeps the Create task Title focused when the overlay opens in StrictMode', async () => {
    function CreateTaskDetail() {
      const titleRef = useRef<HTMLInputElement>(null);
      useEffect(() => titleRef.current?.focus(), []);
      return (
        <section aria-label="Create task">
          <button type="button" aria-label="Close create task">
            Close
          </button>
          <label>
            Title
            <input id="task-create-title" ref={titleRef} aria-label="Title" />
          </label>
        </section>
      );
    }

    function CreateTaskSplitHarness() {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <TaskSplitView
          list={
            <button type="button" onClick={() => setIsOpen(true)}>
              Add a task to Active
            </button>
          }
          detail={<CreateTaskDetail />}
          isOpen={isOpen}
          listRatio={60}
          onListRatioChange={vi.fn()}
          focusCreateTitle
          overlayLabel="Create task"
        />
      );
    }

    render(
      <StrictMode>
        <CreateTaskSplitHarness />
      </StrictMode>
    );
    resizeTaskWorkspace(390);
    fireEvent.click(screen.getByRole('button', { name: 'Add a task to Active' }));

    const title = await screen.findByRole('textbox', { name: 'Title' });
    await waitFor(() => expect(title).toHaveFocus());
  });

  // @covers AC-100.6
  it('keeps the stable detail host height-constrained in split and overlay slots', async () => {
    render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Scrollable task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={vi.fn()}
      />
    );

    act(() => TestResizeObserver.instances[0]!.resize(845));
    const host = await screen.findByTestId('task-detail-host');
    expect(host).toHaveClass('h-full', 'min-h-0');
    expect(host.parentElement).toBe(screen.getByTestId('task-detail-pane'));

    act(() => TestResizeObserver.instances[0]!.resize(844));
    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(screen.getByTestId('task-detail-host')).toBe(host);
    expect(host).toHaveClass('h-full', 'min-h-0');
    expect(host.parentElement).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(dialog).toContainElement(host);
  });

  // @covers AC-100.6
  it('typing in detail survives 844↔845 with focus and caret intact in both directions', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    render(<StatefulTaskSplitHarness events={events} />);
    resizeTaskWorkspace(845);

    const originalInput = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Task title draft',
    });
    const selectedTask = screen.getByRole('button', { name: 'Task 7' });
    fireEvent.change(originalInput, { target: { value: 'Draft survives layout movement' } });
    originalInput.focus();
    originalInput.setSelectionRange(7, 15, 'forward');
    const focusSpy = vi.spyOn(originalInput, 'focus');

    for (const [index, width] of [844, 845, 844].entries()) {
      resizeTaskWorkspace(width);
      if (width < 845) await screen.findByRole('dialog', { name: 'Task details' });
      else await screen.findByRole('separator', { name: 'Resize task list and details' });

      const currentInput = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Task title draft',
      });
      expect(currentInput).toBe(originalInput);
      expect(currentInput).toHaveValue('Draft survives layout movement');
      expect(currentInput).toHaveFocus();
      expect(currentInput).toHaveProperty('selectionStart', 7);
      expect(currentInput).toHaveProperty('selectionEnd', 15);
      expect(focusSpy).toHaveBeenCalledTimes(index + 1);
      expect(screen.getByTestId('selected-task-button')).toBe(selectedTask);
      expect(screen.getByTestId('selected-task-route')).toHaveTextContent('/tasks/7');
    }

    expect(events.mounted).toHaveBeenCalledOnce();
    expect(events.unmounted).not.toHaveBeenCalled();
  });

  // @covers AC-100.6
  it('does not restore an already-consumed focus snapshot on a later render', () => {
    vi.useFakeTimers();
    try {
      const events = { mounted: vi.fn(), unmounted: vi.fn() };
      const { rerender } = render(<StatefulTaskSplitHarness events={events} />);
      resizeTaskWorkspace(845);
      const input = screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Task title draft',
      });
      input.focus();
      const focusSpy = vi.spyOn(input, 'focus');

      resizeTaskWorkspace(844);
      expect(focusSpy).toHaveBeenCalledTimes(1);
      rerender(<StatefulTaskSplitHarness events={events} />);

      expect(focusSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // @covers AC-100.6
  it('keeps the Task overlay draft mounted while the real Task draft guard owns focus', async () => {
    const router = createGuardedTaskRouter();
    render(<RouterProvider router={router} />);
    const title = await screen.findByRole('textbox', { name: 'Guarded task title' });
    resizeTaskWorkspace(844);
    fireEvent.change(title, { target: { value: 'Unsaved guarded title' } });
    const taskDialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(taskDialog).toBeVisible();
    fireEvent.click(within(taskDialog).getByRole('link', { name: 'Leave from task details' }));

    const guard = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
    const keepEditing = within(guard).getByRole('button', { name: 'Keep editing' });
    expect(keepEditing).toHaveFocus();
    expect(document.querySelector('[role="dialog"][aria-label="Task details"]')).toBe(taskDialog);

    fireEvent.click(keepEditing);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const reopenedTaskDialog = screen.getByRole('dialog', { name: 'Task details' });
    expect(reopenedTaskDialog).toBe(taskDialog);
    expect(reopenedTaskDialog).toBeVisible();
    expect(within(reopenedTaskDialog).getByRole('textbox', { name: 'Guarded task title' })).toBe(
      title
    );
    expect(title).toHaveValue('Unsaved guarded title');
    expect(router.state.location.pathname).toBe('/tasks');
  });

  // @covers AC-100.6
  it('preserves a focused contenteditable selection through the workspace transition', async () => {
    function RichTextTaskDetail() {
      return (
        <div
          role="textbox"
          aria-label="Task description editor"
          contentEditable
          suppressContentEditableWarning
          tabIndex={0}
        >
          Alpha beta gamma
        </div>
      );
    }

    function RichTextTaskHarness() {
      const [ratio, setRatio] = useState(60);
      return (
        <TaskSplitView
          list={<button type="button">Task list action</button>}
          detail={<RichTextTaskDetail />}
          isOpen
          listRatio={ratio}
          onListRatioChange={setRatio}
        />
      );
    }

    render(<RichTextTaskHarness />);
    resizeTaskWorkspace(845);
    const editor = await screen.findByRole('textbox', { name: 'Task description editor' });
    const text = editor.firstChild;
    if (!text) throw new Error('The task editor has no text node.');
    editor.focus();
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 10);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    for (const width of [844, 845, 844]) {
      resizeTaskWorkspace(width);
      if (width < 845) await screen.findByRole('dialog', { name: 'Task details' });
      else await screen.findByRole('separator', { name: 'Resize task list and details' });

      expect(screen.getByRole('textbox', { name: 'Task description editor' })).toBe(editor);
      expect(editor).toHaveFocus();
      expect(window.getSelection()?.toString()).toBe('beta');
    }
  });

  // @covers AC-100.6
  it('layout-driven overlay from focus outside detail puts focus inside modal', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    render(<StatefulTaskSplitHarness events={events} />);
    resizeTaskWorkspace(845);
    const listAction = await screen.findByRole('button', { name: 'Task 7' });
    listAction.focus();

    resizeTaskWorkspace(844);

    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    const taskInput = screen.getByRole('textbox', { name: 'Task title draft' });
    expect(dialog).toContainElement(taskInput);
    expect(document.activeElement).toBeInstanceOf(HTMLElement);
    if (document.activeElement instanceof HTMLElement) {
      expect(dialog).toContainElement(document.activeElement);
    }
    expect(document.activeElement).not.toBe(listAction);
  });

  // @covers AC-100.6
  it('drawer-to-compact transition opens Task overlay without stale focus restoration', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    renderAtRoot(<DrawerToOverlayHarness events={events} />);
    await screen.findByRole('button', { name: 'Open navigation' });
    resizeTaskWorkspace(900);

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    await act(async () => {
      fireEvent.click(within(drawer).getByRole('button', { name: 'Compact' }));
      await Promise.resolve();
    });

    const taskDialog = await screen.findByRole('dialog', { name: 'Task details' });
    const taskInput = await screen.findByRole('textbox', { name: 'Task title draft' });
    expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument();
    expect(taskDialog).toContainElement(taskInput);
    expect(taskInput).toHaveFocus();
  });

  // @covers AC-100.6
  it('keeps focus in the open drawer when a hidden-mode Task workspace crosses into overlay', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    renderAtRoot(<DrawerToOverlayHarness events={events} />);
    await screen.findByRole('button', { name: 'Open navigation' });
    resizeTaskWorkspace(900);

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    const closeNavigation = within(drawer).getByRole('button', { name: 'Close navigation' });
    expect(closeNavigation).toHaveFocus();

    resizeTaskWorkspace(844);
    expect(await screen.findByRole('dialog', { name: 'Navigation' })).toBeVisible();

    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>('[role="dialog"][aria-label="Task details"]')
      ).not.toBeNull()
    );
    const taskDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Task details"]'
    );
    expect(taskDialog).not.toBeNull();
    expect(taskDialog).not.toHaveAttribute('aria-modal', 'true');
    expect(drawer.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(closeNavigation, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument()
    );
    const modalTaskDialog = await screen.findByRole('dialog', { name: 'Task details' });
    expect(modalTaskDialog).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument()
    );
    expect(await screen.findByRole('textbox', { name: 'Task title draft' })).toHaveFocus();
  });

  // @covers AC-100.6
  it('active guard retains focus during resize', async () => {
    const router = createGuardedTaskRouter();
    render(<RouterProvider router={router} />);
    const title = await screen.findByRole('textbox', { name: 'Guarded task title' });
    resizeTaskWorkspace(900);
    fireEvent.change(title, { target: { value: 'Unsaved guarded title' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Leave the task route' }));
      await Promise.resolve();
    });

    const guard = await screen.findByRole('alertdialog');
    const keepEditing = within(guard).getByRole('button', { name: 'Keep editing' });
    expect(keepEditing).toHaveFocus();
    resizeTaskWorkspace(844);
    await waitFor(() =>
      expect(screen.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay')
    );
    expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBe(guard);
    expect(keepEditing).toHaveFocus();

    resizeTaskWorkspace(845);
    await waitFor(() =>
      expect(screen.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'split')
    );
    expect(screen.getByRole('alertdialog')).toContainElement(keepEditing);
    expect(keepEditing).toHaveFocus();
  });

  // @covers AC-100.6
  it('keeps a resized Task overlay open when dismissing the guard backdrop and Escape keeps editing', async () => {
    const router = createGuardedDrawerTaskRouter();
    const rendered = render(<RouterProvider router={router} />);
    const previousBodyTabIndex = document.body.getAttribute('tabindex');
    try {
      const title = (await screen.findByRole('textbox', {
        name: 'Guarded task title',
      })) as HTMLTextAreaElement;
      resizeTaskWorkspace(900);
      fireEvent.change(title, { target: { value: 'Unsaved guarded title' } });
      title.focus();
      title.setSelectionRange(8, 15);
      pointerClick(screen.getByRole('button', { name: 'Open navigation' }));
      const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
      pointerClick(within(drawer).getByRole('link', { name: 'Notes' }));

      const guard = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
      expect(guard).toHaveAttribute('data-state', 'open');
      resizeTaskWorkspace(844);
      await waitFor(() =>
        expect(screen.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay')
      );

      const backdrop = screen.getByTestId('task-draft-navigation-backdrop');
      const pointerDownEvent = createEvent.pointerDown(backdrop, {
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
      });
      fireEvent(backdrop, pointerDownEvent);
      fireEvent.pointerUp(backdrop, { button: 0, pointerId: 1, pointerType: 'mouse' });
      fireEvent.click(backdrop);

      expect(screen.getByRole('alertdialog', { name: 'Discard draft?' })).toBe(guard);
      expect(router.state.location.pathname).toBe('/tasks');
      expect(screen.getByTestId('overlay-close-requests')).toHaveTextContent('0');
      if (!pointerDownEvent.defaultPrevented) {
        document.body.tabIndex = -1;
        document.body.focus();
      }
      expect(guard.contains(document.activeElement)).toBe(true);

      document.body.tabIndex = -1;
      document.body.focus();
      expect(document.body).toHaveFocus();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      const taskDialog = screen.getByRole('dialog', { name: 'Task details' });
      expect(taskDialog).toContainElement(title);
      expect(title).toHaveValue('Unsaved guarded title');
      expect(title).toHaveFocus();
      expect(title.selectionStart).toBe(8);
      expect(title.selectionEnd).toBe(15);
      expect(router.state.location.pathname).toBe('/tasks');
      expect(screen.getByTestId('overlay-close-requests')).toHaveTextContent('0');
    } finally {
      if (previousBodyTabIndex === null) document.body.removeAttribute('tabindex');
      else document.body.setAttribute('tabindex', previousBodyTabIndex);
      rendered.unmount();
    }
  });

  // @covers AC-100.6
  it('restores the Task detail and edit focus when keeping a draft after resizing into overlay', async () => {
    const router = createGuardedDrawerTaskRouter();
    const rendered = render(<RouterProvider router={router} />);
    try {
      const title = (await screen.findByRole('textbox', {
        name: 'Guarded task title',
      })) as HTMLTextAreaElement;
      resizeTaskWorkspace(900);
      fireEvent.change(title, { target: { value: 'Unsaved guarded title' } });
      title.focus();
      title.setSelectionRange(8, 15);
      pointerClick(screen.getByRole('button', { name: 'Open navigation' }));
      const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
      pointerClick(within(drawer).getByRole('link', { name: 'Notes' }));

      const guard = await screen.findByRole('alertdialog', { name: 'Discard draft?' });
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Navigation' })).not.toBeInTheDocument()
      );
      expect(within(guard).getByRole('button', { name: 'Keep editing' })).toHaveFocus();

      resizeTaskWorkspace(844);
      expect(screen.getByTestId('task-split-view')).toHaveAttribute('data-layout', 'overlay');
      expect(within(guard).getByRole('button', { name: 'Keep editing' })).toHaveFocus();
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });

      pointerClick(within(guard).getByRole('button', { name: 'Keep editing' }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('overlay-close-requests')).toHaveTextContent('0');
      const taskDialog = screen.getByRole('dialog', { name: 'Task details' });
      expect(taskDialog).toContainElement(title);
      expect(taskDialog.closest('[aria-hidden="true"]')).toBeNull();
      expect(title).toHaveValue('Unsaved guarded title');
      expect(title).toHaveFocus();
      expect(title.selectionStart).toBe(8);
      expect(title.selectionEnd).toBe(15);
      expect(router.state.location.pathname).toBe('/tasks');
    } finally {
      rendered.unmount();
    }
  });

  // @covers AC-100.6
  it('detail scroll restores within the new bounds after layout changes', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    render(<StatefulTaskSplitHarness events={events} />);
    resizeTaskWorkspace(845);
    const root = screen.getByTestId('task-split-view');
    const detailScroll = await screen.findByTestId('detail-scroll-region');
    let scrollHeight = 1000;
    Object.defineProperty(detailScroll, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(detailScroll, 'clientHeight', {
      configurable: true,
      get: () => (root.getAttribute('data-layout') === 'overlay' ? 200 : 400),
    });
    detailScroll.scrollTop = 800;

    resizeTaskWorkspace(844);
    await screen.findByRole('dialog', { name: 'Task details' });
    expect(screen.getByTestId('detail-scroll-region')).toBe(detailScroll);
    expect(detailScroll.scrollTop).toBe(800);

    scrollHeight = 1000;
    detailScroll.scrollTop = 900;
    resizeTaskWorkspace(845);
    await screen.findByRole('separator', { name: 'Resize task list and details' });
    expect(detailScroll.scrollTop).toBeLessThanOrEqual(600);
  });

  // @covers AC-100.6
  it('falls through to the next detail control when transition focus restoration is refused', async () => {
    const events = { mounted: vi.fn(), unmounted: vi.fn() };
    const rendered = render(<StatefulTaskSplitHarness events={events} />);
    const originalBodyTabIndex = document.body.getAttribute('tabindex');
    document.body.tabIndex = -1;
    let restoreRefusingFocus = () => {};

    try {
      resizeTaskWorkspace(900);
      const title = (await screen.findByRole('textbox', {
        name: 'Task title draft',
      })) as HTMLTextAreaElement;
      title.focus();
      const refusingFocus = vi.spyOn(title, 'focus').mockImplementation(() => {
        document.body.focus();
      });
      restoreRefusingFocus = () => refusingFocus.mockRestore();

      resizeTaskWorkspace(844);
      await screen.findByRole('dialog', { name: 'Task details' });

      expect(screen.getByRole('button', { name: 'Task detail action' })).toHaveFocus();
    } finally {
      restoreRefusingFocus();
      if (originalBodyTabIndex === null) document.body.removeAttribute('tabindex');
      else document.body.setAttribute('tabindex', originalBodyTabIndex);
      rendered.unmount();
    }
  });

  // @covers AC-100.6
  it('user-initiated overlay open and close keeps existing focus behavior', async () => {
    function UserInitiatedOverlayHarness() {
      const [isOpen, setIsOpen] = useState(false);
      const [ratio, setRatio] = useState(60);
      return (
        <TaskSplitView
          list={
            <button type="button" onClick={() => setIsOpen(true)}>
              Open selected task
            </button>
          }
          detail={<p>Selected task details</p>}
          isOpen={isOpen}
          listRatio={ratio}
          onListRatioChange={setRatio}
          onCloseOverlay={() => setIsOpen(false)}
        />
      );
    }

    render(<UserInitiatedOverlayHarness />);
    resizeTaskWorkspace(844);
    const opener = await screen.findByRole('button', { name: 'Open selected task' });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole('dialog', { name: 'Task details' });
    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    expect(opener).toHaveFocus();
  });

  // @covers AC-19.2, AC-19.6
  it('supports keyboard and workspace-relative pointer resizing within minimum widths', async () => {
    const onListRatioChange = vi.fn();
    render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={onListRatioChange}
      />
    );
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    const separator = await screen.findByRole('separator', {
      name: 'Resize task list and details',
    });
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expect(onListRatioChange).toHaveBeenCalledWith(58);
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 650 });
    expect(onListRatioChange).toHaveBeenLastCalledWith(63.79);
    fireEvent.pointerUp(separator, { pointerId: 1 });
    act(() => TestResizeObserver.instances[0]!.resize(845));
    await waitFor(() => expect(separator).toHaveAttribute('aria-valuemin', '57'));
  });

  it('keeps a continuous drag active across controlled ratio updates', async () => {
    render(<ControlledTaskSplitView />);
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    const list = await screen.findByTestId('task-list-pane');
    const separator = await screen.findByRole('separator', {
      name: 'Resize task list and details',
    });

    fireEvent.pointerDown(separator, { pointerId: 11, clientX: 600 });
    for (const position of [550, 580, 630]) {
      fireEvent.pointerMove(window, { pointerId: 11, clientX: position });
      expect(Number.parseFloat(list.style.width)).toBeCloseTo(position, 1);
    }

    fireEvent.pointerUp(window, { pointerId: 11 });
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 640 });
    expect(Number.parseFloat(list.style.width)).toBeCloseTo(630, 1);
  });

  it.each([
    { requestedRatio: 75, key: 'ArrowLeft', expectedRatio: 62.67, direction: 'left' },
    { requestedRatio: 40, key: 'ArrowRight', expectedRatio: 49.11, direction: 'right' },
  ])(
    'moves $direction from the visible split when the requested $requestedRatio% ratio is constrained',
    async ({ requestedRatio, key, expectedRatio, direction }) => {
      const onListRatioChange = vi.fn();
      render(
        <TaskSplitView
          list={<p>Task list</p>}
          detail={<p>Task details</p>}
          isOpen
          listRatio={requestedRatio}
          onListRatioChange={onListRatioChange}
        />
      );
      act(() => TestResizeObserver.instances[0]!.resize(1024));
      const list = await screen.findByTestId('task-list-pane');
      const initialWidth = Number.parseFloat(list.style.width);
      const separator = await screen.findByRole('separator', {
        name: 'Resize task list and details',
      });

      fireEvent.keyDown(separator, { key });

      expect(onListRatioChange).toHaveBeenCalledTimes(1);
      expect(onListRatioChange).toHaveBeenCalledWith(expectedRatio);
      if (direction === 'left') {
        expect(expectedRatio).toBeLessThan((initialWidth / 1019) * 100);
      } else {
        expect(expectedRatio).toBeGreaterThan((initialWidth / 1019) * 100);
      }
    }
  );

  it.each([
    { requestedRatio: 60, key: 'ArrowRight' },
    { requestedRatio: 67, key: 'ArrowLeft' },
  ])(
    'retains the requested $requestedRatio% split when keyboard input cannot move the constrained splitter',
    async ({ requestedRatio, key }) => {
      let ratio = requestedRatio;
      const onListRatioChange = vi.fn((nextRatio: number) => {
        ratio = nextRatio;
      });
      const renderSplit = () => (
        <TaskSplitView
          list={<p>Task list</p>}
          detail={<p>Task details</p>}
          isOpen
          listRatio={ratio}
          onListRatioChange={onListRatioChange}
        />
      );
      const { rerender } = render(renderSplit());
      act(() => TestResizeObserver.instances[0]!.resize(1024));
      const initialList = await screen.findByTestId('task-list-pane');
      const initialWidth = initialList.style.width;

      act(() => TestResizeObserver.instances[0]!.resize(845));
      const separator = await screen.findByRole('separator', {
        name: 'Resize task list and details',
      });
      onListRatioChange.mockClear();
      fireEvent.keyDown(separator, { key });
      expect(onListRatioChange).not.toHaveBeenCalled();

      act(() => TestResizeObserver.instances[0]!.resize(1024));
      rerender(renderSplit());
      expect(await screen.findByTestId('task-list-pane')).toHaveStyle({ width: initialWidth });
      expect(ratio).toBe(requestedRatio);
    }
  );

  it('cancels an active drag when the workspace enters overlay mode', async () => {
    const onListRatioChange = vi.fn();
    render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={onListRatioChange}
      />
    );
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    const separator = await screen.findByRole('separator', {
      name: 'Resize task list and details',
    });
    fireEvent.pointerDown(separator, { pointerId: 4, clientX: 600 });
    act(() => TestResizeObserver.instances[0]!.resize(844));
    await screen.findByRole('dialog', { name: 'Task details' });
    onListRatioChange.mockClear();
    fireEvent.pointerMove(window, { pointerId: 4, clientX: 620 });
    fireEvent.pointerUp(window, { pointerId: 4, clientX: 620 });
    expect(onListRatioChange).not.toHaveBeenCalled();
  });

  it('ends pointer updates on cancellation and unmount', async () => {
    const onListRatioChange = vi.fn();
    const { unmount } = render(
      <TaskSplitView
        list={<p>Task list</p>}
        detail={<p>Task details</p>}
        isOpen
        listRatio={60}
        onListRatioChange={onListRatioChange}
      />
    );
    act(() => TestResizeObserver.instances[0]!.resize(1024));
    const separator = await screen.findByRole('separator', {
      name: 'Resize task list and details',
    });
    fireEvent.pointerDown(separator, { pointerId: 5, clientX: 600 });
    fireEvent.pointerCancel(window, { pointerId: 5 });
    onListRatioChange.mockClear();
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 640 });
    expect(onListRatioChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(separator, { pointerId: 6, clientX: 600 });
    unmount();
    fireEvent.pointerMove(window, { pointerId: 6, clientX: 640 });
    expect(onListRatioChange).not.toHaveBeenCalled();
  });
});
