import { describe, expect, it } from 'vitest';
import {
  MAX_MARKDOWN_NODES,
  markdownNodeBudgetPlugin,
  safeMarkdownLink,
} from './markdownPreviewPolicy';

function applyNodeBudget(tree: unknown) {
  const transformer = markdownNodeBudgetPlugin() as (tree: unknown) => void;
  transformer(tree);
}

function makeFlatTreeWithNodes(nodeCount: number) {
  return {
    type: 'root',
    children: Array.from({ length: nodeCount - 1 }, () => ({ type: 'text', value: 'x' })),
  };
}

describe('markdownPreviewPolicy', () => {
  it('uses the approved 20,000 syntax-node budget', () => {
    expect(MAX_MARKDOWN_NODES).toBe(20_000);
  });

  it('accepts a syntax tree at exactly the inclusive node budget', () => {
    expect(() => applyNodeBudget(makeFlatTreeWithNodes(MAX_MARKDOWN_NODES))).not.toThrow();
  });

  it('rejects the first node beyond the budget', () => {
    expect(() => applyNodeBudget(makeFlatTreeWithNodes(MAX_MARKDOWN_NODES + 1))).toThrow();
  });

  it('walks deeply nested syntax iteratively and fails at the budget', () => {
    const root: { type: string; children: unknown[] } = { type: 'root', children: [] };
    let current = root;
    for (let index = 1; index < MAX_MARKDOWN_NODES + 2; index += 1) {
      const child: { type: string; children: unknown[] } = { type: 'blockquote', children: [] };
      current.children.push(child);
      current = child;
    }

    expect(() => applyNodeBudget(root)).toThrow();
  });

  it('normalizes absolute HTTP and HTTPS links for deliberate external navigation', () => {
    expect(safeMarkdownLink('HTTPS://Example.COM/docs?q=one#part')).toEqual({
      kind: 'external',
      href: 'https://example.com/docs?q=one#part',
    });
    expect(safeMarkdownLink('http://example.com/path')).toEqual({
      kind: 'external',
      href: 'http://example.com/path',
    });
  });

  it('recognizes only a nonempty local fragment as preview-local navigation', () => {
    expect(safeMarkdownLink('#section')).toEqual({ kind: 'fragment', id: 'section' });
    expect(safeMarkdownLink('#')).toEqual({ kind: 'blocked' });
  });

  it.each([
    './research.pdf',
    '//evil.example/image.png',
    'mailto:reader@example.test',
    'data:text/html,alert(1)',
    'blob:https://horizon.example/id',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java%73cript:alert(1)',
    'custom:resource',
  ])('blocks non-approved link destination %s', (raw) => {
    expect(safeMarkdownLink(raw)).toEqual({ kind: 'blocked' });
  });
});
