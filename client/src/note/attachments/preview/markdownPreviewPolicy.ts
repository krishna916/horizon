export const MAX_MARKDOWN_NODES = 20_000;
export const MAX_MARKDOWN_NESTING_DEPTH = 256;

interface MarkdownListNestingLevel {
  readonly quoteDepth: number;
  readonly contentColumn: number;
}

/**
 * Conservatively detects container nesting before remark parsing. Indentation
 * that could introduce a nested list is counted as nesting, including code
 * and lazy-continuation contexts that CommonMark might interpret differently.
 */
export function isMarkdownNestingDepthExceeded(source: string): boolean {
  const activeLists: MarkdownListNestingLevel[] = [];
  const thematicBreakStarts = markdownThematicBreakStarts(source);
  let index = 0;
  let quoteDepth = 0;
  let column = 0;
  let quoteContentColumn = 0;
  let atContainerPrefix = true;
  let listMarkerAllowed = true;
  let thematicBreakChecked = false;

  while (index < source.length) {
    const character = source[index];

    if (character === '\r' || character === '\n') {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      index += 1;
      quoteDepth = 0;
      column = 0;
      quoteContentColumn = 0;
      atContainerPrefix = true;
      listMarkerAllowed = true;
      thematicBreakChecked = false;
      continue;
    }

    if (!atContainerPrefix) {
      index += 1;
      continue;
    }

    if (character === ' ' || character === '\t') {
      column = advanceMarkdownColumn(column, character);
      index += 1;
      continue;
    }

    if (character === '>') {
      quoteDepth += 1;
      column = advanceMarkdownColumn(column, character);
      index += 1;
      const separator = source[index];
      if (separator === ' ') {
        column = advanceMarkdownColumn(column, separator);
        index += 1;
        quoteContentColumn = column;
      } else if (separator === '\t') {
        // The quote separator consumes one column; the rest of the tab is indentation.
        quoteContentColumn = column + 1;
        column = advanceMarkdownColumn(column, separator);
        index += 1;
      } else {
        quoteContentColumn = column;
      }
      listMarkerAllowed = true;
      thematicBreakChecked = false;
      if (quoteDepth + activeLists.length > MAX_MARKDOWN_NESTING_DEPTH) return true;
      continue;
    }

    if (!thematicBreakChecked && (character === '-' || character === '*' || character === '_')) {
      thematicBreakChecked = true;
      if (thematicBreakStarts[index] === 1) {
        atContainerPrefix = false;
        index += 1;
        continue;
      }
    }

    if (listMarkerAllowed) {
      const markerEnd = markdownListMarkerEnd(source, index);
      if (markerEnd !== null) {
        const markerColumn = column - quoteContentColumn;
        const markerWidth = markerEnd - index;
        const afterMarkerColumn = column + markerWidth;
        const padding = markdownListPadding(source, markerEnd, afterMarkerColumn);
        recordMarkdownListMarker(
          activeLists,
          quoteDepth,
          markerColumn,
          markerColumn + markerWidth + padding.padding
        );
        index = padding.endIndex;
        column = padding.endColumn;
        listMarkerAllowed = true;
        thematicBreakChecked = false;
        if (quoteDepth + activeLists.length > MAX_MARKDOWN_NESTING_DEPTH) return true;
        continue;
      }
    }

    atContainerPrefix = false;
    index += 1;
  }

  return false;
}

