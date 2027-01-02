import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

  return ranges;
}

function lineAt(text, offset) {
  return text.slice(0, offset).split(/\r?\n/).length;
}

export function scanSource(file, text) {
  const violations = [];
  const utilityPattern = /\bz-(?:\[[^\]\r\n]+\]|\d+)(?![\w-])/g;
  let match;

  while ((match = utilityPattern.exec(text)) !== null) {
    violations.push({ file, line: lineAt(text, match.index), utility: match[0] });
  }

  return violations;
}

export function scanStylesheet(file, text) {
  const uncommented = stripCssComments(text);
  const roots = rootBlockRanges(text);
  const declarations = /\bz-index\s*:\s*(-?(?:\d+(?:\.\d*)?|\.\d+))(?=\s*(?:!important\s*)?[;}])/gi;
  const violations = [];
  let match;

  while ((match = declarations.exec(uncommented)) !== null) {
    if (roots.some(([start, end]) => match.index >= start && match.index < end)) continue;
    violations.push({
      file,
      line: lineAt(text, match.index),
      declaration: `z-index: ${match[1]}`,
    });
  }

  return violations;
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
  return collectFiles(sourceDirectory, clientRoot).flatMap(({ file, fullPath }) => {
    if (file.endsWith('.css')) {
      if (IGNORED_CSS_FILES.includes(file)) return [];
      return scanStylesheet(file, readFileSync(fullPath, 'utf8'));
    }

    return scanSource(file, readFileSync(fullPath, 'utf8'));
  });
}

function main() {
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  const clientRoot = path.dirname(scriptDirectory);
  const violations = scanClientSources(clientRoot);

  if (violations.length > 0) {
    for (const violation of violations) {
      const finding =
        'utility' in violation
          ? `raw z-index utility ${violation.utility}; use a named z-(--z-*) utility`
          : `numeric ${violation.declaration}; use a named CSS variable`;
      console.error(`${violation.file}:${violation.line}: ${finding}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log('No raw z-index utilities or numeric CSS z-index declarations found in client/src.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
