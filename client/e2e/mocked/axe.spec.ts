import { expect, test } from '@playwright/test';
import {
  expectNoAxeViolations,
  expectNoInteractionContrastViolations,
  type AxeExclusion,
} from '../support/axe';
import type { Page } from '@playwright/test';
import { MockSession } from '../support/mock-session';
import { installNotesFake } from '../support/notes-fake-api';

async function setInteractionFixture(page: Page, controls: string, styles = ''): Promise<void> {
  await page.setContent(`<!DOCTYPE html>
    <html lang="en">
      <head>
        <title>Interaction contrast fixture</title>
        <style>
          html, body { min-height: 100%; background: #fff; color: #000; }
          button { color: #000; background: #fff; border: 0; padding: 12px; }
          ${styles}
        </style>
      </head>
      <body>${controls}</body>
    </html>
  `);
}

test('T1 reports low contrast introduced by hover with the control id', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="hover-low" aria-label="Hover target">Readable at rest</button>',
    '#hover-low:hover { color: #777; }'
  );

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'hover contrast fixture' })
  ).rejects.toThrow(/at hover button#hover-low/);
});

test('T2 reports low contrast introduced by keyboard focus', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="focus-low">Focus target</button>',
    '#focus-low:focus-visible { color: #777; }'
  );
  // A mouse click focuses the control without :focus-visible; the helper must switch to keyboard modality.
  await page.locator('#focus-low').click();

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'focus contrast fixture' })
  ).rejects.toThrow(/at focus button#focus-low/);
});

test('T3 waits for a hover color transition before checking contrast', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="transition-low">Transition target</button>',
    '#transition-low { transition: color 300ms linear; }\n      #transition-low:hover { color: #777; }'
  );

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'transition contrast fixture' })
  ).rejects.toThrow(/at hover button#transition-low/);
});

test('T4 ignores an infinite CSS animation while scanning good interaction styles', async ({
  page,
}) => {
  await setInteractionFixture(
    page,
    '<button id="good-control">Good control</button><div class="spinner" aria-hidden="true"></div>',
    '@keyframes spin { to { transform: rotate(360deg); } }\n      .spinner { width: 20px; height: 20px; animation: spin 1s linear infinite; }'
  );

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'animated contrast fixture' })
  ).resolves.toBeUndefined();
});

test('T5 skips hover for a covered control and still checks its focus state', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="covered-low">Covered</button><div class="cover" aria-hidden="true"></div>',
    '#covered-low { position: absolute; left: 20px; top: 20px; width: 220px; height: 48px; padding-left: 12px; text-align: left; font-size: 12px; }\n      #covered-low:hover { color: #777; }\n      #covered-low:focus-visible { color: #777; }\n      .cover { position: absolute; z-index: 2; left: 124px; top: 20px; width: 80px; height: 48px; background: transparent; }'
  );
  const coveredControl = page.locator('#covered-low');
  await coveredControl.evaluate((button) => {
    button.addEventListener('mouseenter', () => button.setAttribute('data-hover-entered', 'true'));
  });

  const error = await expectNoInteractionContrastViolations(page, {
    step: 'covered control contrast fixture',
  }).then(
    () => null,
    (reason: unknown) => reason
  );

  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error('Expected the covered control focus violation.');
  expect(error.message).toContain('at focus button#covered-low');
  expect(error.message).not.toContain('at hover');
  await expect(coveredControl).not.toHaveAttribute('data-hover-entered', 'true');
});

test('T6 applies a contrast exclusion only to its matching control', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="excluded-low">Excluded target</button><button id="still-low">Unexcluded target</button>',
    'button:hover { color: #777; }'
  );

  const error = await expectNoInteractionContrastViolations(page, {
    step: 'scoped interaction contrast fixture',
    exclusions: [{ selector: '#excluded-low', rules: ['color-contrast'], issue: 153 }],
  }).then(
    () => null,
    (reason: unknown) => reason
  );

  expect(error).toBeInstanceOf(Error);
  if (!(error instanceof Error)) throw new Error('Expected the unexcluded contrast violation.');
  expect(error.message).toContain('#still-low');
  expect(error.message).not.toContain('#excluded-low');
});

