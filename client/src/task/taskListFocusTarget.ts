export function findFirstFullyVisibleTaskRow(listPane: HTMLElement): HTMLElement | null {
  if (listPane.clientHeight <= 0) return null;
  const paneRect = listPane.getBoundingClientRect();
  const top = paneRect.top + listPane.clientTop;
  const bottom = top + listPane.clientHeight;
  return (
    Array.from(listPane.querySelectorAll<HTMLElement>('[data-task-row]')).find((row) => {
      const rect = row.getBoundingClientRect();
      return rect.height > 0 && rect.top >= top && rect.bottom <= bottom;
    }) ?? null
  );
}

export function findFirstFullyVisibleTaskOpener(listPane: HTMLElement | null): HTMLElement | null {
  if (!listPane) return null;
  return (
    findFirstFullyVisibleTaskRow(listPane)?.querySelector<HTMLElement>('[data-task-open]') ?? null
  );
}

export function isTaskElementPartlyVisible(listPane: HTMLElement, element: HTMLElement): boolean {
  const paneRect = listPane.getBoundingClientRect();
  const paneTop = paneRect.top + listPane.clientTop;
  const paneBottom = paneTop + listPane.clientHeight;
  const elementRect = element.getBoundingClientRect();
  return elementRect.bottom > paneTop && elementRect.top < paneBottom;
}
