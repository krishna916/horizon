import { isValidFocusTarget } from '@/lib/focus';

type NotesFocusPreference = 'note' | 'collection';
const FOCUS_SCROLL_MARGIN = 8;

function getNotesMain(): HTMLElement | null {
  return document.querySelector<HTMLElement>('main');
}

function visibleBoundsInMain(main: HTMLElement): { top: number; bottom: number } {
  const mainRect = main.getBoundingClientRect();
  const top = Math.max(mainRect.top + main.clientTop, 0);
  return {
    top,
    bottom: Math.min(top + main.clientHeight, window.innerHeight),
  };
}

function visibleOverlapInMain(target: HTMLElement, main: HTMLElement | null): number {
  if (!main) return 0;
  const bounds = visibleBoundsInMain(main);
  const targetRect = target.getBoundingClientRect();
  return Math.max(
    0,
    Math.min(targetRect.bottom, bounds.bottom) - Math.max(targetRect.top, bounds.top)
  );
}

function isFullyVisibleInMain(target: HTMLElement, main: HTMLElement | null): boolean {
  if (!main) return false;
  const bounds = visibleBoundsInMain(main);
  const targetRect = target.getBoundingClientRect();
  return (
    targetRect.top >= bounds.top + FOCUS_SCROLL_MARGIN &&
    targetRect.bottom <= bounds.bottom - FOCUS_SCROLL_MARGIN
  );
}

function scrollTargetIntoViewIfNeeded(
  target: HTMLElement,
  main: HTMLElement | null,
  block: ScrollLogicalPosition = 'nearest'
): void {
  if (!isFullyVisibleInMain(target, main)) {
    target.scrollIntoView?.({ block, inline: 'nearest' });
  }
}

function findVisibleNoteLink(main: HTMLElement | null): HTMLElement | null {
  if (!main) return null;
  let mostVisible: HTMLElement | null = null;
  let largestOverlap = 0;
  for (const target of main.querySelectorAll<HTMLElement>('[data-note-id] a[href]')) {
    if (!isValidFocusTarget(target)) continue;
    if (isFullyVisibleInMain(target, main)) return target;
    const overlap = visibleOverlapInMain(target, main);
    if (overlap > largestOverlap) {
      mostVisible = target;
      largestOverlap = overlap;
    }
  }
  return mostVisible;
}

function findCollectionButton(): HTMLElement | null {
  const button = document.querySelector<HTMLElement>('[data-note-collection-controls] button');
  return button && isValidFocusTarget(button) ? button : null;
}

function resolveCollectionFocusTarget(main: HTMLElement | null): HTMLElement | null {
  const collectionButton = findCollectionButton();
  if (!collectionButton || isFullyVisibleInMain(collectionButton, main)) return collectionButton;

  const visibleNote = findVisibleNoteLink(main);
  if (visibleNote) return visibleNote;

  scrollTargetIntoViewIfNeeded(collectionButton, main, 'center');
  return collectionButton;
}

function findPreferredNoteLink(preferredNoteId: string): HTMLElement | null {
  const preferred = Array.from(
    document.querySelectorAll<HTMLElement>('[data-note-id] a[href]')
  ).find(
    (candidate) =>
      candidate.closest<HTMLElement>('[data-note-id]')?.dataset.noteId === preferredNoteId
  );
  return preferred && isValidFocusTarget(preferred) ? preferred : null;
}

export function resolveNotesFocusTarget(
  preferredNoteId: string | null = null,
  preference: NotesFocusPreference = 'note'
): HTMLElement | null {
  const main = getNotesMain();
  if (preference === 'collection') return resolveCollectionFocusTarget(main);

  if (preferredNoteId !== null) {
    const preferred = findPreferredNoteLink(preferredNoteId);
    if (preferred) {
      scrollTargetIntoViewIfNeeded(preferred, main);
      return preferred;
    }
  }

  const heading = document.querySelector<HTMLElement>('#notes-heading');
  if (heading && isValidFocusTarget(heading) && isFullyVisibleInMain(heading, main)) {
    return heading;
  }

  const collectionButton = findCollectionButton();
  if (collectionButton && isFullyVisibleInMain(collectionButton, main)) return collectionButton;

  const visibleNote = findVisibleNoteLink(main);
  if (visibleNote) return visibleNote;

  const target = heading && isValidFocusTarget(heading) ? heading : findCollectionButton();
  if (target) scrollTargetIntoViewIfNeeded(target, main);
  return target;
}
