import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export const CRITERION_ID = /^(AC|BUG)-\d+\.\d+$/;
export const JOURNEY_ID = /^J-[A-Z0-9]+(-[A-Z0-9]+)*$/;
const LEVELS = new Set(['e2e', 'any']);

function readYaml(file) {
  return parse(readFileSync(file, 'utf8'));
}

/**
 * Loads `stories/*.yaml` and `journeys.yaml` from the catalogue directory.
 * Retired entries are kept (flagged) so markers pointing at them can be reported.
 */
export function loadCatalog(dir) {
  const entries = [];
  const errors = [];
  const seen = new Map();

  function add(entry) {
    if (seen.has(entry.id)) {
      errors.push(
        `Duplicate ID ${entry.id} in ${entry.source} (first defined in ${seen.get(entry.id)})`
      );
      return;
    }
    seen.set(entry.id, entry.source);
    entries.push(entry);
  }

  const storiesDir = path.join(dir, 'stories');
  const storyFiles = existsSync(storiesDir)
    ? readdirSync(storiesDir)
        .filter((name) => name.endsWith('.yaml'))
        .sort()
    : [];

  for (const name of storyFiles) {
    const source = `stories/${name}`;
    const story = readYaml(path.join(storiesDir, name)) ?? {};
    for (const criterion of story.criteria ?? []) {
      const id = String(criterion.id ?? '');
      const retired = criterion.status === 'retired';
      if (!CRITERION_ID.test(id)) {
        errors.push(`Malformed ID ${id || '(missing)'} in ${source}`);
        continue;
      }
      const [, prefix, issueNumber] = /^(AC|BUG)-(\d+)\./.exec(id);
      if (Number(issueNumber) !== Number(story.issue)) {
        errors.push(`ID ${id} in ${source} does not match the story's issue ${story.issue}`);
        continue;
      }
      const isBug = /^\s*\[bug\]/i.test(String(story.title ?? ''));
      if ((prefix === 'BUG') !== isBug) {
        errors.push(
          `ID ${id} in ${source} must use the ${isBug ? 'BUG' : 'AC'}- prefix` +
            ` (story title ${isBug ? 'starts with' : 'does not start with'} [Bug])`
        );
        continue;
      }
      if (!retired && !LEVELS.has(criterion.level)) {
        errors.push(`Criterion ${id} in ${source} needs level e2e or any`);
        continue;
      }
      add({
        id,
        level: retired ? (criterion.level ?? 'any') : criterion.level,
        text: criterion.text ?? '',
        source,
        ...(criterion.waiver ? { waiver: String(criterion.waiver) } : {}),
        retired,
      });
    }
  }

  const journeysFile = path.join(dir, 'journeys.yaml');
  if (existsSync(journeysFile)) {
    for (const journey of readYaml(journeysFile) ?? []) {
      const id = String(journey.id ?? '');
      if (!JOURNEY_ID.test(id)) {
        errors.push(`Malformed ID ${id || '(missing)'} in journeys.yaml`);
        continue;
      }
      add({
        id,
        level: 'e2e',
        text: journey.title ?? '',
        source: 'journeys.yaml',
        retired: journey.status === 'retired',
      });
    }
  }

  return { entries, errors };
}
