import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownPreview } from './MarkdownPreview';
import type { PreviewIdentity } from './useAttachmentPreview';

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
    expect(duplicateFaqHeadings[0]).toHaveAttribute('id', 'faq--tips');
    expect(duplicateFaqHeadings[1]).toHaveAttribute('id', 'faq--tips-1');
    expect(duplicateFaqHeadings[2]).toHaveAttribute('id', 'faq--tips-2');
    expect(screen.getByRole('heading', { level: 1, name: 'C++ / JSON?' })).toHaveAttribute(
      'id',
      'c--json'
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Résumé: 東京_2026!' })).toHaveAttribute(
      'id',
      'résumé-東京_2026'
    );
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
      'second-level'
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Third Level' })).toHaveAttribute(
      'id',
      'third-level'
    );
    expect(screen.getByRole('heading', { level: 4, name: 'Fourth Level' })).toHaveAttribute(
      'id',
      'fourth-level'
    );
    expect(screen.getByRole('heading', { level: 5, name: 'Fifth Level' })).toHaveAttribute(
      'id',
      'fifth-level'
    );
    expect(screen.getByRole('heading', { level: 6, name: 'Sixth Level' })).toHaveAttribute(
      'id',
      'sixth-level'
    );
  });

  it('resolves fragments only inside the preview and scrolls its modal body without changing history', () => {
    const outsideTarget = document.createElement('div');
    outsideTarget.id = 'faq--tips';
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
    expect(heading).toHaveAttribute('id', 'faq--tips');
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

  it('creates a dedicated inert Mermaid slot while ordinary fenced code stays text', () => {
    renderMarkdown(
      '```mermaid\nflowchart TD\n  A --> B\n```\n\n' +
        '```typescript\nconst value = "unchanged";\n```\n\n' +
        '```mermaid\nsequenceDiagram\n  A->>B: hello\n```'
    );

    expect(screen.getByTestId('markdown-mermaid-slot-0')).toHaveTextContent('flowchart TD');
    expect(screen.getByTestId('markdown-mermaid-slot-0')).toHaveAttribute(
      'data-mermaid-ordinal',
      '0'
    );
    expect(screen.getByTestId('markdown-mermaid-slot-1')).toHaveTextContent('sequenceDiagram');
    expect(screen.getByTestId('markdown-mermaid-slot-1')).toHaveAttribute(
      'data-mermaid-ordinal',
      '1'
    );
    expect(screen.getAllByText(/mermaid diagram preview will be available soon/i)).toHaveLength(2);
    expect(screen.getByText('const value = "unchanged";')).toBeInTheDocument();
    expect(document.querySelector('iframe, svg')).toBeNull();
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
    consoleError.mockRestore();
  });

  it('renders a parsed document at exactly 20,000 syntax nodes', () => {
    const listItems = Array.from({ length: 6_665 }, () => '- item').join('\n');
    const source = `${listItems}\n\n---\n\n---\n\n---`;
    renderMarkdown(source);

    expect(screen.getAllByRole('listitem')).toHaveLength(6_665);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('handles deeply nested block quotes without an unbounded recursive walk', () => {
    const deeplyNested = `${'> '.repeat(20_001)}nested text`;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { onFailure } = renderMarkdown(deeplyNested);

    expect(screen.getByRole('alert')).toHaveTextContent(/could not be previewed/i);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(screen.queryByText('nested text')).not.toBeInTheDocument();
    consoleError.mockRestore();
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
