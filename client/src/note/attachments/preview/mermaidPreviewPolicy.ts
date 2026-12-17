export const MAX_MERMAID_SOURCE_UNITS = 50_000;
export const MAX_MERMAID_EDGES = 500;
export const MAX_EMBEDDED_DIAGRAMS = 20;

export type MermaidPolicyFailureKind = 'invalid' | 'restricted';

export interface MermaidDiagramBudget {
  readonly diagramType: string;
  readonly edgeCount: number;
}

export class MermaidPreviewPolicyError extends Error {
  readonly failureKind: MermaidPolicyFailureKind;

  constructor(failureKind: MermaidPolicyFailureKind) {
    super('This diagram could not be previewed. Download the original to open it.');
    this.name = 'MermaidPreviewPolicyError';
    this.failureKind = failureKind;
  }
}

export function validateMermaidSource(source: string): void {
  if (source.length > MAX_MERMAID_SOURCE_UNITS || hasForbiddenMermaidFeature(source)) {
    throw new MermaidPreviewPolicyError('restricted');
  }
}

function hasForbiddenMermaidFeature(source: string): boolean {
  const statementSource = blankQuotedMermaidText(source);
  return (
    hasMermaidInitializationDirective(source) ||
    hasForbiddenLineFeature(source) ||
    hasStatementDirective(statementSource) ||
    hasForbiddenUrl(source) ||
    hasCompleteRawTag(source)
  );
}

const restrictedMermaidDirectives = ['classDef', 'style', 'linkStyle', 'cssClass', 'click'];

function hasForbiddenLineFeature(source: string): boolean {
  let lineStart = 0;

  for (let index = 0; index <= source.length; index += 1) {
    if (index !== source.length && !isLineBreak(source[index])) continue;

    const lineEnd = index;
    let contentStart = lineStart;
    while (contentStart < lineEnd && isMermaidWhitespace(source[contentStart])) contentStart += 1;

    let contentEnd = lineEnd;
    while (contentEnd > contentStart && isMermaidWhitespace(source[contentEnd - 1]))
      contentEnd -= 1;
    if (contentEnd - contentStart === 3 && source.startsWith('---', contentStart)) return true;

    if (hasDirectiveAt(source, contentStart)) return true;

    let resourceEnd = contentStart;
    while (resourceEnd < lineEnd && isAsciiLetter(source[resourceEnd])) resourceEnd += 1;
    const resourceKind = source.slice(contentStart, resourceEnd).toLowerCase();
    if (resourceKind === 'icon' || resourceKind === 'img') {
      let resourceSeparator = resourceEnd;
      while (resourceSeparator < source.length && isMermaidWhitespace(source[resourceSeparator])) {
        resourceSeparator += 1;
      }
      if (source[resourceSeparator] === ':') return true;
    }

    lineStart = index + 1;
  }

  return false;
}

function hasStatementDirective(source: string): boolean {
  let statementCandidate = true;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (isLineBreak(character)) {
      statementCandidate = true;
      continue;
    }

    if (statementCandidate && isMermaidWhitespace(character)) continue;
    if (statementCandidate && hasDirectiveAt(source, index)) return true;
    statementCandidate = false;

    if (character === ';') statementCandidate = true;
  }

  return false;
}

function hasDirectiveAt(source: string, index: number): boolean {
  for (const directive of restrictedMermaidDirectives) {
    if (!startsWithAsciiIgnoreCase(source, index, directive)) continue;
    const afterDirective = source[index + directive.length];
    if (afterDirective === undefined || !isAsciiWord(afterDirective)) return true;
  }
  return false;
}

function hasMermaidInitializationDirective(source: string): boolean {
  for (let index = 0; index < source.length - 1; index += 1) {
    if (source[index] !== '%' || source[index + 1] !== '%') continue;
    let next = index + 2;
    while (next < source.length && isMermaidWhitespace(source[next])) next += 1;
    if (source[next] === '{') return true;
    index = next - 1;
  }
  return false;
}

function hasForbiddenUrl(source: string): boolean {
  const schemes = ['javascript:', 'data:', 'file:', 'mailto:'];

  for (let index = 0; index < source.length; index += 1) {
    if (
      startsWithAsciiIgnoreCase(source, index, 'http://') ||
      startsWithAsciiIgnoreCase(source, index, 'https://')
    ) {
      return true;
    }

    if (
      source[index] === '/' &&
      source[index + 1] === '/' &&
      source[index + 2] !== undefined &&
      !isMermaidWhitespace(source[index + 2])
    ) {
      return true;
    }

    if (
      (index === 0 || !isAsciiWord(source[index - 1])) &&
      schemes.some((scheme) => startsWithAsciiIgnoreCase(source, index, scheme))
    ) {
      return true;
    }

    if (startsWithAsciiIgnoreCase(source, index, 'url')) {
      let next = index + 3;
      while (next < source.length && isMermaidWhitespace(source[next])) next += 1;
      if (source[next] === '(') return true;
      index = next - 1;
    }
  }

  return false;
}

function hasCompleteRawTag(source: string): boolean {
  let state: 'text' | 'after-open' | 'after-slash' | 'before-name' | 'inside-tag' = 'text';

  for (const character of source) {
    if (state === 'text') {
      if (character === '<') state = 'after-open';
      continue;
    }

    if (state === 'inside-tag') {
      if (character === '>') return true;
      continue;
    }

    if (state === 'after-open' && character === '/') {
      state = 'after-slash';
    } else if (isMermaidWhitespace(character)) {
      state = 'before-name';
    } else if (isAsciiLetter(character)) {
      state = 'inside-tag';
    } else {
      state = character === '<' ? 'after-open' : 'text';
    }
  }

  return false;
}

function startsWithAsciiIgnoreCase(source: string, index: number, value: string): boolean {
  if (index + value.length > source.length) return false;
  for (let offset = 0; offset < value.length; offset += 1) {
    if (toAsciiLower(source[index + offset]) !== toAsciiLower(value[offset])) return false;
  }
  return true;
}

function toAsciiLower(character: string | undefined): string {
  if (character === undefined) return '\0';
  const code = character.charCodeAt(0);
  return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
}

function isAsciiWord(character: string | undefined): boolean {
  return character !== undefined && /^[A-Za-z0-9_]$/.test(character);
}

function isAsciiLetter(character: string | undefined): boolean {
  return character !== undefined && /^[A-Za-z]$/.test(character);
}

function isLineBreak(character: string | undefined): boolean {
  return (
    character === '\n' || character === '\r' || character === '\u2028' || character === '\u2029'
  );
}

function isMermaidWhitespace(character: string | undefined): boolean {
  return character !== undefined && /^\s$/.test(character);
}

function blankQuotedMermaidText(source: string): string {
  const result = source.split('');
  let quoteStart = -1;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (
      character === '\n' ||
      character === '\r' ||
      character === '\u2028' ||
      character === '\u2029'
    ) {
      quoteStart = -1;
      continue;
    }
    if (character !== '"') continue;

    if (quoteStart < 0) {
      quoteStart = index;
      continue;
    }

    for (let quotedIndex = quoteStart; quotedIndex <= index; quotedIndex += 1) {
      result[quotedIndex] = ' ';
    }
    quoteStart = -1;
  }

  return result.join('');
}
