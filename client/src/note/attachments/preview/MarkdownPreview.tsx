import {
  Children,
  Component,
  Suspense,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { previewFailures } from './attachmentPreviewPolicy';
import type { PreviewFailure } from './attachmentPreviewPolicy';
import { MermaidPreviewStatusRegion } from './MermaidPreviewStatus';
import { PreviewRendererErrorBoundary } from './PreviewRendererErrorBoundary';
import {
  isMarkdownNestingDepthExceeded,
  markdownNodeBudgetPlugin,
  safeMarkdownLink,
} from './markdownPreviewPolicy';
import { MAX_EMBEDDED_DIAGRAMS } from './mermaidPreviewPolicy';
import { getMermaidPreviewLazy, resetMermaidPreviewLazy } from './previewRendererImports';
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
      return <MarkdownUnavailable />;
    }

    return this.props.children;
  }
}

function MarkdownUnavailable() {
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

export function MarkdownPreview({ source, theme, identity, onFailure }: MarkdownPreviewProps) {
  const identityKey = JSON.stringify([
    identity.noteId,
    identity.fileId,
    identity.sessionEpoch,
    identity.ownerRevision,
    identity.requestGeneration,
  ]);

  if (isMarkdownNestingDepthExceeded(source)) {
    return (
      <MarkdownNestingFailure identityKey={identityKey} source={source} onFailure={onFailure} />
    );
  }

  return (
    <MarkdownErrorBoundary key={identityKey} onFailure={onFailure}>
      <MarkdownDocument
        key={JSON.stringify([identityKey, source, theme])}
        source={source}
        theme={theme}
        identity={identity}
      />
    </MarkdownErrorBoundary>
  );
}

function MarkdownNestingFailure({
  identityKey,
  source,
  onFailure,
}: {
  readonly identityKey: string;
  readonly source: string;
  readonly onFailure: (failure: PreviewFailure) => void;
}) {
  const lastReported = useRef<{ readonly identityKey: string; readonly source: string } | null>(
    null
  );

  useEffect(() => {
    const previous = lastReported.current;
    if (previous?.identityKey === identityKey && previous.source === source) return;
    lastReported.current = { identityKey, source };
    onFailure(previewFailures.invalidContent);
  }, [identityKey, onFailure, source]);

  return <MarkdownUnavailable />;
}

function MarkdownDocument({
  source,
  theme,
  identity,
}: {
  readonly source: string;
  readonly theme: 'light' | 'dark';
  readonly identity: PreviewIdentity;
}) {
  const previewRef = useRef<HTMLDivElement>(null);
  const queue = useMemo(() => new EmbeddedMermaidQueue(), []);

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
              const targetId = link.id.startsWith('user-content-')
                ? link.id
                : `user-content-${link.id}`;
              const target = Array.from(preview?.querySelectorAll<HTMLElement>('[id]') ?? []).find(
                (element) => element.id === targetId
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
          <EmbeddedMermaidSlot
            ordinal={ordinal}
            source={diagramSource}
            theme={theme}
            identity={identity}
            queue={queue}
          />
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
        remarkPlugins={[
          [markdownNodeBudgetPlugin, { onMermaidCount: queue.initialize }],
          remarkGfm,
        ]}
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

interface MermaidQueueSnapshot {
  readonly renderEnabled: boolean;
  readonly rendererStarted: boolean;
  readonly attempt: number;
}

interface MermaidQueueJob {
  readonly ordinal: number;
  readonly attempt: number;
}

const idleMermaidQueueSnapshot: MermaidQueueSnapshot = {
  renderEnabled: false,
  rendererStarted: false,
  attempt: 0,
};

/** A queue instance belongs to one mounted Markdown document and is never shared globally. */
class EmbeddedMermaidQueue {
  private readonly snapshots = new Map<number, MermaidQueueSnapshot>();
  private readonly listeners = new Map<number, Set<() => void>>();
  private readonly registered = new Set<number>();
  private pending: MermaidQueueJob[] = [];
  private active: MermaidQueueJob | null = null;
  private configured = false;

  readonly initialize = (count: number) => {
    if (this.configured) return;
    this.configured = true;
    this.pending = Array.from({ length: Math.min(count, MAX_EMBEDDED_DIAGRAMS) }, (_, ordinal) => ({
      ordinal,
      attempt: 0,
    }));
    this.pump();
  };

  readonly snapshot = (ordinal: number) => this.snapshots.get(ordinal) ?? idleMermaidQueueSnapshot;

  readonly subscribe = (ordinal: number, listener: () => void) => {
    const listeners = this.listeners.get(ordinal) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(ordinal, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(ordinal);
    };
  };

  readonly register = (ordinal: number) => {
    if (ordinal >= MAX_EMBEDDED_DIAGRAMS) return () => undefined;
    this.registered.add(ordinal);
    this.pump();
    return () => {
      this.registered.delete(ordinal);
      if (this.active?.ordinal === ordinal) {
        const interrupted = this.active;
        this.active = null;
        this.pending.unshift(interrupted);
        this.publish(ordinal, {
          renderEnabled: false,
          rendererStarted: false,
          attempt: interrupted.attempt,
        });
      }
    };
  };

  readonly settle = (ordinal: number, attempt: number) => {
    if (this.active?.ordinal !== ordinal || this.active.attempt !== attempt) return;
    this.active = null;
    this.publish(ordinal, { renderEnabled: false, rendererStarted: true, attempt });
    this.pump();
  };

  readonly retry = (ordinal: number) => {
    if (!this.registered.has(ordinal)) return;
    const attempt = this.snapshot(ordinal).attempt + 1;
    const job = { ordinal, attempt };
    this.pending.push(job);
    this.publish(ordinal, { renderEnabled: false, rendererStarted: false, attempt });
    this.pump();
  };

  private pump() {
    if (this.active !== null || this.pending.length === 0) return;
    const next = this.pending[0];
    if (!next || !this.registered.has(next.ordinal)) return;
    this.pending.shift();
    this.active = next;
    this.publish(next.ordinal, {
      renderEnabled: true,
      rendererStarted: true,
      attempt: next.attempt,
    });
  }

  private publish(ordinal: number, snapshot: MermaidQueueSnapshot) {
    const current = this.snapshots.get(ordinal);
    if (
      current?.attempt === snapshot.attempt &&
      current.renderEnabled === snapshot.renderEnabled &&
      current.rendererStarted === snapshot.rendererStarted
    ) {
      return;
    }
    this.snapshots.set(ordinal, snapshot);
    this.listeners.get(ordinal)?.forEach((listener) => listener());
  }
}

function EmbeddedMermaidSlot({
  ordinal,
  source,
  theme,
  identity,
  queue,
}: {
  readonly ordinal: number;
  readonly source: string;
  readonly theme: 'light' | 'dark';
  readonly identity: PreviewIdentity;
  readonly queue: EmbeddedMermaidQueue;
}) {
  const subscribe = useCallback(
    (listener: () => void) => queue.subscribe(ordinal, listener),
    [ordinal, queue]
  );
  const getSnapshot = useCallback(() => queue.snapshot(ordinal), [ordinal, queue]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => queue.register(ordinal), [ordinal, queue]);

  if (ordinal >= MAX_EMBEDDED_DIAGRAMS) {
    return (
      <section
        data-testid={`markdown-mermaid-slot-${ordinal}`}
        data-mermaid-ordinal={ordinal}
        className="space-y-2 rounded-md border border-border p-3"
      >
        <p className="text-sm text-muted-foreground">
          Only the first 20 Mermaid diagrams can be previewed. Download the original to view this
          diagram.
        </p>
        <pre className="max-w-full overflow-x-auto rounded-md bg-muted p-3 text-sm">
          <code>{source}</code>
        </pre>
      </section>
    );
  }

  return (
    <section
      data-testid={`markdown-mermaid-slot-${ordinal}`}
      data-mermaid-ordinal={ordinal}
      className="space-y-2 rounded-md border border-border p-3"
    >
      {snapshot.rendererStarted ? (
        <EmbeddedMermaidAttempt
          key={snapshot.attempt}
          ordinal={ordinal}
          source={source}
          theme={theme}
          identity={identity}
          renderEnabled={snapshot.renderEnabled}
          attempt={snapshot.attempt}
          queue={queue}
        />
      ) : (
        <MermaidPreviewStatusRegion status="waiting" message="Waiting to render diagram." />
      )}
    </section>
  );
}

function EmbeddedMermaidAttempt({
  ordinal,
  source,
  theme,
  identity,
  renderEnabled,
  attempt,
  queue,
}: {
  readonly ordinal: number;
  readonly source: string;
  readonly theme: 'light' | 'dark';
  readonly identity: PreviewIdentity;
  readonly renderEnabled: boolean;
  readonly attempt: number;
  readonly queue: EmbeddedMermaidQueue;
}) {
  const [LazyMermaidPreview] = useState(getMermaidPreviewLazy);

  return (
    <PreviewRendererErrorBoundary
      onError={() => {
        resetMermaidPreviewLazy(LazyMermaidPreview);
        queue.settle(ordinal, attempt);
      }}
      fallback={<EmbeddedMermaidImportFailure onRetry={() => queue.retry(ordinal)} />}
    >
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading diagram preview…</p>}
      >
        <LazyMermaidPreview
          source={source}
          theme={theme}
          identity={identity}
          renderEnabled={renderEnabled}
          retryToken={attempt}
          onRetryQueued={() => queue.retry(ordinal)}
          onSettled={() => queue.settle(ordinal, attempt)}
        />
      </Suspense>
    </PreviewRendererErrorBoundary>
  );
}

function EmbeddedMermaidImportFailure({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <MermaidPreviewStatusRegion
      status="failed"
      message={previewFailures.temporary.message}
      onRetry={onRetry}
    />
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
