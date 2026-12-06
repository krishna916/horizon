import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { loadCatalog } from './catalog.mjs';
import { scanMarkers } from './scan.mjs';
import { evaluateGate } from './gate.mjs';
import { renderMarkdown } from './report.mjs';
import { computeStatus } from './status.mjs';

const temporaryDirectories = [];

function makeDir() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'horizon-e2e-coverage-'));
  temporaryDirectories.push(directory);
  return directory;
}

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('loadCatalog', () => {
  const story71 = `issue: 71
title: Notes
criteria:
  - id: AC-71.1
    text: First criterion
    level: e2e
  - id: AC-71.2
    text: Second criterion
    level: any
    waiver: Needs a forced crash
  - id: AC-71.3
    status: retired
`;
  const journeys = `- id: J-NOTE-SIGNOUT-UNSAVED
  title: Sign out with unsaved edits
  relatedIssues: [87]
  steps: login then logout
`;

  test('reads stories and journeys, forcing journeys to the e2e level', () => {
    const dir = writeTree(makeDir(), {
      'stories/71.yaml': story71,
      'journeys.yaml': journeys,
    });
    const { entries, errors } = loadCatalog(dir);
    assert.deepEqual(errors, []);
    const byId = Object.fromEntries(entries.map((entry) => [entry.id, entry]));
    assert.equal(byId['AC-71.1'].level, 'e2e');
    assert.equal(byId['AC-71.1'].text, 'First criterion');
    assert.equal(byId['AC-71.1'].source, 'stories/71.yaml');
    assert.equal(byId['AC-71.2'].waiver, 'Needs a forced crash');
    assert.equal(byId['AC-71.3'].retired, true);
    assert.equal(byId['J-NOTE-SIGNOUT-UNSAVED'].level, 'e2e');
    assert.equal(byId['J-NOTE-SIGNOUT-UNSAVED'].source, 'journeys.yaml');
    assert.equal(byId['AC-71.1'].retired, false);
  });

  test('reports a duplicate ID naming it', () => {
    const dir = writeTree(makeDir(), {
      'stories/71.yaml': story71,
      'stories/72.yaml': `issue: 72
title: Other
criteria:
  - id: AC-71.1
    text: Dup
    level: any
`,
    });
    const { errors } = loadCatalog(dir);
    assert.ok(errors.some((error) => error.includes('AC-71.1') && /duplicate/i.test(error)));
  });

  test('reports malformed IDs and a missing level on a live criterion', () => {
    const dir = writeTree(makeDir(), {
      'stories/9.yaml': `issue: 9
title: Bad
criteria:
  - id: AC-9
    text: No number
    level: any
  - id: AC-9.2
    text: No level
`,
    });
    const { errors } = loadCatalog(dir);
    assert.ok(errors.some((error) => error.includes('AC-9') && /malformed/i.test(error)));
    assert.ok(errors.some((error) => error.includes('AC-9.2') && /level/i.test(error)));
  });
});

