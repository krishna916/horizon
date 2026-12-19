import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SIDEBAR_PREFERENCES,
  getAvailableSidebarModes,
  getViewportBand,
  readSidebarPreferences,
  resolveSidebarMode,
  writeSidebarPreferences,
} from './shellLayout';
import type { SidebarPreferences } from './shellLayout';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('shell layout viewport bands', () => {
  // @covers AC-100.6
  it.each([
    { width: 390, expected: 'mobile' },
    { width: 767, expected: 'mobile' },
    { width: 768, expected: 'tablet' },
    { width: 1024, expected: 'tablet' },
    { width: 1151, expected: 'tablet' },
    { width: 1152, expected: 'desktop' },
    { width: 1440, expected: 'desktop' },
  ] as const)('maps $width CSS pixels to $expected', ({ width, expected }) => {
    expect(getViewportBand(width)).toBe(expected);
  });

  // @covers AC-100.6
  it('offers only modes supported by each viewport band', () => {
    expect(getAvailableSidebarModes('desktop')).toEqual(['expanded', 'compact', 'hidden']);
    expect(getAvailableSidebarModes('tablet')).toEqual(['compact', 'hidden']);
    expect(getAvailableSidebarModes('mobile')).toEqual(['hidden']);
  });
});

describe('owner-scoped sidebar preferences', () => {
  // @covers AC-100.6
  it('keeps independent desktop and tablet choices for each owner', () => {
    writeSidebarPreferences(1, { desktop: 'compact', tablet: 'hidden' });
    writeSidebarPreferences(2, { desktop: 'hidden', tablet: 'compact' });

    expect(readSidebarPreferences(1)).toEqual({ desktop: 'compact', tablet: 'hidden' });
    expect(readSidebarPreferences(2)).toEqual({ desktop: 'hidden', tablet: 'compact' });
    expect(localStorage.getItem('horizon:shell:layout:1')).toBe(
      JSON.stringify({ desktop: 'compact', tablet: 'hidden' })
    );
  });

  // @covers AC-100.6
  it('uses the per-band default for invalid stored values', () => {
    localStorage.setItem(
      'horizon:shell:layout:1',
      JSON.stringify({ desktop: 'wide', tablet: 'hidden' })
    );
    localStorage.setItem('horizon:shell:layout:2', JSON.stringify({ desktop: 'compact' }));

    expect(readSidebarPreferences(1)).toEqual({ desktop: 'expanded', tablet: 'hidden' });
    expect(readSidebarPreferences(2)).toEqual({ desktop: 'compact', tablet: 'compact' });
    expect(readSidebarPreferences(3)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);
    localStorage.setItem('horizon:shell:layout:4', '{invalid json');
    expect(readSidebarPreferences(4)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);
  });

  // @covers AC-100.6
  it('uses defaults for invalid owner IDs and blocked storage, and ignores invalid writes', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    expect(readSidebarPreferences(0)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);
    expect(readSidebarPreferences(-1)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);
    expect(readSidebarPreferences(1.5)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);
    expect(getItem).not.toHaveBeenCalled();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(readSidebarPreferences(1)).toEqual(DEFAULT_SIDEBAR_PREFERENCES);

    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(() =>
      writeSidebarPreferences(1, { desktop: 'expanded', tablet: 'hidden' })
    ).not.toThrow();

    vi.restoreAllMocks();
    writeSidebarPreferences(1, {
      desktop: 'wide',
      tablet: 'hidden',
    } as unknown as SidebarPreferences);
    expect(localStorage.getItem('horizon:shell:layout:1')).toBeNull();
  });
});

describe('resolved sidebar mode', () => {
  // @covers AC-100.6
  it('always hides the in-flow sidebar on mobile', () => {
    expect(resolveSidebarMode('mobile', { desktop: 'expanded', tablet: 'compact' })).toBe('hidden');
  });

  // @covers AC-100.6
  it('uses independent desktop and tablet preferences', () => {
    const preferences = { desktop: 'hidden', tablet: 'compact' } as const;

    expect(resolveSidebarMode('desktop', preferences)).toBe('hidden');
    expect(resolveSidebarMode('tablet', preferences)).toBe('compact');
  });
});
