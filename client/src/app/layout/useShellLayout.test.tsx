import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useShellLayout } from './useShellLayout';
import type { ViewportBand } from './shellLayout';
import { installMatchMediaHarness } from '@/test-utils/matchMediaHarness';
import type { MatchMediaHarness } from '@/test-utils/matchMediaHarness';

const authState = vi.hoisted(() => ({
  phase: 'verifying' as string,
  verifiedUserId: null as number | null,
  ownerRevision: 0,
  epoch: 0,
}));

vi.mock('@/user/session/AuthSessionProvider', () => ({
  useAuthSession: () => authState,
  useOptionalAuthSession: () => authState,
}));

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
  it('keeps the newly verified owner preference through that owner’s re-verification', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'hidden' })
    );
    localStorage.setItem(
      'horizon:shell:layout:2',
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );
    setVerifiedOwner(1, 0, 1);
    const { result, rerender } = renderHook(() => useShellLayout());
    expect(result.current.mode).toBe('hidden');

    setVerifiedOwner(2, 1, 2);
    rerender();
    expect(result.current.mode).toBe('compact');

    authState.phase = 'verifying';
    authState.verifiedUserId = null;
    rerender();

    expect(result.current.mode).toBe('compact');
  });

  // @covers AC-100.6
  it.each(['compact', 'expanded'] as const)(
    'keeps a %s preference when mounted while verifying and reverified without setMode',
    (desktopMode) => {
      localStorage.setItem(
        'horizon:shell:layout:1',
        JSON.stringify({ desktop: desktopMode, tablet: 'hidden' })
      );
      media.setWidth(1440);
      const { result, rerender } = renderHook(() => useShellLayout());
      expect(result.current.mode).toBe('hidden');

      setVerifiedOwner(1, 7, 11);
      rerender();
      expect(result.current.mode).toBe(desktopMode);

      authState.phase = 'verifying';
      authState.verifiedUserId = null;
      rerender();
      expect(result.current.mode).toBe(desktopMode);
    }
  );

  // @covers AC-100.6
  it('switches the cached verification preference with ownerRevision without leaking the old owner', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'expanded', tablet: 'hidden' })
    );
    localStorage.setItem(
      'horizon:shell:layout:2',
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );
    media.setWidth(1440);
    setVerifiedOwner(1, 3, 4);
    const { result, rerender } = renderHook(() => useShellLayout());
    expect(result.current.mode).toBe('expanded');

    authState.phase = 'verifying';
    authState.verifiedUserId = null;
    authState.ownerRevision = 4;
    authState.epoch = 5;
    rerender();
    expect(result.current.mode).toBe('hidden');

    setVerifiedOwner(2, 4, 6);
    rerender();
    expect(result.current.mode).toBe('compact');

    authState.phase = 'verifying';
    authState.verifiedUserId = null;
    rerender();
    expect(result.current.mode).toBe('compact');
  });

  // @covers AC-100.6
  it('keeps desktop and tablet preferences independent across band changes', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    setVerifiedOwner(1);
    const { result } = renderHook(() => useShellLayout());
    expect(result.current.mode).toBe('hidden');

    act(() => media.setWidth(768));
    expect(result.current.mode).toBe('compact');
    act(() => result.current.setMode('hidden'));
    expect(result.current.mode).toBe('hidden');
    expect(result.current.preferences).toEqual({ desktop: 'hidden', tablet: 'hidden' });

    act(() => media.setWidth(1152));
    expect(result.current.mode).toBe('hidden');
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

  // @covers AC-100.6
  it('keeps the last verified tablet mode during same-owner verification and hides on owner change or expiry', () => {
    media.setWidth(768);
    setVerifiedOwner(1, 4, 7);
    const { result, rerender } = renderHook(() => useShellLayout());

    expect(result.current.mode).toBe('compact');

    authState.phase = 'verifying';
    authState.verifiedUserId = null;
    rerender();
    expect(result.current.mode).toBe('compact');

    authState.ownerRevision = 5;
    rerender();
    expect(result.current.mode).toBe('hidden');

    setVerifiedOwner(2, 5, 8);
    rerender();
    expect(result.current.mode).toBe('compact');

    authState.phase = 'unauthenticated';
    authState.verifiedUserId = null;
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

  // @covers AC-100.6
  it('preserves an externally updated desktop choice when persisting a tablet choice', () => {
    media.setWidth(768);
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );
    setVerifiedOwner(1);
    const { result } = renderHook(() => useShellLayout());

    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'hidden' })
    );
    act(() => result.current.setMode('compact'));

    expect(JSON.parse(localStorage.getItem('horizon:shell:layout:1') ?? '{}')).toEqual({
      desktop: 'hidden',
      tablet: 'compact',
    });
  });

  // @covers AC-100.6
  it.each([
    {
      startingBand: 'desktop',
      startWidth: 1440,
      firstMode: 'compact',
      nextWidth: 768,
      secondMode: 'hidden',
      expectedPreferences: { desktop: 'compact', tablet: 'hidden' },
      expectedReturnMode: 'compact',
    },
    {
      startingBand: 'tablet',
      startWidth: 768,
      firstMode: 'hidden',
      nextWidth: 1440,
      secondMode: 'compact',
      expectedPreferences: { desktop: 'compact', tablet: 'hidden' },
      expectedReturnMode: 'hidden',
    },
  ] as const)(
    'keeps both in-memory preferences when localStorage writes fail starting on $startingBand',
    ({ startWidth, firstMode, nextWidth, secondMode, expectedPreferences, expectedReturnMode }) => {
      const storedValue = JSON.stringify({ desktop: 'expanded', tablet: 'compact' });
      localStorage.setItem('horizon:shell:layout:1', storedValue);
      media.setWidth(startWidth);
      setVerifiedOwner(1);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });

      const { result } = renderHook(() => useShellLayout());
      act(() => result.current.setMode(firstMode));
      expect(result.current.mode).toBe(firstMode);

      act(() => media.setWidth(nextWidth));
      act(() => result.current.setMode(secondMode));
      expect(result.current.mode).toBe(secondMode);

      act(() => media.setWidth(startWidth));
      expect(result.current.mode).toBe(expectedReturnMode);
      expect(result.current.preferences).toEqual(expectedPreferences);
      expect(localStorage.getItem('horizon:shell:layout:1')).toBe(storedValue);
    }
  );

  // @covers AC-100.6
  it('persists pending band choices after a write succeeds and clears their dirty marks', () => {
    const storedValue = JSON.stringify({ desktop: 'expanded', tablet: 'compact' });
    localStorage.setItem('horizon:shell:layout:1', storedValue);
    media.setWidth(1440);
    setVerifiedOwner(1);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const { result } = renderHook(() => useShellLayout());
    act(() => result.current.setMode('compact'));
    act(() => media.setWidth(768));
    act(() => result.current.setMode('hidden'));

    expect(result.current.preferences).toEqual({ desktop: 'compact', tablet: 'hidden' });
    expect(localStorage.getItem('horizon:shell:layout:1')).toBe(storedValue);

    setItem.mockRestore();
    act(() => result.current.setMode('compact'));
    expect(JSON.parse(localStorage.getItem('horizon:shell:layout:1') ?? '{}')).toEqual({
      desktop: 'compact',
      tablet: 'compact',
    });

    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
    );
    act(() => result.current.setMode('hidden'));
    expect(JSON.parse(localStorage.getItem('horizon:shell:layout:1') ?? '{}')).toEqual({
      desktop: 'hidden',
      tablet: 'hidden',
    });
  });

  // @covers AC-100.6
  it.each([
    {
      transition: 'owner change',
      targetUserId: 2,
      targetRevision: 1,
      storageUserId: 2,
      expectedDesktop: 'hidden',
    },
    {
      transition: 'session expiry',
      targetUserId: 1,
      targetRevision: 1,
      storageUserId: 1,
      expectedDesktop: 'expanded',
    },
  ] as const)(
    'does not carry unsaved bands across $transition',
    ({ transition, targetUserId, targetRevision, storageUserId, expectedDesktop }) => {
      const originalOwnerOne = JSON.stringify({ desktop: 'expanded', tablet: 'compact' });
      localStorage.setItem('horizon:shell:layout:1', originalOwnerOne);
      localStorage.setItem(
        'horizon:shell:layout:2',
        JSON.stringify({ desktop: 'hidden', tablet: 'compact' })
      );
      media.setWidth(1440);
      setVerifiedOwner(1, 0, 1);
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
      const { result, rerender } = renderHook(() => useShellLayout());
      act(() => result.current.setMode('compact'));
      expect(result.current.preferences.desktop).toBe('compact');

      if (transition === 'session expiry') {
        authState.phase = 'unauthenticated';
        authState.verifiedUserId = null;
        authState.ownerRevision = targetRevision;
        authState.epoch = 2;
        rerender();
        expect(result.current.mode).toBe('hidden');
      }

      setVerifiedOwner(targetUserId, targetRevision, 3);
      rerender();
      setItem.mockRestore();

      act(() => media.setWidth(768));
      act(() => result.current.setMode('hidden'));
      expect(result.current.preferences).toEqual({
        desktop: expectedDesktop,
        tablet: 'hidden',
      });
      expect(
        JSON.parse(localStorage.getItem(`horizon:shell:layout:${storageUserId}`) ?? '{}')
      ).toEqual({
        desktop: expectedDesktop,
        tablet: 'hidden',
      });
      expect(localStorage.getItem('horizon:shell:layout:1')).toBe(
        targetUserId === 1
          ? JSON.stringify({ desktop: 'expanded', tablet: 'hidden' })
          : originalOwnerOne
      );
    }
  );

  // @covers AC-100.6
  it('keeps an in-memory mode change when storage reads and writes throw', () => {
    setVerifiedOwner(1);
    const { result } = renderHook(() => useShellLayout());
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    act(() => result.current.setMode('hidden'));
    expect(result.current.mode).toBe('hidden');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    act(() => result.current.setMode('expanded'));

    expect(result.current.mode).toBe('expanded');
  });
});

