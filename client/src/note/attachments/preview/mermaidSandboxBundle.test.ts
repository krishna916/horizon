import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  isSelfContainedRendererChunk,
  mermaidSandboxPlugin,
} from '../../../../vite.mermaid-sandbox';
import { createSandboxDocument } from './mermaidSandbox';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
  JSDOM: new (
    html: string,
    options: { runScripts: 'outside-only'; url: string; pretendToBeVisual: boolean }
  ) => { window: Window & typeof globalThis & { close(): void } };
};

interface TestRendererChunk {
  type: 'chunk';
  code: string;
  isEntry: boolean;
  fileName: string;
  imports: string[];
  dynamicImports: string[];
}

function rendererChunk(overrides: Partial<TestRendererChunk> = {}): TestRendererChunk {
  return {
    type: 'chunk',
    code: '(() => {})();',
    isEntry: true,
    fileName: 'm.iife.js',
    imports: [],
    dynamicImports: [],
    ...overrides,
  };
}

describe('isSelfContainedRendererChunk', () => {
  it('accepts a Rolldown self-reference when the emitted code has no loader', () => {
    expect(isSelfContainedRendererChunk(rendererChunk({ dynamicImports: ['m.iife.js'] }))).toBe(
      true
    );
  });

  it('rejects any dynamic import target other than the emitted chunk itself', () => {
    expect(isSelfContainedRendererChunk(rendererChunk({ dynamicImports: ['diagram.js'] }))).toBe(
      false
    );
  });

  it('rejects static imports and non-entry chunks', () => {
    expect(isSelfContainedRendererChunk(rendererChunk({ imports: ['vendor.js'] }))).toBe(false);
    expect(isSelfContainedRendererChunk(rendererChunk({ isEntry: false }))).toBe(false);
  });

  it('rejects an output chunk without a usable filename', () => {
    expect(isSelfContainedRendererChunk(rendererChunk({ fileName: '' }))).toBe(false);
  });

  it('uses Rolldown metadata instead of scanning minified third-party code', () => {
    const code = 'class Parser{fetch(){return this.nextToken??=this.gullet.expandNextToken()}}';
    expect(
      isSelfContainedRendererChunk(rendererChunk({ code, dynamicImports: ['m.iife.js'] }))
    ).toBe(true);
  });
});

describe('generated Mermaid renderer bundle', () => {
  it('hashes the exact escaped script bytes when SubtleCrypto is unavailable', async () => {
    const script = `window.__sandboxText = '</script>';`;
    const escapedScript = script.replace(/<\/script/gi, '<\\/script');
    const parentOrigin = 'http://horizon.example';
    vi.stubGlobal('crypto', { subtle: undefined });

    try {
      const srcdoc = await createSandboxDocument(script, parentOrigin);
      const expectedHash = createHash('sha256').update(escapedScript, 'utf8').digest('base64');

      expect(srcdoc).toContain(`script-src 'sha256-${expectedHash}'`);
      expect(srcdoc).toContain(`<script>${escapedScript}</script>`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('evaluates offline and answers the sandbox ready handshake', async () => {
    const plugin = mermaidSandboxPlugin();
    const load = plugin.load;
    if (typeof load !== 'function') throw new Error('The sandbox plugin has no module loader.');

    const virtualModule = await load.call({} as never, '\0virtual:horizon-mermaid-sandbox');
    if (typeof virtualModule !== 'string') throw new Error('The renderer bundle was not emitted.');
    const match = virtualModule.match(/^export const rendererBundle = (.+);$/s);
    if (!match?.[1]) throw new Error('The renderer bundle module has an unexpected shape.');

    const rendererBundle = JSON.parse(match[1]) as string;
    const parentOrigin = 'https://horizon.example';
    const srcdoc = await createSandboxDocument(rendererBundle, parentOrigin);
    const dom = new JSDOM(srcdoc, {
      runScripts: 'outside-only',
      url: 'http://localhost/',
      pretendToBeVisual: true,
    });
    const scriptText = dom.window.document.querySelector('script')?.textContent ?? '';
    const policy =
      dom.window.document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute('content') ?? '';
    const expectedHash = createHash('sha256').update(scriptText, 'utf8').digest('base64');
    expect(policy).toContain(`script-src 'sha256-${expectedHash}'`);
    expect(
      dom.window.document
        .querySelector('[data-horizon-parent-origin]')
        ?.getAttribute('data-horizon-parent-origin')
    ).toBe(parentOrigin);

    const postMessage = vi.fn();
    Object.defineProperty(dom.window, 'postMessage', { configurable: true, value: postMessage });
    const runtimeErrors: string[] = [];
    dom.window.addEventListener('error', (event: ErrorEvent) => runtimeErrors.push(event.message));

    expect(() => dom.window.eval(scriptText)).not.toThrow();
    const ready = { type: 'ready', channel: 'offline-runtime', generation: 1 };
    dom.window.dispatchEvent(
      new dom.window.MessageEvent('message', {
        source: null,
        origin: parentOrigin,
        data: ready,
      })
    );
    expect(postMessage).not.toHaveBeenCalled();

    dom.window.dispatchEvent(
      new dom.window.MessageEvent('message', {
        source: dom.window.parent,
        origin: 'https://wrong-origin.invalid',
        data: ready,
      })
    );
    expect(postMessage).not.toHaveBeenCalled();

    dom.window.dispatchEvent(
      new dom.window.MessageEvent('message', {
        source: dom.window.parent,
        origin: parentOrigin,
        data: ready,
      })
    );

    expect(runtimeErrors).toEqual([]);
    expect(postMessage).toHaveBeenCalledWith(ready, parentOrigin);
    dom.window.close();
  });
});
