import { expect, type Page } from '@playwright/test';

/**
 * The top bar's project switcher: the working project every project-scoped page reads. Choosing
 * here is how a person changes it from any page, so the page objects choose through it too.
 *
 * Matched by name whatever the person's standing: the menu item's label is the project's name
 * (with its handle when another project shares the name), its standing is a separate hint.
 */
export async function chooseWorkingProject(page: Page, name: string): Promise<void> {
  const trigger = page.getByTestId('project-switcher');
  // The switcher appears once the project list has answered.
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  const current = `Working project: ${name}. Change project`;
  if ((await trigger.getAttribute('aria-label')) === current) return;

  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  // A project created a moment ago may not be in the list the bar read: reopen until it is.
  await expect(async () => {
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
    const item = page.getByRole('menuitem').filter({ has: page.locator('span', { hasText: exact }) });
    await expect(item).toHaveCount(1, { timeout: 2_000 });
    await item.click();
  }).toPass({ timeout: 30_000 });
  await expect(trigger).toHaveAttribute('aria-label', current);
}
