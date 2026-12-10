import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { fixturePath } from '../data';

/**
 * The schema-drift surfaces: the dataset-list badge, the local-graph modal's
 * re-bootstrap, the row's "Review changes" (J2-F16), the review panel a breaking
 * candidate opens, and — since UI Tier C3 — a new version of an upload, which is
 * checked before it is attached and held for that review when it breaks a mapping.
 *
 * Re-bootstrapping used to clear the source graph unconditionally. It now runs a
 * drift check first, so a re-bootstrap has two possible outcomes and the caller
 * has to say which one it expects. `reBootstrapExpectingApply()` is the clean one;
 * the gated path is reached from the row's "Review changes" (`reviewChanges`), and
 * the Local Graph's own route into review is covered by a jsdom test only (no spec
 * walked it once d1 moved to the row, so its page-object method was removed).
 * Neither ever guesses: asserting the outcome is the point of the spec that calls it.
 */
export class DriftPage {
  constructor(private readonly page: Page) {}

  /** Open the local source-graph modal from a dataset row. */
  async openLocalGraph(datasetName: string): Promise<void> {
    // The row's own detail panel overlays the action buttons when open, so
    // close it first rather than clicking into a backdrop.
    const detail = this.page.getByTestId('dataset-detail');
    if (await detail.isVisible()) {
      await this.page.getByTestId('dataset-close').click();
      await expect(detail).not.toBeVisible();
    }
    await this.page.getByTestId(`datasets-graph-${datasetName}`).click();
    await expect(this.page.getByTestId('local-graph-rebootstrap')).toBeVisible();
  }