const PHASE_SEQUENCES = [
  'verified→verifying→verified',
  'verified→unauthenticated→verified',
  'verified→retryable-error→verified',
] as const;
const OWNER_CHANGES = ['none', 'ownerRevision bump with different userId'] as const;
const STORAGE_BEHAVIOURS = ['normal', 'getItem throws', 'setItem throws', 'both throw'] as const;
const SECOND_TAB_TIMINGS = ['none', 'before local setMode', 'after local setMode'] as const;

type ShellTransitionRow = {
  readonly phaseSequence: (typeof PHASE_SEQUENCES)[number];
  readonly ownerChange: (typeof OWNER_CHANGES)[number];
  readonly storage: (typeof STORAGE_BEHAVIOURS)[number];
  readonly secondTab: (typeof SECOND_TAB_TIMINGS)[number];
  readonly expectedDesktop: 'expanded' | 'compact' | 'hidden';
  readonly name: string;
};

function expectedDesktopMode(
  phaseSequence: ShellTransitionRow['phaseSequence'],
  ownerChange: ShellTransitionRow['ownerChange'],
  storage: ShellTransitionRow['storage'],
  secondTab: ShellTransitionRow['secondTab']
): ShellTransitionRow['expectedDesktop'] {
  if (secondTab !== 'none') return 'hidden';
  if (ownerChange === 'ownerRevision bump with different userId') {
    return storage === 'getItem throws' || storage === 'both throw' ? 'expanded' : 'compact';
  }
  if (phaseSequence === 'verified→unauthenticated→verified') {
    return storage === 'normal' ? 'hidden' : 'expanded';
  }
  return 'hidden';
}

