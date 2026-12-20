export type ViewportBand = 'desktop' | 'tablet' | 'mobile';
export type SidebarMode = 'expanded' | 'compact' | 'hidden';
export type TabletSidebarMode = 'compact' | 'hidden';

export interface SidebarPreferences {
  readonly desktop: SidebarMode;
  readonly tablet: TabletSidebarMode;
}

export const DEFAULT_SIDEBAR_PREFERENCES: SidebarPreferences = Object.freeze({
  desktop: 'expanded',
  tablet: 'compact',
});

const DESKTOP_MODES: readonly SidebarMode[] = ['expanded', 'compact', 'hidden'];
const TABLET_MODES: readonly SidebarMode[] = ['compact', 'hidden'];
const MOBILE_MODES: readonly SidebarMode[] = ['hidden'];
const SIDEBAR_PREFERENCES_KEY_PREFIX = 'horizon:shell:layout:';

function isValidUserId(userId: number): boolean {
  return Number.isSafeInteger(userId) && userId > 0;
}

function isSidebarMode(value: unknown): value is SidebarMode {
  return value === 'expanded' || value === 'compact' || value === 'hidden';
}

function isTabletSidebarMode(value: unknown): value is TabletSidebarMode {
  return value === 'compact' || value === 'hidden';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSidebarPreferences(value: unknown): value is SidebarPreferences {
  return isRecord(value) && isSidebarMode(value.desktop) && isTabletSidebarMode(value.tablet);
}

function storageKey(userId: number): string {
  return `${SIDEBAR_PREFERENCES_KEY_PREFIX}${userId}`;
}

function defaultSidebarPreferences(): SidebarPreferences {
  return { ...DEFAULT_SIDEBAR_PREFERENCES };
}

export function getViewportBand(width: number): ViewportBand {
  if (width >= 1152) return 'desktop';
  if (width >= 768) return 'tablet';
  return 'mobile';
}

export function getAvailableSidebarModes(band: ViewportBand): readonly SidebarMode[] {
  switch (band) {
    case 'desktop':
      return DESKTOP_MODES;
    case 'tablet':
      return TABLET_MODES;
    case 'mobile':
      return MOBILE_MODES;
  }
}

export function resolveSidebarMode(
  band: ViewportBand,
  preferences: SidebarPreferences
): SidebarMode {
  if (band === 'mobile') return 'hidden';
  if (band === 'tablet') {
    return isTabletSidebarMode(preferences.tablet)
      ? preferences.tablet
      : DEFAULT_SIDEBAR_PREFERENCES.tablet;
  }
  return isSidebarMode(preferences.desktop)
    ? preferences.desktop
    : DEFAULT_SIDEBAR_PREFERENCES.desktop;
}

export function readSidebarPreferences(userId: number): SidebarPreferences {
  return tryReadSidebarPreferences(userId) ?? defaultSidebarPreferences();
}

export function tryReadSidebarPreferences(userId: number): SidebarPreferences | null {
  if (!isValidUserId(userId)) return defaultSidebarPreferences();

  try {
    const stored = window.localStorage.getItem(storageKey(userId));
    if (stored === null) return defaultSidebarPreferences();

    const parsed: unknown = JSON.parse(stored);
    if (!isRecord(parsed)) return defaultSidebarPreferences();

    return {
      desktop: isSidebarMode(parsed.desktop) ? parsed.desktop : DEFAULT_SIDEBAR_PREFERENCES.desktop,
      tablet: isTabletSidebarMode(parsed.tablet)
        ? parsed.tablet
        : DEFAULT_SIDEBAR_PREFERENCES.tablet,
    };
  } catch {
    return null;
  }
}

export function writeSidebarPreferences(userId: number, preferences: SidebarPreferences): boolean {
  if (!isValidUserId(userId) || !isSidebarPreferences(preferences)) return false;

  try {
    window.localStorage.setItem(
      storageKey(userId),
      JSON.stringify({ desktop: preferences.desktop, tablet: preferences.tablet })
    );
    return true;
  } catch {
    // The current hook instance keeps the selected layout in memory when storage is unavailable.
    return false;
  }
}
