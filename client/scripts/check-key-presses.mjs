import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const EXEMPT_REACHABILITY = '// g4-exempt: reachability scan';
const KNOWN_DEFECT = /^\/\/ g4-exempt: known defect #[1-9]\d*$/;
const KEY_PRESS_METHODS = new Set(['press', 'pressSequentially']);
const KEYBOARD_METHODS = new Set(['down', 'up']);

function isKeyboardReceiver(expression) {
  let current = expression;
  while (ts.isPropertyAccessExpression(current)) {
    if (current.name.text === 'keyboard') return true;
    current = current.expression;
  }
  return ts.isIdentifier(current) && current.text === 'keyboard';
}

function isKeyPressCall(call) {
  if (!ts.isPropertyAccessExpression(call.expression)) return false;

  const method = call.expression.name.text;
  if (KEY_PRESS_METHODS.has(method)) return true;
  return KEYBOARD_METHODS.has(method) && isKeyboardReceiver(call.expression.expression);
}

function isKeyboardHelper(file) {
  const segments = file.split(/[\\/]+/);
  return (
    segments.at(-1) === 'keyboard.ts' && segments.at(-2) === 'support' && segments.at(-3) === 'e2e'
  );
}

function hasExactExemption(lines, line) {
  const previous = lines[line - 2]?.trimStart();
  return (
    previous === EXEMPT_REACHABILITY || (previous !== undefined && KNOWN_DEFECT.test(previous))
  );
}

/** Scan one in-memory TypeScript source and return raw key interactions without an exact exemption. */
export function scanSource(file, text) {
  if (isKeyboardHelper(file)) return [];

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const lines = text.split(/\r?\n/);
  const violations = [];

  function visit(node) {
    if (ts.isCallExpression(node) && isKeyPressCall(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      if (!hasExactExemption(lines, line)) {
        violations.push({ file, line, call: node.getText(source) });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

function collectTypeScriptFiles(directory, clientRoot) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath, clientRoot));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const relativePath = path.relative(clientRoot, fullPath).split(path.sep).join('/');
      files.push({ file: relativePath, text: readFileSync(fullPath, 'utf8') });
    }
  }
  return files;
}

export function scanRealSpecs(realSpecsDirectory, clientRoot) {
  return collectTypeScriptFiles(realSpecsDirectory, clientRoot).flatMap(({ file, text }) =>
    scanSource(file, text)
  );
}

function main() {
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  const clientRoot = path.dirname(scriptDirectory);
  const realSpecsDirectory = path.join(clientRoot, 'e2e', 'real');
  const violations = scanRealSpecs(realSpecsDirectory, clientRoot);

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(
        `${violation.file}:${violation.line}: ${violation.call}\n` +
          '  Replace this with pressAndExpectFocus(...) or place an exact g4-exempt marker on the line above.'
      );
    }
    process.exitCode = 1;
    return;
  }

  console.log('No unguarded key press calls found in e2e/real.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
