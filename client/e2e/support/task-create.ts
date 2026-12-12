import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

export async function openTaskCreateForm(page: Page): Promise<Locator> {
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'Add a task to Active…' }).click();
  await expect(page).toHaveURL(/\/tasks\?create=true$/);

  const createForm = page.getByRole('region', { name: 'Create task' });
  await expect(createForm).toBeVisible();
  return createForm;
}
