import { lazy } from 'react';

export function createMarkdownPreviewLazy() {
  return lazy(() =>
    import('./MarkdownPreview').then(({ MarkdownPreview }) => ({ default: MarkdownPreview }))
  );
}

export function createMermaidPreviewLazy() {
  return lazy(() =>
    import('./MermaidPreview').then(({ MermaidPreview }) => ({ default: MermaidPreview }))
  );
}

let markdownPreviewLazy = createMarkdownPreviewLazy();
let mermaidPreviewLazy = createMermaidPreviewLazy();

export function getMarkdownPreviewLazy() {
  return markdownPreviewLazy;
}

export function getMermaidPreviewLazy() {
  return mermaidPreviewLazy;
}

export function resetMarkdownPreviewLazy(
  rejectedRenderer: ReturnType<typeof createMarkdownPreviewLazy>
): void {
  if (markdownPreviewLazy === rejectedRenderer) {
    markdownPreviewLazy = createMarkdownPreviewLazy();
  }
}

export function resetMermaidPreviewLazy(
  rejectedRenderer: ReturnType<typeof createMermaidPreviewLazy>
): void {
  if (mermaidPreviewLazy === rejectedRenderer) {
    mermaidPreviewLazy = createMermaidPreviewLazy();
  }
}
