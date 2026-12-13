import { describe, expect, it } from 'vitest';
import { isSelfContainedRendererChunk } from '../../../../vite.mermaid-sandbox';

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
