// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import mermaid from 'mermaid';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSanitizedMermaidDiagram } from './mermaidSandboxEntry';
import { createMermaidSandbox } from './mermaidSandbox';

vi.mock('virtual:horizon-mermaid-sandbox', () => ({ rendererBundle: '(() => {})();' }));

const activeFrames: HTMLIFrameElement[] = [];

function createFrame(channel = 'test-channel', generation = 3) {
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  activeFrames.push(iframe);
  const handle = createMermaidSandbox(iframe, { channel, generation });
  return { iframe, handle, channel, generation };
}

function dispatchFromFrame(iframe: HTMLIFrameElement, data: unknown, origin = 'null') {
  window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow, origin }));
}

async function waitForSrcdoc(iframe: HTMLIFrameElement) {
  await waitFor(() => expect(iframe.srcdoc).toContain('Content-Security-Policy'));
}

afterEach(() => {
  for (const iframe of activeFrames.splice(0)) iframe.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('Mermaid sandbox lifecycle', () => {
  it('uses an opaque scripts-only frame and never interpolates user source into trusted markup', async () => {
    const { iframe, handle, channel, generation } = createFrame();
    const postMessage = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
    await waitForSrcdoc(iframe);

    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.hasAttribute('allow')).toBe(false);
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.referrerPolicy).toBe('no-referrer');
    expect(iframe.srcdoc).toContain("default-src 'none'");
    expect(iframe.srcdoc).toContain("connect-src 'none'");
    expect(iframe.srcdoc).toContain("frame-src 'none'");
    expect(iframe.srcdoc).toContain('background-color: oklch(1 0 0)');
    expect(iframe.srcdoc).toContain('background-color: oklch(0.145 0 0)');
    expect(iframe.srcdoc).toContain('html[data-theme="dark"] body');

    dispatchFromFrame(iframe, { type: 'ready', channel, generation });
    const hostileSource = '</script><script>parent.document.body.dataset.pwned="true"</script>';
    let renderPromise: ReturnType<typeof handle.render> | undefined;
    await act(async () => {
      renderPromise = handle.render(hostileSource, 'light', 'request-1');
    });
    await waitFor(() =>
      expect(
        postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'render')
      ).toBe(true)
    );

    const renderMessage = postMessage.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .find((message) => message.type === 'render');
    expect(renderMessage).toMatchObject({ type: 'render', source: hostileSource, theme: 'light' });
    expect(iframe.srcdoc).not.toContain(hostileSource);
    expect(iframe.srcdoc).not.toContain('parent.document');

    dispatchFromFrame(iframe, {
      type: 'rendered',
      channel,
      generation,
      requestId: 'request-1',
      width: 240,
      height: 120,
    });
    await expect(renderPromise).resolves.toEqual({ kind: 'ready', width: 240, height: 120 });
    handle.dispose();
  });

  it('ignores wrong source, identity, request, schema, dimensions, and duplicate messages', async () => {
    const { iframe, handle, channel, generation } = createFrame('right-channel', 11);
    const postMessage = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
    dispatchFromFrame(iframe, { type: 'ready', channel, generation });

    let settled = false;
    let renderPromise: ReturnType<typeof handle.render> | undefined;
    await act(async () => {
      renderPromise = handle.render('flowchart TD\nA --> B', 'dark', 'expected-request');
    });
    await waitFor(() =>
      expect(
        postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'render')
      ).toBe(true)
    );
    void renderPromise?.then(() => {
      settled = true;
    });

    const response = {
      type: 'rendered',
      channel,
      generation,
      requestId: 'expected-request',
      width: 240,
      height: 120,
    };
    const invalidResponses = [
      { source: window, data: response, origin: 'null' },
      {
        source: iframe.contentWindow,
        data: response,
        origin: 'https://wrong-origin.invalid',
      },
      {
        source: iframe.contentWindow,
        data: { ...response, channel: 'wrong-channel' },
        origin: 'null',
      },
      {
        source: iframe.contentWindow,
        data: { ...response, generation: generation + 1 },
        origin: 'null',
      },
      {
        source: iframe.contentWindow,
        data: { ...response, requestId: 'wrong-request' },
        origin: 'null',
      },
      { source: iframe.contentWindow, data: { ...response, width: 4097 }, origin: 'null' },
      { source: iframe.contentWindow, data: { ...response, extra: true }, origin: 'null' },
      { source: iframe.contentWindow, data: { ...response, type: 'unrecognized' }, origin: 'null' },
    ];
    for (const invalid of invalidResponses) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: invalid.data,
          source: invalid.source,
          origin: invalid.origin,
        })
      );
    }
    await act(async () => Promise.resolve());
    expect(settled).toBe(false);

    dispatchFromFrame(iframe, response);
    await expect(renderPromise).resolves.toEqual({ kind: 'ready', width: 240, height: 120 });
    dispatchFromFrame(iframe, response);
    await act(async () => Promise.resolve());
    expect(settled).toBe(true);
    handle.dispose();
  });

  it('settles pending work on idempotent dispose and removes listeners and frame content', async () => {
    const { iframe, handle, channel, generation } = createFrame();
    const removeWindowListener = vi.spyOn(window, 'removeEventListener');
    const removeFrameListener = vi.spyOn(iframe, 'removeEventListener');
    const postMessage = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
    dispatchFromFrame(iframe, { type: 'ready', channel, generation });

    let renderPromise: ReturnType<typeof handle.render> | undefined;
    await act(async () => {
      renderPromise = handle.render('flowchart TD\nA --> B', 'light', 'pending-request');
    });
    await waitFor(() =>
      expect(
        postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'render')
      ).toBe(true)
    );

    handle.dispose();
    handle.dispose();

    await expect(renderPromise).resolves.toEqual({
      kind: 'failure',
      failureKind: 'unavailable',
    });
    expect(iframe.srcdoc).toBe('');
    expect(removeWindowListener).toHaveBeenCalledWith('message', expect.any(Function));
    expect(removeFrameListener).toHaveBeenCalledWith('load', expect.any(Function));

    const callsAfterDispose = postMessage.mock.calls.length;
    dispatchFromFrame(iframe, { type: 'ready', channel, generation });
    expect(postMessage).toHaveBeenCalledTimes(callsAfterDispose);
  });
});

