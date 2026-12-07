import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from './catalog.mjs';
import { evaluateGate } from './gate.mjs';
import { renderMarkdown } from './report.mjs';
import { ScanError, scanMarkers } from './scan.mjs';
import { computeStatus } from './status.mjs';

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoDir = path.resolve(clientDir, '..');
const catalogDir = path.join(clientDir, 'e2e/catalog');
const baselineFile = path.join(catalogDir, 'baseline.json');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const formatIndex = args.indexOf('--format');
const format = formatIndex === -1 ? 'md' : args[formatIndex + 1];

if (!['md', 'json'].includes(format)) {
  console.error(`Unknown --format ${format}; use md or json`);
  process.exit(2);
}

const { entries, errors } = loadCatalog(catalogDir);
if (errors.length > 0) {
  console.error(errors.map((error) => `Catalogue error: ${error}`).join('\n'));
  process.exit(1);
}

let markers;
try {
  markers = scanMarkers([
    { dir: path.join(clientDir, 'e2e/real'), kind: 'real' },
    { dir: path.join(clientDir, 'e2e/mocked'), kind: 'other' },
    { dir: path.join(clientDir, 'src'), kind: 'other' },
    { dir: path.join(repoDir, 'server/src/test'), kind: 'other' },
  ]).map((marker) => ({ ...marker, file: path.relative(clientDir, marker.file) }));
} catch (error) {
  if (!(error instanceof ScanError)) throw error;
  console.error(
    error.problems
      .map((problem) => `Unbound marker: ${path.relative(clientDir, problem)}`)
      .join('\n')
  );
  process.exit(1);
}

const statuses = computeStatus(entries, markers);
const baseline = existsSync(baselineFile)
  ? JSON.parse(readFileSync(baselineFile, 'utf8'))
  : { gaps: [] };

if (flag('--write-baseline')) {
  const gaps = statuses
    .filter((status) => status.status === 'gap')
    .map((status) => status.id)
    .sort();
  writeFileSync(baselineFile, `${JSON.stringify({ gaps }, null, 2)}\n`);
  baseline.gaps = gaps;
  console.error(`Wrote ${gaps.length} baseline gap(s) to e2e/catalog/baseline.json`);
}

const markdown = renderMarkdown(statuses, { baseline });
console.log(format === 'json' ? JSON.stringify(statuses, null, 2) : markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);

if (flag('--gate')) {
  const result = evaluateGate({
    statuses,
    markers,
    catalogIds: entries.filter((entry) => !entry.retired).map((entry) => entry.id),
    baseline,
  });
  if (!result.ok) {
    console.error(result.failures.join('\n'));
    process.exit(1);
  }
}
