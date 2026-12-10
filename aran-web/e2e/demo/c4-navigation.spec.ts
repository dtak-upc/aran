import { test, expect } from '@playwright/test';
import { openDemoSession } from './demoSession';

/**
 * UI Tier C4 — the design system and navigation, in a real browser over the demo world (what jsdom
 * cannot show: layout, the real tab order, real focus). The demo's rows are fabricated, so this is
 * evidence about the SPA, never about the engine.
 */

test.describe('C4 — navigation and the shared primitives (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('the first Tab from a fresh page is the skip link, and it lands on the page heading', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page).toHaveTitle('Home · Aran');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('skip-to-main')).toBeFocused();
    await expect(page.getByTestId('skip-to-main')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('page-heading')).toBeFocused();
  });

  test('the palette finds a dataset by name; its page is titled and crumbed by the name', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.getByTestId('command-palette-input').fill('acm');
    await expect(page.getByTestId('palette-dataset-acm_papers.csv')).toBeVisible();
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/datasets\/[^/?]+$/);
    await expect(page.getByTestId('dataset-detail-name')).toHaveText('acm_papers.csv');
    await expect(page).toHaveTitle('acm_papers.csv · Datasets · Aran');
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs.getByRole('link', { name: 'Datasets' })).toHaveAttribute('href', '/datasets');
    await expect(crumbs.getByText('acm_papers.csv')).toHaveAttribute('aria-current', 'page');
  });

  test('at 1280 px the datasets list keeps every row action on screen', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/datasets');
    const row = page.getByTestId('datasets-row-acm_papers.csv');
    await expect(row).toBeVisible();
    const del = page.getByTestId('datasets-delete-acm_papers.csv');
    const box = await del.boundingBox();
    expect(box).not.toBeNull();
    // Inside the viewport, and actually hittable (not under the scroll container's edge).
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
    await expect(del).toBeVisible();
    await del.click({ trial: true });
  });

  test('a sortable header says how it sorts, and the order is in the address', async ({ page }) => {
    await page.goto('/datasets');
    await expect(page.getByTestId('datasets-row-acm_papers.csv')).toBeVisible();
    await page.getByTestId('table-sort-name').click();
    await expect(page.getByRole('columnheader', { name: /dataset identifier/ })).toHaveAttribute('aria-sort', 'ascending');
    await expect(page).toHaveURL(/[?&]sort=name%3Aasc/);
    await page.reload();
    await expect(page.getByRole('columnheader', { name: /dataset identifier/ })).toHaveAttribute('aria-sort', 'ascending');
  });

  test('the account panel closes on Escape and gives focus back to its trigger', async ({ page }) => {
    await page.goto('/dashboard');
    const trigger = page.getByTestId('nav-user-menu');
    await trigger.click();
    await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'System' })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Account' })).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('a delete names what it reaches before it asks for the name', async ({ page }) => {
    await page.goto('/datasets');
    await page.getByTestId('datasets-delete-acm_papers.csv').click();
    const dialog = page.getByRole('alertdialog', { name: 'Delete dataset acm_papers.csv?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('dataset-delete-impact')).toContainText('Integration models it is enrolled in');
    await expect(dialog.getByTestId('dataset-delete-typed')).toBeVisible();
    await expect(dialog.getByTestId('dataset-delete-confirm')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('datasets-delete-acm_papers.csv')).toBeFocused();
  });

  // C4 review: driven by the address alone, each search box lost keys to the router's transitions
  // — "semantic" typed under a 4x CPU throttle came out as "enic". Throttled here the same way.
  test('the list search boxes keep every key typed at speed on a slowed CPU', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    for (const [path, box] of [['/datasets', 'datasets-search'], ['/repositories', 'repos-search'], ['/projects', 'projects-search']]) {
      await page.goto(path);
      const input = page.getByTestId(box);
      await expect(input).toBeVisible();
      await input.fill('x');
      await input.fill('');
      await input.pressSequentially('semantic', { delay: 30 });
      await expect(input).toHaveValue('semantic');
      await expect(page).toHaveURL(/[?&]q=semantic(&|$)/);
      await expect(input).toHaveValue('semantic');
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  });

  // A class picked in the palette opens its page, as every other object does (review 3 of C1);
  // the page's "Query in workbench" is the door to a tab on its rows. Picked from the workbench, so
  // the pick leaves a mounted workbench (C4 review: there it once opened nothing). The door is a
  // link, so the workbench mounts afresh with it: a fresh session holds one blank tab, and a link
  // into a fresh browser takes that tab rather than adding one (`worksheetTabs`) — the in-app
  // case, where a mounted workbench gains a tab, is commandPalette.dom.test's.
  test('a class picked in the palette opens its page, whose workbench door opens a tab on its rows', async ({ page }) => {
    await page.goto('/oql');
    const tabs = page.getByRole('tablist', { name: 'Worksheet tabs' });
    await expect(tabs).toBeVisible();
    await expect(tabs.getByRole('tab')).toHaveCount(1);
    await expect(tabs.getByRole('tab', { selected: true })).not.toContainText('Rows of IPaper');
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.getByTestId('command-palette-input').fill('paper');
    await page.getByTestId('palette-class-IPaper').click();
    await page.waitForURL(/\/classes\/IPaper$/);
    await page.getByTestId('class-open-workbench').click();
    await expect(tabs.getByRole('tab', { selected: true })).toContainText('Rows of IPaper');
    await expect(tabs.getByRole('tab')).toHaveCount(1);
    // Consumed: a reload does not open it again.
    await expect(page).toHaveURL(/\/oql$/);
  });

  // C4 review: before C4 every start saved the mode, so a pre-C4 browser holds a 'light' nobody
  // chose; reading it as a choice kept a dark-OS user light for good, with no way back to the OS.
  test('a dark OS wins over the light the old key holds, and "System" returns to it after a choice', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => {
      try { if (sessionStorage.getItem('seeded') === null) { localStorage.setItem('aran.ui.mode', 'light'); sessionStorage.setItem('seeded', '1'); } } catch { /* other origin */ }
    });
    await page.goto('/dashboard');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.getByTestId('nav-user-menu').click();
    await page.getByTestId('nav-theme').locator('label', { hasText: 'Light' }).click();
    await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await page.getByTestId('nav-user-menu').click();
    await page.getByTestId('nav-theme').locator('label', { hasText: 'System' }).click();
    await expect(page.getByRole('radio', { name: 'System' })).toBeChecked();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  });
});
