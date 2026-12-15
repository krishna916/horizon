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
    /%%\s*\{/i.test(source) ||
    /^\s*---\s*$/m.test(source) ||
    /^\s*(?:classDef|style|linkStyle|cssClass|click)\b/im.test(source) ||
    /(?:^|;)\s*(?:classDef|style|linkStyle|cssClass|click)\b/im.test(statementSource) ||
    /(?:https?:\/\/|\/\/[^\s]+|\b(?:javascript|data|file|mailto):|url\s*\()/i.test(source) ||
    /^\s*(?:icon|img)\s*:/im.test(source) ||
    /<\/?\s*[a-z][^>]*>/i.test(source)
  );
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
