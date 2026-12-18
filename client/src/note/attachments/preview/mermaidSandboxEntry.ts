import mermaid from 'mermaid';
import {
  isParentToSandboxMessage,
  type SandboxFailureKind,
  type SandboxReadyMessage,
  type SandboxToParentMessage,
} from './mermaidSandboxMessages';
import { MAX_MERMAID_SOURCE_UNITS, MermaidPreviewPolicyError } from './mermaidPreviewPolicy';
import { parseAndValidateMermaidSource } from './mermaidSandboxPolicy';

const maxDimension = 4096;
const root = document.getElementById('mermaid-root');

let activeChannel: string | null = null;
let activeGeneration: number | null = null;
let rendering = false;

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  maxTextSize: MAX_MERMAID_SOURCE_UNITS,
  maxEdges: 500,
  suppressErrorRendering: true,
});

function send(message: SandboxToParentMessage) {
  const parentOrigin = getParentOrigin();
  if (parentOrigin === null) return;
  window.parent.postMessage(message, parentOrigin);
}

function getParentOrigin(): string | null {
  const config = document.querySelector<HTMLElement>('[data-horizon-parent-origin]');
  const parentOrigin = config?.getAttribute('data-horizon-parent-origin');
  return parentOrigin ? parentOrigin : null;
}

function isSafeLocalReference(value: string): boolean {
  const references = value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi);
  for (const reference of references) {
    const target = (reference[1] ?? reference[2] ?? reference[3] ?? '').trim();
    if (!/^#[A-Za-z0-9_.:-]+$/.test(target)) return false;
  }
  return true;
}

function parseSafeSvg(svg: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const rootElement = parsed.documentElement;
  if (
    rootElement.localName.toLowerCase() !== 'svg' ||
    parsed.getElementsByTagName('parsererror').length > 0
  ) {
    return null;
  }

  const elements = [rootElement, ...Array.from(rootElement.querySelectorAll('*'))];
  for (const element of elements) {
    const tag = element.localName.toLowerCase();
    if (['a', 'embed', 'foreignobject', 'iframe', 'image', 'object', 'script'].includes(tag)) {
      return null;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.localName.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith('on') || name === 'src') return null;
      if ((name === 'href' || name.endsWith(':href')) && !/^#[A-Za-z0-9_.:-]+$/.test(value)) {
        return null;
      }
      if (!isSafeLocalReference(value)) return null;
    }
    if (tag === 'style' && /@import|@font-face/i.test(element.textContent ?? '')) {
      return null;
    }
    if (tag === 'style' && !isSafeLocalReference(element.textContent ?? '')) return null;
  }

  return rootElement as unknown as SVGSVGElement;
}

function getBoundedDimensions(svg: SVGSVGElement): { width: number; height: number } | null {
  const values = (svg.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null;
  const [, , rawWidth, rawHeight] = values;
  if (typeof rawWidth !== 'number' || typeof rawHeight !== 'number') return null;
  if (rawWidth <= 0 || rawHeight <= 0) return null;

  const scale = Math.min(1, maxDimension / rawWidth, maxDimension / rawHeight);
  if (scale < 1) {
    const width = Math.max(1, rawWidth * scale);
    const height = Math.max(1, rawHeight * scale);
    // Keep the full viewBox and map it into a bounded viewport so no SVG content is clipped.
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('style', 'width: 100%; height: auto; max-width: 100%;');
    return { width, height };
  }

  return {
    width: Math.max(1, Math.min(maxDimension, Math.ceil(rawWidth))),
    height: Math.max(1, Math.min(maxDimension, Math.ceil(rawHeight))),
  };
}

function sendFailure(requestId: string, reason: SandboxFailureKind) {
  if (activeChannel === null || activeGeneration === null) return;
  send({
    type: 'failed',
    channel: activeChannel,
    generation: activeGeneration,
    requestId,
    reason,
  });
}

export async function renderSanitizedMermaidDiagram(
  source: string,
  theme: 'light' | 'dark',
  requestId: string,
  liveRoot: HTMLElement
): Promise<{ width: number; height: number }> {
  document.documentElement.dataset.theme = theme;
  liveRoot.replaceChildren();
  await parseAndValidateMermaidSource(source, theme);

  const stagingContainer = document.createElement('div');
  const availableWidth = Math.max(
    liveRoot.clientWidth,
    document.documentElement.clientWidth,
    window.innerWidth,
    1
  );
  Object.assign(stagingContainer.style, {
    position: 'absolute',
    left: '-10000px',
    top: '0',
    width: `${availableWidth}px`,
    visibility: 'hidden',
  });
  stagingContainer.setAttribute('aria-hidden', 'true');
  document.body.append(stagingContainer);

  try {
    const result = await mermaid.render(`horizon-${requestId}`, source, stagingContainer);
    const parsedSvg = parseSafeSvg(result.svg);
    if (!parsedSvg) throw new MermaidPreviewPolicyError('restricted');

    const dimensions = getBoundedDimensions(parsedSvg);
    if (!dimensions) throw new MermaidPreviewPolicyError('invalid');

    liveRoot.replaceChildren(document.importNode(parsedSvg, true));
    return dimensions;
  } finally {
    stagingContainer.replaceChildren();
    stagingContainer.remove();
  }
}

async function renderDiagram(
  source: string,
  theme: 'light' | 'dark',
  requestId: string
): Promise<void> {
  if (!root || activeChannel === null || activeGeneration === null) {
    sendFailure(requestId, 'renderer');
    return;
  }
  if (rendering) {
    sendFailure(requestId, 'busy');
    return;
  }

  rendering = true;
  root.replaceChildren();
  try {
    const dimensions = await renderSanitizedMermaidDiagram(source, theme, requestId, root);
    send({
      type: 'rendered',
      channel: activeChannel,
      generation: activeGeneration,
      requestId,
      ...dimensions,
    });
  } catch (error) {
    const diagnostics = (
      window as Window & {
        __horizonMermaidStartupDiagnostics?: { caughtErrorConstructors?: string[] };
      }
    ).__horizonMermaidStartupDiagnostics;
    if (diagnostics && error instanceof Error) {
      diagnostics.caughtErrorConstructors?.push(error.constructor.name);
    }
    root.replaceChildren();
    sendFailure(
      requestId,
      error instanceof MermaidPreviewPolicyError ? error.failureKind : 'invalid'
    );
  } finally {
    rendering = false;
  }
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const parentOrigin = getParentOrigin();
  if (
    parentOrigin === null ||
    event.source !== window.parent ||
    event.origin !== parentOrigin ||
    !isParentToSandboxMessage(event.data)
  ) {
    return;
  }
  const message = event.data;

  if (message.type === 'ready') {
    if (
      activeChannel !== null &&
      (activeChannel !== message.channel || activeGeneration !== message.generation)
    ) {
      return;
    }
    activeChannel = message.channel;
    activeGeneration = message.generation;
    const ready: SandboxReadyMessage = {
      type: 'ready',
      channel: activeChannel,
      generation: activeGeneration,
    };
    send(ready);
    return;
  }

  if (
    activeChannel === null ||
    activeGeneration === null ||
    message.channel !== activeChannel ||
    message.generation !== activeGeneration
  ) {
    return;
  }
  void renderDiagram(message.source, message.theme, message.requestId);
});
