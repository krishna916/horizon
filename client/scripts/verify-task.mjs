import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const READINESS_URL = 'http://localhost:8081/actuator/health/readiness';
const REAL_DIRECTORY = 'e2e/real/';
const MOCKED_DIRECTORY = 'e2e/mocked/';
const SHELL_SPEC_NAMES = ['cross-tab-session', 'responsive-shell', 'shell-layer-matrix'];

function normalizeRepoPath(value) {
  const normalized = String(value).replaceAll('\\', '/').replace(/^\.\//, '');
  const clientDirectoryIndex = normalized.lastIndexOf('/client/');
  if (clientDirectoryIndex >= 0) {
    return `client/${normalized.slice(clientDirectoryIndex + '/client/'.length)}`;
  }
  return normalized;
}

function clientRelativePath(value) {
  const normalized = normalizeRepoPath(value);
  return normalized.startsWith('client/') ? normalized.slice('client/'.length) : normalized;
}

function specName(specPath) {
  return path.posix.basename(specPath).replace(/\.spec\.ts$/, '');
}

function resolveCliSpec(argument, realSpecPaths) {
  const normalized = normalizeRepoPath(argument);
  const isPath = normalized.includes('/');

  if (isPath) {
    const relative = clientRelativePath(normalized);
    const withExtension = relative.endsWith('.spec.ts') ? relative : `${relative}.spec.ts`;
    return realSpecPaths.find((specPath) => specPath === withExtension);
  }

  const requestedName = normalized.replace(/\.spec\.ts$/, '');
  return realSpecPaths.find((specPath) => specName(specPath) === requestedName);
}

/**
 * Select the real specs and changed specs to repeat from repository paths and explicit CLI args.
 * The function only uses its arguments, so the folder map can be checked without git or a server.
 */
export function selectSpecs({ changedPaths = [], cliArgs = [], existingSpecFiles = [] }) {
  const existing = new Set(existingSpecFiles.map(clientRelativePath));
  const realSpecPaths = [...existing]
    .filter((specPath) => specPath.startsWith(REAL_DIRECTORY) && specPath.endsWith('.spec.ts'))
    .sort();
  const selected = new Map();
  const repeat = new Map();
  const fullSuiteReasons = new Set();

  function addRealSpec(specPath, reason) {
    if (!existing.has(specPath) || !realSpecPaths.includes(specPath)) return;
    if (!selected.has(specPath)) selected.set(specPath, new Set());
    selected.get(specPath).add(reason);
  }

  function addRepeat(specPath, suite, reason) {
    if (!existing.has(specPath)) return;
    repeat.set(specPath, { path: specPath, suite, reason });
  }

  const normalizedChangedPaths = [...new Set(changedPaths.map(normalizeRepoPath))];
  for (const changedPath of normalizedChangedPaths) {
    const relativePath = clientRelativePath(changedPath);

    if (relativePath.startsWith(REAL_DIRECTORY) && relativePath.endsWith('.spec.ts')) {
      addRealSpec(relativePath, 'changed real spec');
      addRepeat(relativePath, 'real', 'changed real spec');
      continue;
    }

    if (relativePath.startsWith(MOCKED_DIRECTORY) && relativePath.endsWith('.spec.ts')) {
      addRepeat(relativePath, 'mocked', 'changed mocked spec');
      fullSuiteReasons.add(changedPath);
      continue;
    }

    if (changedPath.startsWith('client/src/')) {
      addRealSpec('e2e/real/a11y-axe.spec.ts', 'client/src/** change adds a11y-axe');

      if (changedPath.startsWith('client/src/note/')) {
        for (const specPath of realSpecPaths.filter((candidate) =>
          specName(candidate).startsWith('notes-')
        )) {
          addRealSpec(specPath, 'client/src/note/** maps to Notes real specs');
        }
      } else if (changedPath.startsWith('client/src/task/')) {
        for (const specPath of realSpecPaths.filter((candidate) =>
          specName(candidate).startsWith('tasks-')
        )) {
          addRealSpec(specPath, 'client/src/task/** maps to Task real specs');
        }
      } else if (
        changedPath.startsWith('client/src/app/layout/') ||
        changedPath.startsWith('client/src/user/session/')
      ) {
        for (const name of SHELL_SPEC_NAMES) {
          addRealSpec(
            `${REAL_DIRECTORY}${name}.spec.ts`,
            'shell or session source maps to shell real specs'
          );
        }
      } else {
        fullSuiteReasons.add(changedPath);
      }
      continue;
    }

    if (changedPath.startsWith('client/') || changedPath.startsWith('server/'))
      fullSuiteReasons.add(changedPath);
  }

  if (fullSuiteReasons.size > 0) {
    const reason = `full real suite because of ${[...fullSuiteReasons].sort().join(', ')}`;
    for (const specPath of realSpecPaths) addRealSpec(specPath, reason);
  }

  for (const argument of cliArgs) {
    const specPath = resolveCliSpec(argument, realSpecPaths);
    if (!specPath) {
      throw new Error(
        `Unknown real spec argument "${argument}". Pass a spec name or path that exists.`
      );
    }
    addRealSpec(specPath, `CLI arg ${argument}`);
  }

  return {
    realSpecs: [...selected.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([specPath, reasons]) => ({ path: specPath, reason: [...reasons].join('; ') })),
    repeatSpecs: [...repeat.values()].sort(
      (left, right) => left.suite.localeCompare(right.suite) || left.path.localeCompare(right.path)
    ),
  };
}

function collectSpecFiles(directory, clientRoot) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSpecFiles(fullPath, clientRoot));
    } else if (entry.isFile() && entry.name.endsWith('.spec.ts')) {
      files.push(path.relative(clientRoot, fullPath).split(path.sep).join('/'));
    }
  }
  return files;
}

