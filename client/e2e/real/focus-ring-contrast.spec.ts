import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

const VIEWPORT = { width: 1280, height: 900 } as const;

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function nameStartingWith(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}\\b`);
}

async function focusTargetByTabScan(
  page: Page,
  target: Locator,
  step: string,
  options?: { readonly clockControlled?: boolean }
): Promise<void> {
  await expect(target).toBeVisible();
  if (await target.evaluate((element) => document.activeElement === element)) {
    await expect(target).toBeFocused();
    return;
  }

  // Start from a known control: a Tab from body can leave the page for the browser UI.
  const sidebar = page.getByRole('complementary', { name: 'Navigation sidebar', exact: true });
  const start = sidebar.getByRole('button', { name: 'Capture', exact: true });
  await start.focus();
  await expect(start).toBeFocused();
  await expectUiInvariants(page, {
    step: `${step}: after focusing Capture to start the Tab scan`,
    clockControlled: options?.clockControlled,
  });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    const hasFocus = await page.evaluate(() => document.hasFocus());
    if (!hasFocus) {
      throw new Error(
        `Browser window lost focus while scanning for ${step} after Tab ${attempt + 1}.`
      );
    }
    await expectUiInvariants(page, {
      step: `${step}: after Tab ${attempt + 1}`,
      clockControlled: options?.clockControlled,
    });
    if (await target.evaluate((element) => document.activeElement === element)) {
      await expect(target).toBeFocused();
      return;
    }
  }

  throw new Error(`Could not reach ${step} by pressing Tab.`);
}

async function expectFocusIndicatorContrast(
  target: Locator,
  step: string,
  options?: { readonly alsoCheckElementBackground?: boolean }
): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await target.evaluate((element, alsoCheckElementBackground) => {
            interface Pixel {
              readonly red: number;
              readonly green: number;
              readonly blue: number;
              readonly alpha: number;
            }

            function splitTopLevel(value: string, separator: string): string[] {
              const parts: string[] = [];
              let depth = 0;
              let start = 0;

              for (let index = 0; index < value.length; index += 1) {
                const character = value[index];
                if (character === '(') depth += 1;
                else if (character === ')') depth -= 1;
                else if (character === separator && depth === 0) {
                  parts.push(value.slice(start, index).trim());
                  start = index + 1;
                }
              }

              parts.push(value.slice(start).trim());
              return parts.filter(Boolean);
            }

            function splitTopLevelWhitespace(value: string): string[] {
              const parts: string[] = [];
              let depth = 0;
              let current = '';

              for (const character of value) {
                if (character === '(') depth += 1;
                else if (character === ')') depth -= 1;

                if (/\s/.test(character) && depth === 0) {
                  if (current) parts.push(current);
                  current = '';
                } else {
                  current += character;
                }
              }

              if (current) parts.push(current);
              return parts;
            }

            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Could not create a canvas for CSS color conversion.');
            const paintContext: CanvasRenderingContext2D = context;

            function paintColor(cssColor: string): Pixel {
              if (!CSS.supports('color', cssColor)) {
                throw new Error(`The browser could not parse computed color ${cssColor}.`);
              }
              paintContext.clearRect(0, 0, 1, 1);
              paintContext.fillStyle = cssColor;
              paintContext.fillRect(0, 0, 1, 1);
              const [red, green, blue, alpha] = paintContext.getImageData(0, 0, 1, 1).data;
              return {
                red: (red ?? 0) / 255,
                green: (green ?? 0) / 255,
                blue: (blue ?? 0) / 255,
                alpha: (alpha ?? 0) / 255,
              };
            }

            function composite(foreground: Pixel, background: Pixel): Pixel {
              const alpha = foreground.alpha + background.alpha * (1 - foreground.alpha);
              if (alpha === 0) return { red: 0, green: 0, blue: 0, alpha: 0 };
              return {
                red:
                  (foreground.red * foreground.alpha +
                    background.red * background.alpha * (1 - foreground.alpha)) /
                  alpha,
                green:
                  (foreground.green * foreground.alpha +
                    background.green * background.alpha * (1 - foreground.alpha)) /
                  alpha,
                blue:
                  (foreground.blue * foreground.alpha +
                    background.blue * background.alpha * (1 - foreground.alpha)) /
                  alpha,
                alpha,
              };
            }

            function isLengthToken(token: string): boolean {
              return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px)?$/.test(token);
            }

            function focusRingFromBoxShadow(boxShadow: string): Pixel | null {
              for (const layer of splitTopLevel(boxShadow, ',')) {
                if (layer === 'none') continue;
                const tokens = splitTopLevelWhitespace(layer);
                const lengths = tokens.filter(isLengthToken).map(Number.parseFloat);
                if (lengths.length < 4) continue;
                const [offsetX, offsetY, blur, spread] = lengths;
                if (
                  offsetX !== 0 ||
                  offsetY !== 0 ||
                  blur !== 0 ||
                  spread === undefined ||
                  spread <= 0
                ) {
                  continue;
                }

                const colorToken = tokens.find(
                  (token) => token !== 'inset' && !isLengthToken(token)
                );
                if (!colorToken) continue;
                const color = paintColor(colorToken);
                if (color.alpha === 1) return color;
              }

              return null;
            }

            function effectiveBackground(start: HTMLElement): Pixel {
              let accumulated: Pixel | null = null;
              let current: HTMLElement | null = start;

              while (current) {
                const background = paintColor(getComputedStyle(current).backgroundColor);
                if (background.alpha > 0) {
                  accumulated = accumulated ? composite(accumulated, background) : background;
                  if (accumulated.alpha >= 1) return accumulated;
                }
                current = current.parentElement;
              }

              throw new Error('Could not find an opaque background behind the focus indicator.');
            }

            function luminance(color: Pixel): number {
              const linearize = (channel: number) =>
                channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
              return (
                0.2126 * linearize(color.red) +
                0.7152 * linearize(color.green) +
                0.0722 * linearize(color.blue)
              );
            }

            const style = getComputedStyle(element);
            let indicator = focusRingFromBoxShadow(style.boxShadow);
            let indicatorSource = 'box-shadow';

            if (
              !indicator &&
              style.outlineStyle !== 'none' &&
              Number.parseFloat(style.outlineWidth) > 0
            ) {
              indicator = paintColor(style.outlineColor);
              indicatorSource = 'outline';
            }

            if (!indicator) {
              throw new Error(
                `No focus ring or outline found (box-shadow: ${style.boxShadow}; outline: ${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}).`
              );
            }

            const parent = element.parentElement;
            if (!parent) throw new Error('The focused target has no parent surface.');
            const parentBackground = effectiveBackground(parent);
            const backgrounds = [{ name: 'parent surface', color: parentBackground }];
            if (alsoCheckElementBackground) {
              const elementBackground = paintColor(style.backgroundColor);
              if (elementBackground.alpha === 0) {
                throw new Error('The requested element background is transparent.');
              }
              backgrounds.push({
                name: 'element fill',
                color: composite(elementBackground, parentBackground),
              });
            }

            const describe = (color: Pixel) =>
              `rgb(${Math.round(color.red * 255)}, ${Math.round(color.green * 255)}, ${Math.round(color.blue * 255)})`;

            return {
              passes: backgrounds.every(({ color }) => {
                const visibleIndicator = composite(indicator, color);
                const indicatorLuminance = luminance(visibleIndicator);
                const backgroundLuminance = luminance(color);
                const ratio =
                  (Math.max(indicatorLuminance, backgroundLuminance) + 0.05) /
                  (Math.min(indicatorLuminance, backgroundLuminance) + 0.05);
                return ratio >= 3;
              }),
              details: backgrounds
                .map(({ name, color }) => {
                  const visibleIndicator = composite(indicator, color);
                  const indicatorLuminance = luminance(visibleIndicator);
                  const backgroundLuminance = luminance(color);
                  const ratio =
                    (Math.max(indicatorLuminance, backgroundLuminance) + 0.05) /
                    (Math.min(indicatorLuminance, backgroundLuminance) + 0.05);
                  return `${name}: ${ratio.toFixed(2)}:1, ${describe(visibleIndicator)} against ${describe(color)} (${indicatorSource})`;
                })
                .join('; '),
            };
          }, options?.alsoCheckElementBackground === true);
        } catch (error) {
          return {
            passes: false,
            details: error instanceof Error ? error.message : String(error),
          };
        }
      },
      { message: step }
    )
    .toMatchObject({ passes: true });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`focus-ring contrast in ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    // @covers BUG-134.1
    test('keeps keyboard focus indicators at 3:1 on app controls', async ({
      api,
      browser,
      page,
    }) => {
      const task = await api.createTask({ title: uniqueTitle('Focus contrast task') });
      const noteTitle = uniqueTitle('Focus contrast note');
      const note = await api.createNote({ title: noteTitle });

      await page.setViewportSize(VIEWPORT);
      await expectUiInvariants(page, {
        step: `after setting the ${VIEWPORT.width}x${VIEWPORT.height} viewport`,
        allowBodyFocus: true,
      });

      await page.goto('/');
      await expect(
        page.getByRole('banner').getByRole('heading', { name: 'Home', exact: true })
      ).toBeVisible();
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`));
      await expectUiInvariants(page, { step: 'after loading Home', allowBodyFocus: true });

      const sidebar = page.getByRole('complementary', { name: 'Navigation sidebar', exact: true });
      const homeLink = sidebar.getByRole('link', { name: 'Home', exact: true });
      await focusTargetByTabScan(page, homeLink, 'Home sidebar link');
      await expectFocusIndicatorContrast(homeLink, `${colorScheme}: Home sidebar link`);

      const notifications = page.getByRole('button', { name: 'Notifications', exact: true });
      await focusTargetByTabScan(page, notifications, 'Notifications button');
      await expectFocusIndicatorContrast(notifications, `${colorScheme}: Notifications button`);

      await page.goto(`/tasks?task=${task.id}`);
      await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`));
      await expectUiInvariants(page, {
        step: `after loading the selected Task in ${colorScheme}`,
        allowBodyFocus: true,
      });

      const taskRow = page.locator(`[data-task-row="${task.id}"] [data-task-open]`);
      await expect(taskRow).toBeVisible();
      if (colorScheme === 'dark') {
        const activeTasksLink = sidebar.getByRole('link', { name: 'Tasks', exact: true });
        await expect(activeTasksLink).toHaveAttribute('aria-current', 'page');
        await focusTargetByTabScan(page, activeTasksLink, 'active Tasks sidebar link');
        await expectFocusIndicatorContrast(activeTasksLink, 'dark: active sidebar link', {
          alsoCheckElementBackground: true,
        });
      }
      await focusTargetByTabScan(page, taskRow, 'selected Task row');
      await expectFocusIndicatorContrast(taskRow, `${colorScheme}: selected Task row`);

      await page.goto('/notes');
      const noteCards = page.getByRole('list', { name: 'Notes cards', exact: true });
      const noteLink = noteCards.getByRole('link', { name: nameStartingWith(noteTitle) });
      await expect(noteLink).toBeVisible();
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`));
      await expectUiInvariants(page, {
        step: `after loading Notes cards in ${colorScheme}`,
        allowBodyFocus: true,
      });
      await focusTargetByTabScan(page, noteLink, 'Note card link');
      await expectFocusIndicatorContrast(noteLink, `${colorScheme}: Note card link`);

      const loginContext = await browser.newContext({
        baseURL: new URL(page.url()).origin,
        colorScheme,
        viewport: VIEWPORT,
      });
      try {
        const loginPage = await loginContext.newPage();
        await loginPage.goto('/login');
        await expect(
          loginPage.getByRole('heading', { name: 'Welcome back', exact: true })
        ).toBeVisible();
        await expect(loginPage.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`));
        await expectUiInvariants(loginPage, {
          step: `after loading signed-out Login in ${colorScheme}`,
          allowBodyFocus: true,
        });

        const passwordField = loginPage.getByRole('textbox', { name: 'Password', exact: true });
        const showPasswordButton = loginPage.getByRole('button', {
          name: 'Show password',
          exact: true,
        });
        await passwordField.focus();
        await expect(passwordField).toBeFocused();
        await expectUiInvariants(loginPage, {
          step: `after focusing the Login password field in ${colorScheme}`,
        });
        await pressAndExpectFocus(loginPage, 'Tab', showPasswordButton, {
          target: passwordField,
          step: `after tabbing from the Login password field in ${colorScheme}`,
        });
        await expectUiInvariants(loginPage, {
          step: `after focusing the Show password button in ${colorScheme}`,
        });
        await expectFocusIndicatorContrast(
          showPasswordButton,
          `${colorScheme}: Show password toggle`
        );
      } finally {
        await loginContext.close();
      }

      if (colorScheme === 'dark') {
        await page.goto(`/notes/${note.id}`);
        const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
        await expect(titleInput).toHaveValue(noteTitle);
        await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        await expectUiInvariants(page, {
          step: 'after loading the Note editor',
          allowBodyFocus: true,
        });

        await page.clock.install();
        await titleInput.fill(`${noteTitle} draft`);
        await expect(titleInput).toHaveValue(`${noteTitle} draft`);
        await expectUiInvariants(page, {
          step: 'after editing the Note title',
          clockControlled: true,
        });

        const signOutGuard = page.locator('dialog[open][aria-labelledby="note-leave-title"]');
        const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
        const stay = signOutGuard.getByRole('button', { name: 'Stay', exact: true });
        await focusTargetByTabScan(page, signOut, 'Sign out button', { clockControlled: true });
        await pressAndExpectFocus(page, 'Enter', stay, {
          target: signOut,
          step: 'open the Note sign-out guard and focus Stay',
        });
        await expect(signOutGuard).toContainText('Sign out with an unsaved note');
        await expect(stay).toBeFocused();
        await expectUiInvariants(page, {
          step: 'after opening the Note sign-out guard',
          clockControlled: true,
        });
        await expectFocusIndicatorContrast(stay, 'dark: Stay in the Note sign-out guard');
      }
    });
  });
}
