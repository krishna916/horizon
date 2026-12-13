import type { DiagramResult } from '../../src/note/attachments/preview/mermaidSandbox';

const channel = 'mermaid-preview-security-e2e';
const generation = 1;
const frame = document.querySelector<HTMLIFrameElement>('[data-testid="mermaid-frame"]');
const source = document.querySelector<HTMLTextAreaElement>('[data-testid="mermaid-source"]');
const theme = document.querySelector<HTMLSelectElement>('[data-testid="mermaid-theme"]');
const renderButton = document.querySelector<HTMLButtonElement>('[data-testid="render-mermaid"]');
const renderState = document.querySelector<HTMLOutputElement>('[data-testid="render-state"]');

if (!frame || !source || !theme || !renderButton || !renderState) {
  throw new Error('The Mermaid preview harness is incomplete.');
}

window.addEventListener(
  'message',
  (event) => {
    if (
      document.documentElement.dataset.holdFrameMessages === 'true' &&
      event.source === frame.contentWindow
    ) {
      event.stopImmediatePropagation();
    }
  },
  true
);

let requestSequence = 0;
let disposeSandbox = () => {};
let pageIsLeaving = false;
let renderPreview:
  | ((source: string, theme: 'light' | 'dark', requestId: string) => Promise<DiagramResult>)
  | undefined;

renderButton.disabled = true;

function showStartupError(code: 'module-load' | 'runtime-startup') {
  renderState.dataset.state = 'error';
  renderState.dataset.errorCode = code;
  renderState.textContent =
    code === 'module-load'
      ? 'Renderer module could not load.'
      : 'Renderer sandbox could not start.';
  renderButton.disabled = true;
}

function getTheme() {
  return theme.value === 'dark' ? 'dark' : 'light';
}

async function initializeSandbox() {
  let createMermaidSandbox: typeof import('../../src/note/attachments/preview/mermaidSandbox').createMermaidSandbox;
  try {
    if (new URLSearchParams(window.location.search).has('fail-renderer-module')) {
      throw new Error('Injected renderer module failure.');
    }
    ({ createMermaidSandbox } = await import('../../src/note/attachments/preview/mermaidSandbox'));
  } catch {
    if (!pageIsLeaving) showStartupError('module-load');
    return;
  }

  if (pageIsLeaving) return;

  try {
    if (new URLSearchParams(window.location.search).has('fail-renderer-startup')) {
      throw new Error('Injected renderer startup failure.');
    }
    const sandbox = createMermaidSandbox(frame, { generation, channel });
    disposeSandbox = () => sandbox.dispose();
    renderPreview = sandbox.render;
    const initialResult = await renderPreview(source.value, getTheme(), 'startup-render');
    if (pageIsLeaving) return;
    if (initialResult.kind !== 'ready') {
      showStartupError('runtime-startup');
      return;
    }

    renderState.dataset.state = 'ready';
    renderState.textContent = 'Sandbox ready';
    renderButton.disabled = false;
  } catch {
    if (!pageIsLeaving) showStartupError('runtime-startup');
  }
}

void initializeSandbox();

renderButton.addEventListener('click', async () => {
  if (renderButton.disabled) return;
  const requestId = `diagram-${++requestSequence}`;
  renderState.dataset.requestId = requestId;
  renderState.dataset.state = 'rendering';
  renderState.textContent = 'Rendering diagram';

  let result: DiagramResult;
  try {
    if (!renderPreview) throw new Error('Mermaid renderer is unavailable.');
    result = await renderPreview(source.value, getTheme(), requestId);
  } catch {
    renderState.dataset.state = 'error';
    renderState.dataset.errorCode = 'runtime-render';
    renderState.textContent = 'Renderer could not complete the preview.';
    renderButton.disabled = true;
    return;
  }

  if (result.kind === 'failure' && result.failureKind === 'unavailable') {
    renderState.dataset.state = 'error';
    renderState.dataset.errorCode = 'runtime-render';
    renderState.textContent = 'Renderer could not complete the preview.';
    renderButton.disabled = true;
    return;
  }

  renderState.dataset.state = 'settled';
  renderState.textContent =
    result.kind === 'ready' ? 'Render complete' : `Render failed (${result.failureKind})`;
});

window.addEventListener(
  'pagehide',
  () => {
    pageIsLeaving = true;
    disposeSandbox();
  },
  { once: true }
);
