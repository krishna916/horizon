import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import {
  DEFAULT_SIDEBAR_PREFERENCES,
  getAvailableSidebarModes,
  readSidebarPreferences,
  resolveSidebarMode,
  tryReadSidebarPreferences,
  writeSidebarPreferences,
} from './shellLayout';
import type { SidebarPreferences, SidebarMode, ViewportBand } from './shellLayout';

const TABLET_MEDIA_QUERY = '(min-width: 768px)';
const DESKTOP_MEDIA_QUERY = '(min-width: 1152px)';

interface OwnerPreferences {
  readonly ownerKey: string | null;
  readonly preferences: SidebarPreferences;
  readonly unsavedBands: Readonly<Record<keyof SidebarPreferences, boolean>>;
}

const NO_UNSAVED_BANDS: Readonly<Record<keyof SidebarPreferences, boolean>> = {
  desktop: false,
  tablet: false,
};

interface DrawerSnapshot {
  readonly ownerKey: string;
  readonly epoch: number;
  readonly band: ViewportBand;
}

export interface ShellLayoutState {
  readonly band: ViewportBand;
  readonly mode: SidebarMode;
  readonly preferences: SidebarPreferences;
  readonly drawerOpen: boolean;
  readonly setMode: (mode: SidebarMode) => void;
  readonly openDrawer: () => void;
  readonly closeDrawer: () => void;
}

function getBandFromMatches(desktopMatches: boolean, tabletMatches: boolean): ViewportBand {
  if (desktopMatches) return 'desktop';
  return tabletMatches ? 'tablet' : 'mobile';
}

function getInitialViewportBand(): ViewportBand {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'desktop';
  const desktopMatches = window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  const tabletMatches = window.matchMedia(TABLET_MEDIA_QUERY).matches;
  return getBandFromMatches(desktopMatches, tabletMatches);
}

export function useShellLayout(): ShellLayoutState {
  const { phase, verifiedUserId, ownerRevision, epoch } = useAuthSession();
  const sessionVerified = phase === 'verified' && verifiedUserId !== null;
  const ownerKey = sessionVerified ? `${ownerRevision}:${verifiedUserId}` : null;
  const [band, setBand] = useState(getInitialViewportBand);
  const bandRef = useRef(band);
  const [ownerPreferences, setOwnerPreferences] = useState<OwnerPreferences>(() => ({
    ownerKey,
    preferences:
      sessionVerified && verifiedUserId !== null
        ? readSidebarPreferences(verifiedUserId)
        : { ...DEFAULT_SIDEBAR_PREFERENCES },
    unsavedBands: NO_UNSAVED_BANDS,
  }));
  const [drawerSnapshot, setDrawerSnapshot] = useState<DrawerSnapshot | null>(null);

  const preferences = useMemo(() => {
    if (!sessionVerified || verifiedUserId === null) return DEFAULT_SIDEBAR_PREFERENCES;
    if (ownerPreferences.ownerKey === ownerKey) return ownerPreferences.preferences;
    return readSidebarPreferences(verifiedUserId);
  }, [ownerKey, ownerPreferences, sessionVerified, verifiedUserId]);
  if (sessionVerified && verifiedUserId !== null && ownerPreferences.ownerKey !== ownerKey) {
    setOwnerPreferences({ ownerKey, preferences, unsavedBands: NO_UNSAVED_BANDS });
  }
  const sameOwnerVerification =
    phase === 'verifying' && ownerPreferences.ownerKey?.startsWith(`${ownerRevision}:`) === true;
  let mode: SidebarMode = 'hidden';
  if (sessionVerified) {
    mode = resolveSidebarMode(band, preferences);
  } else if (sameOwnerVerification) {
    mode = resolveSidebarMode(band, ownerPreferences.preferences);
  }

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const desktopQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const tabletQuery = window.matchMedia(TABLET_MEDIA_QUERY);
    const updateBand = () => {
      const nextBand = getBandFromMatches(desktopQuery.matches, tabletQuery.matches);
      if (nextBand === bandRef.current) return;
      bandRef.current = nextBand;
      setBand(nextBand);
      setDrawerSnapshot(null);
    };

    desktopQuery.addEventListener('change', updateBand);
    tabletQuery.addEventListener('change', updateBand);
    updateBand();
    return () => {
      desktopQuery.removeEventListener('change', updateBand);
      tabletQuery.removeEventListener('change', updateBand);
    };
  }, []);

  const setMode = useCallback(
    (nextMode: SidebarMode) => {
      if (
        ownerKey === null ||
        verifiedUserId === null ||
        band === 'mobile' ||
        !getAvailableSidebarModes(band).includes(nextMode)
      ) {
        return;
      }

      if (
        (band === 'desktop' && preferences.desktop === nextMode) ||
        (band === 'tablet' && nextMode !== 'expanded' && preferences.tablet === nextMode)
      ) {
        return;
      }

      const latestStoredPreferences = tryReadSidebarPreferences(verifiedUserId);
      const currentOwnerPreferences =
        ownerPreferences.ownerKey === ownerKey
          ? ownerPreferences
          : { ownerKey, preferences, unsavedBands: NO_UNSAVED_BANDS };
      const basePreferences = latestStoredPreferences
        ? {
            desktop: currentOwnerPreferences.unsavedBands.desktop
              ? preferences.desktop
              : latestStoredPreferences.desktop,
            tablet: currentOwnerPreferences.unsavedBands.tablet
              ? preferences.tablet
              : latestStoredPreferences.tablet,
          }
        : preferences;
      let nextPreferences: SidebarPreferences = basePreferences;
      if (band === 'desktop') {
        nextPreferences = { ...basePreferences, desktop: nextMode };
      } else if (nextMode !== 'expanded') {
        nextPreferences = { ...basePreferences, tablet: nextMode };
      }

      const wrotePreferences = writeSidebarPreferences(verifiedUserId, nextPreferences);
      const unsavedBands = wrotePreferences
        ? NO_UNSAVED_BANDS
        : { ...currentOwnerPreferences.unsavedBands, [band]: true };
      setOwnerPreferences({ ownerKey, preferences: nextPreferences, unsavedBands });
      if (nextMode !== 'hidden') {
        setDrawerSnapshot(null);
      }
    },
    [band, ownerKey, ownerPreferences, preferences, verifiedUserId]
  );

  const openDrawer = useCallback(() => {
    if (ownerKey === null || mode !== 'hidden') return;
    setDrawerSnapshot({ ownerKey, epoch, band });
  }, [band, epoch, mode, ownerKey]);

  const closeDrawer = useCallback(() => {
    setDrawerSnapshot(null);
  }, []);

  return {
    band,
    mode,
    preferences,
    drawerOpen:
      drawerSnapshot !== null &&
      sessionVerified &&
      drawerSnapshot.ownerKey === ownerKey &&
      drawerSnapshot.epoch === epoch &&
      drawerSnapshot.band === band &&
      mode === 'hidden',
    setMode,
    openDrawer,
    closeDrawer,
  };
}
