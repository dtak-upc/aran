import { test, expect } from '@playwright/test';
import { openDemoSession } from './demoSession';

/**
 * UI Tier C5 — Home and Activity, in a real browser over the demo world (what jsdom cannot show:
 * the real layout and the real tab order). The demo's rows are fabricated, so this is evidence about
 * the SPA, never about the engine: the sentences, the filters and where a name leads are the SPA's
 * own; who sees which line (UI-OD11) is the backend's and is pinned by its ITs.
 */

test.describe('C5 — Home and Activity (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('Home\'s recent activity reads as sentences, and "View all activity" opens the full page', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    const lines = page.getByTestId('dashboard-activity-line');
    await expect(lines.first()).toContainText('Demo User promoted schema version v2');
    // Never the raw identifier and truncated id the card used to print.
    await expect(page.getByTestId('dashboard-activity-list')).not.toContainText('schema_version:');

    await page.getByTestId('dashboard-activity-all').click();
    await page.waitForURL(/\/activity$/);
    await expect(page).toHaveTitle('Activity · Aran');
    await expect(page.getByTestId('activity-row').first()).toContainText('Demo User promoted schema version v2');
  });

  test('the Activity page filters by kind and keeps the filter in the address', async ({ page }) => {
    await page.goto('/activity');
    await expect(page.getByTestId('activity-row')).toHaveCount(4);

    await page.getByTestId('activity-filter-kind').selectOption('schema');
    await expect(page.getByTestId('activity-row')).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]kind=schema/);

    await page.reload();
    await expect(page.getByTestId('activity-filter-kind')).toHaveValue('schema');
    await expect(page.getByTestId('activity-row')).toHaveCount(1);

    await page.getByTestId('activity-clear').click();
    await expect(page.getByTestId('activity-row')).toHaveCount(4);
  });

  // The page's sentence depends on the reader's zone, so each case fixes the browser's zone and
  // pins the one sentence that zone must show.
  test.describe('a reader outside UTC', () => {
    test.use({ timezoneId: 'Europe/Madrid' });

    test('a time names its zone and quotes UTC on hover; the demo says its export is a simulation', async ({ page }) => {
      await page.goto('/activity');
      await expect(page.getByTestId('activity-scope')).toContainText('Times are in your time zone (Europe/Madrid); hover a time for UTC.');
      await expect(page.getByTestId('activity-row').first().locator('time')).toHaveAttribute('title', /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/);
      await expect(page.getByTestId('activity-export')).toBeDisabled();
      await expect(page.getByTestId('activity-export')).toHaveAccessibleDescription(/read-only simulation/);
    });
  });

  test.describe('a reader in UTC', () => {
    test.use({ timezoneId: 'UTC' });

    test('is told the times are in UTC, with no hover to look for', async ({ page }) => {
      await page.goto('/activity');
      await expect(page.getByTestId('activity-scope')).toContainText('Times are in UTC.');
      await expect(page.getByTestId('activity-scope')).not.toContainText('hover a time for UTC');
    });
  });

  test('the Activity link is in the rail, and the palette opens the page by name', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Activity' })).toHaveAttribute('href', '/activity');
    await page.keyboard.press('ControlOrMeta+KeyK');
    await page.getByTestId('command-palette-input').fill('audit');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/activity$/);
  });
});
