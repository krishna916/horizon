import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ID = String.raw`(?:AC|BUG)-\d+\.\d+|J-[A-Z0-9]+(?:-[A-Z0-9]+)*`;
const TAG = new RegExp(String.raw`['"]@(${ID})['"]`, 'g');
const COVERS = new RegExp(String.raw`^\s*//\s*@covers\s+(.+?)\s*$`);
const ID_ONLY = new RegExp(`(?:${ID})`, 'g');
const TEST_DECLARATION = /^\s*(?:test|it)(?:\.(skip|fixme|todo|only))?\s*\(/;
const JAVA_TEST = /@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/;
const TAG_WINDOW = 12;
const JAVA_WINDOW = 10;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx|java)$/.test(name)) yield full;
  }
}

function isSkipModifier(modifier) {
  return modifier === 'skip' || modifier === 'fixme' || modifier === 'todo';
}

/** Returns `{ skipped }` for the test declaration a comment marker binds to, or null. */
function bindComment(lines, from) {
  let index = from;
  while (index < lines.length && (lines[index].trim() === '' || /^\s*\/\//.test(lines[index]))) {
    index += 1;
  }
  if (index >= lines.length) return null;
  const declaration = TEST_DECLARATION.exec(lines[index]);
  if (declaration) return { skipped: isSkipModifier(declaration[1]) };
  if (lines[index].trim().startsWith('@')) {
    const window = [];
    for (let cursor = index; cursor < Math.min(lines.length, index + JAVA_WINDOW); cursor += 1) {
      window.push(lines[cursor]);
      if (/\b(void|class)\b/.test(lines[cursor])) break;
    }
    const text = window.join('\n');
    if (!JAVA_TEST.test(text)) return null;
    return { skipped: /@Disabled\b/.test(text) };
  }
  return null;
}

/** Finds Playwright tags and `// @covers` comments bound to tests. */
export function scanMarkers(roots) {
  const markers = [];
  for (const { dir, kind } of roots) {
    let files;
    try {
      files = [...walk(dir)].sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const covers = COVERS.exec(line);
        if (covers) {
          const bound = bindComment(lines, index + 1);
          if (!bound) return;
          for (const id of covers[1].match(ID_ONLY) ?? []) {
            markers.push({ id, kind, file, line: index + 1, skipped: bound.skipped });
          }
          return;
        }
        for (const tag of line.matchAll(TAG)) {
          for (let cursor = index; cursor >= Math.max(0, index - TAG_WINDOW); cursor -= 1) {
            const declaration = TEST_DECLARATION.exec(lines[cursor]);
            if (declaration && /^\s*test\b/.test(lines[cursor])) {
              markers.push({
                id: tag[1],
                kind,
                file,
                line: index + 1,
                skipped: isSkipModifier(declaration[1]),
              });
              break;
            }
          }
        }
      });
    }
  }
  return markers;
}
