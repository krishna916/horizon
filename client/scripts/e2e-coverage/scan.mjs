import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ID = String.raw`(?:AC|BUG)-\d+\.\d+|J-[A-Z0-9]+(?:-[A-Z0-9]+)*`;
const TAG = new RegExp(String.raw`['"]@(${ID})['"]`, 'g');
const COVERS = new RegExp(String.raw`^\s*//\s*@covers\s+(.+?)\s*$`);
const ID_ONLY = new RegExp(`(?:${ID})`, 'g');
const JAVA_TEST = /@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/;
const JAVA_WINDOW = 10;

/** Modifiers that make a declaration (or a whole describe block) not run. */
const SKIP_MODIFIERS = new Set(['skip', 'fixme', 'todo', 'skipIf']);
/** Modifiers that take a parenthesised argument before the real call: `each(rows)(...)`. */
const CHAIN_CALL_MODIFIERS = new Set(['each', 'skipIf', 'runIf']);

export class ScanError extends Error {
  constructor(problems) {
    super(problems.join('\n'));
    this.name = 'ScanError';
    this.problems = problems;
  }
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.(ts|tsx|java)$/.test(name)) yield full;
  }
}

/**
 * Blanks string contents and comments (keeping quotes, newlines and length) so structure can
 * be scanned without tripping over parens inside strings. Also reports which offsets are
 * inside comments.
 */
function mask(text) {
  const out = text.split('');
  const inComment = new Uint8Array(text.length);
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') {
        out[i] = ' ';
        inComment[i] = 1;
        i += 1;
      }
    } else if (ch === '/' && next === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] !== '\n') out[i] = ' ';
        inComment[i] = 1;
        i += 1;
      }
      for (let k = 0; k < 2 && i < text.length; k += 1, i += 1) {
        out[i] = ' ';
        inComment[i] = 1;
      }
    } else if (ch === '"' || ch === "'" || ch === '`') {
      i += 1;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === '\\') {
          out[i] = ' ';
          i += 1;
        }
        if (i < text.length && text[i] !== '\n') out[i] = ' ';
        i += 1;
      }
      i += 1;
    } else {
      i += 1;
    }
  }
  return { masked: out.join(''), inComment };
}

/** Index of the bracket closing the one at `open`, in masked text; -1 if unbalanced. */
function findClose(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Splits the text between `start` and `end` (exclusive) on top-level commas: [from, to) ranges. */
function splitArgs(masked, start, end) {
  const ranges = [];
  let depth = 0;
  let from = start;
  for (let i = start; i < end; i += 1) {
    const ch = masked[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      ranges.push([from, i]);
      from = i + 1;
    }
  }
  if (masked.slice(from, end).trim() !== '') ranges.push([from, end]);
  return ranges;
}

function skipSpace(masked, i) {
  while (i < masked.length && /\s/.test(masked[i])) i += 1;
  return i;
}

/**
 * Parses `test|it|describe` chains such as `test.describe.skip(`, `it.each(rows)(`,
 * `it.skipIf(cond)(`. Returns the declaration, or null when this is not one (for example the
 * runtime `test.skip(cond, 'reason')` call or `test.describe.configure(...)`).
 */
function parseDeclaration(masked, start) {
  let i = start;
  const base = /^(test|it|describe)\b/.exec(masked.slice(i, i + 9))?.[1];
  if (!base) return null;
  i += base.length;
  const chain = [];
  for (;;) {
    i = skipSpace(masked, i);
    if (masked[i] === '.') {
      const name = /^\.\s*([A-Za-z_$][\w$]*)/.exec(masked.slice(i, i + 40));
      if (!name) return null;
      chain.push(name[1]);
      i += name[0].length;
      if (CHAIN_CALL_MODIFIERS.has(name[1])) {
        i = skipSpace(masked, i);
        if (masked[i] === '`') {
          const close = masked.indexOf('`', i + 1);
          if (close === -1) return null;
          i = close + 1;
        } else if (masked[i] === '(') {
          const close = findClose(masked, i);
          if (close === -1) return null;
          i = close + 1;
        } else {
          return null;
        }
      }
      continue;
    }
    break;
  }
  if (masked[i] !== '(') return null;
  const close = findClose(masked, i);
  if (close === -1) return null;
  if (chain.includes('configure')) return null;
  const args = splitArgs(masked, i + 1, close);
  const first = args[0] ? masked.slice(args[0][0], args[0][1]).trim() : '';
  const hasBody = args
    .slice(1)
    .some(([from, to]) => /=>|\bfunction\b/.test(masked.slice(from, to)));
  const titled = /^['"`]/.test(first);
  const chainCalled = chain.some((name) => CHAIN_CALL_MODIFIERS.has(name));
  if (!(titled || hasBody || (chainCalled && args.length > 0))) return null;
  return {
    start,
    end: close,
    isDescribe: base === 'describe' || chain.includes('describe'),
    skipped: chain.some((name) => SKIP_MODIFIERS.has(name)),
    optionRanges: args.filter(([from, to]) => masked.slice(from, to).trim().startsWith('{')),
  };
}

function findDeclarations(masked) {
  const declarations = [];
  const word = /\b(?:test|it|describe)\b/g;
  let match;
  while ((match = word.exec(masked)) !== null) {
    let before = match.index - 1;
    while (before >= 0 && /\s/.test(masked[before])) before -= 1;
    if (before >= 0 && (masked[before] === '.' || /[\w$]/.test(masked[before]))) continue;
    const declaration = parseDeclaration(masked, match.index);
    if (declaration) declarations.push(declaration);
  }
  return declarations;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts, index) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= index) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function bindJavaComment(lines, from) {
  let index = from;
  while (index < lines.length && (lines[index].trim() === '' || /^\s*\/\//.test(lines[index]))) {
    index += 1;
  }
  if (index >= lines.length || !lines[index].trim().startsWith('@')) return null;
  const window = [];
  for (let cursor = index; cursor < Math.min(lines.length, index + JAVA_WINDOW); cursor += 1) {
    window.push(lines[cursor]);
    if (/\b(void|class)\b/.test(lines[cursor])) break;
  }
  const text = window.join('\n');
  if (!JAVA_TEST.test(text)) return null;
  return { skipped: /@Disabled\b/.test(text) };
}

function scanJava(file, kind, text, problems) {
  const markers = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const covers = COVERS.exec(line);
    if (!covers) return;
    const bound = bindJavaComment(lines, index + 1);
    if (!bound) {
      problems.push(`${file}:${index + 1}: @covers is not directly above a @Test method`);
      return;
    }
    for (const id of covers[1].match(ID_ONLY) ?? []) {
      markers.push({ id, kind, file, line: index + 1, skipped: bound.skipped });
    }
  });
  return markers;
}

