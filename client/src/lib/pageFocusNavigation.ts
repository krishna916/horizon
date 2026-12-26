function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNewNotePromotion(
  fromPathname: string,
  toPathname: string,
  navigationState: unknown,
  fromLocationKey: string | null
): boolean {
  if (fromPathname !== '/notes/new' || fromLocationKey === null) return false;
  const noteIdMatch = /^\/notes\/([1-9]\d*)\/?$/.exec(toPathname);
  if (!noteIdMatch || !isRecord(navigationState)) return false;
  const promotion = navigationState.horizonNotePromotion;
  return (
    isRecord(promotion) &&
    promotion.noteId === Number(noteIdMatch[1]) &&
    promotion.fromLocationKey === fromLocationKey
  );
}

export function readHistoryLocationKey(historyState: unknown): string | null {
  if (!isRecord(historyState)) return null;
  const key = historyState.__TSR_key ?? historyState.key;
  return typeof key === 'string' ? key : null;
}