export function collectChangedPaths(repositoryRoot, baseRef = 'origin/master') {
  const commands = [
    ['diff', '--name-only', '--no-renames', `${baseRef}...HEAD`],
    ['diff', '--name-only', '--no-renames', 'HEAD'],
    ['ls-files', '--others', '--exclude-standard'],
  ];
  const paths = new Set();
  for (const args of commands) {
    const output = execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const changedPath of output.split(/\r?\n/).filter(Boolean)) paths.add(changedPath);
  }
  return [...paths];
}

async function checkBackendReadiness() {
  try {
    const response = await fetch(READINESS_URL);
    const payload = await response.json();
    if (response.ok && payload.status === 'UP') {
      console.log('Backend readiness: UP');
      return true;
    }
    console.error(`Backend readiness is not UP at ${READINESS_URL}. start ./start.sh first.`);
  } catch (error) {
    const detail = error instanceof Error ? ` (${error.message})` : '';
    console.error(
      `Backend readiness check failed at ${READINESS_URL}${detail}. start ./start.sh first.`
    );
  }
  return false;
}

function runProcess(command, args, cwd, label) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) {
    console.error(`${label} could not start: ${result.error.message}`);
    return false;
  }
  if (result.status !== 0) {
    console.error(`${label} failed with exit code ${result.status ?? 1}.`);
    return false;
  }
  return true;
}

function runNpmScript(clientRoot, scriptName, args, label) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npmArgs = ['run', scriptName, ...(args.length > 0 ? ['--', ...args] : [])];
  return runProcess(npm, npmArgs, clientRoot, label);
}

async function main() {
  const scriptsDirectory = path.dirname(fileURLToPath(import.meta.url));
  const clientRoot = path.dirname(scriptsDirectory);
  const repositoryRoot = path.dirname(clientRoot);

  if (!(await checkBackendReadiness())) return 1;
  if (!runNpmScript(clientRoot, 'check:key-presses', [], 'G4 key press check')) return 1;
  if (!runNpmScript(clientRoot, 'check:z-index', [], 'Z-index scale check')) return 1;
  if (!runNpmScript(clientRoot, 'test:e2e', ['e2e/mocked'], 'Full mocked Playwright suite'))
    return 1;

  let selection;
  let changedPaths;
  try {
    changedPaths = collectChangedPaths(repositoryRoot);
    selection = selectSpecs({
      changedPaths,
      cliArgs: process.argv.slice(2),
      existingSpecFiles: collectSpecFiles(path.join(clientRoot, 'e2e'), clientRoot),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  console.log('\nReal specs selected:');
  const specsByReason = new Map();
  for (const spec of selection.realSpecs) {
    specsByReason.set(spec.reason, [...(specsByReason.get(spec.reason) ?? []), spec.path]);
  }
  for (const [reason, specPaths] of specsByReason) {
    console.log(`- ${reason}:`);
    for (const specPath of specPaths) console.log(`    ${specPath}`);
  }
  if (selection.realSpecs.length === 0) {
    const codeChanges = changedPaths.filter(
      (changedPath) => changedPath.startsWith('client/') || changedPath.startsWith('server/')
    );
    if (codeChanges.length > 0) {
      console.error(
        `- none, but client/ or server/ files changed (${codeChanges.join(', ')}). Pass the real specs to run, for example: tasks-list.`
      );
      return 1;
    }
    console.log(
      '- none: docs-only change. Pass a real spec name or path to run one, for example: tasks-list.'
    );
    return 0;
  }

  console.log('\nChanged specs to repeat 3 times:');
  if (selection.repeatSpecs.length === 0) console.log('- none');
  for (const spec of selection.repeatSpecs)
    console.log(`- ${spec.path} (${spec.suite}; ${spec.reason})`);

  if (
    !runNpmScript(
      clientRoot,
      'test:e2e:real',
      selection.realSpecs.map(({ path: specPath }) => specPath),
      'Selected real Playwright specs'
    )
  ) {
    return 1;
  }

  for (const suite of ['mocked', 'real']) {
    const specPaths = selection.repeatSpecs
      .filter((spec) => spec.suite === suite)
      .map(({ path: specPath }) => specPath);
    if (specPaths.length === 0) continue;

    const scriptName = suite === 'real' ? 'test:e2e:real' : 'test:e2e';
    if (
      !runNpmScript(
        clientRoot,
        scriptName,
        [...specPaths, '--repeat-each=3'],
        `${suite} spec repeat`
      )
    ) {
      return 1;
    }
  }

  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