describe('scanMarkers', () => {
  const scan = (files, kind = 'real') => {
    const dir = writeTree(makeDir(), files);
    return scanMarkers([{ dir, kind }]).map((marker) => ({
      ...marker,
      file: path.relative(dir, marker.file),
    }));
  };

  test('finds a Playwright tag with its line number', () => {
    const markers = scan({
      'a.spec.ts': `import { test } from '@playwright/test';

test('x', { tag: ['@AC-71.2'] }, async () => {});
`,
    });
    assert.deepEqual(markers, [
      { id: 'AC-71.2', kind: 'real', file: 'a.spec.ts', line: 3, skipped: false },
    ]);
  });

  test('finds several tags on one test', () => {
    const markers = scan({
      'a.spec.ts': `test('x', { tag: ['@AC-71.2', '@J-NOTE-FLOW'] }, async () => {});\n`,
    });
    assert.deepEqual(markers.map((marker) => marker.id).sort(), ['AC-71.2', 'J-NOTE-FLOW']);
  });

  test('a @covers comment above it( yields one marker per ID', () => {
    const markers = scan(
      {
        'a.test.ts': `describe('x', () => {
  // @covers AC-71.4, AC-71.5
  it('does it', () => {});
});
`,
      },
      'other'
    );
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.line, marker.skipped, marker.kind]),
      [
        ['AC-71.4', 2, false, 'other'],
        ['AC-71.5', 2, false, 'other'],
      ]
    );
  });

  test('a tag on test.skip( or test.fixme( is skipped', () => {
    const markers = scan({
      'a.spec.ts': `test.skip('x', { tag: ['@AC-1.1'] }, async () => {});
test.fixme('y', { tag: ['@AC-1.2'] }, async () => {});
`,
    });
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.skipped]),
      [
        ['AC-1.1', true],
        ['AC-1.2', true],
      ]
    );
  });

  test('a @covers above it.skip( / it.todo( is skipped', () => {
    const markers = scan({
      'a.test.ts': `// @covers AC-2.1
it.skip('a', () => {});
// @covers AC-2.2
it.todo('b');
`,
    });
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.skipped]),
      [
        ['AC-2.1', true],
        ['AC-2.2', true],
      ]
    );
  });

  test('a @covers above a @Disabled JUnit test is skipped, above a live one is not', () => {
    const markers = scan(
      {
        'FooTest.java': `class FooTest {
    // @covers BUG-87.1
    @Disabled
    @Test
    void off() {}

    // @covers BUG-87.2
    @DisplayName("on")
    @Test
    void on() {}
}
`,
      },
      'other'
    );
    assert.deepEqual(
      markers.map((marker) => [marker.id, marker.skipped]),
      [
        ['BUG-87.1', true],
        ['BUG-87.2', false],
      ]
    );
  });

  test('ignores node_modules and a comment that is not above a test', () => {
    const markers = scan({
      'node_modules/pkg/a.spec.ts': `test('x', { tag: ['@AC-9.9'] }, () => {});\n`,
      'b.ts': `// @covers AC-3.1\nconst value = 1;\n`,
    });
    assert.deepEqual(markers, []);
  });
});

describe('computeStatus', () => {
  const entry = (id, level, extra = {}) => ({
    id,
    level,
    text: id,
    source: 'stories/1.yaml',
    retired: false,
    ...extra,
  });
  const marker = (id, kind, extra = {}) => ({
    id,
    kind,
    file: `${kind}.ts`,
    line: 1,
    skipped: false,
    ...extra,
  });
  const statusOf = (entries, markers, id) =>
    computeStatus(entries, markers).find((status) => status.id === id);

  test('an e2e criterion with only a faked/unit marker is a gap', () => {
    assert.equal(
      statusOf([entry('AC-1.1', 'e2e')], [marker('AC-1.1', 'other')], 'AC-1.1').status,
      'gap'
    );
  });

  test('an e2e criterion with a real marker is covered', () => {
    const status = statusOf([entry('AC-1.1', 'e2e')], [marker('AC-1.1', 'real')], 'AC-1.1');
    assert.equal(status.status, 'covered');
    assert.equal(status.real.length, 1);
  });

  test('an any criterion is covered by an other marker', () => {
    assert.equal(
      statusOf([entry('AC-1.1', 'any')], [marker('AC-1.1', 'other')], 'AC-1.1').status,
      'covered'
    );
  });

  test('a waived e2e criterion with an other marker is waived at effective level any', () => {
    const status = statusOf(
      [entry('AC-1.1', 'e2e', { waiver: 'why' })],
      [marker('AC-1.1', 'other')],
      'AC-1.1'
    );
    assert.equal(status.status, 'waived');
    assert.equal(status.effectiveLevel, 'any');
  });

  test('a waived criterion with no markers is a gap', () => {
    assert.equal(statusOf([entry('AC-1.1', 'e2e', { waiver: 'why' })], [], 'AC-1.1').status, 'gap');
  });

  test('retired entries are absent', () => {
    const entries = [entry('AC-1.1', 'e2e', { retired: true })];
    assert.deepEqual(computeStatus(entries, [marker('AC-1.1', 'real')]), []);
  });

  test('skipped markers do not count', () => {
    const status = statusOf(
      [entry('AC-1.1', 'any')],
      [marker('AC-1.1', 'real', { skipped: true })],
      'AC-1.1'
    );
    assert.equal(status.status, 'gap');
    assert.equal(status.real.length, 0);
  });
});

