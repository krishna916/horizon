import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNotesBrowse } from '@/note/NotesBrowseContext';
import { NotesRoute } from './NotesRoute';

const session = vi.hoisted(() => ({
  value: {
    phase: 'verified' as string,
    verifiedUserId: 1 as number | null,
    ownerRevision: 0,
  },
}));
const route = vi.hoisted(() => ({
  pathname: '/notes',
  locationKey: 'workspace',
  locationState: {} as Record<string, unknown>,
  navigate: vi.fn(),
  back: vi.fn(),
  override: vi.fn(),
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => session.value,
  useOptionalAuthSession: () => session.value,
}));

vi.mock('@/lib/usePageFocusTarget', () => ({
  usePageFocus: () => ({ override: route.override }),
  usePageFocusTarget: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => () => ({}),
  Outlet: () => <BrowseProbe />,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; key: string } }) => unknown;
  }) => select({ location: { pathname: route.pathname, key: route.locationKey } }),
  useRouter: () => ({
    state: {
      location: {
        state: { ...route.locationState, __TSR_key: route.locationKey },
        key: route.locationKey,
      },
    },
    history: { back: route.back },
  }),
  useNavigate: () => route.navigate,
}));

vi.mock('./NoteLifecycleProvider', () => ({
  NoteLifecycleProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('./NoteLifecycleNoticeList', () => ({
  NoteLifecycleNoticeList: () => null,
}));

vi.mock('./NoteEditorPage', () => ({
  NoteEditorPage: ({
    identityKey,
    onCreated,
    onBack,
  }: {
    identityKey: string;
    onCreated: (note: { id: number }) => void;
    onBack: (options?: { focusCollection?: boolean }) => void | Promise<void>;
  }) => (
    <>
      <output data-testid="editor-identity">{identityKey}</output>
      <button type="button" onClick={() => void onBack()}>
        Back to Notes
      </button>
      <button
        type="button"
        onClick={() => void Promise.resolve(onBack({ focusCollection: true })).catch(() => {})}
      >
        Trash to collection
      </button>
      <button type="button" onClick={() => onCreated({ id: 501 } as never)}>
        Create done
      </button>
    </>
  ),
}));

function BrowseProbe() {
  const { state, setCollection } = useNotesBrowse();
  return (
    <>
      <output data-testid="browse-state">{`${state.collection}:${state.view}`}</output>
      <div data-note-collection-controls>
        <button type="button">Active 0</button>
      </div>
      <button type="button" onClick={() => setCollection('archived')}>
        Archive filter
      </button>
    </>
  );
}

describe('NotesRoute session ownership', () => {
  afterEach(() => {
    session.value = { phase: 'verified', verifiedUserId: 1, ownerRevision: 0 };
    route.pathname = '/notes';
    route.locationKey = 'workspace';
    route.locationState = {};
    route.navigate.mockReset();
    route.back.mockReset();
    route.override.mockReset();
  });

  it('gates an initially unverified Notes route until an owner is available', () => {
    session.value = { phase: 'verifying', verifiedUserId: null, ownerRevision: 0 };
    render(<NotesRoute />);
    expect(screen.getByText('Verifying your session…')).toBeInTheDocument();
    expect(screen.queryByTestId('browse-state')).toBeNull();
  });

  it('retains the same owner browse provider during transient verification', () => {
    const view = render(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive filter' }));
    expect(screen.getByTestId('browse-state')).toHaveTextContent('archived:cards');

    session.value = { phase: 'verifying', verifiedUserId: null, ownerRevision: 0 };
    view.rerender(<NotesRoute />);
    expect(screen.getByTestId('browse-state')).toHaveTextContent('archived:cards');

    session.value = { phase: 'retryable-error', verifiedUserId: null, ownerRevision: 0 };
    view.rerender(<NotesRoute />);
    expect(screen.getByTestId('browse-state')).toHaveTextContent('archived:cards');
  });

  it('resets the browse provider when verification returns a different owner', () => {
    const view = render(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive filter' }));

    session.value = { phase: 'verified', verifiedUserId: 2, ownerRevision: 1 };
    view.rerender(<NotesRoute />);
    expect(screen.getByTestId('browse-state')).toHaveTextContent('active:cards');
  });

  it('removes the browse provider on logout', () => {
    const view = render(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive filter' }));
    session.value = { phase: 'unauthenticated', verifiedUserId: null, ownerRevision: 1 };
    view.rerender(<NotesRoute />);
    expect(screen.queryByTestId('browse-state')).toBeNull();
  });

  it('starts the editor at the top and preserves scroll during new-to-created-ID replacement', () => {
    const main = document.createElement('main');
    document.body.append(main);
    main.scrollTop = 700;
    const view = render(<NotesRoute />);
    route.pathname = '/notes/new';
    view.rerender(<NotesRoute />);
    expect(main.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Create done' }));
    main.scrollTop = 143;
    route.pathname = '/notes/501';
    view.rerender(<NotesRoute />);
    expect(main.scrollTop).toBe(143);
    main.remove();
  });

  it('clears a collection focus override when the guarded navigation is blocked', async () => {
    const clearOverride = vi.fn();
    route.override.mockReturnValue(clearOverride);
    route.navigate.mockRejectedValueOnce(new Error('navigation blocked'));
    route.pathname = '/notes/501';
    render(<NotesRoute />);

    fireEvent.click(screen.getByRole('button', { name: 'Trash to collection' }));

    await waitFor(() => expect(clearOverride).toHaveBeenCalledOnce());
    expect(route.override).toHaveBeenCalledWith(expect.any(Function));
  });

  it('uses the first collection control after editor Trash even when the collection is empty', async () => {
    const clearOverride = vi.fn();
    route.override.mockReturnValue(clearOverride);
    let finishNavigation!: () => void;
    route.navigate.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishNavigation = resolve;
      })
    );
    route.pathname = '/notes/501';
    const view = render(<NotesRoute />);

    fireEvent.click(screen.getByRole('button', { name: 'Trash to collection' }));
    await waitFor(() => expect(route.navigate).toHaveBeenCalledOnce());
    route.pathname = '/notes';
    view.rerender(<NotesRoute />);
    finishNavigation();
    await waitFor(() => expect(clearOverride).toHaveBeenCalledOnce());

    const resolver = route.override.mock.calls[0]?.[0] as () => HTMLElement | null;
    expect(resolver()).toBe(screen.getByRole('button', { name: 'Active 0' }));
  });

  it('carries workspace origin through create only when the new route was trusted', () => {
    const view = render(<NotesRoute />);
    route.pathname = '/notes/new';
    route.locationState = {};
    view.rerender(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Create done' }));
    expect(route.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: {
          horizonNotePromotion: { noteId: 501, fromLocationKey: 'workspace' },
          horizonNoteNavigation: undefined,
        },
      })
    );

    route.pathname = '/notes/new';
    route.locationState = { horizonNoteNavigation: { kind: 'from-workspace' } };
    view.rerender(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Create done' }));
    expect(route.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: {
          horizonNotePromotion: { noteId: 501, fromLocationKey: 'workspace' },
          horizonNoteNavigation: { kind: 'from-workspace', noteId: 501 },
        },
      })
    );
  });

  it('uses browser Back only for a trusted Note workspace origin', () => {
    route.pathname = '/notes/501';
    route.locationState = { horizonNoteNavigation: { kind: 'from-workspace', noteId: 501 } };
    const trusted = render(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Notes' }));
    expect(route.back).toHaveBeenCalledOnce();
    expect(route.navigate).not.toHaveBeenCalled();
    trusted.unmount();

    route.pathname = '/notes/501';
    route.locationState = {};
    render(<NotesRoute />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Notes' }));
    expect(route.navigate).toHaveBeenCalledWith({ to: '/notes', replace: true });
  });

  it('uses a fresh editor identity for a second new Note after create-to-ID promotion', () => {
    const view = render(<NotesRoute />);
    route.pathname = '/notes/new';
    route.locationKey = 'new-entry-a';
    view.rerender(<NotesRoute />);
    const firstIdentity = screen.getByTestId('editor-identity').textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Create done' }));

    route.pathname = '/notes/501';
    route.locationKey = 'created-entry-a';
    view.rerender(<NotesRoute />);
    expect(screen.getByTestId('editor-identity')).toHaveTextContent(firstIdentity ?? '');

    route.pathname = '/notes/new';
    route.locationKey = 'new-entry-b';
    view.rerender(<NotesRoute />);
    expect(screen.getByTestId('editor-identity').textContent).toMatch(/^new:/);
    expect(screen.getByTestId('editor-identity')).not.toHaveTextContent(firstIdentity ?? '');
  });
});
