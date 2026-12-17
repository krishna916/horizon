import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownPreview } from './MarkdownPreview';
import { MAX_MARKDOWN_NESTING_DEPTH } from './markdownPreviewPolicy';
import type { PreviewIdentity } from './useAttachmentPreview';
import type { DiagramResult } from './mermaidSandbox';

const sandboxMocks = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('./mermaidSandbox', () => ({ createMermaidSandbox: sandboxMocks.create }));

const identity: PreviewIdentity = {
  noteId: 41,
  fileId: 'ab60a55b-d254-4d3f-a886-2c65fffc51ba',
  sessionEpoch: 7,
  ownerRevision: 3,
  requestGeneration: 1,
};

function renderMarkdown(source: string) {
  const onFailure = vi.fn();
  const result = render(
    <MarkdownPreview source={source} theme="light" identity={identity} onFailure={onFailure} />
  );
  return { ...result, onFailure };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function nestedBlockquoteSource(depth: number) {
  return `${'> '.repeat(depth)}nested text`;
}

function nestedListSource(depth: number, marker: '-' | '1.' = '-') {
  const indentWidth = marker === '-' ? 2 : 3;
  return Array.from(
    { length: depth },
    (_, index) => `${' '.repeat(indentWidth * index)}${marker} item ${index}`
  ).join('\n');
}

function mixedNestedSource(depth: number) {
  const quoteDepth = Math.floor(depth / 2);
  const listDepth = depth - quoteDepth;
  const quotePrefix = '> '.repeat(quoteDepth);
  return Array.from(
    { length: listDepth },
    (_, index) => `${quotePrefix}${'  '.repeat(index)}- item ${index}`
  ).join('\n');
}

async function resolveWithinAct<T>(
  pending: { promise: Promise<T>; resolve: (value: T) => void },
  value: T
) {
  await act(async () => {
    pending.resolve(value);
    await pending.promise;
  });
}

beforeEach(() => {
  sandboxMocks.create.mockReset().mockImplementation(() => ({
    render: vi.fn(async () => ({ kind: 'ready', width: 240, height: 120 })),
    dispose: vi.fn(),
  }));
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('MarkdownPreview', () => {
  it('renders read-only semantic Markdown and GFM without enabling task checkboxes', () => {
    renderMarkdown(
      [
        '# Trip notes',
        '',
        'A paragraph with **strong**, *emphasis*, and `inline code`.',
        '',
        '- first item',
        '- second item',
        '',
        '> quoted text',
        '',
        '| Day | Plan |',
        '| --- | --- |',
        '| 1 | Walk |',
        '',
        '- [ ] Visit the museum',
        '',
        '```text',
        '<script>code stays text</script>',
        '```',
      ].join('\n')
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Trip notes' })).toBeInTheDocument();
    expect(screen.getByText(/strong/)).toBeInTheDocument();
    expect(screen.getByText('first item')).toBeInTheDocument();
    expect(screen.getByText('quoted text')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByText('<script>code stays text</script>')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByRole('checkbox')).not.toHaveAttribute('contenteditable');
  });

  it('parses and renders ordinary list, text, thematic-break, and emphasis Markdown', () => {
    const { container, onFailure } = renderMarkdown(
      [
        '- item',
        '',
        '1. step',
        '',
        'A hyphen - inside normal text.',
        '',
        '- - -',
        '',
        '* * *',
        '',
        '*a*',
      ].join('\n')
    );

    expect(screen.getByText('item')).toBeInTheDocument();
    expect(screen.getByText('step')).toBeInTheDocument();
    expect(screen.getByText('A hyphen - inside normal text.')).toBeInTheDocument();
    expect(container.querySelectorAll('hr')).toHaveLength(2);
    expect(container.querySelector('em')).toHaveTextContent('a');
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('preserves an explicit ordered-list start and leaves implicit lists at one', () => {
    const { container } = renderMarkdown('3. Third\n4. Fourth\n\nFirst list:\n\n1. First');
    const lists = Array.from(container.querySelectorAll<HTMLOListElement>('ol'));

    expect(lists).toHaveLength(2);
    expect(lists[0]).toHaveAttribute('start', '3');
    expect(lists[1]).not.toHaveAttribute('start');
    expect(lists[1]?.start).toBe(1);
  });

  it('drops raw HTML elements and their active attributes instead of mounting them', () => {
    renderMarkdown(
      '<script>window.__markdownAttack = true</script>\n\n' +
        '<img src="https://tracker.invalid/pixel" onerror="alert(1)">\n\n' +
        '<iframe src="https://tracker.invalid"></iframe>\n\n' +
        '<form action="/api/v1/notes"><input autofocus><button>Send</button></form>'
    );

    expect(document.querySelector('script, img, iframe, form, input, button')).toBeNull();
    expect(document.body.innerHTML).not.toContain('onerror');
    expect(document.body.innerHTML).not.toContain('autofocus');
  });

  it('keeps normalized HTTP(S) anchors inert until the user intentionally activates one', () => {
    const startingUrl = window.location.href;
    renderMarkdown('[reference](HTTPS://Example.COM/research?q=1)');

    const link = screen.getByRole('link', { name: 'reference' });
    expect(link).toHaveAttribute('href', 'https://example.com/research?q=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(window.location.href).toBe(startingUrl);
    fireEvent.click(link);
    expect(window.location.href).toBe(startingUrl);
  });

  it('assigns X80-05 GitHub-style IDs and suffixes duplicate headings in document order', () => {
    renderMarkdown(
      '# FAQ & Tips\n\n' +
        '# FAQ & Tips\n\n' +
        '# FAQ & Tips\n\n' +
        '# C++ / JSON?\n\n' +
        '# Résumé: 東京_2026!'
    );

    const duplicateFaqHeadings = screen.getAllByRole('heading', { level: 1, name: 'FAQ & Tips' });
    expect(duplicateFaqHeadings[0]).toHaveAttribute('id', 'user-content-faq--tips');
    expect(duplicateFaqHeadings[1]).toHaveAttribute('id', 'user-content-faq--tips-1');
    expect(duplicateFaqHeadings[2]).toHaveAttribute('id', 'user-content-faq--tips-2');
    expect(screen.getByRole('heading', { level: 1, name: 'C++ / JSON?' })).toHaveAttribute(
      'id',
      'user-content-c--json'
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Résumé: 東京_2026!' })).toHaveAttribute(
      'id',
      'user-content-résumé-東京_2026'
    );
  });

  it.each([
    [
      'a suffixed heading after repeated base headings',
      '# Architecture\n\n# Architecture\n\n# Architecture-1',
      ['user-content-architecture', 'user-content-architecture-1', 'user-content-architecture-1-1'],
    ],
    [
      'repeated base headings after a suffixed heading',
      '# Architecture-1\n\n# Architecture\n\n# Architecture',
      ['user-content-architecture-1', 'user-content-architecture', 'user-content-architecture-2'],
    ],
  ])('allocates globally unique IDs for %s', (_name, source, expectedIds) => {
    const { container } = renderMarkdown(source);
    const headings = Array.from(container.querySelectorAll('h1'));

    expect(headings.map((heading) => heading.id)).toEqual(expectedIds);
    expect(new Set(headings.map((heading) => heading.id)).size).toBe(headings.length);
  });

  it('keeps empty-normalized and naturally suffixed slugs globally unique', () => {
    const { container } = renderMarkdown('# !!!\n\n# ???\n\n# -1');
    const headings = Array.from(container.querySelectorAll('h1'));

    expect(headings.map((heading) => heading.id)).toEqual([
      'user-content-',
      'user-content--1',
      'user-content--1-1',
    ]);
  });

  it('assigns the same preview-local heading ID policy across all Markdown heading levels', () => {
    renderMarkdown(
      '## Second Level\n\n' +
        '### Third Level\n\n' +
        '#### Fourth Level\n\n' +
        '##### Fifth Level\n\n' +
        '###### Sixth Level'
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Second Level' })).toHaveAttribute(
      'id',
      'user-content-second-level'
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Third Level' })).toHaveAttribute(
      'id',
      'user-content-third-level'
    );
    expect(screen.getByRole('heading', { level: 4, name: 'Fourth Level' })).toHaveAttribute(
      'id',
      'user-content-fourth-level'
    );
    expect(screen.getByRole('heading', { level: 5, name: 'Fifth Level' })).toHaveAttribute(
      'id',
      'user-content-fifth-level'
    );
    expect(screen.getByRole('heading', { level: 6, name: 'Sixth Level' })).toHaveAttribute(
      'id',
      'user-content-sixth-level'
    );
  });

  it('resolves fragments only inside the preview and scrolls its modal body without changing history', () => {
    const outsideTarget = document.createElement('div');
    outsideTarget.id = 'user-content-faq--tips';
    outsideTarget.scrollTop = 17;
    document.body.append(outsideTarget);
    const onFailure = vi.fn();
    const { container, unmount } = render(
      <div data-testid="preview-scroll-container" data-preview-scroll-container>
        <MarkdownPreview
          source={'[jump to tips](#faq--tips)\n\n# FAQ & Tips'}
          theme="light"
          identity={identity}
          onFailure={onFailure}
        />
      </div>
    );

    const scrollContainer = screen.getByTestId('preview-scroll-container');
    const heading = container.querySelector<HTMLElement>('h1');
    expect(heading).toHaveAttribute('id', 'user-content-faq--tips');
    const originalHash = window.location.hash;
    const originalHistoryLength = window.history.length;
    scrollContainer.scrollTop = 10;
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 100,
      top: 100,
      right: 500,
      bottom: 500,
      left: 0,
      width: 500,
      height: 400,
      toJSON: () => ({}),
    });
    vi.spyOn(heading as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 280,
      top: 280,
      right: 400,
      bottom: 320,
      left: 0,
      width: 400,
      height: 40,
      toJSON: () => ({}),
    });

    const fragmentLink = screen.getByRole('link', { name: 'jump to tips' });
    expect(fragmentLink).toHaveAttribute('href', '#faq--tips');
    fireEvent.click(fragmentLink);

    expect(scrollContainer.scrollTop).toBe(190);
    expect(outsideTarget.scrollTop).toBe(17);
    expect(window.location.hash).toBe(originalHash);
    expect(window.history.length).toBe(originalHistoryLength);
    expect(onFailure).not.toHaveBeenCalled();

    unmount();
    outsideTarget.remove();
  });

  it('navigates a colliding slug fragment to its unique heading without changing history', () => {
    const { container } = render(
      <div data-testid="preview-scroll-container" data-preview-scroll-container>
        <MarkdownPreview
          source={
            '[jump to the suffixed heading](#architecture-1-1)\n\n' +
            '# Architecture\n\n# Architecture\n\n# Architecture-1'
          }
          theme="light"
          identity={identity}
          onFailure={vi.fn()}
        />
      </div>
    );
    const scrollContainer = screen.getByTestId('preview-scroll-container');
    const headings = Array.from(container.querySelectorAll<HTMLElement>('h1'));
    const uniqueHeading = screen.getByRole('heading', { level: 1, name: 'Architecture-1' });
    const originalHash = window.location.hash;
    const originalHistoryLength = window.history.length;
    scrollContainer.scrollTop = 15;
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 100,
      top: 100,
      right: 500,
      bottom: 500,
      left: 0,
      width: 500,
      height: 400,
      toJSON: () => ({}),
    });
    vi.spyOn(uniqueHeading, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 350,
      top: 350,
      right: 400,
      bottom: 390,
      left: 0,
      width: 400,
      height: 40,
      toJSON: () => ({}),
    });

    const fragmentLink = screen.getByRole('link', { name: 'jump to the suffixed heading' });
    expect(headings.map((heading) => heading.id)).toEqual([
      'user-content-architecture',
      'user-content-architecture-1',
      'user-content-architecture-1-1',
    ]);
    fireEvent.click(fragmentLink);

    expect(scrollContainer.scrollTop).toBe(265);
    expect(window.location.hash).toBe(originalHash);
    expect(window.history.length).toBe(originalHistoryLength);
  });

  it('resolves an already prefixed fragment inside the preview', () => {
    const { container } = render(
      <div data-testid="preview-scroll-container" data-preview-scroll-container>
        <MarkdownPreview
          source={'[jump to intro](#user-content-intro)\n\n# Intro'}
          theme="light"
          identity={identity}
          onFailure={vi.fn()}
        />
      </div>
    );

    const heading = container.querySelector<HTMLElement>('h1');
    const fragmentLink = screen.getByRole('link', { name: 'jump to intro' });

    expect(heading).toHaveAttribute('id', 'user-content-intro');
    expect(fragmentLink).toHaveAttribute('href', '#user-content-intro');
    fireEvent.click(fragmentLink);
    expect(window.location.hash).not.toBe('#user-content-intro');
  });

  it('resolves an already-prefixed bare slug to the corresponding doubly-prefixed heading', () => {
    const outsideTarget = document.createElement('div');
    outsideTarget.id = 'user-content-user-content-intro';
    outsideTarget.scrollTop = 17;
    document.body.append(outsideTarget);
    const { container, unmount } = render(
      <div data-testid="preview-scroll-container" data-preview-scroll-container>
        <MarkdownPreview
          source={'[jump to intro](#user-content-intro)\n\n# User Content Intro'}
          theme="light"
          identity={identity}
          onFailure={vi.fn()}
        />
      </div>
    );
    const scrollContainer = screen.getByTestId('preview-scroll-container');
    const heading = container.querySelector<HTMLElement>('h1');
    expect(heading).toHaveAttribute('id', 'user-content-user-content-intro');
    scrollContainer.scrollTop = 10;
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 100,
      top: 100,
      right: 500,
      bottom: 500,
      left: 0,
      width: 500,
      height: 400,
      toJSON: () => ({}),
    });
    vi.spyOn(heading as HTMLElement, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 280,
      top: 280,
      right: 400,
      bottom: 320,
      left: 0,
      width: 400,
      height: 40,
      toJSON: () => ({}),
    });

    const fragmentLink = screen.getByRole('link', { name: 'jump to intro' });
    const originalHash = window.location.hash;
    const originalHistoryLength = window.history.length;
    fireEvent.click(fragmentLink);

    expect(scrollContainer.scrollTop).toBe(190);
    expect(outsideTarget.scrollTop).toBe(17);
    expect(window.location.hash).toBe(originalHash);
    expect(window.history.length).toBe(originalHistoryLength);

    unmount();
    outsideTarget.remove();
  });

  it.each([
    ['relative', './research.pdf'],
    ['protocol-relative', '//evil.invalid/pixel'],
    ['mailto', 'mailto:person@example.test'],
    ['data', 'data:text/html,alert(1)'],
    ['blob', 'blob:https://horizon.example/id'],
    ['file', 'file:///etc/passwd'],
    ['mixed-case JavaScript', 'JaVaScRiPt:alert(1)'],
    ['percent-encoded JavaScript', 'java%73cript:alert(1)'],
    ['entity-encoded JavaScript', 'javascript&#58;alert(1)'],
  ])('renders %s link destinations as inert text', (_name, destination) => {
    renderMarkdown(`[inert label](${destination})`);

    expect(screen.getByText('inert label')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(document.querySelector('[href]')).toBeNull();
  });

  it('replaces external, relative and data Markdown images with inert alt placeholders', () => {
    renderMarkdown(
      '![external photo](https://tracker.invalid/pixel.png)\n\n' +
        '![relative chart](./chart.png)\n\n' +
        '![inline icon](data:image/png;base64,AAAA)'
    );

    expect(screen.getByText('Image omitted: external photo')).toBeInTheDocument();
    expect(screen.getByText('Image omitted: relative chart')).toBeInTheDocument();
    expect(screen.getByText('Image omitted: inline icon')).toBeInTheDocument();
    expect(document.querySelector('img, picture, source')).toBeNull();
    expect(document.querySelector('[src]')).toBeNull();
  });

  // @covers AC-80.11
  it('renders embedded Mermaid in order while preserving Markdown around an invalid diagram', async () => {
    renderMarkdown(
      '# Before diagrams\n\nText before.\n\n' +
        '```mermaid\nflowchart TD\n  A --> B\n```\n\n' +
        'Text between diagrams.\n\n' +
        '```mermaid\nflowchart TD\n  A --> B\n  click A "https://example.invalid/"\n```\n\n' +
        'Text after the invalid diagram.\n\n' +
        '```mermaid\nsequenceDiagram\n  A->>B: hello\n```\n\n' +
        '```typescript\nconst value = "unchanged";\n```\n\n' +
        '# After diagrams'
    );

    expect(screen.getByTestId('markdown-mermaid-slot-0')).toHaveAttribute(
      'data-mermaid-ordinal',
      '0'
    );
    expect(screen.getByTestId('markdown-mermaid-slot-1')).toHaveAttribute(
      'data-mermaid-ordinal',
      '1'
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
    expect(
      screen.getByTestId('markdown-mermaid-slot-0').querySelector('[data-state="ready"]')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('markdown-mermaid-slot-1').querySelector('[role="alert"]')
    ).toHaveTextContent(/could not be previewed/i);
    await waitFor(() =>
      expect(
        screen.getByTestId('markdown-mermaid-slot-2').querySelector('[data-state="ready"]')
      ).toBeInTheDocument()
    );
    expect(screen.getByRole('heading', { name: 'Before diagrams' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'After diagrams' })).toBeInTheDocument();
    expect(screen.getByText('Text before.')).toBeInTheDocument();
    expect(screen.getByText('Text between diagrams.')).toBeInTheDocument();
    expect(screen.getByText('Text after the invalid diagram.')).toBeInTheDocument();
    expect(screen.getByText('const value = "unchanged";')).toBeInTheDocument();
    expect(document.querySelectorAll('iframe')).toHaveLength(2);
  });

  it('routes mixed-case Mermaid fences into their policy-assigned queue slots', async () => {
    renderMarkdown(
      '```Mermaid\nflowchart TD\nA --> B\n```\n\n' + '```mermaid\nflowchart TD\nB --> C\n```'
    );

    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(
        screen.getByTestId('markdown-mermaid-slot-0').querySelector('[data-state="ready"]')
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('markdown-mermaid-slot-1').querySelector('[data-state="ready"]')
      ).toBeInTheDocument();
    });
  });

  it('renders at most 20 embedded diagrams and leaves diagram 21 inert without a render job', async () => {
    const firstRender = deferred<DiagramResult>();
    sandboxMocks.create.mockImplementation(() => ({
      render: vi.fn(() => firstRender.promise),
      dispose: vi.fn(),
    }));
    const source = Array.from(
      { length: 21 },
      (_, index) => `\`\`\`mermaid\nflowchart TD\nA${index} --> B${index}\n\`\`\``
    ).join('\n\n');

    renderMarkdown(source);

    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());
    expect(screen.getByTestId('markdown-mermaid-slot-19')).toHaveAttribute(
      'data-mermaid-ordinal',
      '19'
    );
    expect(screen.getByTestId('markdown-mermaid-slot-20')).toHaveTextContent(
      /first 20 Mermaid diagrams/i
    );
    expect(screen.getByTestId('markdown-mermaid-slot-20').querySelector('iframe')).toBeNull();
    expect(sandboxMocks.create).toHaveBeenCalledOnce();
  });

  it('counts invalid diagrams toward the 20-block budget', async () => {
    const firstRender = deferred<DiagramResult>();
    sandboxMocks.create.mockImplementation(() => ({
      render: vi.fn(() => firstRender.promise),
      dispose: vi.fn(),
    }));
    const invalid = '```mermaid\nflowchart TD\nA --> B\nclick A "https://example.invalid"\n```';
    const valid = Array.from(
      { length: 20 },
      (_, index) => `\`\`\`mermaid\nflowchart TD\nA${index} --> B${index}\n\`\`\``
    );

    renderMarkdown([invalid, ...valid].join('\n\n'));

    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        screen.getByTestId('markdown-mermaid-slot-0').querySelector('[role="alert"]')
      ).toHaveTextContent(/could not be previewed/i)
    );
    expect(screen.getByTestId('markdown-mermaid-slot-20')).toHaveTextContent(
      /first 20 Mermaid diagrams/i
    );
    expect(sandboxMocks.create).toHaveBeenCalledOnce();
  });

  it('holds one render job at a time and queues a retry behind the active diagram', async () => {
    const firstRender = deferred<DiagramResult>();
    const secondRender = deferred<DiagramResult>();
    const retryRender = deferred<DiagramResult>();
    const results = [firstRender.promise, secondRender.promise, retryRender.promise];
    let activeRenders = 0;
    let maxConcurrentRenders = 0;
    sandboxMocks.create.mockImplementation(() => ({
      render: vi.fn(() => {
        const result = results.shift();
        if (!result) throw new Error('Unexpected Mermaid render job.');
        activeRenders += 1;
        maxConcurrentRenders = Math.max(maxConcurrentRenders, activeRenders);
        return result.finally(() => {
          activeRenders -= 1;
        });
      }),
      dispose: vi.fn(),
    }));
    renderMarkdown(
      '```mermaid\nflowchart TD\nA --> B\n```\n\n' + '```mermaid\nsequenceDiagram\nA->>B: next\n```'
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());

    await resolveWithinAct(firstRender, { kind: 'failure', failureKind: 'unavailable' });
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
    fireEvent.click(
      screen.getByTestId('markdown-mermaid-slot-0').querySelector('button') as HTMLButtonElement
    );
    expect(sandboxMocks.create).toHaveBeenCalledTimes(2);
    expect(activeRenders).toBe(1);

    await resolveWithinAct(secondRender, { kind: 'ready', width: 240, height: 120 });
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(3));
    expect(maxConcurrentRenders).toBe(1);
    await resolveWithinAct(retryRender, { kind: 'ready', width: 240, height: 120 });
    await waitFor(() => expect(activeRenders).toBe(0));
    expect(maxConcurrentRenders).toBe(1);
  });

  it('keeps initial diagram jobs registered through React StrictMode effect replay', async () => {
    const source =
      '```mermaid\nflowchart TD\nA --> B\n```\n\n' +
      '```mermaid\nsequenceDiagram\nA->>B: next\n```';
    render(
      <StrictMode>
        <MarkdownPreview source={source} theme="light" identity={identity} onFailure={vi.fn()} />
      </StrictMode>
    );

    await waitFor(() => {
      expect(
        screen.getByTestId('markdown-mermaid-slot-0').querySelector('[data-state="ready"]')
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('markdown-mermaid-slot-1').querySelector('[data-state="ready"]')
      ).toBeInTheDocument();
    });
    expect(sandboxMocks.create.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('cancels queued work on unmount and ignores completion from the old document', async () => {
    const oldRender = deferred<DiagramResult>();
    const newRender = deferred<DiagramResult>();
    const handles: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const results = [oldRender.promise, newRender.promise];
    sandboxMocks.create.mockImplementation(() => {
      const handle = {
        render: vi.fn(
          () => results.shift() ?? Promise.resolve({ kind: 'ready', width: 1, height: 1 })
        ),
        dispose: vi.fn(),
      };
      handles.push(handle);
      return handle;
    });
    const { unmount } = renderMarkdown(
      '```mermaid\nflowchart TD\nA --> B\n```\n\n' +
        '```mermaid\nsequenceDiagram\nA->>B: old queued\n```'
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());

    unmount();
    expect(handles[0]?.dispose).toHaveBeenCalledOnce();
    await resolveWithinAct(oldRender, { kind: 'ready', width: 240, height: 120 });
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());
  });

  it('invalidates the old queue when theme or attachment identity changes', async () => {
    const oldRender = deferred<DiagramResult>();
    const newRender = deferred<DiagramResult>();
    const handles: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const results = [oldRender.promise, newRender.promise];
    let activeHandles = 0;
    let maxActiveHandles = 0;
    sandboxMocks.create.mockImplementation(() => {
      let disposed = false;
      activeHandles += 1;
      maxActiveHandles = Math.max(maxActiveHandles, activeHandles);
      const handle = {
        render: vi.fn(
          () => results.shift() ?? Promise.resolve({ kind: 'ready', width: 1, height: 1 })
        ),
        dispose: vi.fn(() => {
          if (disposed) return;
          disposed = true;
          activeHandles -= 1;
        }),
      };
      handles.push(handle);
      return handle;
    });
    const source =
      '```mermaid\nflowchart TD\nA --> B\n```\n\n' +
      '```mermaid\nsequenceDiagram\nA->>B: stale queued\n```';
    const onFailure = vi.fn();
    const view = render(
      <MarkdownPreview source={source} theme="light" identity={identity} onFailure={onFailure} />
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledOnce());

    view.rerender(
      <MarkdownPreview
        source={source}
        theme="dark"
        identity={{ ...identity, fileId: '6c969139-b891-4e2f-a956-970f975cc5d1' }}
        onFailure={onFailure}
      />
    );
    await waitFor(() => expect(sandboxMocks.create).toHaveBeenCalledTimes(2));
    expect(handles[0]?.dispose).toHaveBeenCalledOnce();
    expect(maxActiveHandles).toBe(1);
    expect(activeHandles).toBe(1);
    await resolveWithinAct(oldRender, { kind: 'ready', width: 900, height: 900 });
    expect(sandboxMocks.create).toHaveBeenCalledTimes(2);
    await resolveWithinAct(newRender, { kind: 'ready', width: 240, height: 120 });
    view.unmount();
    expect(activeHandles).toBe(0);
  });

  it('keeps malformed Markdown and long ordinary code tokens readable without crashing', () => {
    const longToken = 'x'.repeat(80_000);
    renderMarkdown(`## Incomplete [link\n\n\`\`\`ts\n${longToken}\n`);

    expect(screen.getByRole('heading', { level: 2, name: 'Incomplete [link' })).toBeInTheDocument();
    expect(screen.getByText(longToken)).toBeInTheDocument();
  });

  it('rejects a document over the syntax-node budget before mounting a partial tree', () => {
    const listItems = Array.from({ length: 6_665 }, () => '- item').join('\n');
    const source = `${listItems}\n\n---\n\n---\n\n---\n\n---`;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { onFailure } = renderMarkdown(source);

    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be previewed/i);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(sandboxMocks.create).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('renders a parsed document at exactly 20,000 syntax nodes', () => {
    const listItems = Array.from({ length: 6_665 }, () => '- item').join('\n');
    const source = `${listItems}\n\n---\n\n---\n\n---`;
    renderMarkdown(source);

    expect(screen.getAllByRole('listitem')).toHaveLength(6_665);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('fails closed for deeply nested block quotes without exposing partial content', () => {
    const deeplyNested = `${'> '.repeat(20_001)}nested text`;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { onFailure } = renderMarkdown(deeplyNested);

    expect(screen.getByRole('alert')).toHaveTextContent(/could not be previewed/i);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(screen.queryByText('nested text')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('reports a nesting preflight rejection once under React StrictMode', () => {
    const onFailure = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <StrictMode>
        <MarkdownPreview
          source={nestedBlockquoteSource(MAX_MARKDOWN_NESTING_DEPTH + 1)}
          theme="light"
          identity={identity}
          onFailure={onFailure}
        />
      </StrictMode>
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/could not be previewed/i);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    ['blockquotes', nestedBlockquoteSource(MAX_MARKDOWN_NESTING_DEPTH), 'nested text'],
    ['bullet lists', nestedListSource(MAX_MARKDOWN_NESTING_DEPTH), 'item 255'],
    ['ordered lists', nestedListSource(MAX_MARKDOWN_NESTING_DEPTH, '1.'), 'item 255'],
    ['mixed blockquotes and lists', mixedNestedSource(MAX_MARKDOWN_NESTING_DEPTH), 'item 127'],
  ])('renders content at exactly 256 levels of %s nesting', (_name, source, expectedText) => {
    const { container, onFailure } = renderMarkdown(source);

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain(expectedText);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('does not expose a way to edit or persist the Note from the preview', () => {
    renderMarkdown('# Read only\n\n- [ ] Do not modify the Note');

    expect(
      document.querySelector('[contenteditable="true"], textarea, [data-note-editor]')
    ).toBeNull();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /save|edit|apply/i })).not.toBeInTheDocument();
  });
});
