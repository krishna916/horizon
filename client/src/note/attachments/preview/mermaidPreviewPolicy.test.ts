// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import mermaid from 'mermaid';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_EMBEDDED_DIAGRAMS,
  MAX_MERMAID_EDGES,
  MAX_MERMAID_SOURCE_UNITS,
  validateMermaidSource,
} from './mermaidPreviewPolicy';
import { initializeMermaidRenderer, parseAndValidateMermaidSource } from './mermaidSandboxPolicy';

const mermaidTestOverrides = vi.hoisted(() => ({
  diagramFactory: null as (() => unknown) | null,
}));

interface ValidationMeasurement {
  readonly durationMs: number;
  readonly rejected: boolean;
}

function measureMermaidValidation(source: string): ValidationMeasurement {
  const startedAt = performance.now();
  let rejected = false;
  try {
    validateMermaidSource(source);
  } catch {
    rejected = true;
  }
  return { durationMs: performance.now() - startedAt, rejected };
}

function median(values: readonly number[]): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)]!;
}

function expectLinearValidationGrowth(sourceAtN: string, sourceAtFourN: string): void {
  expect(sourceAtN.length).toBeLessThanOrEqual(MAX_MERMAID_SOURCE_UNITS);
  expect(sourceAtFourN.length).toBeLessThanOrEqual(MAX_MERMAID_SOURCE_UNITS);
  expect(measureMermaidValidation(sourceAtN).rejected).toBe(false);

  const smallRuns = Array.from({ length: 3 }, () => measureMermaidValidation(sourceAtN));
  const largeRuns = Array.from({ length: 3 }, () => measureMermaidValidation(sourceAtFourN));
  expect(smallRuns.every((run) => !run.rejected)).toBe(true);
  expect(largeRuns.every((run) => !run.rejected)).toBe(true);

  const smallMedianMs = median(smallRuns.map((run) => run.durationMs));
  const largeMedianMs = median(largeRuns.map((run) => run.durationMs));
  expect(largeMedianMs).toBeLessThan(8 * Math.max(smallMedianMs, 1));
}

vi.mock('mermaid', async () => {
  const actual = await vi.importActual<typeof import('mermaid')>('mermaid');
  const actualMermaidApi = actual.default.mermaidAPI;
  const mermaidApi = {
    ...actualMermaidApi,
    getConfig: actualMermaidApi.getConfig.bind(actualMermaidApi),
    getDiagramFromText: (...args: Parameters<typeof actualMermaidApi.getDiagramFromText>) =>
      mermaidTestOverrides.diagramFactory === null
        ? actualMermaidApi.getDiagramFromText(...args)
        : mermaidTestOverrides.diagramFactory(),
  };
  const defaultExport = { ...actual.default, mermaidAPI: mermaidApi };

  return { ...actual, default: defaultExport };
});

type DiagramFixture = {
  readonly name: string;
  readonly make: (edges: number) => string;
};

