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

test('reports raw numeric z-index utilities in TypeScript source', () => {
  const violations = scanSource('src/Example.tsx', '<div className="z-20" />\n');

  assert.deepEqual(violations, [{ file: 'src/Example.tsx', line: 1, utility: 'z-20' }]);
});

test('reports arbitrary z-index utilities and accepts named variables', () => {
  const violations = scanSource('src/Example.tsx', '<div className="z-[101] z-(--z-dialog)" />\n');

  assert.deepEqual(violations, [{ file: 'src/Example.tsx', line: 1, utility: 'z-[101]' }]);
});

test('reports numeric CSS z-index declarations outside the root scale block', () => {
  const violations = scanStylesheet(
    'src/index.css',
    ':root {\n  --z-raised: 10;\n}\n.panel {\n  z-index: 50;\n}\n'
  );

  assert.deepEqual(violations, [{ file: 'src/index.css', line: 5, declaration: 'z-index: 50' }]);
});

test('scans .ts, .tsx, and CSS while ignoring only the unused App.css template', () => {
  const clientRoot = mkdtempSync(path.join(tmpdir(), 'check-z-index-'));
  const sourceDirectory = path.join(clientRoot, 'src');
  mkdirSync(sourceDirectory);

  try {
    writeFileSync(path.join(sourceDirectory, 'Example.ts'), 'const layer = "z-10";\n');
    writeFileSync(path.join(sourceDirectory, 'Example.tsx'), '<div className="z-[70]" />\n');
    writeFileSync(path.join(sourceDirectory, 'index.css'), '.panel { z-index: 5; }\n');
    writeFileSync(path.join(sourceDirectory, 'App.css'), '.template { z-index: 1; }\n');

    assert.deepEqual(IGNORED_CSS_FILES, ['src/App.css']);
    assert.deepEqual(scanClientSources(clientRoot), [
      { file: 'src/Example.ts', line: 1, utility: 'z-10' },
      { file: 'src/Example.tsx', line: 1, utility: 'z-[70]' },
      { file: 'src/index.css', line: 1, declaration: 'z-index: 5' },
    ]);
  } finally {
    rmSync(clientRoot, { recursive: true, force: true });
  }
});
