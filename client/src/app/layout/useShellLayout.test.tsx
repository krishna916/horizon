import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useShellLayout } from './useShellLayout';
import type { ViewportBand } from './shellLayout';

const authState = vi.hoisted(() => ({
  phase: 'verifying' as string,
  verifiedUserId: null as number | null,
  ownerRevision: 0,
  epoch: 0,
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => authState,
}));

interface MatchMediaHarness {
  readonly setWidth: (width: number) => void;
  readonly activeListenerCount: (query: string) => number;
}

function installMatchMediaHarness(initialWidth: number): MatchMediaHarness {
  let width = initialWidth;
  const lists: Array<{
    readonly media: string;
    readonly listeners: Set<EventListenerOrEventListenerObject>;
    lastMatches: boolean;
    list: MediaQueryList;
  }> = [];
  const matchesQuery = (query: string) => {
    const threshold = query === '(min-width: 1152px)' ? 1152 : 768;
    return width >= threshold;
  };
  const matchMedia = vi.fn((media: string): MediaQueryList => {
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const entry = {
      media,
      listeners,
      lastMatches: matchesQuery(media),
      list: null as unknown as MediaQueryList,
    };
    entry.list = {
      media,
      get matches() {
        return matchesQuery(media);
      },
      onchange: null,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener as EventListener);
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener as EventListener);
      },
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
    lists.push(entry);
    return entry.list;
  });

  vi.stubGlobal('matchMedia', matchMedia);

  return {
    setWidth(nextWidth) {
      width = nextWidth;
      for (const entry of lists) {
        const nextMatches = matchesQuery(entry.media);
        if (entry.lastMatches === nextMatches) continue;
        entry.lastMatches = nextMatches;
        const event = { matches: nextMatches, media: entry.media } as MediaQueryListEvent;
        for (const listener of entry.listeners) {
          if (typeof listener === 'function') listener(event as unknown as Event);
          else listener.handleEvent(event as unknown as Event);
        }
      }
    },
    activeListenerCount(query) {
      return lists
        .filter((entry) => entry.media === query)
        .reduce((total, entry) => total + entry.listeners.size, 0);
    },
  };
}

function setVerifiedOwner(userId: number, ownerRevision = 0, epoch = 0) {
  authState.phase = 'verified';
  authState.verifiedUserId = userId;
  authState.ownerRevision = ownerRevision;
  authState.epoch = epoch;
}

let media: MatchMediaHarness;

beforeEach(() => {
  authState.phase = 'verifying';
  authState.verifiedUserId = null;
  authState.ownerRevision = 0;
  authState.epoch = 0;
  media = installMatchMediaHarness(1440);
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useShellLayout viewport state', () => {
  // @covers AC-100.6
  it('reads the initial viewport band synchronously from matchMedia', () => {
    media.setWidth(390);
    const renderedBands: ViewportBand[] = [];
    const { result } = renderHook(() => {
      const layout = useShellLayout();
      renderedBands.push(layout.band);
      return layout;
    });

    expect(renderedBands[0]).toBe('mobile');
    expect(result.current.band).toBe('mobile');
    expect(window.matchMedia).toHaveBeenCalledWith('(min-width: 1152px)');
    expect(window.matchMedia).toHaveBeenCalledWith('(min-width: 768px)');
  });

  // @covers AC-100.6
  it('tracks both responsive boundaries and removes matchMedia listeners on unmount', () => {
    setVerifiedOwner(1);
    const { result, unmount } = renderHook(() => useShellLayout());

    expect(result.current.band).toBe('desktop');
    act(() => media.setWidth(1151));
    expect(result.current.band).toBe('tablet');
    act(() => media.setWidth(768));
    expect(result.current.band).toBe('tablet');
    act(() => media.setWidth(767));
    expect(result.current.band).toBe('mobile');
    act(() => media.setWidth(1152));
    expect(result.current.band).toBe('desktop');

    expect(media.activeListenerCount('(min-width: 768px)')).toBeGreaterThan(0);
    expect(media.activeListenerCount('(min-width: 1152px)')).toBeGreaterThan(0);
    unmount();
    expect(media.activeListenerCount('(min-width: 768px)')).toBe(0);
    expect(media.activeListenerCount('(min-width: 1152px)')).toBe(0);
  });

  // @covers AC-100.6
  it('does not read preferences before verification, then loads only the verified owner key', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    const { result, rerender } = renderHook(() => useShellLayout());

    expect(getItem).not.toHaveBeenCalled();
    expect(result.current.mode).toBe('hidden');

    setVerifiedOwner(1);
    rerender();

    expect(result.current.mode).toBe('compact');
    expect(getItem.mock.calls.map(([key]) => key)).toEqual(['horizon:shell:layout:1']);
  });

  // @covers AC-100.6
  it('resets to the new owner preference without reading the previous owner key', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'hidden' })
    );
    setVerifiedOwner(1, 0);
    const { result, rerender } = renderHook(() => useShellLayout());
    expect(result.current.mode).toBe('hidden');

    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    setVerifiedOwner(2, 1);
    rerender();

    expect(result.current.mode).toBe('expanded');
    expect(getItem.mock.calls.map(([key]) => key)).toEqual(['horizon:shell:layout:2']);
  });

  // @covers AC-100.6
  it('keeps an in-memory choice through same-owner transient verification and blocked storage', () => {
    setVerifiedOwner(1);
    const { result, rerender } = renderHook(() => useShellLayout());
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    expect(() => act(() => result.current.setMode('hidden'))).not.toThrow();
    expect(result.current.mode).toBe('hidden');

    authState.phase = 'verifying';
    authState.verifiedUserId = null;
    rerender();
    authState.phase = 'retryable-error';
    rerender();
    setVerifiedOwner(1, 0);
    rerender();

    expect(result.current.mode).toBe('hidden');
  });
});

describe('useShellLayout drawer state and mode restrictions', () => {
  // @covers AC-100.6
  it('keeps mobile hidden, closes the temporary drawer on in-flow transition, and does not auto-open it', () => {
    setVerifiedOwner(1);
    media.setWidth(390);
    const { result } = renderHook(() => useShellLayout());

    expect(result.current.mode).toBe('hidden');
    act(() => result.current.openDrawer());
    expect(result.current.drawerOpen).toBe(true);

    act(() => media.setWidth(768));
    expect(result.current.band).toBe('tablet');
    expect(result.current.mode).toBe('compact');
    expect(result.current.drawerOpen).toBe(false);

    act(() => result.current.setMode('hidden'));
    expect(result.current.mode).toBe('hidden');
    expect(result.current.drawerOpen).toBe(false);
    act(() => result.current.openDrawer());
    expect(result.current.drawerOpen).toBe(true);
    act(() => result.current.setMode('compact'));
    expect(result.current.mode).toBe('compact');
    expect(result.current.drawerOpen).toBe(false);
  });

  // @covers AC-100.6
  it('does not let tablet or mobile write a desktop-only mode', () => {
    setVerifiedOwner(1);
    media.setWidth(768);
    const { result } = renderHook(() => useShellLayout());

    act(() => result.current.setMode('expanded'));
    expect(result.current.mode).toBe('compact');
    expect(result.current.preferences.desktop).toBe('expanded');
    expect(localStorage.getItem('horizon:shell:layout:1')).toBeNull();

    act(() => media.setWidth(390));
    act(() => result.current.setMode('compact'));
    expect(result.current.mode).toBe('hidden');
    expect(localStorage.getItem('horizon:shell:layout:1')).toBeNull();
  });
});
