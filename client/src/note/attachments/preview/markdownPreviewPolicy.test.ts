import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import {
  MAX_MARKDOWN_NESTING_DEPTH,
  MAX_MARKDOWN_NODES,
  isMarkdownNestingDepthExceeded,
  markdownNodeBudgetPlugin,
  safeMarkdownLink,
} from './markdownPreviewPolicy';

interface MarkdownNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly MarkdownNode[];
}

interface MarkdownStructure {
  readonly containerDepth: number;
  readonly listDepth: number;
  readonly blockquoteDepth: number;
  readonly lazyContinuationContainerDepth: number | null;
  readonly thematicBreakCount: number;
}

const previewMarkdownParser = unified().use(remarkParse).use(remarkGfm);

function inspectPreviewMarkdownStructure(source: string): MarkdownStructure {
  // Mirrors MarkdownPreview's remark-parse + remark-gfm pipeline; remark-parse builds mdast via
  // mdast-util-from-markdown.
  const root = previewMarkdownParser.parse(source) as unknown as MarkdownNode;
  const pending = [{ node: root, listDepth: 0, blockquoteDepth: 0, containerDepth: 0 }];
  let containerDepth = 0;
  let listDepth = 0;
  let blockquoteDepth = 0;
  let lazyContinuationContainerDepth: number | null = null;
  let thematicBreakCount = 0;

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    const nextListDepth = current.listDepth + (current.node.type === 'list' ? 1 : 0);
    const nextBlockquoteDepth =
      current.blockquoteDepth + (current.node.type === 'blockquote' ? 1 : 0);
    const nextContainerDepth =
      current.containerDepth +
      (current.node.type === 'blockquote' || current.node.type === 'list' ? 1 : 0);
    containerDepth = Math.max(containerDepth, nextContainerDepth);
    listDepth = Math.max(listDepth, nextListDepth);
    blockquoteDepth = Math.max(blockquoteDepth, nextBlockquoteDepth);
    if (
      current.node.type === 'paragraph' &&
      current.node.children?.some((child) => child.value?.includes('lazy continuation'))
    ) {
      lazyContinuationContainerDepth = current.containerDepth;
    }
    if (current.node.type === 'thematicBreak') thematicBreakCount += 1;
    for (const child of current.node.children ?? []) {
      pending.push({
        node: child,
        listDepth: nextListDepth,
        blockquoteDepth: nextBlockquoteDepth,
        containerDepth: nextContainerDepth,
      });
    }
  }

  return {
    containerDepth,
    listDepth,
    blockquoteDepth,
    lazyContinuationContainerDepth,
    thematicBreakCount,
  };
}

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

function makeFourSpacePaddedCompactBulletSource(depth: number) {
  return `-    ${'- '.repeat(depth - 1)}leaf`;
}

function makeAlternatingPaddedCompactBulletSource(depth: number) {
  return `${Array.from({ length: depth }, (_, index) => (index % 2 === 0 ? '-    ' : '- ')).join('')}leaf`;
}

function makeVariablePaddedCompactBulletSource(depth: number) {
  return `${Array.from({ length: depth }, (_, index) => `-${' '.repeat((index % 4) + 1)}`).join('')}leaf`;
}

function makeFiveSpacePaddedCompactBulletSource(depth: number) {
  return `${'- '.repeat(depth - 1)}-     leaf`;
}

function makeRepeatedFiveSpacePaddedBulletSource(depth: number) {
  return `${'-     '.repeat(depth)}leaf`;
}

function makeTabPaddedCompactBulletSource(depth: number) {
  return `${'-\t'.repeat(depth)}leaf`;
}

function makeEndOfLinePaddedBulletSource(depth: number) {
  return Array.from({ length: depth }, (_, index) => `${'  '.repeat(index)}-`).join('\n');
}

function makeCompactOrderedParenthesisSource(depth: number) {
  return `${'1) '.repeat(depth)}leaf`;
}

