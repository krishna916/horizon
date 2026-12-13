import mermaid from 'mermaid';
import {
  isParentToSandboxMessage,
  type SandboxFailureKind,
  type SandboxReadyMessage,
  type SandboxToParentMessage,
} from './mermaidSandboxMessages';

const maxSourceLength = 50_000;
const maxDimension = 4096;
const root = document.getElementById('mermaid-root');

let activeChannel: string | null = null;
let activeGeneration: number | null = null;
let rendering = false;

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  maxTextSize: maxSourceLength,
  maxEdges: 500,
});

function send(message: SandboxToParentMessage) {
  window.parent.postMessage(message, '*');
}

function isRestrictedSource(source: string): boolean {
  return (
    source.length > maxSourceLength ||
    /%%\s*\{/i.test(source) ||
    /^\s*---\s*$/m.test(source) ||
    /^\s*click\b/im.test(source) ||
    /(?:https?:\/\/|\/\/[^\s]+|\b(?:javascript|data|file|mailto):|url\s*\()/i.test(source)
  );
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
  if (isRestrictedSource(source)) {
    root.replaceChildren();
    sendFailure(requestId, 'restricted');
    return;
  }

  rendering = true;
  root.replaceChildren();
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      maxTextSize: maxSourceLength,
      maxEdges: 500,
      theme: theme === 'dark' ? 'dark' : 'default',
    });
    const result = await mermaid.render(`horizon-${requestId}`, source, root);
    const parsedSvg = parseSafeSvg(result.svg);
    if (!parsedSvg) {
      root.replaceChildren();
      sendFailure(requestId, 'restricted');
      return;
    }
    const dimensions = getBoundedDimensions(parsedSvg);
    if (!dimensions) {
      root.replaceChildren();
      sendFailure(requestId, 'invalid');
      return;
    }

    root.replaceChildren(document.importNode(parsedSvg, true));
    send({
      type: 'rendered',
      channel: activeChannel,
      generation: activeGeneration,
      requestId,
      ...dimensions,
    });
  } catch {
    root.replaceChildren();
    sendFailure(requestId, 'invalid');
  } finally {
    rendering = false;
  }
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== window.parent || !isParentToSandboxMessage(event.data)) return;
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
