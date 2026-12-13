import { Children, Component, isValidElement, useRef } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { previewFailures } from './attachmentPreviewPolicy';
import type { PreviewFailure } from './attachmentPreviewPolicy';
import { markdownNodeBudgetPlugin, safeMarkdownLink } from './markdownPreviewPolicy';
import type { PreviewIdentity } from './useAttachmentPreview';

export interface MarkdownPreviewProps {
  readonly source: string;
  readonly theme: 'light' | 'dark';
  readonly identity: PreviewIdentity;
  readonly onFailure: (failure: PreviewFailure) => void;
}

interface MarkdownErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onFailure: (failure: PreviewFailure) => void;
}

interface MarkdownErrorBoundaryState {
  readonly failed: boolean;
}

class MarkdownErrorBoundary extends Component<
  MarkdownErrorBoundaryProps,
  MarkdownErrorBoundaryState
> {
  state: MarkdownErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    this.props.onFailure(previewFailures.invalidContent);
  }

  render() {
    if (this.state.failed) {
      return (
        <section
          role="alert"
          aria-live="assertive"
          className="mx-auto flex min-h-64 max-w-xl items-center justify-center p-6 text-center"
        >
          <p className="text-sm leading-6 text-muted-foreground">
            This document could not be previewed. Download the original to read it.
          </p>
        </section>
      );
    }

    return this.props.children;
  }
}

export function MarkdownPreview({ source, theme, identity, onFailure }: MarkdownPreviewProps) {
  const identityKey = JSON.stringify([
    identity.noteId,
    identity.fileId,
    identity.sessionEpoch,
    identity.ownerRevision,
    identity.requestGeneration,
  ]);

  return (
    <MarkdownErrorBoundary key={identityKey} onFailure={onFailure}>
      <MarkdownDocument source={source} theme={theme} />
    </MarkdownErrorBoundary>
  );
}

function MarkdownDocument({
  source,
  theme,
}: {
  readonly source: string;
  readonly theme: 'light' | 'dark';
}) {
  const previewRef = useRef<HTMLDivElement>(null);

  const components: Components = {
    h1: ({ children, id }) => (
      <h1 id={id} className="break-words text-2xl font-semibold leading-tight">
        {children}
      </h1>
    ),
    h2: ({ children, id }) => (
      <h2
        id={id}
        className="break-words border-b border-border pb-2 text-xl font-semibold leading-tight"
      >
        {children}
      </h2>
    ),
    h3: ({ children, id }) => (
      <h3 id={id} className="break-words text-lg font-semibold leading-snug">
        {children}
      </h3>
    ),
    h4: ({ children, id }) => (
      <h4 id={id} className="break-words text-base font-semibold leading-snug">
        {children}
      </h4>
    ),
    h5: ({ children, id }) => (
      <h5 id={id} className="break-words text-sm font-semibold leading-snug">
        {children}
      </h5>
    ),
    h6: ({ children, id }) => (
      <h6 id={id} className="break-words text-sm font-medium leading-snug">
        {children}
      </h6>
    ),
    p: ({ children }) => <p className="break-words leading-7">{children}</p>,
    ul: ({ children }) => <ul className="list-disc space-y-1 pl-6">{children}</ul>,
    ol: ({ children }) => <ol className="list-decimal space-y-1 pl-6">{children}</ol>,
    li: ({ children }) => <li className="break-words pl-1">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="border-l-2 border-border pl-4 text-muted-foreground">
        {children}
      </blockquote>
    ),
    a: ({ children, href }) => {
      const link = safeMarkdownLink(href ?? '');
      if (link.kind === 'external') {
        return (
          <a
            className="text-primary underline underline-offset-4"
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {children}
          </a>
        );
      }
      if (link.kind === 'fragment') {
        return (
          <a
            className="text-primary underline underline-offset-4"
            href={`#${link.id}`}
            onClick={(event) => {
              event.preventDefault();
              const preview = previewRef.current;
              const scrollContainer = preview?.closest<HTMLElement>(
                '[data-preview-scroll-container]'
              );
              const target = Array.from(preview?.querySelectorAll<HTMLElement>('[id]') ?? []).find(
                (element) => element.id === link.id
              );
              if (scrollContainer && target) {
                scrollContainer.scrollTop +=
                  target.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top;
              }
            }}
          >
            {children}
          </a>
        );
      }
      return <span className="text-muted-foreground">{children}</span>;
    },
    img: ({ alt }) => (
      <span
        role="img"
        aria-label={alt || 'Image omitted'}
        className="inline-flex max-w-full items-center rounded-md border border-border px-2 py-1 text-sm text-muted-foreground"
        data-markdown-image-placeholder
      >
        Image omitted: {alt || 'no description'}
      </span>
    ),
    table: ({ children }) => (
      <div className="max-w-full overflow-x-auto rounded-md border border-border">
        <table className="min-w-full border-collapse text-left text-sm">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-muted">{children}</thead>,
    th: ({ children }) => (
      <th className="border-b border-border px-3 py-2 font-semibold">{children}</th>
    ),
    td: ({ children }) => <td className="border-t border-border px-3 py-2">{children}</td>,
    pre: ({ children }) => {
      const code = Children.only(children);
      if (
        isValidElement<{
          className?: string;
          children?: ReactNode;
          'data-mermaid-ordinal'?: number | string;
        }>(code) &&
        code.props.className === 'language-mermaid' &&
        code.props['data-mermaid-ordinal'] !== undefined
      ) {
        const ordinal = Number(code.props['data-mermaid-ordinal']);
        const diagramSource = textOnly(code.props.children);
        return (
          <section
            data-testid={`markdown-mermaid-slot-${ordinal}`}
            data-mermaid-ordinal={ordinal}
            className="space-y-2 rounded-md border border-border p-3"
          >
            <p className="text-sm text-muted-foreground">
              Mermaid diagram preview will be available soon.
            </p>
            <pre className="max-w-full overflow-x-auto rounded-md bg-muted p-3 text-sm">
              <code>{diagramSource}</code>
            </pre>
          </section>
        );
      }

      return (
        <pre className="max-w-full overflow-x-auto rounded-md bg-muted p-3 text-sm">{children}</pre>
      );
    },
    code: ({ children }) => <code>{children}</code>,
    input: ({ checked }) => (
      <input type="checkbox" checked={checked === true} disabled readOnly aria-label="Task item" />
    ),
    hr: () => <hr className="border-border" />,
    br: () => <br />,
  };

  return (
    <div
      ref={previewRef}
      data-markdown-preview
      data-preview-theme={theme}
      className="min-w-0 max-w-full space-y-4 overflow-x-hidden break-words text-foreground"
    >
      <Markdown
        remarkPlugins={[markdownNodeBudgetPlugin, remarkGfm]}
        allowedElements={[
          'a',
          'blockquote',
          'br',
          'code',
          'del',
          'em',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'hr',
          'img',
          'input',
          'li',
          'ol',
          'p',
          'pre',
          'strong',
          'table',
          'tbody',
          'td',
          'th',
          'thead',
          'tr',
          'ul',
        ]}
        components={components}
        skipHtml
        urlTransform={markdownUrlTransform}
      >
        {source}
      </Markdown>
    </div>
  );
}

function markdownUrlTransform(raw: string, key: string): string | null {
  if (key === 'href') {
    const link = safeMarkdownLink(raw);
    if (link.kind === 'external') return link.href;
    if (link.kind === 'fragment') return `#${encodeURIComponent(link.id)}`;
  }
  return null;
}

function textOnly(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) => (typeof child === 'string' || typeof child === 'number' ? String(child) : ''))
    .join('');
}