  /**
   * Re-bootstrap and expect it to apply without interruption.
   *
   * The decision is read off the wire, not off the button. The button is disabled while the
   * drift CHECK runs and again while the bootstrap job runs, and re-enables under both outcomes;
   * a page object once asserted disabled → enabled → no panel, but on a warm stack the check
   * (~300 ms) and the bootstrap submit both land inside the click's own settle time, so the
   * "disabled" window is over before the first poll and the assertion fails with the button
   * plainly enabled (watched 2026-10-01, d1 test 3, UI Tier C's first live run). So, registered
   * before the click: the check's own response (the decision has been made), then the bootstrap
   * submit (it was "apply" — a review opens the panel and submits nothing, which is the failure
   * this method must report), then the button enabled again (the job has landed) and no panel.
   */
  async reBootstrapExpectingApply(): Promise<void> {
    const button = this.page.getByTestId('local-graph-rebootstrap');
    const checked = this.page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/datasets\/[^/]+\/drift$/.test(r.url()),
      { timeout: 30_000 },
    );
    const submitted = this.page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/operators/bootstrapping/submit'),
      { timeout: 30_000 },
    );
    await button.click();
    await checked;
    await submitted;
    await expect(button).toBeEnabled({ timeout: 120_000 });
    await expect(this.page.getByTestId('drift-panel')).not.toBeVisible();
  }

  /** The verdict line, e.g. "SCHEMA DRIFT — BREAKING". */
  async verdict(): Promise<string> {
    const panel = this.page.getByTestId('drift-panel');
    await expect(panel).toBeVisible();
    return (await panel.textContent())?.trim() ?? '';
  }

  /** The reason shown under the verdict — what the gate says it is protecting. */
  async verdictReason(): Promise<string> {
    return (await this.page.getByTestId('drift-verdict-reason').textContent())?.trim() ?? '';
  }

  /** The change kinds the report lists, read off the impact rows' testids. */
  async impactKinds(): Promise<string[]> {
    const rows = this.page.getByTestId('drift-panel').locator('[data-testid^="drift-impact-"]');
    const count = await rows.count();
    const kinds: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = await rows.nth(i).getAttribute('data-testid');
      if (id) kinds.push(id.replace('drift-impact-', ''));
    }
    return kinds;
  }

  /**
   * Leave the current schema in place ("Keep current schema"; for a held new version, "Decide
   * later" — the version stays held). The dataset should end up DRIFTED.
   */
  async keepCurrentSchema(): Promise<void> {
    await this.page.getByTestId('drift-cancel').click();
    await expect(this.page.getByTestId('drift-panel')).not.toBeVisible();
  }

  /**
   * Repoint the proposed renames and apply.
   *
   * The panel pre-ticks every repairable rename, so this asserts the button is
   * enabled (it is disabled with nothing selected) rather than ticking anything —
   * a spec that had to tick a box first would be asserting the pre-tick away.
   */
  async repairAndApply(): Promise<void> {
    const repair = this.page.getByTestId('drift-repair');
    await expect(repair).toBeVisible();
    await expect(repair).toBeEnabled();
    await repair.click();
    await expect(this.page.getByTestId('drift-panel')).not.toBeVisible();
  }

  /** Whether the panel offers a repair at all — false when nothing is repointable. */
  async offersRepair(): Promise<boolean> {
    return (await this.page.getByTestId('drift-repair').count()) > 0;
  }

  async closeLocalGraph(): Promise<void> {
    await this.page.getByTestId('local-graph-close').click();
    await expect(this.page.getByTestId('local-graph-rebootstrap')).not.toBeVisible();
  }

  /**
   * Give a dataset a display label through the edit dialog (UI-OD8).
   *
   * This used to RENAME the dataset, and that was d1's drift trigger: `BootstrapEngine` minted
   * every IRI from the name, so a rename re-minted the source graph. Since C3 the name is an
   * immutable identifier and the edit dialog changes the label instead — which re-mints nothing,
   * and is exactly what the spec now asserts. The row keeps its identifier-keyed testid.
   */
  async relabel(identifier: string, label: string): Promise<void> {
    const detail = this.page.getByTestId('dataset-detail');
    if (await detail.isVisible()) {
      await this.page.getByTestId('dataset-close').click();
      await expect(detail).not.toBeVisible();
    }
    await this.page.getByTestId(`datasets-edit-${identifier}`).click();
    await expect(this.page.getByTestId('dataset-identifier')).toHaveText(identifier);
    const labelInput = this.page.getByTestId('dataset-label-input');
    await labelInput.fill(label);
    await expect(labelInput).toHaveValue(label);
    await this.page.getByTestId('dataset-submit').click();
    await expect(this.page.getByTestId('dataset-identifier')).toBeHidden();
    await expect(this.page.getByTestId(`datasets-row-${identifier}`)).toContainText(label);
  }

  /**
   * Upload a new version of an uploaded dataset from its page (J2-F23). The job checks the new
   * file's schema before attaching it; the caller says what it expects next (`waitForStatus`):
   * "Ready" when nothing mapped broke, "SCHEMA DRIFT" when the version was held for review.
   */
  async uploadNewVersion(identifier: string, fixtureFile: string): Promise<void> {
    const detail = this.page.getByTestId('dataset-detail');
    if (!(await detail.isVisible())) {
      await this.page.getByTestId(`datasets-row-${identifier}`).locator('td').first().click();
      await expect(detail).toBeVisible();
    }
    await this.page.getByTestId('dataset-upload-version').click();
    const dialog = this.page.getByTestId('dataset-version-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('dataset-version-file-input').setInputFiles(fixturePath(fixtureFile));
    await dialog.getByTestId('dataset-version-submit').click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    await this.page.getByTestId('dataset-close').click();
    await expect(detail).not.toBeVisible();
  }

  /**
   * Open the review from the dataset row's "Review changes" (J2-F16) — the entry a DRIFTED row
   * offers, and the one a held new version is reviewed through. It reads what applying would
   * change, so the panel is waited for, not assumed.
   */
  async reviewChanges(identifier: string): Promise<void> {
    await this.page.getByTestId(`datasets-review-drift-${identifier}`).click();
    await expect(this.page.getByTestId('drift-panel')).toBeVisible({ timeout: 120_000 });
  }

  /** The status badge's text for a dataset row. */
  async statusBadge(datasetName: string): Promise<string> {
    const badge = this.page.getByTestId(`datasets-status-${datasetName}`);
    await expect(badge).toBeVisible({ timeout: 120_000 });
    return (await badge.textContent())?.trim() ?? '';
  }

  /** Wait for a row to settle on a specific badge, e.g. after a bootstrap job. */
  async waitForStatus(datasetName: string, text: string): Promise<void> {
    await expect(this.page.getByTestId(`datasets-status-${datasetName}`))
      .toHaveText(text, { timeout: 120_000 });
  }
}
