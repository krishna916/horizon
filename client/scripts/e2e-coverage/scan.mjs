import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ID = String.raw`(?:AC|BUG)-\d+\.\d+|J-[A-Z0-9]+(?:-[A-Z0-9]+)*`;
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

const CHAIN_NAMES = new Set([
  'describe',
  'skip',
  'fixme',
  'todo',
  'only',
  'each',
  'skipIf',
  'runIf',
  'fail',
  'slow',
  'concurrent',
  'sequential',
  'serial',
  'parallel',
  'failing',
  'for',
]);
const ID_EXACT = new RegExp(`^@(${ID})$`);

/**
 * Reads `test|it|describe` chains such as `test.describe.skip`, `it.each(rows)` and
 * `it.skipIf(cond)` out of a callee expression. Returns null for anything else, including
 * `test.step`, `test.use` and `test.describe.configure`.
 */
function analyzeCallee(node) {
  if (ts.isIdentifier(node)) {
    return ['test', 'it', 'describe'].includes(node.text)
      ? { base: node.text, chain: [], chained: false }
      : null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    const inner = analyzeCallee(node.expression);
    if (!inner || !CHAIN_NAMES.has(node.name.text) || node.name.text === 'configure') return null;
    return { ...inner, chain: [...inner.chain, node.name.text] };
  }
  if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
    const callee = ts.isCallExpression(node) ? node.expression : node.tag;
    const inner = analyzeCallee(callee);
    const last = inner?.chain.at(-1);
    return last && CHAIN_CALL_MODIFIERS.has(last) ? { ...inner, chained: true } : null;
  }
  return null;
}

/** A call is a declaration (not `it.each(rows)` itself or a runtime `test.skip(cond)`). */
function parseDeclaration(call) {
  const callee = analyzeCallee(call.expression);
  if (!callee) return null;
  if (!ts.isTaggedTemplateExpression(call.expression) && !ts.isCallExpression(call.expression)) {
    if (CHAIN_CALL_MODIFIERS.has(callee.chain.at(-1))) return null;
  }
  const [first, ...rest] = call.arguments;
  const titled = first && (ts.isStringLiteralLike(first) || ts.isTemplateExpression(first));
  const hasBody = rest.some((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
  if (!(titled || hasBody || (callee.chained && first))) return null;
  return {
    call,
    isDescribe: callee.base === 'describe' || callee.chain.includes('describe'),
    skipped: callee.chain.some((name) => SKIP_MODIFIERS.has(name)),
    tags: [],
    hasTests: false,
  };
}

/** The statement (child of a block or the file) that holds `node`. */
function owningStatement(node) {
  let current = node;
  while (
    current.parent &&
    !ts.isBlock(current.parent) &&
    !ts.isSourceFile(current.parent) &&
    !ts.isModuleBlock(current.parent) &&
    !ts.isCaseClause(current.parent)
  ) {
    current = current.parent;
  }
  return current;
}

function scanTypeScript(file, kind, text, problems) {
  const markers = [];
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const boundTags = new Set();
  const boundComments = new Set();
  const declarations = [];

  const seen = new Set();
  const push = (marker) => {
    const key = `${marker.id}|${marker.line}|${marker.skipped}`;
    if (seen.has(key)) return;
    seen.add(key);
    markers.push({ ...marker, kind, file });
  };

  const coversIn = (range) => {
    if (range.kind !== ts.SyntaxKind.SingleLineCommentTrivia) return null;
    const covers = COVERS.exec(text.slice(range.pos, range.end));
    return covers ? (covers[1].match(ID_ONLY) ?? []) : null;
  };

  function visit(node, describes) {
    let inner = describes;
    if (ts.isCallExpression(node)) {
      const declaration = parseDeclaration(node);
      if (declaration) {
        for (const argument of node.arguments) {
          if (!ts.isObjectLiteralExpression(argument)) continue;
          for (const property of argument.properties) {
            if (!ts.isPropertyAssignment(property) || property.name.getText(source) !== 'tag')
              continue;
            const visitTag = (value) => {
              if (ts.isStringLiteralLike(value)) {
                const match = ID_EXACT.exec(value.text);
                if (!match) return;
                boundTags.add(value);
                declaration.tags.push({ id: match[1], line: lineOf(value.getStart(source)) });
              } else if (ts.isArrayLiteralExpression(value)) {
                value.elements.forEach(visitTag);
              }
            };
            visitTag(property.initializer);
          }
        }
        declaration.describes = describes;
        declarations.push(declaration);
        if (declaration.isDescribe) inner = [...describes, declaration];
        else
          describes.forEach((describe) => {
            describe.hasTests = true;
          });
      }
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  }
  visit(source, []);

  // A tag string that no declaration owns would be silently uncounted: fail loudly instead.
  (function findStrayTags(node) {
    if (ts.isStringLiteralLike(node) && !boundTags.has(node)) {
      const match = ID_EXACT.exec(node.text);
      if (match) {
        problems.push(
          `${file}:${lineOf(node.getStart(source))}: tag @${match[1]} is not in the options of a test or describe`
        );
      }
    }
    ts.forEachChild(node, findStrayTags);
  })(source);

  for (const declaration of declarations) {
    if (declaration.isDescribe) {
      if (!declaration.hasTests) {
        for (const tag of declaration.tags) {
          problems.push(`${file}:${tag.line}: describe-level tag @${tag.id} wraps no tests`);
        }
      }
      continue;
    }
    const skipped =
      declaration.skipped || declaration.describes.some((describe) => describe.skipped);
    for (const owner of [declaration, ...declaration.describes]) {
      for (const tag of owner.tags) push({ id: tag.id, line: tag.line, skipped });
    }
    const statement = owningStatement(declaration.call);
    for (const range of ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []) {
      const ids = coversIn(range);
      if (!ids) continue;
      boundComments.add(range.pos);
      for (const id of ids) push({ id, line: lineOf(range.pos), skipped });
    }
  }

  // Every `// @covers` comment in the file, found through real tokens (so a quote inside a
  // regex or JSX text cannot hide one). Any that no test claimed would be silently dropped.
  const comments = new Map();
  (function collectComments(node) {
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) {
      comments.set(range.pos, range);
    }
    node.getChildren(source).forEach(collectComments);
  })(source);
  for (const [pos, range] of comments) {
    if (coversIn(range) && !boundComments.has(pos)) {
      problems.push(
        `${file}:${lineOf(pos)}: @covers is not directly above a test( / it( declaration`
      );
    }
  }
  return markers;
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
