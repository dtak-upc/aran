import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Schema versions (`/versions`): the working project's versions, newest first. */
export class VersionsPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto('/versions');
  }

  /** Shown instead of the list when the person has no project, or has several and none chosen. */
  noProject(): Locator {
    return this.page.getByTestId('versions-no-project');
  }

  /**
   * Each version as `v<n> <STATUS>`, read once the list has loaded. A version is named by the
   * accessible label of its compare checkbox ("Select v<n> to compare"), the status by its badge.
   */
  async list(): Promise<string[]> {
    const table = this.page.getByRole('table', { name: /schema versions/ });
    await expect(table).toBeVisible({ timeout: 60_000 });
    const rows = table.locator('tbody tr');
    await expect(rows.first()).toBeVisible();
    return rows.evaluateAll((trs) => trs.map((tr) => {
      const label = tr.querySelector('input[type="checkbox"]')?.getAttribute('aria-label') ?? '';
      const version = /\bv(\d+)\b/.exec(label)?.[1] ?? '?';
      const status = tr.querySelector('[data-testid="version-status-badge"]')?.textContent?.trim() ?? '';
      return `v${version} ${status}`;
    }));
  }
}
