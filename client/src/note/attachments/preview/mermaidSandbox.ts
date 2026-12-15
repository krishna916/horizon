import { rendererBundle } from 'virtual:horizon-mermaid-sandbox';
import {
  isParentToSandboxMessage,
  isSandboxToParentMessage,
  type SandboxFailureKind,
  type SandboxRenderedMessage,
} from './mermaidSandboxMessages';

const readyTimeoutMs = 10_000;
const renderTimeoutMs = 20_000;
const maxDimension = 4096;

export interface SandboxOptions {
  channel: string;
  generation: number;
}

export type DiagramResult =
  | { kind: 'ready'; width: number; height: number }
  | { kind: 'failure'; failureKind: SandboxFailureKind | 'unavailable' };

export interface SandboxHandle {
  render(source: string, theme: 'light' | 'dark', requestId: string): Promise<DiagramResult>;
  dispose(): void;
}

interface PendingRender {
  resolve(result: DiagramResult): void;
  timer: number;
}

function escapeScriptEndTags(source: string): string {
  return source.replace(/<\/script/gi, '<\\/script');
}

function escapeHtmlAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function createSandboxDocument(bundle: string, parentOrigin: string): Promise<string> {
  const trustedScript = escapeScriptEndTags(bundle);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trustedScript));
  const hash = bytesToBase64(new Uint8Array(digest));
  const contentSecurityPolicy = [
    "default-src 'none'",
    `script-src 'sha256-${hash}'`,
    "style-src 'unsafe-inline'",
    "connect-src 'none'",
    "img-src 'none'",
    "font-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(contentSecurityPolicy)}">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>html, body { margin: 0; min-height: 100%; background-color: oklch(1 0 0); color-scheme: light; } html[data-theme="dark"], html[data-theme="dark"] body { background-color: oklch(0.145 0 0); color-scheme: dark; } #mermaid-root { overflow: auto; } svg { display: block; max-width: 100%; height: auto; }</style>
  </head>
  <body>
    <div data-horizon-parent-origin="${escapeHtmlAttribute(parentOrigin)}" hidden></div>
    <div id="mermaid-root" aria-live="polite"></div>
    <script>${trustedScript}</script>
  </body>
</html>`;
}

function isBoundedDimension(value: number): boolean {
  return Number.isFinite(value) && value >= 1 && value <= maxDimension;
}

export function createMermaidSandbox(
  iframe: HTMLIFrameElement,
  options: SandboxOptions
): SandboxHandle {
  const { channel, generation } = options;
  if (!isParentToSandboxMessage({ type: 'ready', channel, generation }) || !iframe.isConnected) {
    throw new Error('A connected Mermaid sandbox frame and valid identity are required.');
  }

  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.referrerPolicy = 'no-referrer';

  let disposed = false;
  let ready = false;
  let startupFailed = false;
  let readyPromise: Promise<void> | undefined;
  let resolveReady: (() => void) | undefined;
  const pendingRenders = new Map<string, PendingRender>();

  const clearPending = (requestId: string, result: DiagramResult) => {
    const pending = pendingRenders.get(requestId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingRenders.delete(requestId);
    pending.resolve(result);
  };

  const onLoad = () => {
    if (disposed) return;
    iframe.contentWindow?.postMessage({ type: 'ready', channel, generation }, '*'); // NOSONAR: Opaque sandbox origins cannot be targeted with a specific origin.
  };

  const onMessage = (event: MessageEvent<unknown>) => {
    if (disposed || event.source !== iframe.contentWindow || event.origin !== 'null') return;
    if (!isSandboxToParentMessage(event.data)) return;

    const message = event.data;
    if (message.channel !== channel || message.generation !== generation) return;
    if (message.type === 'ready') {
      ready = true;
      resolveReady?.();
      return;
    }

    const pending = pendingRenders.get(message.requestId);
    if (!pending) return;
    if (message.type === 'failed') {
      clearPending(message.requestId, { kind: 'failure', failureKind: message.reason });
      return;
    }

    const rendered: SandboxRenderedMessage = message;
    if (!isBoundedDimension(rendered.width) || !isBoundedDimension(rendered.height)) return;
    clearPending(message.requestId, {
      kind: 'ready',
      width: rendered.width,
      height: rendered.height,
    });
  };

  window.addEventListener('message', onMessage);
  iframe.addEventListener('load', onLoad);

  void createSandboxDocument(rendererBundle, window.location.origin)
    .then((srcdoc) => {
      if (!disposed) iframe.srcdoc = srcdoc;
    })
    .catch(() => {
      startupFailed = true;
      resolveReady?.();
      for (const requestId of pendingRenders.keys()) {
        clearPending(requestId, { kind: 'failure', failureKind: 'unavailable' });
      }
    });

  const waitUntilReady = async (): Promise<boolean> => {
    if (ready) return true;
    if (disposed || startupFailed) return false;
    readyPromise ??= new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let timeout = 0;
    const timedOut = new Promise<false>((resolve) => {
      timeout = window.setTimeout(() => resolve(false), readyTimeoutMs);
    });
    const didBecomeReady = readyPromise.then(() => true as const);
    const result = await Promise.race([didBecomeReady, timedOut]);
    window.clearTimeout(timeout);
    return result && ready && !disposed;
  };

  const render = async (
    source: string,
    theme: 'light' | 'dark',
    requestId: string
  ): Promise<DiagramResult> => {
    if (disposed) return { kind: 'failure', failureKind: 'unavailable' };
    if (pendingRenders.size > 0) return { kind: 'failure', failureKind: 'busy' };
    const message = { type: 'render', channel, generation, requestId, source, theme };
    if (!isParentToSandboxMessage(message)) {
      return { kind: 'failure', failureKind: 'invalid' };
    }
    if (!(await waitUntilReady())) return { kind: 'failure', failureKind: 'unavailable' };

    const frameWindow = iframe.contentWindow;
    if (!frameWindow) return { kind: 'failure', failureKind: 'unavailable' };

    return new Promise<DiagramResult>((resolve) => {
      const timer = window.setTimeout(() => {
        clearPending(requestId, { kind: 'failure', failureKind: 'unavailable' });
      }, renderTimeoutMs);
      pendingRenders.set(requestId, { resolve, timer });
      try {
        frameWindow.postMessage(message, '*'); // NOSONAR: Opaque sandbox origins cannot be targeted with a specific origin.
      } catch {
        clearPending(requestId, { kind: 'failure', failureKind: 'unavailable' });
      }
    });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('message', onMessage);
    iframe.removeEventListener('load', onLoad);
    for (const requestId of [...pendingRenders.keys()]) {
      clearPending(requestId, { kind: 'failure', failureKind: 'unavailable' });
    }
    iframe.srcdoc = '';
  };

  return { render, dispose };
}