describe('evaluateGate', () => {
  const status = (id, state, extra = {}) => ({
    id,
    level: 'e2e',
    effectiveLevel: 'e2e',
    status: state,
    source: 'stories/71.yaml',
    real: [],
    other: [],
    ...extra,
  });
  const gate = (overrides) =>
    evaluateGate({
      statuses: [],
      markers: [],
      catalogIds: [],
      baseline: { gaps: [] },
      ...overrides,
    });

  test('passes when every gap is baselined', () => {
    const result = gate({
      statuses: [status('AC-71.2', 'gap'), status('AC-71.1', 'covered')],
      catalogIds: ['AC-71.1', 'AC-71.2'],
      baseline: { gaps: ['AC-71.2'] },
    });
    assert.deepEqual(result, { ok: true, failures: [] });
  });

  test('fails on a new gap', () => {
    const result = gate({ statuses: [status('AC-71.2', 'gap')], catalogIds: ['AC-71.2'] });
    assert.equal(result.ok, false);
    assert.deepEqual(result.failures, [
      'New coverage gap: AC-71.2 (e2e) — add a real e2e test or a waiver',
    ]);
  });

  test('fails on a stale baseline entry that is now covered or waived', () => {
    const result = gate({
      statuses: [status('AC-71.2', 'covered'), status('AC-71.3', 'waived')],
      catalogIds: ['AC-71.2', 'AC-71.3'],
      baseline: { gaps: ['AC-71.2', 'AC-71.3'] },
    });
    assert.deepEqual(result.failures, [
      'Baseline is stale: remove AC-71.2 from e2e/catalog/baseline.json',
      'Baseline is stale: remove AC-71.3 from e2e/catalog/baseline.json',
    ]);
  });

  test('fails on a baseline entry that left the catalogue', () => {
    const result = gate({ baseline: { gaps: ['AC-71.9'] } });
    assert.deepEqual(result.failures, [
      'Baseline is stale: remove AC-71.9 from e2e/catalog/baseline.json',
    ]);
  });

  test('fails on a marker with an unknown or retired ID, naming file:line', () => {
    const result = gate({
      catalogIds: ['AC-71.1'],
      statuses: [status('AC-71.1', 'covered')],
      markers: [
        { id: 'AC-71.9', kind: 'real', file: 'e2e/real/x.spec.ts', line: 12, skipped: false },
        { id: 'AC-71.1', kind: 'real', file: 'e2e/real/x.spec.ts', line: 3, skipped: false },
      ],
    });
    assert.deepEqual(result.failures, ['Unknown or retired ID AC-71.9 at e2e/real/x.spec.ts:12']);
  });
});

describe('renderMarkdown', () => {
  test('prints the summary line and a row per ID with locations', () => {
    const statuses = [
      {
        id: 'AC-71.1',
        level: 'e2e',
        effectiveLevel: 'e2e',
        status: 'covered',
        source: 'stories/71.yaml',
        real: [
          { id: 'AC-71.1', kind: 'real', file: 'e2e/real/n.spec.ts', line: 4, skipped: false },
        ],
        other: [],
      },
      {
        id: 'AC-71.2',
        level: 'e2e',
        effectiveLevel: 'e2e',
        status: 'gap',
        source: 'stories/71.yaml',
        real: [],
        other: [],
      },
      {
        id: 'J-SMOKE',
        level: 'e2e',
        effectiveLevel: 'any',
        status: 'waived',
        source: 'journeys.yaml',
        real: [],
        other: [{ id: 'J-SMOKE', kind: 'other', file: 'src/a.test.ts', line: 9, skipped: false }],
      },
    ];
    const markdown = renderMarkdown(statuses, { baseline: { gaps: ['AC-71.2'] } });
    assert.ok(markdown.includes('1 covered · 1 waived · 1 gaps (1 baselined)'));
    assert.ok(markdown.includes('| ID | Level | Status | Real e2e | Other |'));
    for (const id of ['AC-71.1', 'AC-71.2', 'J-SMOKE']) assert.ok(markdown.includes(`| ${id} |`));
    assert.ok(markdown.includes('e2e/real/n.spec.ts:4'));
    assert.ok(markdown.includes('src/a.test.ts:9'));
  });
});
