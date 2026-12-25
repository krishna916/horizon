import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { readNoteViewPreference, writeNoteViewPreference } from './viewPreference';
import type { NoteCollection, NoteSort, NoteViewMode } from './types';

export interface NotesBrowseState {
  collection: NoteCollection;
  sort: NoteSort;
  view: NoteViewMode;
}

interface NotesBrowseValue {
  state: NotesBrowseState;
  setCollection: (collection: NoteCollection) => void;
  setSort: (sort: NoteSort) => void;
  setView: (view: NoteViewMode) => void;
  getScrollTop: () => number;
  rememberScroll: (scrollTop: number) => void;
}

const NotesBrowseContext = createContext<NotesBrowseValue | null>(null);

export function NotesBrowseProvider({
  userId,
  children,
}: {
  readonly userId: number;
  readonly children: ReactNode;
}) {
  const [state, setState] = useState<NotesBrowseState>(() => ({
    collection: 'active',
    sort: 'updated_desc',
    view: readNoteViewPreference(userId),
  }));
  const scrollTopRef = useRef(0);

  const setCollection = useCallback((collection: NoteCollection) => {
    scrollTopRef.current = 0;
    setState((current) => ({ ...current, collection }));
  }, []);
  const setSort = useCallback((sort: NoteSort) => {
    scrollTopRef.current = 0;
    setState((current) => ({ ...current, sort }));
  }, []);
  const setView = useCallback(
    (view: NoteViewMode) => {
      writeNoteViewPreference(userId, view);
      setState((current) => ({ ...current, view }));
    },
    [userId]
  );
  const rememberScroll = useCallback((scrollTop: number) => {
    if (!Number.isFinite(scrollTop)) return;
    scrollTopRef.current = Math.max(0, scrollTop);
  }, []);
  const getScrollTop = useCallback(() => scrollTopRef.current, []);

  const value = useMemo(
    () => ({ state, setCollection, setSort, setView, getScrollTop, rememberScroll }),
    [getScrollTop, rememberScroll, setCollection, setSort, setView, state]
  );

  return <NotesBrowseContext.Provider value={value}>{children}</NotesBrowseContext.Provider>;
}

export function useNotesBrowse(): NotesBrowseValue {
  const value = useContext(NotesBrowseContext);
  if (!value) throw new Error('useNotesBrowse must be used within NotesBrowseProvider.');
  return value;
}
