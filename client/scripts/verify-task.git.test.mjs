import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { collectChangedPaths, selectSpecs } from './verify-task.mjs';

const existingSpecFiles = [
  'e2e/real/a11y-axe.spec.ts',
  'e2e/real/notes-browsing.spec.ts',
  'e2e/real/tasks-list.spec.ts',
];

let repo;

function moveFile(from, to) {
  mkdirSync(path.dirname(path.join(repo, to)), { recursive: true });
  git('mv', from, to);
}

function git(...args) {
  execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
}

function writeRepoFile(relativePath, content) {
  const fullPath = path.join(repo, relativePath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'verify-task-git-'));
  git('init', '-q', '-b', 'base');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'verify-task test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'diff.renames', 'true');
  writeRepoFile('client/src/note/sample.ts', 'export const sample = 1;\n'.repeat(20));
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

function selectedPaths(changedPaths) {
  return selectSpecs({ changedPaths, existingSpecFiles }).realSpecs.map(({ path: p }) => p);
}

const notesTasksAxe = [
  'e2e/real/a11y-axe.spec.ts',
  'e2e/real/notes-browsing.spec.ts',
  'e2e/real/tasks-list.spec.ts',
];

test('a committed cross-area rename selects specs for both the old and new area', () => {
  moveFile('client/src/note/sample.ts', 'client/src/task/sample.ts');
  git('commit', '-q', '-m', 'move');

  const changedPaths = collectChangedPaths(repo, 'base');

  assert.ok(changedPaths.includes('client/src/note/sample.ts'));
  assert.ok(changedPaths.includes('client/src/task/sample.ts'));
  assert.deepEqual(selectedPaths(changedPaths), notesTasksAxe);
});

test('a staged cross-area rename selects specs for both the old and new area', () => {
  moveFile('client/src/note/sample.ts', 'client/src/task/sample.ts');

  const changedPaths = collectChangedPaths(repo, 'base');

  assert.ok(changedPaths.includes('client/src/note/sample.ts'));
  assert.ok(changedPaths.includes('client/src/task/sample.ts'));
  assert.deepEqual(selectedPaths(changedPaths), notesTasksAxe);
});

test('a code-to-docs rename still reports the client/ source path', () => {
  moveFile('client/src/note/sample.ts', 'docs/sample.ts');
  git('commit', '-q', '-m', 'move to docs');

  const changedPaths = collectChangedPaths(repo, 'base');

  assert.ok(changedPaths.includes('client/src/note/sample.ts'));
  assert.ok(changedPaths.some((changedPath) => changedPath.startsWith('client/')));
});
