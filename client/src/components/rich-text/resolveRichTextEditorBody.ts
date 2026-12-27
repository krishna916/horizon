const NOTE_CONTENT_EDITOR_SELECTOR = '[aria-label="Note content editor"]';

export function resolveRichTextEditorBody(scope: HTMLElement | null): HTMLElement | null {
  if (!scope) return null;
  if (scope.matches(NOTE_CONTENT_EDITOR_SELECTOR)) return scope;
  return (
    scope.closest<HTMLElement>(NOTE_CONTENT_EDITOR_SELECTOR) ??
    scope.querySelector<HTMLElement>(NOTE_CONTENT_EDITOR_SELECTOR)
  );
}