const relationshipDiagrams: readonly DiagramFixture[] = [
  {
    name: 'flowchart',
    make: (edges) =>
      `flowchart TD\n${Array.from({ length: edges }, (_, index) => `N${index} --> N${index + 1}`).join('\n')}`,
  },
  {
    name: 'graph',
    make: (edges) =>
      `graph LR\n${Array.from({ length: edges }, (_, index) => `N${index} --> N${index + 1}`).join('\n')}`,
  },
  {
    name: 'flowchart-elk',
    make: (edges) =>
      `flowchart-elk TD\n${Array.from({ length: edges }, (_, index) => `N${index} --> N${index + 1}`).join('\n')}`,
  },
  {
    name: 'agentflow',
    make: (edges) =>
      `agentflow LR\n${Array.from({ length: edges }, (_, index) => `N${index} --> N${index + 1}`).join('\n')}`,
  },
  {
    name: 'block connections',
    make: (edges) =>
      `block-beta\ncolumns 1\n${Array.from({ length: edges + 1 }, (_, index) => `N${index}`).join('\n')}\n${Array.from({ length: edges }, (_, index) => `N${index} --> N${index + 1}`).join('\n')}`,
  },
  {
    name: 'ER relationships',
    make: (edges) =>
      `erDiagram\n${Array.from({ length: edges }, (_, index) => `E${index} ||--o{ E${index + 1} : rel`).join('\n')}`,
  },
  {
    name: 'sequence messages',
    make: (edges) =>
      `sequenceDiagram\nparticipant A\nparticipant B\n${Array.from({ length: edges }, (_, index) => `A->>B: m${index}`).join('\n')}`,
  },
  {
    name: 'class relations',
    make: (edges) =>
      `classDiagram\n${Array.from({ length: edges }, (_, index) => `C${index} --> C${index + 1}`).join('\n')}`,
  },
  {
    name: 'state transitions',
    make: (edges) =>
      `stateDiagram-v2\n${Array.from({ length: edges }, (_, index) => `S${index} --> S${index + 1}`).join('\n')}`,
  },
  {
    name: 'architecture connections',
    make: (edges) =>
      `architecture-beta\n${Array.from({ length: edges + 1 }, (_, index) => `service s${index}(server)[S${index}]`).join('\n')}\n${Array.from({ length: edges }, (_, index) => `s${index}:R -- L:s${index + 1}`).join('\n')}`,
  },
  {
    name: 'requirement relationships',
    make: (edges) =>
      `requirementDiagram\nrequirement R {\nid: R\ntext: Req\nrisk: low\nverifymethod: test\n}\n${Array.from({ length: edges }, (_, index) => `element E${index} {\ntype: system\ndocref: D\n}\nE${index} - satisfies -> R`).join('\n')}`,
  },
  {
    name: 'use case relationships',
    make: (edges) =>
      `usecase-beta\n${Array.from({ length: edges }, (_, index) => `U${index} --> V${index}`).join('\n')}`,
  },
  {
    name: 'mindmap parent-child connections',
    make: (edges) =>
      `mindmap\nroot((root))\n${Array.from({ length: edges }, (_, index) => `  child${index}`).join('\n')}`,
  },
  {
    name: 'gitGraph commit parent connections',
    make: (edges) => `gitGraph\n${Array.from({ length: edges + 1 }, () => 'commit').join('\n')}`,
  },
  {
    name: 'Sankey links',
    make: (edges) =>
      `sankey-beta\n${Array.from({ length: edges }, (_, index) => `N${index},N${index + 1},1`).join('\n')}`,
  },
];

async function expectSyntheticSequenceRecordToExceedBudget(extraRecord: unknown) {
  mermaidTestOverrides.diagramFactory = async () => ({
    getType: () => 'sequence',
    db: {
      getMessages: () => [
        ...Array.from({ length: MAX_MERMAID_EDGES }, () => ({ type: 0 })),
        extraRecord,
      ],
    },
  });

  try {
    await expect(
      parseAndValidateMermaidSource('sequenceDiagram\nA->>B: message')
    ).rejects.toMatchObject({ failureKind: 'restricted' });
  } finally {
    mermaidTestOverrides.diagramFactory = null;
  }
}

describe('Mermaid preview policy', () => {
  it('keeps the Mermaid parser out of the parent preview dependency path', async () => {
    const [componentSource, policySource] = await Promise.all([
      readFile('src/note/attachments/preview/MermaidPreview.tsx', 'utf8'),
      readFile('src/note/attachments/preview/mermaidPreviewPolicy.ts', 'utf8'),
    ]);

    expect(componentSource).not.toMatch(/from ['"]mermaid['"]/);
    expect(policySource).not.toMatch(/from ['"]mermaid['"]/);
  });

  it('publishes the approved inclusive source, edge, and embedded-diagram budgets', () => {
    expect(MAX_MERMAID_SOURCE_UNITS).toBe(50_000);
    expect(MAX_MERMAID_EDGES).toBe(500);
    expect(MAX_EMBEDDED_DIAGRAMS).toBe(20);
  });

  it('accepts exactly 50,000 UTF-16 code units and rejects one more', () => {
    expect(() => validateMermaidSource('x'.repeat(50_000))).not.toThrow();
    expect(() => validateMermaidSource('x'.repeat(50_001))).toThrow();
  });

  it.each([
    ['direct security harness probe', 'flowchart TD\n  A[A] --> B[B]'],
    ['component harness probe', 'flowchart TD\n  A[Alpha] --> B[Beta]'],
  ])('accepts the %s before Mermaid renders it', async (_name, source) => {
    await expect(parseAndValidateMermaidSource(source)).resolves.toMatchObject({
      diagramType: 'flowchart-v2',
      edgeCount: 1,
    });
  });

  it('counts a non-BMP symbol as two UTF-16 code units', () => {
    expect('🗺️'.length).toBe(3);
    expect(() => validateMermaidSource('😀'.repeat(25_000))).not.toThrow();
    expect(() => validateMermaidSource('😀'.repeat(25_001))).toThrow();
  });

  it('pins strict rendering, disabled HTML labels and protected complexity settings', () => {
    initializeMermaidRenderer('dark');
    const config = mermaid.mermaidAPI.getConfig();

    expect(config.securityLevel).toBe('strict');
    expect(config.startOnLoad).toBe(false);
    expect(config.htmlLabels).toBe(false);
    expect(config.flowchart?.htmlLabels).toBe(false);
    expect(config.maxTextSize).toBe(MAX_MERMAID_SOURCE_UNITS);
    expect(config.maxEdges).toBe(MAX_MERMAID_EDGES);
    expect(config.suppressErrorRendering).toBe(true);
    expect(config.secure).toEqual(expect.arrayContaining(['securityLevel', 'maxEdges', 'theme']));
  });

  it.each([
    ['initialization directive', '%%{init: {securityLevel: "loose"}}%%\nflowchart TD\nA --> B'],
    ['YAML frontmatter', '---\nconfig:\n  securityLevel: loose\n---\nflowchart TD\nA --> B'],
    ['custom class CSS', 'flowchart TD\nA --> B\nclassDef danger fill:#f00'],
    ['custom node CSS', 'flowchart TD\nA --> B\nstyle A fill:#f00'],
    ['link styling', 'flowchart TD\nA --> B\nlinkStyle 0 stroke:#f00'],
    ['click callback', 'flowchart TD\nA --> B\nclick A call runCallback'],
    ['external link', 'flowchart TD\nA --> B\nclick A "https://example.invalid/"'],
    ['external resource URL', 'flowchart TD\nA[https://example.invalid/image.png] --> B'],
    [
      'external CSS URL',
      'flowchart TD\nA --> B\nstyle A background:url(https://example.invalid/x)',
    ],
    [
      'icon or image resource',
      'architecture-beta\nservice api(server)[API]\nicon: https://example.invalid/icon.svg',
    ],
    ['multiline icon directive', 'architecture-beta\nicon\n: https://example.invalid/icon.svg'],
    ['raw HTML element', 'flowchart TD\nA[<img src=x onerror=alert(1)>] --> B'],
  ])('rejects %s before Mermaid can process it', (_name, source) => {
    expect(() => validateMermaidSource(source)).toThrow();
  });

  it.each([
    ['inline style', 'flowchart TD; A --> B; style A fill:#f00;'],
    ['mixed-case style with whitespace', 'flowchart TD ; A-->B ; \t StYlE \t A fill:#f00 ;'],
    ['click callback', 'flowchart TD; A-->B; click A callback'],
    ['mixed-case class definition', 'flowchart TD; A-->B; cLaSsDeF x fill:#f00'],
    ['link styling', 'flowchart TD; A-->B; linkStyle 0 stroke:red'],
    ['CSS class assignment statement', 'flowchart TD; A-->B; cssClass "A" x'],
  ])('rejects restricted semicolon-delimited %s statements', (_name, source) => {
    expect(() => validateMermaidSource(source)).toThrow();
  });

  it('validates many empty lines with linear growth', () => {
    const sourceAtN = (lines: number) => 'graph TD\n' + '\n'.repeat(lines) + 'A-->B';
    expectLinearValidationGrowth(sourceAtN(10_000), sourceAtN(40_000));
  }, 60_000);

  it('validates many whitespace-only lines with linear growth', () => {
    const sourceAtN = (lines: number) => 'graph TD\n' + ' \n'.repeat(lines) + 'A-->B';
    expectLinearValidationGrowth(sourceAtN(5_000), sourceAtN(20_000));
  }, 60_000);

  it('validates a long incomplete-tag label with linear growth', () => {
    const sourceAtN = (labels: number) => 'graph TD\nA["' + '<a'.repeat(labels) + '"]';
    expectLinearValidationGrowth(sourceAtN(5_000), sourceAtN(20_000));
  }, 60_000);

  it('accepts a long label containing incomplete tag-like text but still rejects complete tags', () => {
    expect(() => validateMermaidSource('graph TD\nA["' + '<a'.repeat(12_000) + '"]')).not.toThrow();
    expect(() => validateMermaidSource('graph TD\nA[<a href="x">label</a>]')).toThrow();
  });

  it.each([
    ['a quote preceded by a backslash', `flowchart TD; A["x\\"]; style A fill:#f00`],
    ['a comment quote before a new line', '%% "\nstyle A fill:#f00'],
    ['a quote preceded by a backslash before click', `flowchart TD; A["x\\"]; click A cb`],
    ['an unmatched quote before a same-line directive', 'flowchart TD; A["x; style A fill:#f00'],
  ])('does not let %s hide a restricted statement', (_name, source) => {
    expect(() => validateMermaidSource(source)).toThrow();
  });

  it('accepts and parses valid semicolon-separated graph statements', async () => {
    await expect(parseAndValidateMermaidSource('graph LR; A-->B; B-->C;')).resolves.toMatchObject({
      edgeCount: 2,
    });
  });

  it.each([
    ['style', 'flowchart TD; A["x; style y"]-->B;'],
    ['click', 'flowchart TD; A["click; here"]-->B;'],
  ])('keeps semicolon-delimited %s text inside quoted labels inert', async (_name, source) => {
    expect(() => validateMermaidSource(source)).not.toThrow();
    await expect(parseAndValidateMermaidSource(source)).resolves.toMatchObject({ edgeCount: 1 });
  });

  it.each(relationshipDiagrams)('allows 500 $name and rejects 501', async ({ make }) => {
    const atLimit = await parseAndValidateMermaidSource(make(500));
    expect(atLimit.edgeCount).toBe(500);
    await expect(parseAndValidateMermaidSource(make(501))).rejects.toThrow();
  });

  it('allows 500 sequence arrows with notes and loop/alt controls', async () => {
    const sequence = relationshipDiagrams.find(({ name }) => name === 'sequence messages');
    if (!sequence) throw new Error('Sequence diagram fixture is required.');

    await expect(
      parseAndValidateMermaidSource(
        `${sequence.make(500)}\n` +
          'Note over A: summary\n' +
          'loop retry\nNote over A: retry note\nend\n' +
          'alt accepted\nNote over A: accepted branch\n' +
          'else skipped\nNote over A: skipped branch\nend'
      )
    ).resolves.toMatchObject({
      diagramType: 'sequence',
      edgeCount: 500,
    });
  });

  it.each([
    ['central connection', { type: 59 }],
    ['reverse central connection', { type: 60 }],
    ['dual central connection', { type: 61 }],
    ['unknown type', { type: 999 }],
    ['missing type', {}],
  ])('counts a sequence record with %s toward the edge budget', async (_name, record) => {
    await expectSyntheticSequenceRecordToExceedBudget(record);
  });

  it('rejects malformed syntax and every diagram type without a verified edge accessor', async () => {
    await expect(parseAndValidateMermaidSource('flowchart TD\nA -->')).rejects.toThrow();
    await expect(parseAndValidateMermaidSource('pie title Unsupported\n"A": 40')).rejects.toThrow();
    await expect(
      parseAndValidateMermaidSource(
        'gantt\ndateFormat YYYY-MM-DD\nsection A\nTask: t, 2020-01-01, 1d'
      )
    ).rejects.toThrow();
  });
});
