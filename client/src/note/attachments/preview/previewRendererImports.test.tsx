import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarkdownPreviewProps } from './MarkdownPreview';
import {
  getMarkdownPreviewLazy,
  getMermaidPreviewLazy,
  resetMarkdownPreviewLazy,
  resetMermaidPreviewLazy,
} from './previewRendererImports';
import type { PreviewIdentity } from './useAttachmentPreview';

vi.mock('./MarkdownPreview', () => ({
  MarkdownPreview: ({ theme }: Pick<MarkdownPreviewProps, 'theme'>) => (
    <div data-testid="loaded-markdown-renderer" data-theme={theme}>
      Markdown renderer loaded
    </div>
  ),
}));

const identity: PreviewIdentity = {
  noteId: 71,
  fileId: '17dff5cc-782a-459f-82e8-6c5418d7c5f6',
  sessionEpoch: 9,
  ownerRevision: 4,
  requestGeneration: 1,
};

beforeEach(() => {
  resetMarkdownPreviewLazy(getMarkdownPreviewLazy());
  resetMermaidPreviewLazy(getMermaidPreviewLazy());
});

afterEach(() => vi.restoreAllMocks());

describe('shared preview renderer lazy components', () => {
  it('reuses a loaded renderer through theme changes and remounts without showing Loading', async () => {
    const MarkdownRenderer = getMarkdownPreviewLazy();
    const tree = (theme: 'light' | 'dark') => (
      <Suspense fallback={<div role="status">Loading Markdown preview…</div>}>
        <MarkdownRenderer
          source="# Shared import"
          theme={theme}
          identity={identity}
          onFailure={vi.fn()}
        />
      </Suspense>
    );

    const firstMount = render(tree('light'));
    expect(await screen.findByTestId('loaded-markdown-renderer')).toHaveAttribute(
      'data-theme',
      'light'
    );
    expect(screen.queryByText('Loading Markdown preview…')).not.toBeInTheDocument();

    firstMount.rerender(tree('dark'));
    expect(screen.getByTestId('loaded-markdown-renderer')).toHaveAttribute('data-theme', 'dark');
    expect(screen.queryByText('Loading Markdown preview…')).not.toBeInTheDocument();
    firstMount.unmount();

    render(tree('dark'));
    expect(screen.getByTestId('loaded-markdown-renderer')).toHaveAttribute('data-theme', 'dark');
    expect(screen.queryByText('Loading Markdown preview…')).not.toBeInTheDocument();
    expect(getMarkdownPreviewLazy()).toBe(MarkdownRenderer);
  });

  it('replaces an observed failed instance once and ignores stale failure callbacks', () => {
    const failedMarkdown = getMarkdownPreviewLazy();
    resetMarkdownPreviewLazy(failedMarkdown);
    const freshMarkdown = getMarkdownPreviewLazy();
    expect(freshMarkdown).not.toBe(failedMarkdown);
    resetMarkdownPreviewLazy(failedMarkdown);
    expect(getMarkdownPreviewLazy()).toBe(freshMarkdown);

    const failedMermaid = getMermaidPreviewLazy();
    resetMermaidPreviewLazy(failedMermaid);
    const freshMermaid = getMermaidPreviewLazy();
    expect(freshMermaid).not.toBe(failedMermaid);
    resetMermaidPreviewLazy(failedMermaid);
    expect(getMermaidPreviewLazy()).toBe(freshMermaid);
  });
});
