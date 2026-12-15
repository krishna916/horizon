import { describe, expect, it } from 'vitest';
import {
  MAX_MARKDOWN_NESTING_DEPTH,
  MAX_MARKDOWN_NODES,
  isMarkdownNestingDepthExceeded,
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

function makeBlockquoteSource(depth: number) {
  return `${'> '.repeat(depth)}nested text`;
}

function makeBulletListSource(depth: number) {
  return Array.from({ length: depth }, (_, index) => `${'  '.repeat(index)}- item ${index}`).join(
    '\n'
  );
}

function makeOrderedListSource(depth: number) {
  return Array.from({ length: depth }, (_, index) => `${'   '.repeat(index)}1. item ${index}`).join(
    '\n'
  );
}

function makeMixedSource(depth: number) {
  const quoteDepth = Math.floor(depth / 2);
  const listDepth = depth - quoteDepth;
  const quotePrefix = '> '.repeat(quoteDepth);
  return Array.from(
    { length: listDepth },
    (_, index) => `${quotePrefix}${'  '.repeat(index)}- item ${index}`
  ).join('\n');
}

function makeCompactBulletSource(depth: number) {
  return `${'- '.repeat(depth)}nested text`;
}

function makeCompactOrderedSource(depth: number) {
  return `${'1. '.repeat(depth)}nested text`;
}

function makeCompactMixedSource(depth: number) {
  return `${Array.from({ length: depth }, (_, index) => (index % 2 === 0 ? '> ' : '- ')).join('')}nested text`;
}

describe('markdownPreviewPolicy', () => {
  it('uses the approved 20,000 syntax-node budget', () => {
    expect(MAX_MARKDOWN_NODES).toBe(20_000);
  });

  it('uses the owner-approved inclusive 256-level Markdown nesting budget', () => {
    expect(MAX_MARKDOWN_NESTING_DEPTH).toBe(256);
  });

  it.each([
    ['blockquotes', makeBlockquoteSource],
    ['bullet lists', makeBulletListSource],
    ['ordered lists', makeOrderedListSource],
    ['mixed blockquotes and lists', makeMixedSource],
    ['compact bullet lists', makeCompactBulletSource],
    ['compact ordered lists', makeCompactOrderedSource],
    ['compact mixed list and quote containers', makeCompactMixedSource],
  ])('accepts exactly 256 levels of %s nesting', (_name, makeSource) => {
    expect(isMarkdownNestingDepthExceeded(makeSource(MAX_MARKDOWN_NESTING_DEPTH))).toBe(false);
  });

  it.each([
    ['blockquotes', makeBlockquoteSource],
    ['bullet lists', makeBulletListSource],
    ['ordered lists', makeOrderedListSource],
    ['mixed blockquotes and lists', makeMixedSource],
    ['compact bullet lists', makeCompactBulletSource],
    ['compact ordered lists', makeCompactOrderedSource],
    ['compact mixed list and quote containers', makeCompactMixedSource],
  ])('rejects 257 levels of %s nesting', (_name, makeSource) => {
    expect(isMarkdownNestingDepthExceeded(makeSource(MAX_MARKDOWN_NESTING_DEPTH + 1))).toBe(true);
  });

  it('leaves ordinary documents with shallow mixed containers below the nesting budget', () => {
    expect(
      isMarkdownNestingDepthExceeded('# Notes\n\n> quoted text\n\n- first\n  - nested\n- second')
    ).toBe(false);
  });

  it('does not mistake normal text, thematic breaks, or emphasis for compact nesting', () => {
    expect(
      isMarkdownNestingDepthExceeded('A hyphen - inside normal text.\n\n- - -\n\n* * *\n\n*a*')
    ).toBe(false);
  });

  it('does not treat a long CommonMark thematic break as nested lists', () => {
    const thematicBreak = '- '.repeat(MAX_MARKDOWN_NESTING_DEPTH + 1).trimEnd();

    expect(isMarkdownNestingDepthExceeded(thematicBreak)).toBe(false);
  });

  it('does not count a same-line thematic break nested inside compact quote and list containers', () => {
    const mixedPrefix = Array.from({ length: MAX_MARKDOWN_NESTING_DEPTH - 1 }, (_, index) =>
      index % 2 === 0 ? '> ' : '- '
    ).join('');

    expect(isMarkdownNestingDepthExceeded(`${mixedPrefix}- - -`)).toBe(false);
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
