import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  IGNORED_CSS_FILES,
  scanClientSources,
  scanSource,
  scanStylesheet,
} from './check-z-index.mjs';

const definedLayers = new Set(['--z-raised', '--z-dialog']);

function summarize(violations) {
  return violations.map(({ kind, value }) => ({ kind, value }));
}

test('reports numeric and arbitrary raw z-index utilities in TypeScript source', () => {
  const violations = scanSource(
    'src/Example.tsx',
    '<div className="z-20 z-[101]" />\n',
    definedLayers
  );

  assert.deepEqual(summarize(violations), [
    { kind: 'raw-utility', value: 'z-20' },
    { kind: 'raw-utility', value: 'z-[101]' },
  ]);
});

test('accepts a defined scale utility and a defined CSS variable reference', () => {
  const violations = scanSource(
    'src/Example.tsx',
    "const className = 'z-(--z-raised)'; const color = 'var(--z-raised)';\n",
    definedLayers
  );

  assert.deepEqual(violations, []);
});

test('reports an undefined scale variable in a z-index utility', () => {
  const violations = scanSource(
    'src/Example.tsx',
    '<div className="z-(--z-missing)" />\n',
    definedLayers
  );

  assert.deepEqual(summarize(violations), [{ kind: 'unknown-layer', value: '--z-missing' }]);
});

test('rejects a z-index utility whose variable is not a z-index scale name', () => {
  const violations = scanSource(
    'src/Example.tsx',
    '<div className="z-(--popover)" />\n',
    definedLayers
  );

  assert.deepEqual(summarize(violations), [
    { kind: 'invalid-utility-variable', value: '--popover' },
  ]);
});

test('reports undefined z-index variables in TypeScript and CSS references', () => {
  const sourceViolations = scanSource(
    'src/Example.ts',
    "const color = 'var(--z-missing)';\n",
    definedLayers
  );
  const cssViolations = scanStylesheet(
    'src/theme.css',
    '.panel { color: var(--z-missing); }\n',
    definedLayers
  );

  assert.deepEqual(summarize(sourceViolations), [{ kind: 'unknown-layer', value: '--z-missing' }]);
  assert.deepEqual(summarize(cssViolations), [{ kind: 'unknown-layer', value: '--z-missing' }]);
});

test('scans CSS @apply utilities and accepts defined scale utilities', () => {
  const violations = scanStylesheet(
    'src/theme.css',
    '@apply z-50;\n@apply z-[5];\n@apply z-(--z-raised);\n',
    definedLayers
  );

  assert.deepEqual(summarize(violations), [
    { kind: 'raw-utility', value: 'z-50' },
    { kind: 'raw-utility', value: 'z-[5]' },
  ]);
});

test('reports arbitrary z-index properties in TypeScript and CSS', () => {
  const sourceViolations = scanSource(
    'src/Example.tsx',
    '<div className="[z-index:var(--z-raised)]" />\n',
    definedLayers
  );
  const cssViolations = scanStylesheet(
    'src/theme.css',
    '.panel { @apply [z-index:5]; }\n',
    definedLayers
  );

  assert.deepEqual(summarize(sourceViolations), [
    { kind: 'arbitrary-property', value: '[z-index:var(--z-raised)]' },
  ]);
  assert.deepEqual(summarize(cssViolations), [
    { kind: 'arbitrary-property', value: '[z-index:5]' },
  ]);
});

test('does not report unrelated arbitrary properties', () => {
  const sourceViolations = scanSource(
    'src/Example.tsx',
    '<div className="[color:red]" />\n',
    definedLayers
  );
  const cssViolations = scanStylesheet(
    'src/theme.css',
    '.panel { @apply [color:red]; }\n',
    definedLayers
  );

  assert.deepEqual(sourceViolations, []);
  assert.deepEqual(cssViolations, []);
});

test('rejects inline zIndex numbers and non-scale values', () => {
  const violations = scanSource(
    'src/Example.tsx',
    'const one = { zIndex: 5 }; const two = { zIndex: "auto" }; const three = { zIndex: fallback }; const four = { zIndex: "var(--x)" };\n',
    definedLayers
  );

  assert.deepEqual(summarize(violations), [
    { kind: 'inline-z-index', value: '5' },
    { kind: 'inline-z-index', value: '"auto"' },
    { kind: 'inline-z-index', value: 'fallback' },
    { kind: 'inline-z-index', value: '"var(--x)"' },
  ]);
});

test('accepts an inline zIndex only when it references a defined scale variable', () => {
  const allowed = scanSource(
    'src/Example.tsx',
    'const style = { zIndex: "var(--z-raised)" };\n',
    definedLayers
  );
  const unknown = scanSource(
    'src/Example.tsx',
    'const style = { zIndex: "var(--z-missing)" };\n',
    definedLayers
  );

  assert.deepEqual(allowed, []);
  assert.deepEqual(summarize(unknown), [
    { kind: 'unknown-layer', value: '--z-missing' },
    { kind: 'inline-z-index', value: '"var(--z-missing)"' },
  ]);
});

test('allows auto and defined variable CSS z-index values only', () => {
  const violations = scanStylesheet(
    'src/theme.css',
    [
      ':root { --z-raised: 10; }',
      '.automatic { z-index: auto; }',
      '.important { z-index: auto !important; }',
      '.named { z-index: var(--z-raised); }',
      '.calculated { z-index: calc(5); }',
      '.fallback { z-index: var(--z-raised, 5); }',
      '.nonScaleFallback { z-index: var(--x, 5); }',
      '.unknown { z-index: var(--z-missing); }',
    ].join('\n'),
    definedLayers
  );

  assert.deepEqual(summarize(violations), [
    { kind: 'unknown-layer', value: '--z-missing' },
    { kind: 'css-z-index', value: 'calc(5)' },
    { kind: 'css-z-index', value: 'var(--z-raised, 5)' },
    { kind: 'css-z-index', value: 'var(--x, 5)' },
    { kind: 'css-z-index', value: 'var(--z-missing)' },
  ]);
});

test('loads scale names from index.css and ignores only the unused App.css template', () => {
  const clientRoot = mkdtempSync(path.join(tmpdir(), 'check-z-index-'));
  const sourceDirectory = path.join(clientRoot, 'src');
  mkdirSync(sourceDirectory);

  try {
    writeFileSync(
      path.join(sourceDirectory, 'index.css'),
      ':root { --z-raised: 10; }\n.layer { z-index: var(--z-raised); }\n'
    );
    writeFileSync(path.join(sourceDirectory, 'Example.ts'), "const layer = 'z-(--z-raised)';\n");
    writeFileSync(
      path.join(sourceDirectory, 'Example.tsx'),
      '<div className="z-10 z-(--z-missing)" />\n'
    );
    writeFileSync(path.join(sourceDirectory, 'loaded.css'), '@apply z-20;\n');
    writeFileSync(
      path.join(sourceDirectory, 'App.css'),
      '.template { z-index: 1; } @apply z-30;\n'
    );

    assert.deepEqual(IGNORED_CSS_FILES, ['src/App.css']);
    assert.deepEqual(summarize(scanClientSources(clientRoot)), [
      { kind: 'raw-utility', value: 'z-10' },
      { kind: 'unknown-layer', value: '--z-missing' },
      { kind: 'raw-utility', value: 'z-20' },
    ]);
  } finally {
    rmSync(clientRoot, { recursive: true, force: true });
  }
});
