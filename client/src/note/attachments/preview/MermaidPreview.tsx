import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { MermaidPreviewPolicyError, validateMermaidSource } from './mermaidPreviewPolicy';
import { createMermaidSandbox } from './mermaidSandbox';
import type { PreviewIdentity } from './useAttachmentPreview';

export interface MermaidPreviewProps {
  readonly source: string;
  readonly theme: 'light' | 'dark';
  readonly identity: PreviewIdentity;
  readonly renderEnabled: boolean;
  readonly onSettled: () => void;
  readonly retryToken?: number;
  readonly onRetryQueued?: () => void;
}

type MermaidPreviewState =
  | { readonly status: 'waiting' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly height: number }
  | { readonly status: 'failed'; readonly retryable: boolean };

interface StoredMermaidPreviewState {
  readonly key: string;
  readonly value: MermaidPreviewState;
}

const deterministicFailureMessage =
  'This diagram could not be previewed. Download the original to open it.';
const transientFailureMessage = 'Preview is temporarily unavailable. Try again.';

let nextGeneration = 0;

function isSourceRestricted(source: string): boolean {
  try {
    validateMermaidSource(source);
    return false;
  } catch {
    return true;
  }
}

export function MermaidPreview({
  source,
  theme,
  identity,
  renderEnabled,
  onSettled,
  retryToken,
  onRetryQueued,
}: MermaidPreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const sandboxRef = useRef<ReturnType<typeof createMermaidSandbox> | null>(null);
  const onSettledRef = useRef(onSettled);
  const [attempt, setAttempt] = useState(0);
  const [storedState, setStoredState] = useState<StoredMermaidPreviewState>({
    key: '',
    value: { status: 'waiting' },
  });
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const activeAttempt = retryToken ?? attempt;
  const { noteId, fileId, sessionEpoch, ownerRevision, requestGeneration } = identity;
  const renderKey = JSON.stringify([
    noteId,
    fileId,
    sessionEpoch,
    ownerRevision,
    requestGeneration,
    source,
    theme,
    activeAttempt,
  ]);
  const sourceIsRestricted = isSourceRestricted(source);
  let state: MermaidPreviewState;
  if (storedState.key === renderKey) {
    state = storedState.value;
  } else if (!renderEnabled) {
    state = { status: 'waiting' };
  } else if (sourceIsRestricted) {
    state = { status: 'failed', retryable: false };
  } else {
    state = { status: 'loading' };
  }

  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  useEffect(() => {
    if (!renderEnabled) return;

    let active = true;
    let didSettle = false;
    let didComplete = false;
    let failureTimer: number | undefined;
    const settle = () => {
      if (!active || didSettle) return;
      didSettle = true;
      onSettledRef.current();
    };

    if (sourceIsRestricted) {
      didComplete = true;
      setStoredState({ key: renderKey, value: { status: 'failed', retryable: false } });
      settle();
      return () => {
        active = false;
      };
    }

    const iframe = iframeRef.current;
    if (!iframe) {
      failureTimer = window.setTimeout(() => {
        if (!active) return;
        setStoredState({ key: renderKey, value: { status: 'failed', retryable: true } });
        settle();
      }, 0);
      return () => {
        active = false;
      };
    }

    let sandbox: ReturnType<typeof createMermaidSandbox> | undefined;
    try {
      const generation = ++nextGeneration;
      sandbox = createMermaidSandbox(iframe, {
        channel: `horizon-mermaid-${generation}`,
        generation,
      });
      sandboxRef.current = sandbox;

      void sandbox
        .render(source, theme, `diagram-${generation}`)
        .then((result) => {
          if (!active) return;
          didComplete = true;
          if (result.kind === 'ready') {
            setStoredState({ key: renderKey, value: { status: 'ready', height: result.height } });
          } else if (result.failureKind === 'unavailable') {
            sandbox?.dispose();
            if (sandboxRef.current === sandbox) sandboxRef.current = null;
            setStoredState({ key: renderKey, value: { status: 'failed', retryable: true } });
          } else {
            sandbox?.dispose();
            if (sandboxRef.current === sandbox) sandboxRef.current = null;
            setStoredState({ key: renderKey, value: { status: 'failed', retryable: false } });
          }
          settle();
        })
        .catch(() => {
          if (!active) return;
          didComplete = true;
          sandbox?.dispose();
          if (sandboxRef.current === sandbox) sandboxRef.current = null;
          setStoredState({ key: renderKey, value: { status: 'failed', retryable: true } });
          settle();
        });
    } catch (error) {
      if (active) {
        failureTimer = window.setTimeout(() => {
          if (!active) return;
          didComplete = true;
          setStoredState({
            key: renderKey,
            value: {
              status: 'failed',
              retryable: !(error instanceof MermaidPreviewPolicyError),
            },
          });
          settle();
        }, 0);
      }
    }

    return () => {
      active = false;
      if (failureTimer !== undefined) window.clearTimeout(failureTimer);
      if (!didComplete && sandbox) {
        if (sandboxRef.current === sandbox) sandboxRef.current = null;
        sandbox.dispose();
      }
    };
  }, [
    activeAttempt,
    fileId,
    noteId,
    ownerRevision,
    renderEnabled,
    requestGeneration,
    renderKey,
    sourceIsRestricted,
    sessionEpoch,
    source,
    theme,
  ]);

  useEffect(
    () => () => {
      const sandbox = sandboxRef.current;
      sandboxRef.current = null;
      sandbox?.dispose();
    },
    [renderKey]
  );

  async function copySource() {
    setCopyState('idle');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable.');
      await navigator.clipboard.writeText(source);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  function retry() {
    setCopyState('idle');
    if (onRetryQueued) {
      onRetryQueued();
    } else {
      setAttempt((current) => current + 1);
    }
  }

  const statusText =
    state.status === 'waiting'
      ? 'Waiting to render diagram.'
      : state.status === 'loading'
        ? 'Rendering diagram…'
        : state.status === 'ready'
          ? 'Mermaid diagram ready.'
          : state.retryable
            ? transientFailureMessage
            : deterministicFailureMessage;

  return (
    <section className="flex min-h-64 flex-col gap-4">
      {state.status === 'failed' ? (
        <div
          role={state.retryable ? 'status' : 'alert'}
          aria-live={state.retryable ? 'polite' : 'assertive'}
          data-state="failed"
          className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
        >
          <p className="text-sm leading-6 text-muted-foreground">{statusText}</p>
          {state.retryable && (
            <Button type="button" variant="outline" onClick={retry}>
              Retry preview
            </Button>
          )}
        </div>
      ) : (
        <div
          role="status"
          aria-live="polite"
          data-state={state.status}
          className="relative flex min-h-64 flex-col gap-3"
        >
          <p className="text-sm text-muted-foreground">{statusText}</p>
          <iframe
            ref={iframeRef}
            title="Mermaid diagram preview"
            tabIndex={-1}
            aria-hidden={state.status !== 'ready'}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="w-full rounded-md border border-border bg-background"
            style={{
              height: state.status === 'ready' ? `${state.height}px` : '16rem',
              position: state.status === 'ready' ? 'static' : 'absolute',
              visibility: state.status === 'ready' ? 'visible' : 'hidden',
            }}
          />
        </div>
      )}

      <div className="flex flex-col items-start gap-2">
        <Button type="button" variant="outline" onClick={() => void copySource()}>
          Copy source
        </Button>
        {copyState === 'copied' && (
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            Source copied.
          </p>
        )}
        {copyState === 'failed' && (
          <p role="alert" aria-live="assertive" className="text-sm text-destructive">
            Could not copy source. Download the original to access it.
          </p>
        )}
      </div>
    </section>
  );
}
