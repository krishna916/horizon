import type { ReactNode } from 'react';
import { NoteImageThumbnail } from './images/NoteImageThumbnail';
import { isSafeRichTextHref, type RichTextDocument } from '@/components/rich-text/richTextDocument';
import {
  isSupportedNoteRichTextDocument,
  normalizeNoteRichTextDocument,
} from './images/noteImageDocument';

type RichTextNode = Record<string, unknown>;

function isNode(value: unknown): value is RichTextNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nodeChildren(node: RichTextNode): RichTextNode[] {
  return Array.isArray(node.content) ? node.content.filter(isNode) : [];
}

function stableNodeKey(node: RichTextNode): string {
  const serialized = JSON.stringify(node);
  let hash = 2166136261;
  for (let index = 0; index < serialized.length;) {
    const codePoint = serialized.codePointAt(index) ?? 0;
    hash ^= codePoint;
    hash = Math.imul(hash, 16777619);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return `${String(node.type)}-${(hash >>> 0).toString(36)}`;
}

interface NotePreviewRenderContext {
  readonly interactiveLinks: boolean;
  readonly noteId: number | null;
  readonly imageOccurrence: { value: number };
}

function renderChildren(node: RichTextNode, context: NotePreviewRenderContext): ReactNode[] {
  const occurrences = new Map<string, number>();
  return nodeChildren(node).map((child) => {
    const baseKey = stableNodeKey(child);
    const occurrence = occurrences.get(baseKey) ?? 0;
    occurrences.set(baseKey, occurrence + 1);
    return renderNode(child, `${baseKey}-${occurrence}`, context);
  });
}

function renderText(node: RichTextNode, interactiveLinks: boolean): ReactNode {
  let content: ReactNode = typeof node.text === 'string' ? node.text : '';
  const marks = Array.isArray(node.marks) ? node.marks.filter(isNode) : [];

  marks.forEach((mark) => {
    switch (mark.type) {
      case 'bold':
        content = <strong>{content}</strong>;
        break;
      case 'italic':
        content = <em>{content}</em>;
        break;
      case 'code':
        content = <code>{content}</code>;
        break;
      case 'link': {
        const attrs = isNode(mark.attrs) ? mark.attrs : {};
        if (isSafeRichTextHref(attrs.href)) {
          const title = typeof attrs.title === 'string' ? attrs.title : undefined;
          content = interactiveLinks ? (
            <a href={attrs.href} target="_blank" rel="noopener noreferrer" title={title}>
              {content}
            </a>
          ) : (
            <span className="underline decoration-dotted" title={title}>
              {content}
            </span>
          );
        }
        break;
      }
    }
  });

  return content;
}

function renderNode(node: RichTextNode, key: string, context: NotePreviewRenderContext): ReactNode {
  const children = renderChildren(node, context);
  const attrs = isNode(node.attrs) ? node.attrs : {};

  switch (node.type) {
    case 'doc':
      return <div key={key}>{children}</div>;
    case 'text':
      return <span key={key}>{renderText(node, context.interactiveLinks)}</span>;
    case 'hardBreak':
      return <br key={key} />;
    case 'horizontalRule':
      return <hr key={key} />;
    case 'image': {
      const occurrence = context.imageOccurrence.value++;
      const fileId = typeof attrs.fileId === 'string' ? attrs.fileId : '';
      const alt = typeof attrs.alt === 'string' ? attrs.alt : '';
      if (context.noteId === null || !fileId)
        return (
          <span
            key={key}
            role="img"
            aria-label={alt || 'Inline image'}
            className="my-2 grid min-h-24 place-items-center rounded border border-border bg-muted/30 text-xs text-muted-foreground"
          >
            Inline image
          </span>
        );
      return (
        <NoteImageThumbnail
          key={key}
          noteId={context.noteId}
          fileId={fileId}
          alt={alt}
          eligible={occurrence < 2}
        />
      );
    }
    case 'paragraph':
      return <p key={key}>{children}</p>;
    case 'heading': {
      const level = attrs.level;
      if (level === 1) return <h1 key={key}>{children}</h1>;
      if (level === 2) return <h2 key={key}>{children}</h2>;
      return <h3 key={key}>{children}</h3>;
    }
    case 'bulletList':
      return <ul key={key}>{children}</ul>;
    case 'orderedList':
      return (
        <ol key={key} start={typeof attrs.start === 'number' ? attrs.start : undefined}>
          {children}
        </ol>
      );
    case 'listItem':
      return <li key={key}>{children}</li>;
    case 'blockquote':
      return <blockquote key={key}>{children}</blockquote>;
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{children}</code>
        </pre>
      );
    case 'table':
      return (
        <div key={key} className="overflow-x-auto">
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
      );
    case 'tableRow':
      return <tr key={key}>{children}</tr>;
    case 'tableHeader':
      return (
        <th key={key} scope="col">
          {children}
        </th>
      );
    case 'tableCell':
      return <td key={key}>{children}</td>;
    default:
      return null;
  }
}

export function NotePreview({
  document,
  interactiveLinks = true,
  noteImages,
}: {
  readonly document: RichTextDocument | null;
  readonly interactiveLinks?: boolean;
  readonly noteImages?: { readonly noteId: number };
}) {
  if (document === null) return null;
  if (!isSupportedNoteRichTextDocument(document)) {
    return <output aria-live="polite">This preview can’t be displayed.</output>;
  }

  const normalized = normalizeNoteRichTextDocument(document);
  if (normalized === null) return null;

  return (
    <div className="note-preview">
      {renderNode(normalized, stableNodeKey(normalized), {
        interactiveLinks,
        noteId: noteImages?.noteId ?? null,
        imageOccurrence: { value: 0 },
      })}
    </div>
  );
}

export function noteListExcerpt(document: RichTextDocument | null): string {
  if (document === null || !isSupportedNoteRichTextDocument(document)) return '';
  const normalized = normalizeNoteRichTextDocument(document);
  if (normalized === null) return '';

  const blocks: string[] = [];
  let inlineText = '';
  const visit = (node: RichTextNode) => {
    if (node.type === 'text' && typeof node.text === 'string') {
      inlineText += node.text;
      return;
    }
    if (node.type === 'hardBreak') {
      inlineText += ' ';
      return;
    }
    const block = ['paragraph', 'heading', 'codeBlock'].includes(String(node.type));
    const start = inlineText.length;
    nodeChildren(node).forEach(visit);
    if (block && inlineText.length > start) {
      blocks.push(inlineText.slice(start).replace(/\s+/g, ' ').trim());
    }
  };
  visit(normalized);
  if (blocks.length === 0) return inlineText.replace(/\s+/g, ' ').trim();
  return blocks.filter(Boolean).join(' ');
}
