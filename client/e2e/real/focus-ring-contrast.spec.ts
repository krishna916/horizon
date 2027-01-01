import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { TEXT_FILE } from '../support/files';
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
  options?: { readonly clockControlled?: boolean; readonly start?: Locator }
): Promise<void> {
  await expect(target).toBeVisible();
  if (await target.evaluate((element) => document.activeElement === element)) {
    await expect(target).toBeFocused();
    return;
  }

  // Start from a known control: a Tab from body can leave the page for the browser UI.
  const sidebar = page.getByRole('complementary', { name: 'Navigation sidebar', exact: true });
  const start = options?.start ?? sidebar.getByRole('button', { name: 'Capture', exact: true });
  await start.focus();
  await expect(start).toBeFocused();
  await expectUiInvariants(page, {
    step: `${step}: after focusing the starting control for the Tab scan`,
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
  options?: {
    readonly alsoCheckElementBackground?: boolean;
    readonly requireInsetRingSpread?: number;
  }
): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return await target.evaluate((element, settings) => {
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

            function focusRingFromBoxShadow(
              boxShadow: string,
              requiredInsetRingSpread?: number
            ): Pixel | null {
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
                const isInset = tokens.includes('inset');
                if (
                  requiredInsetRingSpread !== undefined &&
                  (!isInset || spread < requiredInsetRingSpread)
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
            let indicator = focusRingFromBoxShadow(
              style.boxShadow,
              settings.requireInsetRingSpread
            );
            let indicatorSource = 'box-shadow';

            if (
              !indicator &&
              settings.requireInsetRingSpread === undefined &&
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
            if (settings.alsoCheckElementBackground === true) {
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
          }, options ?? {});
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

async function expectInsetRingState(
  target: Locator,
  step: string,
  expected: boolean
): Promise<void> {
  await expect
    .poll(
      async () =>
        target.evaluate((element) => {
          const shadowLayers = getComputedStyle(element).boxShadow.split(/,(?![^()]*\))/);
          return shadowLayers.some((layer) => {
            if (!layer.trim().split(/\s+/).includes('inset')) return false;
            const geometry = layer.replace(/[a-z-]+\([^()]*\)/gi, '');
            const lengths = geometry.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:px)?/g) ?? [];
            return Number.parseFloat(lengths[3] ?? '0') >= 2;
          });
        }),
      { message: step }
    )
    .toBe(expected);
}

async function expectRedButtonHoverTextContrast(
  target: Locator,
  step: string,
  restingBackground: string
): Promise<void> {
  const hoverTint = await target.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished.catch(() => undefined))
    );
    return getComputedStyle(element).backgroundColor;
  });

  await expect
    .poll(
      async () =>
        target.evaluate((element) => ({
          hovered: element.matches(':hover'),
          background: getComputedStyle(element).backgroundColor,
        })),
      { message: step + ': wait for the computed hover tint' }
    )
    .toEqual({ hovered: true, background: hoverTint });

  expect(hoverTint, step + ': the hover background should differ from rest').not.toBe(
    restingBackground
  );
  const isDestructiveTint = await target.evaluate((element) => {
    interface Pixel {
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha: number;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create a canvas for CSS color conversion.');
    const paintContext: CanvasRenderingContext2D = context;

    function paintColor(cssColor: string): Pixel {
      if (!CSS.supports('color', cssColor)) {
        throw new Error('The browser could not parse computed color ' + cssColor + '.');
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

    // A 10-15% tint loses precision when painted, so check its shape, not exact channels.
    const tint = paintColor(getComputedStyle(element).backgroundColor);
    return (
      tint.alpha > 0 && tint.alpha < 1 && tint.red > tint.green + 0.2 && tint.red > tint.blue + 0.2
    );
  });
  expect(isDestructiveTint, step + ': the hover background should remain a red tint').toBe(true);

  const contrast = await target.evaluate((element) => {
    interface Pixel {
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha: number;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create a canvas for CSS color conversion.');
    const paintContext: CanvasRenderingContext2D = context;

    function paintColor(cssColor: string): Pixel {
      if (!CSS.supports('color', cssColor)) {
        throw new Error('The browser could not parse computed color ' + cssColor + '.');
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

      throw new Error('Could not find an opaque background behind the red Button.');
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
    const parent = element.parentElement;
    if (!parent) throw new Error('The red Button has no parent surface.');
    const surface = effectiveBackground(parent);
    const background = composite(paintColor(style.backgroundColor), surface);
    const text = composite(paintColor(style.color), background);
    const textLuminance = luminance(text);
    const backgroundLuminance = luminance(background);
    const ratio =
      (Math.max(textLuminance, backgroundLuminance) + 0.05) /
      (Math.min(textLuminance, backgroundLuminance) + 0.05);
    const describe = (color: Pixel) =>
      'rgb(' +
      Math.round(color.red * 255) +
      ', ' +
      Math.round(color.green * 255) +
      ', ' +
      Math.round(color.blue * 255) +
      ')';

    return {
      ratio,
      details: describe(text) + ' on ' + describe(background),
    };
  });

  expect(
    contrast.ratio,
    step + ': ' + contrast.details + ' should reach at least 4.5:1'
  ).toBeGreaterThanOrEqual(4.5);
}

async function openNoteActionMenu(
  page: Page,
  title: string,
  step: string
): Promise<{ readonly trigger: Locator; readonly archive: Locator; readonly trash: Locator }> {
  const trigger = page.getByRole('button', {
    name: 'More actions for ' + title,
    exact: true,
  });
  await expect(trigger).toBeVisible();
  await focusTargetByTabScan(page, trigger, step + ': More actions trigger');

  const archive = page.getByRole('menuitem', { name: 'Archive', exact: true });
  await pressAndExpectFocus(page, 'Enter', archive, {
    target: trigger,
    step: step + ': open the action menu',
  });
  await expectUiInvariants(page, { step: step + ': after opening the action menu' });

  return {
    trigger,
    archive,
    trash: page.getByRole('menuitem', { name: 'Move to Trash', exact: true }),
  };
}

async function openNoteTrashConfirmation(
  page: Page,
  title: string,
  step: string
): Promise<{
  readonly dialog: Locator;
  readonly cancel: Locator;
  readonly confirm: Locator;
}> {
  const { archive, trash } = await openNoteActionMenu(page, title, step);
  await pressAndExpectFocus(page, 'ArrowDown', trash, {
    target: archive,
    step: step + ': move to Move to Trash',
  });
  await expectUiInvariants(page, { step: step + ': after moving to Move to Trash' });

  const dialog = page.getByRole('alertdialog');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await pressAndExpectFocus(page, 'Enter', cancel, {
    target: trash,
    step: step + ': open the Move to Trash confirmation',
  });
  await expect(dialog).toBeVisible();
  await expectUiInvariants(page, { step: step + ': after opening the confirmation' });

  return {
    dialog,
    cancel,
    confirm: dialog.getByRole('button', { name: 'Move to Trash', exact: true }),
  };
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

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe('Issue 183 focus indicators in ' + colorScheme + ' theme', () => {
    test.use({ colorScheme });

    const menuRingOptions = {
      alsoCheckElementBackground: true,
      requireInsetRingSpread: 2,
    } as const;

    test(
      'shows contrast-safe indicators on Note and Task action menu items',
      { tag: ['@BUG-183.1'] },
      async ({ api, page }) => {
        const noteTitle = uniqueTitle('Issue 183 Note menu');
        await api.createNote({ title: noteTitle });
        const task = await api.createTask({ title: uniqueTitle('Issue 183 Task menu') });

        await page.setViewportSize(VIEWPORT);
        await expectUiInvariants(page, {
          step: 'after setting the menu test viewport',
          allowBodyFocus: true,
        });
        await page.goto('/notes');
        const noteTrigger = page.getByRole('button', {
          name: 'More actions for ' + noteTitle,
          exact: true,
        });
        await expect(noteTrigger).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + colorScheme + '\\b'));
        await expectUiInvariants(page, {
          step: 'after loading the Note menu test card',
          allowBodyFocus: true,
        });

        const noteMenu = await openNoteActionMenu(page, noteTitle, colorScheme + ': Note menu');
        await expectFocusIndicatorContrast(
          noteMenu.archive,
          colorScheme + ': Note Archive menu item',
          menuRingOptions
        );
        await pressAndExpectFocus(page, 'ArrowDown', noteMenu.trash, {
          target: noteMenu.archive,
          step: colorScheme + ': move to the Note Move to Trash menu item',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after focusing the Note Move to Trash menu item',
        });
        await expectFocusIndicatorContrast(
          noteMenu.trash,
          colorScheme + ': Note Move to Trash menu item',
          menuRingOptions
        );
        await pressAndExpectFocus(page, 'Escape', noteMenu.trigger, {
          target: noteMenu.trash,
          step: colorScheme + ': close the Note action menu',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after closing the Note action menu',
        });

        await page.goto('/tasks');
        const taskRow = page.locator('[data-task-row="' + task.id + '"]');
        await expect(taskRow).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + colorScheme + '\\b'));
        await expectUiInvariants(page, {
          step: 'after loading the Task row menu test',
          allowBodyFocus: true,
        });
        const taskTrigger = taskRow.getByRole('button', {
          name: 'More actions for ' + task.key,
          exact: true,
        });
        await focusTargetByTabScan(page, taskTrigger, colorScheme + ': Task row menu trigger');
        const taskArchive = page.getByRole('menuitem', { name: 'Archive', exact: true });
        await pressAndExpectFocus(page, 'Enter', taskArchive, {
          target: taskTrigger,
          step: colorScheme + ': open the Task row action menu',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after opening the Task row action menu',
        });
        await expectFocusIndicatorContrast(
          taskArchive,
          colorScheme + ': Task Archive menu item',
          menuRingOptions
        );
        const taskTrash = page.getByRole('menuitem', { name: 'Move to Trash', exact: true });
        await pressAndExpectFocus(page, 'ArrowDown', taskTrash, {
          target: taskArchive,
          step: colorScheme + ': move to the Task Move to Trash menu item',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after focusing the Task Move to Trash menu item',
        });
        await expectFocusIndicatorContrast(
          taskTrash,
          colorScheme + ': Task Move to Trash menu item',
          menuRingOptions
        );
        await pressAndExpectFocus(page, 'Escape', taskTrigger, {
          target: taskTrash,
          step: colorScheme + ': close the Task row action menu',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after closing the Task row action menu',
        });
      }
    );

    test(
      'marks each arrow-key highlighted Tag suggestion with a contrast-safe ring',
      { tag: ['@BUG-183.2'] },
      async ({ api, page }) => {
        const tagPrefix = 'focus-' + randomUUID().slice(0, 8);
        const firstTag = tagPrefix + '-alpha';
        const secondTag = tagPrefix + '-beta';
        await api.createTask({
          title: uniqueTitle('Issue 183 Tag seed'),
          tags: [{ name: firstTag }, { name: secondTag }],
        });
        const task = await api.createTask({ title: uniqueTitle('Issue 183 Tag editor') });

        await page.setViewportSize(VIEWPORT);
        await expectUiInvariants(page, {
          step: 'after setting the Tag suggestion test viewport',
          allowBodyFocus: true,
        });
        await page.goto('/tasks?task=' + task.id);
        const detail = page.getByTestId('task-detail-pane');
        await expect(detail.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + colorScheme + '\\b'));
        await expectUiInvariants(page, {
          step: 'after loading the Task Tag field',
          allowBodyFocus: true,
        });

        await detail.getByRole('button', { name: 'Edit tags', exact: true }).click();
        const tagInput = detail.getByRole('combobox', { name: 'Add tags', exact: true });
        await expect(tagInput).toBeFocused();
        await expectUiInvariants(page, { step: 'after opening the Task Tag field' });
        await tagInput.fill(tagPrefix);
        const listbox = page.getByRole('listbox', { name: 'Tag suggestions', exact: true });
        await expect(listbox.getByRole('option')).toHaveCount(3);
        await expect(listbox.getByRole('option', { name: firstTag, exact: true })).toBeVisible();
        await expect(listbox.getByRole('option', { name: secondTag, exact: true })).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after loading both matching Tag suggestions and Create tag',
        });

        const firstOption = listbox.getByRole('option').nth(0);
        const secondOption = listbox.getByRole('option').nth(1);
        const createOption = listbox.getByRole('option', {
          name: 'Create tag “' + tagPrefix + '”',
          exact: true,
        });
        await pressAndExpectFocus(page, 'ArrowDown', tagInput, {
          target: tagInput,
          step: colorScheme + ': highlight the first Tag suggestion',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after highlighting the first Tag suggestion',
        });
        const firstOptionId = await firstOption.getAttribute('id');
        if (!firstOptionId) throw new Error('The first Tag suggestion has no option ID.');
        await expect(tagInput).toHaveAttribute('aria-activedescendant', firstOptionId);
        await expect(firstOption).toHaveAttribute('aria-selected', 'true');
        await expect(secondOption).toHaveAttribute('aria-selected', 'false');
        await expect(tagInput).toBeFocused();
        await expectFocusIndicatorContrast(
          firstOption,
          colorScheme + ': first highlighted Tag suggestion',
          menuRingOptions
        );

        await pressAndExpectFocus(page, 'ArrowDown', tagInput, {
          target: tagInput,
          step: colorScheme + ': highlight the second Tag suggestion',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after highlighting the second Tag suggestion',
        });
        const secondOptionId = await secondOption.getAttribute('id');
        if (!secondOptionId) throw new Error('The second Tag suggestion has no option ID.');
        await expect(tagInput).toHaveAttribute('aria-activedescendant', secondOptionId);
        await expect(firstOption).toHaveAttribute('aria-selected', 'false');
        await expect(secondOption).toHaveAttribute('aria-selected', 'true');
        await expect(tagInput).toBeFocused();
        await expectInsetRingState(
          secondOption,
          colorScheme + ': the highlighted second Tag suggestion has its ring',
          true
        );
        await expectInsetRingState(
          firstOption,
          colorScheme + ': the first Tag suggestion loses its ring',
          false
        );
        await expectFocusIndicatorContrast(
          secondOption,
          colorScheme + ': second highlighted Tag suggestion',
          menuRingOptions
        );

        await pressAndExpectFocus(page, 'ArrowDown', tagInput, {
          target: tagInput,
          step: colorScheme + ': highlight Create tag',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after highlighting Create tag',
        });
        const createOptionId = await createOption.getAttribute('id');
        if (!createOptionId) throw new Error('The Create tag option has no option ID.');
        await expect(tagInput).toHaveAttribute('aria-activedescendant', createOptionId);
        await expect(createOption).toHaveAttribute('aria-selected', 'true');
        await expect(tagInput).toBeFocused();
        await expectFocusIndicatorContrast(
          createOption,
          colorScheme + ': highlighted Create tag option',
          menuRingOptions
        );
      }
    );

    test(
      'keeps the default, outline, and red Button focus indicators at 3:1',
      { tag: ['@BUG-183.3'] },
      async ({ api, browser, page }) => {
        const noteTitle = uniqueTitle('Issue 183 Button focus');
        await api.createNote({ title: noteTitle });

        await page.setViewportSize(VIEWPORT);
        await expectUiInvariants(page, {
          step: 'after setting the Button focus test viewport',
          allowBodyFocus: true,
        });
        await page.goto('/notes');
        const noteTrigger = page.getByRole('button', {
          name: 'More actions for ' + noteTitle,
          exact: true,
        });
        await expect(noteTrigger).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + colorScheme + '\\b'));
        await expectUiInvariants(page, {
          step: 'after loading the Note for Button focus checks',
          allowBodyFocus: true,
        });

        const confirmation = await openNoteTrashConfirmation(
          page,
          noteTitle,
          colorScheme + ': destructive Button focus'
        );
        await expectFocusIndicatorContrast(
          confirmation.cancel,
          colorScheme + ': outline Cancel Button'
        );
        await pressAndExpectFocus(page, 'Tab', confirmation.confirm, {
          target: confirmation.cancel,
          step: colorScheme + ': tab from Cancel to the red Button',
        });
        await expectUiInvariants(page, {
          step: colorScheme + ': after focusing the red Button',
        });
        await expectFocusIndicatorContrast(
          confirmation.confirm,
          colorScheme + ': red Move to Trash Button'
        );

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
          await expect(loginPage.locator('html')).toHaveClass(
            new RegExp('\\b' + colorScheme + '\\b')
          );
          await expectUiInvariants(loginPage, {
            step: 'after loading signed-out Login in ' + colorScheme,
            allowBodyFocus: true,
          });
          const signIn = loginPage.getByRole('button', { name: 'Sign In', exact: true });
          await focusTargetByTabScan(loginPage, signIn, colorScheme + ': default Sign In Button', {
            start: loginPage.getByRole('textbox', { name: 'Email address', exact: true }),
          });
          await expectFocusIndicatorContrast(signIn, colorScheme + ': default Sign In Button');
        } finally {
          await loginContext.close();
        }
      }
    );

    test(
      'keeps red Button hover text at 4.5:1 on its dialog surfaces',
      { tag: ['@BUG-183.4'] },
      async ({ api, page }) => {
        const noteTitle = uniqueTitle('Issue 183 Button hover');
        await api.createNote({ title: noteTitle });

        await page.setViewportSize(VIEWPORT);
        await expectUiInvariants(page, {
          step: 'after setting the Button hover test viewport',
          allowBodyFocus: true,
        });
        await page.goto('/notes');
        const noteTrigger = page.getByRole('button', {
          name: 'More actions for ' + noteTitle,
          exact: true,
        });
        await expect(noteTrigger).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + colorScheme + '\\b'));
        await expectUiInvariants(page, {
          step: 'after loading the Note for the red Button hover check',
          allowBodyFocus: true,
        });

        const confirmation = await openNoteTrashConfirmation(
          page,
          noteTitle,
          colorScheme + ': red Button hover on bg-background'
        );
        const restingBackground = await confirmation.confirm.evaluate(
          (element) => getComputedStyle(element).backgroundColor
        );
        await confirmation.confirm.hover();
        await expectUiInvariants(page, {
          step: colorScheme + ': after hovering the bg-background red Button',
        });
        await expectRedButtonHoverTextContrast(
          confirmation.confirm,
          colorScheme + ': red Button hover on bg-background',
          restingBackground
        );
        await expectUiInvariants(page, {
          step: colorScheme + ': after the bg-background hover tint settled',
        });

        if (colorScheme === 'dark') {
          const attachmentNote = await api.createNote({
            title: uniqueTitle('Issue 183 card hover'),
          });
          await api.uploadAttachment(attachmentNote.id, TEXT_FILE, attachmentNote.version);
          await page.goto('/notes/' + attachmentNote.id);
          const removeAttachment = page.getByRole('button', {
            name: 'Remove ' + TEXT_FILE.name,
            exact: true,
          });
          await expect(removeAttachment).toBeVisible();
          await expect(page.locator('html')).toHaveClass(/\bdark\b/);
          await expectUiInvariants(page, {
            step: 'after loading the attached file for the dark card dialog',
            allowBodyFocus: true,
          });
          await removeAttachment.click();
          const attachmentDialog = page.getByRole('alertdialog', {
            name: 'Remove this file?',
            exact: true,
          });
          await expect(attachmentDialog).toBeVisible();
          await expectUiInvariants(page, {
            step: 'after opening the dark bg-card attachment dialog',
          });
          const removeFile = attachmentDialog.getByRole('button', {
            name: 'Remove file',
            exact: true,
          });
          const restingBackground = await removeFile.evaluate(
            (element) => getComputedStyle(element).backgroundColor
          );
          await removeFile.hover();
          await expectUiInvariants(page, {
            step: 'after hovering the dark bg-card red Button',
          });
          await expectRedButtonHoverTextContrast(
            removeFile,
            'dark: red Button hover on bg-card',
            restingBackground
          );
          await expectUiInvariants(page, {
            step: 'after the dark bg-card hover tint settled',
          });
        }
      }
    );
  });
}