function scanTypeScript(file, kind, text, problems) {
  const markers = [];
  const { masked, inComment } = mask(text);
  const starts = lineStarts(text);
  const declarations = findDeclarations(masked);
  const contains = (outer, inner) =>
    outer !== inner && outer.start < inner.start && inner.end <= outer.end;
  const ancestorsOf = (declaration) =>
    declarations.filter((candidate) => candidate.isDescribe && contains(candidate, declaration));

  // Tags found inside an options object, per declaration.
  const boundTagOffsets = new Set();
  for (const declaration of declarations) {
    declaration.tags = [];
    for (const [from, to] of declaration.optionRanges) {
      const slice = text.slice(from, to);
      for (const tag of slice.matchAll(TAG)) {
        const offset = from + tag.index;
        if (inComment[offset]) continue;
        boundTagOffsets.add(offset);
        declaration.tags.push({ id: tag[1], line: lineOf(starts, offset) });
      }
    }
  }

  // A tag that no declaration owns would be silently uncounted: fail loudly instead.
  for (const tag of text.matchAll(TAG)) {
    if (inComment[tag.index] || boundTagOffsets.has(tag.index)) continue;
    problems.push(
      `${file}:${lineOf(starts, tag.index)}: tag @${tag[1]} is not in the options of a test or describe`
    );
  }

  const seen = new Set();
  const push = (marker) => {
    const key = `${marker.id}|${marker.line}|${marker.skipped}`;
    if (seen.has(key)) return;
    seen.add(key);
    markers.push({ ...marker, kind, file });
  };

  for (const declaration of declarations) {
    if (declaration.isDescribe) {
      if (
        declaration.tags.length > 0 &&
        !declarations.some((d) => !d.isDescribe && contains(declaration, d))
      ) {
        for (const tag of declaration.tags) {
          problems.push(`${file}:${tag.line}: describe-level tag @${tag.id} wraps no tests`);
        }
      }
      continue;
    }
    const ancestors = ancestorsOf(declaration);
    const skipped = declaration.skipped || ancestors.some((ancestor) => ancestor.skipped);
    for (const owner of [declaration, ...ancestors]) {
      for (const tag of owner.tags) push({ id: tag.id, line: tag.line, skipped });
    }
  }

  // `// @covers` comments bind to the test declaration starting on the next code line.
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const covers = COVERS.exec(line);
    if (!covers || !inComment[starts[index] + line.indexOf('//')]) return;
    let target = index + 1;
    while (
      target < lines.length &&
      (lines[target].trim() === '' || /^\s*\/\//.test(lines[target]))
    ) {
      target += 1;
    }
    const declaration = declarations.find(
      (candidate) => !candidate.isDescribe && lineOf(starts, candidate.start) === target + 1
    );
    if (!declaration) {
      problems.push(
        `${file}:${index + 1}: @covers is not directly above a test( / it( declaration`
      );
      return;
    }
    const skipped =
      declaration.skipped || ancestorsOf(declaration).some((ancestor) => ancestor.skipped);
    for (const id of covers[1].match(ID_ONLY) ?? []) push({ id, line: index + 1, skipped });
  });
  return markers;
}

/**
 * Finds Playwright tags (`{ tag: ['@AC-1.1'] }` on a test or describe) and `// @covers`
 * comments bound to tests. Throws ScanError for a marker that binds to nothing.
 */
export function scanMarkers(roots) {
  const markers = [];
  const problems = [];
  for (const { dir, kind } of roots) {
    let files;
    try {
      files = [...walk(dir)].sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      markers.push(
        ...(file.endsWith('.java')
          ? scanJava(file, kind, text, problems)
          : scanTypeScript(file, kind, text, problems))
      );
    }
  }
  if (problems.length > 0) throw new ScanError(problems);
  return markers;
}
