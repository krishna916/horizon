import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/**
 * Presses a key (on the focused element, or on `target` when given) and asserts the exact
 * element that owns focus afterwards.
 */
export async function pressAndExpectFocus(
  page: Page,
  key: string,
  expected: Locator,
  options?: { readonly target?: Locator; readonly step?: string }
): Promise<void> {
  if (options?.target) await options.target.press(key);
  else await page.keyboard.press(key);

  await expect(expected, options?.step).toBeFocused();
}
