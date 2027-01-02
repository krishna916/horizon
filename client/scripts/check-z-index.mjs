import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Unused Vite template, not imported by the app.
export const IGNORED_CSS_FILES = Object.freeze(['src/App.css']);

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\r\n]/g, ' '));
}

function rootBlockRanges(text) {
  const uncommented = stripCssComments(text);
  const ranges = [];
  const rootBlocks = /:root\b[^{}]*\{/g;
  let match;

  while ((match = rootBlocks.exec(uncommented)) !== null) {
    const openBrace = match.index + match[0].lastIndexOf('{');
    let depth = 0;

    for (let index = openBrace; index < uncommented.length; index += 1) {
      if (uncommented[index] === '{') depth += 1;
      if (uncommented[index] === '}') depth -= 1;
      if (depth === 0) {
        ranges.push([openBrace, index + 1]);
        break;
      }
    }
  }

  return { ranges, uncommented };
}

function lineAt(text, offset) {
  return text.slice(0, offset).split(/\r?\n/).length;
}

function addMatches(violations, file, text, pattern, createViolation) {
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const violation = createViolation(match, lineAt(text, match.index));
    if (violation) violations.push(violation);
  }
}

function scanText(file, text, definedLayers) {
  const violations = [];

  addMatches(violations, file, text, /\bz-(?:\[[^\]\r\n]+\]|\d+)(?![\w-])/g, (match, line) => ({
    file,
    line,
    kind: 'raw-utility',
    value: match[0],
  }));
  addMatches(violations, file, text, /\bz-\(\s*(--[^)\s]+)\s*\)/g, (match, line) => {
    const name = match[1];
    if (!name.startsWith('--z-')) {
      return { file, line, kind: 'invalid-utility-variable', value: name };
    }
    if (!definedLayers.has(name)) return { file, line, kind: 'unknown-layer', value: name };
    return null;
  });

  addMatches(violations, file, text, /\[z-index:[^\]\r\n]+\]/gi, (match, line) => ({
    file,
    line,
    kind: 'arbitrary-property',
    value: match[0],
  }));
  addMatches(violations, file, text, /\bvar\(\s*(--z-[\w-]+)\s*(?=[,)])/g, (match, line) => {
    if (definedLayers.has(match[1])) return null;
    return { file, line, kind: 'unknown-layer', value: match[1] };
  });

  return violations;
}

function scanInlineZIndex(file, text, definedLayers) {
  const sourceKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, sourceKind);
  const violations = [];

  function visit(node) {
    if (ts.isPropertyAssignment(node)) {
      const name = node.name;
      const propertyName =
        ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
      if (propertyName === 'zIndex') {
        const initializer = node.initializer;
        const value =
          ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)
            ? initializer.text
            : undefined;
        const variable = value?.match(/^var\(\s*(--z-[\w-]+)\s*\)$/);
        if (!variable || !definedLayers.has(variable[1])) {
          violations.push({
            file,
            line: lineAt(text, name.getStart(source)),
            kind: 'inline-z-index',
            value: initializer.getText(source),
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

export function getDefinedZIndexLayers(text) {
  const { ranges, uncommented } = rootBlockRanges(text);
  const names = new Set();

  for (const [start, end] of ranges) {
    const declarations = /(?:^|[;{])\s*(--z-[\w-]+)\s*:/gm;
    const root = uncommented.slice(start + 1, end - 1);
    let match;
    while ((match = declarations.exec(root)) !== null) names.add(match[1]);
  }

  return names;
}

export function scanSource(file, text, definedLayers = new Set()) {
  return [...scanText(file, text, definedLayers), ...scanInlineZIndex(file, text, definedLayers)];
}

export function scanStylesheet(file, text, definedLayers = new Set()) {
  const violations = scanText(file, text, definedLayers);
  const { ranges, uncommented } = rootBlockRanges(text);
  const declarations = /(?:^|[;{])\s*z-index\s*:\s*([^;}]+)/gi;

  addMatches(violations, file, uncommented, declarations, (match, line) => {
    const start = match.index + match[0].lastIndexOf('z-index');
    if (ranges.some(([rootStart, rootEnd]) => start >= rootStart && start < rootEnd)) return null;

    const value = match[1]
      .trim()
      .replace(/\s*!important\s*$/i, '')
      .trim();
    if (value.toLowerCase() === 'auto') return null;
    const variable = value.match(/^var\(\s*(--z-[\w-]+)\s*\)$/);
    if (variable && definedLayers.has(variable[1])) return null;
    return { file, line, kind: 'css-z-index', value };
  });

  return violations.filter(Boolean);
}

function collectFiles(directory, clientRoot) {
  const files = [];

  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name.localeCompare(right.name)
  )) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, clientRoot));
      continue;
    }
    if (!entry.isFile() || !/\.(?:ts|tsx|css)$/.test(entry.name)) continue;

    const file = path.relative(clientRoot, fullPath).split(path.sep).join('/');
    files.push({ file, fullPath });
  }

  return files;
}

export function scanClientSources(clientRoot) {
  const sourceDirectory = path.join(clientRoot, 'src');
  const indexStylesheet = readFileSync(path.join(sourceDirectory, 'index.css'), 'utf8');
  const definedLayers = getDefinedZIndexLayers(indexStylesheet);

  return collectFiles(sourceDirectory, clientRoot).flatMap(({ file, fullPath }) => {
    if (file.endsWith('.css')) {
      if (IGNORED_CSS_FILES.includes(file)) return [];
      return scanStylesheet(file, readFileSync(fullPath, 'utf8'), definedLayers);
    }

    return scanSource(file, readFileSync(fullPath, 'utf8'), definedLayers);
  });
}

function describeViolation({ kind, value }) {
  switch (kind) {
    case 'raw-utility':
      return `raw z-index utility ${value}; use a defined z-(--z-*) utility`;
    case 'unknown-layer':
      return `undefined z-index scale variable ${value}`;
    case 'invalid-utility-variable':
      return `z-index utility variable ${value} is not a --z-* scale name`;
    case 'arbitrary-property':
      return `arbitrary z-index property ${value} is not allowed`;
    case 'inline-z-index':
      return `inline zIndex value ${value} must use a defined var(--z-*) scale variable`;
    case 'css-z-index':
      return `CSS z-index value ${value} must be auto or a defined var(--z-*) scale variable`;
    default:
      return `invalid z-index usage ${value}`;
  }
}

function main() {
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  const clientRoot = path.dirname(scriptDirectory);
  const violations = scanClientSources(clientRoot);

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`${violation.file}:${violation.line}: ${describeViolation(violation)}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log('No invalid z-index utilities, variables, inline values, or CSS declarations found.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
