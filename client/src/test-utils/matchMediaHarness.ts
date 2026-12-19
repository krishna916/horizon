import { vi } from 'vitest';

export interface MatchMediaHarness {
  readonly setWidth: (width: number) => void;
  readonly activeListenerCount: (query: string) => number;
}

export function installMatchMediaHarness(initialWidth: number): MatchMediaHarness {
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
