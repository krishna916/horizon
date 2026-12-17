import mermaid from 'mermaid';
import {
  MAX_MERMAID_EDGES,
  MAX_MERMAID_SOURCE_UNITS,
  MermaidPreviewPolicyError,
  validateMermaidSource,
} from './mermaidPreviewPolicy';
import type { MermaidDiagramBudget } from './mermaidPreviewPolicy';

type MermaidTheme = 'light' | 'dark';

// Mermaid 12.4.1 LINETYPE and Message records: node_modules/mermaid/dist/chunks/mermaid.core/sequenceDiagram-3LA2ROMG.mjs:1177-1225,1388-1397,1504-1511.
// Exclude only known note/control records; unknown and missing types count conservatively.
const nonArrowSequenceMessageTypes = new Set([
  2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 26, 27, 28, 29, 30, 31, 32,
]);

export function initializeMermaidRenderer(theme: MermaidTheme): void {
  const configuredSecureKeys = mermaid.mermaidAPI.getConfig().secure ?? [];
  const secure = Array.from(
    new Set([
      ...configuredSecureKeys,
      'securityLevel',
      'startOnLoad',
      'maxTextSize',
      'maxEdges',
      'suppressErrorRendering',
      'htmlLabels',
      'theme',
    ])
  );

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    maxTextSize: MAX_MERMAID_SOURCE_UNITS,
    maxEdges: MAX_MERMAID_EDGES,
    suppressErrorRendering: true,
    secure,
    theme: theme === 'dark' ? 'dark' : 'default',
  });
}

export async function parseAndValidateMermaidSource(
  source: string,
  theme: MermaidTheme = 'light'
): Promise<MermaidDiagramBudget> {
  validateMermaidSource(source);
  initializeMermaidRenderer(theme);

  try {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
    const diagramType = diagram.getType();
    const edgeCount = countParsedMermaidEdges(diagramType, diagram.db);
    if (edgeCount > MAX_MERMAID_EDGES) {
      throw new MermaidPreviewPolicyError('restricted');
    }
    return { diagramType, edgeCount };
  } catch (error) {
    if (error instanceof MermaidPreviewPolicyError) throw error;
    throw new MermaidPreviewPolicyError(isNativeEdgeLimitError(error) ? 'restricted' : 'invalid');
  }
}

function countParsedMermaidEdges(diagramType: string, database: unknown): number {
  switch (diagramType) {
    case 'flowchart-v2':
    case 'flowchart-elk':
    case 'agentflow':
    case 'block':
      return readArray(database, 'getEdges').length;
    case 'er':
      return readArray(database, 'getRelationships').length;
    case 'sequence':
      return readArray(database, 'getMessages').filter(isCountedSequenceMessage).length;
    case 'classDiagram':
    case 'stateDiagram':
      return readArray(database, 'getRelations').length;
    case 'architecture':
      return readArray(database, 'getEdges').length;
    case 'requirement':
    case 'usecase':
      return readArray(database, 'getRelationships').length;
    case 'sankey':
      return readArray(database, 'getLinks').length;
    case 'mindmap':
      return countMindmapConnections(readValue(database, 'getMindmap'));
    case 'gitGraph':
      return countGitGraphConnections(readValue(database, 'getCommits'));
    default:
      throw new MermaidPreviewPolicyError('restricted');
  }
}

function isCountedSequenceMessage(record: unknown): boolean {
  if (typeof record !== 'object' || record === null) return true;
  const type = (record as { readonly type?: unknown }).type;
  return typeof type !== 'number' || !nonArrowSequenceMessageTypes.has(type);
}

function readArray(database: unknown, accessorName: string): unknown[] {
  const value = readValue(database, accessorName);
  if (!Array.isArray(value)) throw new MermaidPreviewPolicyError('restricted');
  return value;
}

function readValue(database: unknown, accessorName: string): unknown {
  if (typeof database !== 'object' || database === null) {
    throw new MermaidPreviewPolicyError('restricted');
  }
  const accessor = (database as Record<string, unknown>)[accessorName];
  if (typeof accessor !== 'function') throw new MermaidPreviewPolicyError('restricted');
  return accessor.call(database);
}

function countMindmapConnections(root: unknown): number {
  if (root === null || root === undefined) return 0;
  const pending: unknown[] = [root];
  const visited = new WeakSet<object>();
  let connections = 0;

  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current !== 'object' || current === null || visited.has(current)) {
      throw new MermaidPreviewPolicyError('restricted');
    }
    visited.add(current);
    const children = (current as { children?: unknown }).children;
    if (!Array.isArray(children)) throw new MermaidPreviewPolicyError('restricted');
    connections += children.length;
    if (connections > MAX_MERMAID_EDGES) return connections;
    pending.push(...children);
  }

  return connections;
}

function countGitGraphConnections(value: unknown): number {
  if (!(value instanceof Map)) throw new MermaidPreviewPolicyError('restricted');
  let connections = 0;
  for (const commit of value.values()) {
    if (typeof commit !== 'object' || commit === null) {
      throw new MermaidPreviewPolicyError('restricted');
    }
    const parents = (commit as { parents?: unknown }).parents;
    if (!Array.isArray(parents) || parents.some((parent) => typeof parent !== 'string')) {
      throw new MermaidPreviewPolicyError('restricted');
    }
    connections += parents.length;
    if (connections > MAX_MERMAID_EDGES) return connections;
  }
  return connections;
}

function isNativeEdgeLimitError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.startsWith('Edge limit exceeded.')
  );
}