const SHELL_TRANSITION_ROWS: readonly ShellTransitionRow[] = PHASE_SEQUENCES.flatMap(
  (phaseSequence) =>
    OWNER_CHANGES.flatMap((ownerChange) =>
      STORAGE_BEHAVIOURS.flatMap((storage) =>
        SECOND_TAB_TIMINGS.flatMap((secondTab) => {
          const expectedDesktop = expectedDesktopMode(
            phaseSequence,
            ownerChange,
            storage,
            secondTab
          );
          return [
            {
              phaseSequence,
              ownerChange,
              storage,
              secondTab,
              expectedDesktop,
              name: `After ${phaseSequence}, with ${ownerChange}, ${storage}, and second-tab write ${secondTab}, desktop mode is ${expectedDesktop}.`,
            },
          ];
        })
      )
    )
);

describe('useShellLayout transition table', () => {
  // @covers AC-100.6
  it.each(SHELL_TRANSITION_ROWS)('$name', (row) => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'expanded', tablet: 'compact' })
    );
    localStorage.setItem(
      'horizon:shell:layout:2',
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );

    const getItem =
      row.storage === 'getItem throws' || row.storage === 'both throw'
        ? vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('Blocked', 'SecurityError');
          })
        : null;
    const setItem =
      row.storage === 'setItem throws' || row.storage === 'both throw'
        ? vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('Blocked', 'SecurityError');
          })
        : null;

    setVerifiedOwner(1, 0, 1);
    const { result, rerender } = renderHook(() => useShellLayout());
    if (row.secondTab === 'none') {
      act(() => result.current.setMode('hidden'));
      expect(result.current.mode).toBe('hidden');
    }

    if (row.ownerChange === 'ownerRevision bump with different userId') {
      act(() => media.setWidth(390));
      act(() => result.current.openDrawer());
      expect(result.current.drawerOpen).toBe(true);
    }

    act(() => {
      if (row.phaseSequence === 'verified→verifying→verified') {
        authState.phase = 'verifying';
        authState.verifiedUserId = null;
        authState.ownerRevision = 0;
        authState.epoch = 2;
      } else if (row.phaseSequence === 'verified→unauthenticated→verified') {
        authState.phase = 'unauthenticated';
        authState.verifiedUserId = null;
        authState.ownerRevision = 1;
        authState.epoch = 2;
      } else {
        authState.phase = 'retryable-error';
        authState.verifiedUserId = null;
        authState.ownerRevision = 0;
        authState.epoch = 2;
      }
      rerender();
    });

    const finalUserId = row.ownerChange === 'none' ? 1 : 2;
    const finalOwnerRevision =
      row.phaseSequence === 'verified→unauthenticated→verified' ||
      row.ownerChange === 'ownerRevision bump with different userId'
        ? 1
        : 0;
    act(() => {
      setVerifiedOwner(finalUserId, finalOwnerRevision, 3);
      rerender();
    });

    if (row.ownerChange === 'ownerRevision bump with different userId') {
      expect(result.current.drawerOpen).toBe(false);
      act(() => media.setWidth(1440));
    }

    if (row.secondTab === 'before local setMode') {
      const userId = row.ownerChange === 'none' ? 1 : 2;
      const storageKey = `horizon:shell:layout:${userId}`;
      const otherTabValue = JSON.stringify({ desktop: 'expanded', tablet: 'hidden' });
      const inMemoryBeforeLocalSetMode = { ...result.current.preferences };
      setItem?.mockRestore();
      localStorage.setItem(storageKey, otherTabValue);
      if (row.storage === 'setItem throws' || row.storage === 'both throw') {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('Blocked', 'SecurityError');
        });
      }
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: storageKey,
            newValue: otherTabValue,
          })
        );
      });
      act(() => result.current.setMode('hidden'));
      const readsBlocked = row.storage === 'getItem throws' || row.storage === 'both throw';
      const expectedMemoryPreferences = {
        desktop: 'hidden' as const,
        tablet: readsBlocked ? inMemoryBeforeLocalSetMode.tablet : 'hidden',
      };
      expect(result.current.preferences).toEqual(expectedMemoryPreferences);
      getItem?.mockRestore();
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual(
        row.storage === 'setItem throws' || row.storage === 'both throw'
          ? { desktop: 'expanded', tablet: 'hidden' }
          : expectedMemoryPreferences
      );
      return;
    }

    if (row.secondTab === 'after local setMode') {
      const userId = row.ownerChange === 'none' ? 1 : 2;
      const storageKey = `horizon:shell:layout:${userId}`;
      act(() => result.current.setMode('hidden'));
      const inMemoryAfterLocalChoice = { ...result.current.preferences };
      expect(result.current.mode).toBe('hidden');

      const otherTabValue = JSON.stringify({ desktop: 'expanded', tablet: 'hidden' });
      setItem?.mockRestore();
      localStorage.setItem(storageKey, otherTabValue);
      if (row.storage === 'setItem throws' || row.storage === 'both throw') {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('Blocked', 'SecurityError');
        });
      }
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: storageKey,
            newValue: otherTabValue,
          })
        );
      });

      expect(result.current.preferences).toEqual(inMemoryAfterLocalChoice);
      expect(result.current.mode).toBe('hidden');
      if (row.storage === 'normal' || row.storage === 'setItem throws') {
        act(() => result.current.setMode('compact'));
        expect(result.current.preferences).toEqual({ desktop: 'compact', tablet: 'hidden' });
        expect(result.current.mode).toBe('compact');
        expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual(
          row.storage === 'setItem throws'
            ? { desktop: 'expanded', tablet: 'hidden' }
            : { desktop: 'compact', tablet: 'hidden' }
        );
      } else {
        getItem?.mockRestore();
        expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual({
          desktop: 'expanded',
          tablet: 'hidden',
        });
      }
      return;
    }

    expect(result.current.preferences.desktop).toBe(row.expectedDesktop);
    expect(result.current.mode).toBe(row.expectedDesktop);

    if (
      setItem &&
      row.ownerChange === 'none' &&
      row.phaseSequence !== 'verified→unauthenticated→verified'
    ) {
      setItem.mockRestore();
      getItem?.mockRestore();
      act(() => result.current.setMode('compact'));
      expect(result.current.preferences).toEqual({ desktop: 'compact', tablet: 'compact' });
      expect(JSON.parse(localStorage.getItem('horizon:shell:layout:1') ?? '{}')).toEqual({
        desktop: 'compact',
        tablet: 'compact',
      });
    }
  });
});