test('T7 removes scan tags and restores the previously focused control', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="before-scan">Initial focus</button><button id="other-control">Other control</button>'
  );
  await page.locator('#before-scan').focus();

  await expectNoInteractionContrastViolations(page, { step: 'cleanup contrast fixture' });

  await expect(page.locator('[data-contrast-scan]')).toHaveCount(0);
  await expect(page.locator('#before-scan')).toBeFocused();

  await page.locator('#before-scan').evaluate((button) => button.blur());
  await expectNoInteractionContrastViolations(page, { step: 'body focus cleanup fixture' });
  await expect(page.locator('[data-contrast-scan]')).toHaveCount(0);
  await expect(page.locator('body')).toBeFocused();
});

test('T8 ignores disabled, inert, and aria-hidden controls', async ({ page }) => {
  // Disabled and inert controls are defense-in-depth cases; aria-hidden remains hoverable and can fail.
  await setInteractionFixture(
    page,
    '<button id="eligible-ok">Eligible</button><button id="disabled-low" disabled>Disabled</button><div inert><button id="inert-low">Inert</button></div><div aria-hidden="true"><button id="hidden-low">Hidden</button></div>',
    'button:hover { color: #777; }\n      #eligible-ok:hover { color: #000; }'
  );

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'ineligible controls fixture' })
  ).resolves.toBeUndefined();
});

test('T9 reports equal-ratio incomplete contrast checks', async ({ page }) => {
  await setInteractionFixture(
    page,
    '<button id="equal-ratio-low">Equal ratio target</button>',
    '#equal-ratio-low:hover { color: #777; background: #777; }'
  );

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'equal-ratio contrast fixture' })
  ).rejects.toThrow(/at hover button#equal-ratio-low/);
});

test('skips a control detached after the scan snapshot without waiting', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <html lang="en">
      <head><title>Detached interaction control fixture</title></head>
      <body>
        <button id="detached-control">Detached target</button>
        <script>
          const observer = new MutationObserver(() => {
            const control = document.querySelector('[data-contrast-scan]');
            if (!control) return;
            control.remove();
            observer.disconnect();
          });
          observer.observe(document.body, {
            attributes: true,
            subtree: true,
            attributeFilter: ['data-contrast-scan'],
          });
        </script>
      </body>
    </html>
  `);

  await expectNoInteractionContrastViolations(page, { step: 'detached control fixture' });
  await expect(page.locator('#detached-control')).toHaveCount(0);
});

test('throws with the step when no interactive controls are found', async ({ page }) => {
  await setInteractionFixture(page, '<p>No interactive controls</p>');

  await expect(
    expectNoInteractionContrastViolations(page, { step: 'empty controls fixture' })
  ).rejects.toThrow(/No interactive controls found after empty controls fixture/);
});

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

for (const theme of ['light', 'dark'] as const) {
  test(`failed page-change session screen has no axe violations in ${theme} theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const session = new MockSession();
    await session.install(page);
    await installNotesFake(page, [{ title: 'Session failure destination note' }]);
    await page.goto('/tasks');
    await expect(page.getByRole('heading', { name: 'All Tasks', exact: true })).toBeVisible();
    await page.route('**/api/v1/users/me', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: '{}',
      });
    });

    await page.getByRole('link', { name: 'Notes', exact: true }).first().click();
    const retry = page.getByRole('button', {
      name: 'Retry session verification',
      exact: true,
    });
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(retry).toBeFocused();
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
    await expectNoAxeViolations(page, { step: `page-change session screen in ${theme} theme` });
  });
}

// Compile-time check, enforced by `npm run typecheck`: every scoped exclusion names its issue.
// @ts-expect-error issue is required for every scoped exclusion
const missingIssue: AxeExclusion = { selector: '#excluded', rules: ['color-contrast'] };
void missingIssue;
