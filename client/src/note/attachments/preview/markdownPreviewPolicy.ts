export const MAX_MARKDOWN_NODES = 20_000;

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
export function markdownNodeBudgetPlugin() {
  return (tree: unknown): void => {
    const pending: unknown[] = [tree];
    let count = 0;
    let mermaidOrdinal = 0;
    const headingIds = new Map<string, number>();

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
        const baseId = markdownHeadingId(markdownNodeText(node.children));
        const occurrence = headingIds.get(baseId) ?? 0;
        const headingId = occurrence === 0 ? baseId : `${baseId}-${occurrence}`;
        headingIds.set(baseId, occurrence + 1);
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
  };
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