function markdownThematicBreakStarts(source: string): Uint8Array {
  const starts = new Uint8Array(source.length);
  let lineStart = 0;

  while (lineStart < source.length) {
    let lineEnd = lineStart;
    while (lineEnd < source.length && source[lineEnd] !== '\r' && source[lineEnd] !== '\n') {
      lineEnd += 1;
    }

    let marker: string | undefined;
    let markerCount = 0;
    for (let index = lineEnd - 1; index >= lineStart; index -= 1) {
      const character = source[index];
      if (character === ' ' || character === '\t') continue;
      if (
        (character === '-' || character === '*' || character === '_') &&
        (marker === undefined || marker === character)
      ) {
        marker = character;
        markerCount += 1;
        if (markerCount >= 3) starts[index] = 1;
        continue;
      }
      break;
    }

    if (lineEnd === source.length) break;
    lineStart = lineEnd + 1;
    if (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n') lineStart += 1;
  }

  return starts;
}

function advanceMarkdownColumn(column: number, character: string): number {
  return character === '\t' ? column + (4 - (column % 4)) : column + 1;
}

interface MarkdownListPadding {
  readonly padding: number;
  readonly endIndex: number;
  readonly endColumn: number;
}

function markdownListPadding(
  source: string,
  markerEnd: number,
  afterMarkerColumn: number
): MarkdownListPadding {
  let index = markerEnd;
  let endColumn = afterMarkerColumn;
  let hasWhitespace = false;

  while (source[index] === ' ' || source[index] === '\t') {
    hasWhitespace = true;
    endColumn = advanceMarkdownColumn(endColumn, source[index] ?? ' ');
    index += 1;
  }

  const whitespaceColumns = endColumn - afterMarkerColumn;
  const padding = !hasWhitespace || whitespaceColumns > 4 ? 1 : whitespaceColumns;
  return { padding, endIndex: index, endColumn };
}

function markdownListMarkerEnd(source: string, start: number): number | null {
  const first = source[start];
  if (first === '-' || first === '+' || first === '*') {
    return isMarkdownListMarkerBoundary(source[start + 1]) ? start + 1 : null;
  }

  if (first === undefined || first < '0' || first > '9') return null;
  let end = start;
  let digits = 0;
  while (end < source.length && digits < 9) {
    const digit = source[end];
    if (digit === undefined || digit < '0' || digit > '9') break;
    end += 1;
    digits += 1;
  }
  if (digits === 0 || (source[end] !== '.' && source[end] !== ')')) return null;
  end += 1;
  return isMarkdownListMarkerBoundary(source[end]) ? end : null;
}

function isMarkdownListMarkerBoundary(character: string | undefined): boolean {
  return (
    character === undefined ||
    character === ' ' ||
    character === '\t' ||
    character === '\r' ||
    character === '\n'
  );
}

function recordMarkdownListMarker(
  activeLists: MarkdownListNestingLevel[],
  quoteDepth: number,
  markerColumn: number,
  contentColumn: number
): void {
  let last = activeLists.at(-1);
  while (last && last.quoteDepth > quoteDepth) {
    activeLists.pop();
    last = activeLists.at(-1);
  }

  while (last?.quoteDepth === quoteDepth && last.contentColumn > markerColumn) {
    activeLists.pop();
    last = activeLists.at(-1);
  }

  activeLists.push({ quoteDepth, contentColumn });
}

export type SafeMarkdownLink =
  | { readonly kind: 'external'; readonly href: string }
  | { readonly kind: 'fragment'; readonly id: string }
  | { readonly kind: 'blocked' };

export class MarkdownNodeBudgetExceeded extends Error {
  constructor() {
    super('Markdown document exceeds the preview complexity limit.');
    this.name = 'MarkdownNodeBudgetExceeded';
  }
}

export function safeMarkdownLink(raw: string): SafeMarkdownLink {
  if (raw.startsWith('#')) {
    try {
      const id = decodeURIComponent(raw.slice(1));
      if (id.length === 0 || hasControlCharacters(id)) return { kind: 'blocked' };
      encodeURIComponent(id);
      return { kind: 'fragment', id };
    } catch {
      return { kind: 'blocked' };
    }
  }

  const candidate = raw.trim();
  if (
    candidate.length === 0 ||
    hasControlCharacters(candidate) ||
    candidate.includes('\\') ||
    !/^https?:\/\//i.test(candidate)
  ) {
    return { kind: 'blocked' };
  }

  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'blocked' };
    return { kind: 'external', href: url.href };
  } catch {
    return { kind: 'blocked' };
  }
}