function makeCompactMixedListSource(depth: number) {
  const markers = ['-', '1.', '+', '2)', '*', '3.'];
  return `${Array.from({ length: depth }, (_, index) => `${markers[index % markers.length]} `).join('')}leaf`;
}

function makeContinuedCompactBulletSource(totalDepth: number) {
  const compactDepth = totalDepth - 1;
  const contentColumn = compactDepth * 2;
  const indentation = ' '.repeat(contentColumn);
  return `${'- '.repeat(compactDepth)}parent\n${indentation}continuation\n${indentation}- child`;
}

function makeNestedThematicBreakSource(listDepth: number, thematicBreak: string) {
  const contentColumn = listDepth * 2;
  return `${'- '.repeat(listDepth)}leaf\n${' '.repeat(contentColumn)}${thematicBreak}`;
}

function makeNestedBlockquoteThematicBreakSource(quoteDepth: number, thematicBreak: string) {
  return `${'> '.repeat(quoteDepth)}${thematicBreak}`;
}

function makeShiftingQuotedListSource(
  listLines: number,
  leadingSpaces: (lineIndex: number) => number = () => 0
) {
  return [
    `${' '.repeat(leadingSpaces(0))}> - a`,
    ...Array.from(
      { length: listLines - 1 },
      (_, index) => `${' '.repeat(leadingSpaces(index + 1))}> ${'  '.repeat(index + 1)}- a`
    ),
  ].join('\n');
}

function makeShiftingNestedQuoteListSource(listLines: number) {
  return Array.from({ length: listLines }, (_, index) => {
    const leadingIndent = ' '.repeat(index === 0 ? 3 : (index - 1) % 4);
    const quoteMarkers = index % 2 === 0 ? '> > ' : '>> ';
    const listIndent = '  '.repeat(index);
    return `${leadingIndent}${quoteMarkers}${listIndent}- a`;
  }).join('\n');
}

function makeTabSeparatedQuoteListSource(listLines: number) {
  return [
    '>\t- a',
    ...Array.from({ length: listLines - 1 }, (_, index) => `>\t${'  '.repeat(index + 1)}- a`),
  ].join('\n');
}

function makePartiallyConsumedQuoteTabListSource(listLines: number) {
  return [
    '> - a',
    ...Array.from({ length: listLines - 1 }, (_, index) => `>\t${'  '.repeat(index)}- a`),
  ].join('\n');
}

function makeNestedPartiallyConsumedQuoteTabsListSource(listLines: number) {
  return [
    '> > - a',
    ...Array.from({ length: listLines - 1 }, (_, index) => `>\t>\t${'  '.repeat(index)}- a`),
  ].join('\n');
}

function makeCompactMixedQuoteListContinuationSource(innerListLines: number) {
  return [
    '   > - > - a',
    ...Array.from({ length: innerListLines - 1 }, (_, index) => {
      const nestedListDepth = index + 1;
      return `${' '.repeat(index % 4)}>   > ${'  '.repeat(nestedListDepth)}- a`;
    }),
  ].join('\n');
}

function makeQuotedListWithLazyContinuation(listLines: number) {
  return [
    '> - paragraph',
    'lazy continuation',
    ...Array.from({ length: listLines - 1 }, (_, index) => `>   ${'  '.repeat(index)}- a`),
  ].join('\n');
}

