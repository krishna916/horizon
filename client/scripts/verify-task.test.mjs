import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectSpecs } from './verify-task.mjs';

const existingSpecFiles = [
  'e2e/mocked/notes-editing.spec.ts',
  'e2e/real/a11y-axe.spec.ts',
  'e2e/real/cross-tab-session.spec.ts',
  'e2e/real/notes-browsing.spec.ts',
  'e2e/real/responsive-shell.spec.ts',
  'e2e/real/shell-layer-matrix.spec.ts',
  'e2e/real/smoke.spec.ts',
  'e2e/real/tasks-list.spec.ts',
];

function select(changedPaths, cliArgs = []) {
  return selectSpecs({ changedPaths, cliArgs, existingSpecFiles });
}

function selectedPaths(selection) {
  return selection.realSpecs.map(({ path: specPath }) => specPath);
}

test('maps Note source changes to Notes real specs and adds a11y-axe', () => {
  const selection = select(['client/src/note/NoteEditorPage.tsx']);

  assert.deepEqual(selectedPaths(selection), [
    'e2e/real/a11y-axe.spec.ts',
    'e2e/real/notes-browsing.spec.ts',
  ]);
  assert.match(selection.realSpecs[0].reason, /client\/src.*a11y-axe/);
});

test('maps Task source changes to Task real specs and adds a11y-axe', () => {
  const selection = select(['client/src/task/TaskRow.tsx']);

  assert.deepEqual(selectedPaths(selection), [
    'e2e/real/a11y-axe.spec.ts',
    'e2e/real/tasks-list.spec.ts',
  ]);
});

test('maps app layout changes to the shell real specs and adds a11y-axe', () => {
  const selection = select(['client/src/app/layout/AppShell.tsx']);

  assert.deepEqual(selectedPaths(selection), [
    'e2e/real/a11y-axe.spec.ts',
    'e2e/real/cross-tab-session.spec.ts',
    'e2e/real/responsive-shell.spec.ts',
    'e2e/real/shell-layer-matrix.spec.ts',
  ]);
});

test('maps session changes to the shell real specs and adds a11y-axe', () => {
  const selection = select(['client/src/user/session/AuthSessionProvider.tsx']);

  assert.deepEqual(selectedPaths(selection), [
    'e2e/real/a11y-axe.spec.ts',
    'e2e/real/cross-tab-session.spec.ts',
    'e2e/real/responsive-shell.spec.ts',
    'e2e/real/shell-layer-matrix.spec.ts',
  ]);
});

test('adds a11y-axe for any client source change', () => {
  const selection = select(['client/src/home/HomeComponent.tsx']);

  assert.ok(selectedPaths(selection).includes('e2e/real/a11y-axe.spec.ts'));
  assert.equal(
    selectedPaths(selection).length,
    existingSpecFiles.filter((path) => path.startsWith('e2e/real/')).length
  );
});

test('runs the full real suite for an unmapped client path', () => {
  const selection = select(['client/e2e/support/keyboard.ts']);

  assert.deepEqual(
    selectedPaths(selection),
    existingSpecFiles.filter((path) => path.startsWith('e2e/real/')).sort()
  );
  assert.ok(selection.realSpecs.every(({ reason }) => /full real suite/.test(reason)));
});

test('docs changes add nothing beyond explicit CLI args', () => {
  const selection = select(['docs/guide.md'], ['tasks-list']);

  assert.deepEqual(selectedPaths(selection), ['e2e/real/tasks-list.spec.ts']);
  assert.match(selection.realSpecs[0].reason, /CLI arg tasks-list/);
  assert.deepEqual(selection.repeatSpecs, []);
});

test('does not invent real specs for docs-only changes without CLI args', () => {
  const selection = select(['docs/guide.md']);

  assert.deepEqual(selection, { realSpecs: [], repeatSpecs: [] });
});

test('selects the full real suite for server changes', () => {
  const selection = select(['server/src/main/java/App.java']);

  assert.deepEqual(
    selectedPaths(selection),
    existingSpecFiles.filter((path) => path.startsWith('e2e/real/')).sort()
  );
  assert.ok(
    selection.realSpecs.every(({ reason }) =>
      reason.includes('full real suite because of server/src/main/java/App.java')
    )
  );
});

test('selects an existing changed real spec and marks it for repeat', () => {
  const selection = select(['client/e2e/real/tasks-list.spec.ts']);

  assert.deepEqual(selectedPaths(selection), ['e2e/real/tasks-list.spec.ts']);
  assert.deepEqual(selection.repeatSpecs, [
    {
      path: 'e2e/real/tasks-list.spec.ts',
      suite: 'real',
      reason: 'changed real spec',
    },
  ]);
});

test('repeats changed mocked and real specs that still exist', () => {
  const selection = select([
    'client/e2e/mocked/notes-editing.spec.ts',
    'client/e2e/real/tasks-list.spec.ts',
  ]);

  assert.deepEqual(selection.repeatSpecs, [
    {
      path: 'e2e/mocked/notes-editing.spec.ts',
      suite: 'mocked',
      reason: 'changed mocked spec',
    },
    {
      path: 'e2e/real/tasks-list.spec.ts',
      suite: 'real',
      reason: 'changed real spec',
    },
  ]);
});

test('does not select or repeat a deleted real spec', () => {
  const selection = select(['client/e2e/real/deleted-from-branch.spec.ts']);

  assert.deepEqual(selection.realSpecs, []);
  assert.deepEqual(selection.repeatSpecs, []);
});

test('accepts a bare CLI spec name', () => {
  const selection = select([], ['tasks-list']);

  assert.deepEqual(selectedPaths(selection), ['e2e/real/tasks-list.spec.ts']);
});

test('accepts a CLI spec path', () => {
  const selection = select([], ['client/e2e/real/tasks-list.spec.ts']);

  assert.deepEqual(selectedPaths(selection), ['e2e/real/tasks-list.spec.ts']);
});