/**
 * Unified remark plugin that bounds the parsed mdast before react-markdown
 * turns it into a React element tree. The explicit stack avoids recursion on
 * adversarially nested source.
 */
export function markdownNodeBudgetPlugin(
  options: {
    readonly onMermaidCount?: (count: number) => void;
  } = {}
) {
  return (tree: unknown): void => {
    const pending: unknown[] = [tree];
    let count = 0;
    let mermaidOrdinal = 0;
    const emittedHeadingIds = new Set<string>();
    const nextHeadingSuffix = new Map<string, number>();

    while (pending.length > 0) {
      const candidate = pending.pop();
      if (typeof candidate !== 'object' || candidate === null) continue;

      count += 1;
      if (count > MAX_MARKDOWN_NODES) throw new MarkdownNodeBudgetExceeded();

      const node = candidate as {
        children?: unknown;
        data?: { hProperties?: Record<string, unknown> };
        lang?: unknown;
        type?: unknown;
      };
      if (
        node.type === 'code' &&
        typeof node.lang === 'string' &&
        node.lang.toLowerCase() === 'mermaid'
      ) {
        const data = node.data ?? {};
        node.data = {
          ...data,
          hProperties: {
            ...data.hProperties,
            'data-mermaid-ordinal': mermaidOrdinal,
          },
        };
        mermaidOrdinal += 1;
      }
      if (node.type === 'heading') {
        const baseId = `user-content-${markdownHeadingId(markdownNodeText(node.children))}`;
        const headingId = allocateMarkdownHeadingId(baseId, emittedHeadingIds, nextHeadingSuffix);
        const data = node.data ?? {};
        node.data = {
          ...data,
          hProperties: {
            ...data.hProperties,
            id: headingId,
          },
        };
      }

      const children = node.children;
      if (!Array.isArray(children)) continue;
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push(children[index]);
        if (count + pending.length > MAX_MARKDOWN_NODES) {
          throw new MarkdownNodeBudgetExceeded();
        }
      }
    }

    options.onMermaidCount?.(mermaidOrdinal);
  };
}

function allocateMarkdownHeadingId(
  baseId: string,
  emittedIds: Set<string>,
  nextSuffixByBaseId: Map<string, number>
): string {
  if (!emittedIds.has(baseId)) {
    emittedIds.add(baseId);
    nextSuffixByBaseId.set(baseId, 1);
    return baseId;
  }

  let suffix = nextSuffixByBaseId.get(baseId) ?? 1;
  let candidate = `${baseId}-${suffix}`;
  while (emittedIds.has(candidate)) {
    suffix += 1;
    candidate = `${baseId}-${suffix}`;
  }

  emittedIds.add(candidate);
  nextSuffixByBaseId.set(baseId, suffix + 1);
  return candidate;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x1f || codePoint === 0x7f) return true;
  }
  return false;
}

function markdownHeadingId(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

function markdownNodeText(children: unknown): string {
  if (!Array.isArray(children)) return '';

  const pending = [...children].reverse();
  const text: string[] = [];
  while (pending.length > 0) {
    const candidate = pending.pop();
    if (typeof candidate !== 'object' || candidate === null) continue;

    const node = candidate as {
      alt?: unknown;
      children?: unknown;
      type?: unknown;
      value?: unknown;
    };
    if ((node.type === 'text' || node.type === 'inlineCode') && typeof node.value === 'string') {
      text.push(node.value);
    } else if (node.type === 'image' && typeof node.alt === 'string') {
      text.push(node.alt);
    } else if (node.type === 'break') {
      text.push(' ');
    }

    if (!Array.isArray(node.children)) continue;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      pending.push(node.children[index]);
    }
  }
  return text.join('');
}