describe('renderSanitizedMermaidDiagram', () => {
  it('renders into an attached hidden staging container and mounts only the parsed safe SVG', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let stagingContainer: HTMLElement | undefined;
    const renderer = vi
      .spyOn(mermaid, 'render')
      .mockImplementation(async (_id, _source, target) => {
        if (!(target instanceof HTMLDivElement)) {
          throw new Error('Mermaid must render into a staging div.');
        }
        expect(target).not.toBe(root);
        expect(target.isConnected).toBe(true);
        expect(target.parentElement).toBe(document.body);
        expect(target.style.position).toBe('absolute');
        expect(target.style.left).toBe('-10000px');
        expect(target.style.visibility).toBe('hidden');
        expect(target.style.contain).toBe('');
        expect(Number.parseFloat(target.style.width)).toBeGreaterThan(0);
        expect(document.documentElement.dataset.theme).toBe('dark');
        expect(root.childElementCount).toBe(0);
        stagingContainer = target;
        return {
          svg: '<svg viewBox="0 0 240 120"><path d="M0 0" /></svg>',
          bindFunctions: undefined,
          diagramType: 'flowchart-v2',
        };
      });

    await renderSanitizedMermaidDiagram('flowchart TD\nA --> B', 'dark', 'safe-render', root);

    expect(renderer).toHaveBeenCalledOnce();
    expect(stagingContainer?.isConnected).toBe(false);
    expect(stagingContainer?.childElementCount).toBe(0);
    expect(root.querySelector('svg')).not.toBeNull();
    expect(root.querySelector('path')).not.toBeNull();
  });

  it('preserves SVG text nodes, whitespace and xml:space through the safety parser', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    vi.spyOn(mermaid, 'render').mockResolvedValue({
      svg: '<svg viewBox="0 0 240 120"><g class="node"><text xml:space="preserve"><tspan>Markdown</tspan> <tspan>rendered</tspan></text></g></svg>',
      bindFunctions: undefined,
      diagramType: 'flowchart-v2',
    });

    await renderSanitizedMermaidDiagram('flowchart TD\nA --> B', 'light', 'preserved-label', root);

    const text = root.querySelector('text');
    expect(text?.textContent).toBe('Markdown rendered');
    expect(text?.getAttribute('xml:space')).toBe('preserve');
    expect(text?.querySelectorAll('tspan')).toHaveLength(2);
  });

  it.each([
    [5_000, 1_000, 4_096, 819.2],
    [1_000, 5_000, 819.2, 4_096],
  ])(
    'scales oversized SVG content to the bounded viewBox viewport',
    async (rawWidth, rawHeight, width, height) => {
      const root = document.createElement('div');
      document.body.append(root);
      vi.spyOn(mermaid, 'render').mockResolvedValue({
        svg: `<svg viewBox="0 0 ${rawWidth} ${rawHeight}" style="max-width: ${rawWidth}px; height: auto;"><path d="M0 0 L${rawWidth} ${rawHeight}" /></svg>`,
        bindFunctions: undefined,
        diagramType: 'flowchart-v2',
      });

      await expect(
        renderSanitizedMermaidDiagram('flowchart TD\nA --> B', 'light', 'scaled-render', root)
      ).resolves.toEqual({ width, height });

      const svg = root.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('viewBox')).toBe(`0 0 ${rawWidth} ${rawHeight}`);
      expect(svg?.getAttribute('width')).toBe(String(width));
      expect(svg?.getAttribute('height')).toBe(String(height));
      expect(svg?.getAttribute('style')).toBe('width: 100%; height: auto; max-width: 100%;');
      expect(width).toBeLessThanOrEqual(4_096);
      expect(height).toBeLessThanOrEqual(4_096);
    }
  );

  it('does not mount rejected SVG and rejects source restrictions before invoking Mermaid', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const renderer = vi.spyOn(mermaid, 'render');

    await expect(
      renderSanitizedMermaidDiagram(
        'flowchart TD\nA --> B\nclick A "https://example.invalid"',
        'light',
        'blocked-render',
        root
      )
    ).rejects.toThrow();
    expect(renderer).not.toHaveBeenCalled();

    renderer.mockResolvedValue({
      svg: '<svg viewBox="0 0 240 120"><script>parent.document.body.dataset.pwned="true"</script></svg>',
      bindFunctions: undefined,
      diagramType: 'flowchart-v2',
    });
    await expect(
      renderSanitizedMermaidDiagram('flowchart TD\nA --> B', 'light', 'unsafe-svg', root)
    ).rejects.toThrow();
    expect(root.querySelector('script, svg')).toBeNull();
  });

  it('removes the hidden staging container when Mermaid rendering throws', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    let stagingContainer: HTMLDivElement | undefined;
    vi.spyOn(mermaid, 'render').mockImplementation(async (_id, _source, target) => {
      if (!(target instanceof HTMLDivElement)) {
        throw new Error('Mermaid must render into a staging div.');
      }
      stagingContainer = target;
      throw new Error('Synthetic renderer failure.');
    });

    await expect(
      renderSanitizedMermaidDiagram('flowchart TD\nA --> B', 'light', 'throwing-render', root)
    ).rejects.toThrow('Synthetic renderer failure.');

    expect(stagingContainer?.isConnected).toBe(false);
    expect(stagingContainer?.childElementCount).toBe(0);
    expect(root.childElementCount).toBe(0);
  });
});
