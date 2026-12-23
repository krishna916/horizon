import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanSource } from './check-key-presses.mjs';

test('reports a raw key press with its source location and call', () => {
  const violations = scanSource(
    'e2e/real/example.spec.ts',
    "test('example', async ({ page }) => {\n  await page.keyboard.press('Enter');\n});\n"
  );

  assert.deepEqual(violations, [
    {
      file: 'e2e/real/example.spec.ts',
      line: 2,
      call: "page.keyboard.press('Enter')",
    },
  ]);
});

test('accepts the reachability scan exemption', () => {
  const violations = scanSource(
    'e2e/real/example.spec.ts',
    "// g4-exempt: reachability scan\nawait page.keyboard.press('Tab');\n"
  );

  assert.deepEqual(violations, []);
});

test('accepts the known defect exemption', () => {
  const violations = scanSource(
    'e2e/real/example.spec.ts',
    "// g4-exempt: known defect #144\nawait page.keyboard.press('Escape');\n"
  );

  assert.deepEqual(violations, []);
});

test('rejects a near-miss exemption marker', () => {
  const violations = scanSource(
    'e2e/real/example.spec.ts',
    "// g4-exempt: because\nawait page.keyboard.press('Enter');\n"
  );

  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 2);
});

test('detects press, keyboard down and up, and pressSequentially calls', () => {
  const violations = scanSource(
    'e2e/real/example.spec.ts',
    [
      "await locator.press('Enter');",
      "await page.keyboard.down('Shift');",
      "await page.keyboard.up('Shift');",
      "await locator.pressSequentially('draft');",
    ].join('\n')
  );

  assert.deepEqual(
    violations.map(({ call }) => call),
    [
      "locator.press('Enter')",
      "page.keyboard.down('Shift')",
      "page.keyboard.up('Shift')",
      "locator.pressSequentially('draft')",
    ]
  );
});

test('skips the keyboard helper file', () => {
  const violations = scanSource('e2e/support/keyboard.ts', "await page.keyboard.press('Enter');\n");

  assert.deepEqual(violations, []);
});
