import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, type AxeExclusion } from '../support/axe';

test('reports contrast violations with rule, impact, target, and node summary', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <html lang="en">
      <head>
        <title>Axe contrast fixture</title>
        <style>
          body { background: #fff; }
          #low-contrast { color: #777; background: #fff; border: 0; }
        </style>
      </head>
      <body><button id="low-contrast">Low contrast</button></body>
    </html>
  `);
  await page.locator('#low-contrast').focus();

  await expect(expectNoAxeViolations(page, { step: 'contrast violation fixture' })).rejects.toThrow(
    /color-contrast \([^)]+\) at #low-contrast:[\s\S]*insufficient color contrast/
  );
});

test('applies exclusions only to their rule and selector', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <html lang="en">
      <head>
        <title>Axe scoped exclusion fixture</title>
        <style>
          body { background: #fff; }
          button { color: #777; background: #fff; border: 0; }
        </style>
      </head>
      <body>
        <button id="excluded">Known contrast exception</button>
        <button id="still-violating">Unexcluded contrast issue</button>
      </body>
    </html>
  `);
  await page.locator('#excluded').focus();

  const scopedExclusion: AxeExclusion = {
    selector: '#excluded',
    rules: ['color-contrast'],
    issue: 147,
  };
  const error = await expectNoAxeViolations(page, {
    step: 'one scoped contrast exception fixture',
    exclusions: [scopedExclusion],
  }).then(
    () => null,
    (reason: unknown) => reason
  );

  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error('Expected the unexcluded contrast violation.');
  expect(error.message).toContain('#still-violating');
  expect(error.message).not.toContain('#excluded');

  await expectNoAxeViolations(page, {
    step: 'both contrast nodes have linked scoped exceptions',
    exclusions: [
      scopedExclusion,
      { selector: '#still-violating', rules: ['color-contrast'], issue: 148 },
    ],
  });
});

test('matches semantic selectors to axe nodes with a shared generated class selector', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <html lang="en">
      <head>
        <title>Axe semantic exclusion fixture</title>
        <style>body { background: #fff; }</style>
      </head>
      <body>
        <footer>
          <a class="text-[10px]" href="/privacy" style="color: #777; background: #fff">Privacy Policy</a>
          <a class="text-[10px]" href="/terms" style="color: #777; background: #fff">Terms of Use</a>
        </footer>
      </body>
    </html>
  `);
  await page.locator('footer a[href="/privacy"]').focus();

  const privacyExclusion: AxeExclusion = {
    selector: 'footer a[href="/privacy"]',
    rules: ['color-contrast'],
    issue: 147,
  };
  const error = await expectNoAxeViolations(page, {
    step: 'semantic contrast exception fixture',
    exclusions: [privacyExclusion],
  }).then(
    () => null,
    (reason: unknown) => reason
  );

  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error('Expected the other contrast violation.');
  expect(error.message).toContain('Terms of Use');
  expect(error.message).not.toContain('Privacy Policy');
  expect(error.message).toContain('class="text-[10px]"');

  await expectNoAxeViolations(page, {
    step: 'both semantic contrast exceptions are scoped',
    exclusions: [
      privacyExclusion,
      { selector: 'footer a[href="/terms"]', rules: ['color-contrast'], issue: 148 },
    ],
  });
});

// Compile-time check, enforced by `npm run typecheck`: every scoped exclusion names its issue.
// @ts-expect-error issue is required for every scoped exclusion
const missingIssue: AxeExclusion = { selector: '#excluded', rules: ['color-contrast'] };
void missingIssue;