const compactListFixtures: ReadonlyArray<readonly [string, (depth: number) => string]> = [
  ['compact bullets', makeCompactBulletSource],
  ['four-space padding at the first marker', makeFourSpacePaddedCompactBulletSource],
  ['alternating four-space and one-space padding', makeAlternatingPaddedCompactBulletSource],
  ['variable one-to-four-space padding', makeVariablePaddedCompactBulletSource],
  ['five-space padding', makeFiveSpacePaddedCompactBulletSource],
  ['tab padding', makeTabPaddedCompactBulletSource],
  ['end-of-line marker padding', makeEndOfLinePaddedBulletSource],
  ['compact ordered 1. markers', makeCompactOrderedSource],
  ['compact ordered 1) markers', makeCompactOrderedParenthesisSource],
  ['mixed compact bullet and ordered markers', makeCompactMixedListSource],
  ['compact nesting with indented continuation lines', makeContinuedCompactBulletSource],
];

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

  it.each(compactListFixtures)(
    'accepts parser-confirmed 256 levels for %s',
    (_name, makeSource) => {
      const source = makeSource(MAX_MARKDOWN_NESTING_DEPTH);
      expect(inspectPreviewMarkdownStructure(source).listDepth).toBe(MAX_MARKDOWN_NESTING_DEPTH);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(false);
    }
  );

  it.each([
    ['the reproduced three-space first line', 256, 257],
    ['the reproduced three-space first line at the accepted boundary', 255, 256],
  ])('counts parser-confirmed quote/list containers for %s', (_name, listLines, expectedDepth) => {
    const source = makeShiftingQuotedListSource(listLines, (lineIndex) =>
      lineIndex === 0 ? 3 : 0
    );
    expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
    expect(isMarkdownNestingDepthExceeded(source)).toBe(expectedDepth > MAX_MARKDOWN_NESTING_DEPTH);
  });

  it.each([
    ['varying 0–3 leading spaces', makeShiftingQuotedListSource],
    ['nested quotes with alternating optional quote spaces', makeShiftingNestedQuoteListSource],
  ])('matches parser-confirmed depth for %s', (_name, makeSource) => {
    for (const [lineCount, expectedDepth] of [
      [255, MAX_MARKDOWN_NESTING_DEPTH],
      [256, MAX_MARKDOWN_NESTING_DEPTH + 1],
    ] as const) {
      const source =
        makeSource === makeShiftingQuotedListSource
          ? makeSource(lineCount, (lineIndex) => (lineIndex === 0 ? 3 : (lineIndex - 1) % 4))
          : makeSource(lineCount - 1);
      expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(
        expectedDepth > MAX_MARKDOWN_NESTING_DEPTH
      );
    }
  });

  it('counts parser-confirmed quote/list containers when a tab follows the quote marker', () => {
    for (const [lineCount, expectedDepth] of [
      [255, MAX_MARKDOWN_NESTING_DEPTH],
      [256, MAX_MARKDOWN_NESTING_DEPTH + 1],
    ] as const) {
      const source = makeTabSeparatedQuoteListSource(lineCount);
      expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(
        expectedDepth > MAX_MARKDOWN_NESTING_DEPTH
      );
    }
  });

  it('counts a quote-tab list at 256 and rejects it at 257 parser-confirmed containers', () => {
    for (const [listLines, expectedDepth] of [
      [255, MAX_MARKDOWN_NESTING_DEPTH],
      [256, MAX_MARKDOWN_NESTING_DEPTH + 1],
    ] as const) {
      const source = makePartiallyConsumedQuoteTabListSource(listLines);
      expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(
        expectedDepth > MAX_MARKDOWN_NESTING_DEPTH
      );
    }
  });

  it('counts nested quote tabs at 256 and rejects them at 257 parser-confirmed containers', () => {
    for (const [listLines, expectedDepth] of [
      [254, MAX_MARKDOWN_NESTING_DEPTH],
      [255, MAX_MARKDOWN_NESTING_DEPTH + 1],
    ] as const) {
      const source = makeNestedPartiallyConsumedQuoteTabsListSource(listLines);
      expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(
        expectedDepth > MAX_MARKDOWN_NESTING_DEPTH
      );
    }
  });

  it('confirms parser depth for a tab after each compact list marker at 256 and 257', () => {
    for (const depth of [MAX_MARKDOWN_NESTING_DEPTH, MAX_MARKDOWN_NESTING_DEPTH + 1]) {
      const source = makeTabPaddedCompactBulletSource(depth);
      expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
        containerDepth: depth,
        listDepth: depth,
      });
      expect(isMarkdownNestingDepthExceeded(source)).toBe(depth > MAX_MARKDOWN_NESTING_DEPTH);
    }
  });

  it('counts compact mixed quote/list nesting continued over later lines', () => {
    for (const [innerListLines, expectedDepth] of [
      [253, MAX_MARKDOWN_NESTING_DEPTH],
      [254, MAX_MARKDOWN_NESTING_DEPTH + 1],
    ] as const) {
      const source = makeCompactMixedQuoteListContinuationSource(innerListLines);
      expect(inspectPreviewMarkdownStructure(source).containerDepth).toBe(expectedDepth);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(
        expectedDepth > MAX_MARKDOWN_NESTING_DEPTH
      );
    }
  });

  it('keeps a lazy continuation line inside the parser-confirmed quoted list depth', () => {
    const source = makeQuotedListWithLazyContinuation(255);
    expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
      containerDepth: MAX_MARKDOWN_NESTING_DEPTH,
      lazyContinuationContainerDepth: 2,
    });
    expect(isMarkdownNestingDepthExceeded(source)).toBe(false);
  });

  it.each(compactListFixtures)(
    'rejects parser-confirmed 257 levels for %s',
    (_name, makeSource) => {
      const source = makeSource(MAX_MARKDOWN_NESTING_DEPTH + 1);
      expect(inspectPreviewMarkdownStructure(source).listDepth).toBe(
        MAX_MARKDOWN_NESTING_DEPTH + 1
      );
      expect(isMarkdownNestingDepthExceeded(source)).toBe(true);
    }
  );

  it('uses one-column padding for 5+ spaces and conservatively counts later marker columns', () => {
    for (const depth of [MAX_MARKDOWN_NESTING_DEPTH, MAX_MARKDOWN_NESTING_DEPTH + 1]) {
      const source = makeRepeatedFiveSpacePaddedBulletSource(depth);
      expect(inspectPreviewMarkdownStructure(source).listDepth).toBe(1);
      expect(isMarkdownNestingDepthExceeded(source)).toBe(depth > MAX_MARKDOWN_NESTING_DEPTH);
    }
  });

  it('recognizes the reported 256-level compact-list fixture before its thematic break', () => {
    const source = `${'- '.repeat(MAX_MARKDOWN_NESTING_DEPTH)}* * *`;
    expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
      listDepth: MAX_MARKDOWN_NESTING_DEPTH,
      thematicBreakCount: 1,
    });
    expect(isMarkdownNestingDepthExceeded(source)).toBe(false);
  });

  it.each(['* * *', '- - -', '___'])(
    'does not count a nested %s thematic break as extra list levels at the boundary',
    (thematicBreak) => {
      const source = makeNestedThematicBreakSource(MAX_MARKDOWN_NESTING_DEPTH, thematicBreak);
      expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
        listDepth: MAX_MARKDOWN_NESTING_DEPTH,
        thematicBreakCount: 1,
      });
      expect(isMarkdownNestingDepthExceeded(source)).toBe(false);
    }
  );

  it.each(['* * *', '- - -', '___'])(
    'still rejects 257 list levels before nested %s thematic break',
    (thematicBreak) => {
      const source = makeNestedThematicBreakSource(MAX_MARKDOWN_NESTING_DEPTH + 1, thematicBreak);
      expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
        listDepth: MAX_MARKDOWN_NESTING_DEPTH + 1,
        thematicBreakCount: 1,
      });
      expect(isMarkdownNestingDepthExceeded(source)).toBe(true);
    }
  );

  it.each([MAX_MARKDOWN_NESTING_DEPTH, MAX_MARKDOWN_NESTING_DEPTH + 1])(
    'checks the blockquote depth before a thematic break at quote depth %i',
    (depth) => {
      const source = makeNestedBlockquoteThematicBreakSource(depth, '* * *');
      expect(inspectPreviewMarkdownStructure(source)).toMatchObject({
        blockquoteDepth: depth,
        thematicBreakCount: 1,
      });
      expect(isMarkdownNestingDepthExceeded(source)).toBe(depth > MAX_MARKDOWN_NESTING_DEPTH);
    }
  );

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
