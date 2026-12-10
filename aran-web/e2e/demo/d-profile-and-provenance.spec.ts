import { test, expect } from '@playwright/test';
import { openDemoSession } from './demoSession';

/**
 * UI Tier D (D4, D6) — the profile overview grid and the product build account, in a real browser
 * over the demo world (layout, the real tab order, real focus: what jsdom cannot show). The demo's
 * rows are fabricated, so this is evidence about the SPA, never about the engine or about a live
 * build's provenance (that is the register's residue).
 */

test.describe('D4 — the Profile tab opens on an overview grid (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('every column is one row, the run states its facts, and a column opens its metrics', async ({ page }) => {
    await page.goto('/datasets/ds-acm?tab=profile');
    const overview = page.getByTestId('dataset-profile-overview');
    await expect(overview).toBeVisible();
    // All five columns of acm_papers.csv are in the grid at once, not behind a picker.
    for (const column of ['paper_id', 'title', 'year', 'venue', 'author_id']) {
      await expect(page.getByTestId(`dataset-profile-row-${column}`)).toBeVisible();
    }
    // The run's own facts, in words.
    await expect(page.getByTestId('dataset-profile-run')).toContainText('40');
    // Choosing a column shows its metrics beside the grid; the first column is already chosen.
    await page.getByTestId('dataset-profile-column-year').click();
    await expect(page.getByTestId('dataset-profile-detail')).toContainText('year');
  });

  test('a unique column carries the key-candidate chip', async ({ page }) => {
    await page.goto('/datasets/ds-researchers?tab=profile');
    const chip = page.getByTestId('dataset-profile-key-researcher_id');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(/key/i);
  });

  // Tier D merge review: the grid's headings stick to the table's own scroll box, so the height
  // bound has to be on that box. Bounded on a div around it instead, the rows scrolled in the outer
  // div, the headings scrolled away with them, and the sideways scrollbar sank to the foot of the
  // whole table. Layout is what jsdom cannot compute, so this is the pin.
  test('the headings stay at the top of the grid while its rows scroll, in one scroll box', async ({ page }) => {
    await page.goto('/datasets/ds-acm?tab=profile');
    const table = page.getByTestId('dataset-profile-overview').getByRole('table');
    await expect(page.getByTestId('dataset-profile-row-author_id')).toBeVisible();
    const seen = await table.evaluate((t) => {
      // The box a person sees bounded: the table's nearest ancestor with a max height.
      let box = t.parentElement;
      while (box && getComputedStyle(box).maxHeight === 'none') box = box.parentElement;
      if (!box) return null;
      // acm_papers.csv's five columns fit in the 288 px bound; a 90 px one stands in for the
      // thirty-column table the grid was built for.
      box.style.maxHeight = '90px';
      box.scrollTop = 60;
      // The box the sideways scrollbar sits on: the table's nearest ancestor that clips sideways.
      let sideways = t.parentElement;
      while (sideways && getComputedStyle(sideways).overflowX === 'visible') sideways = sideways.parentElement;
      const heading = t.querySelector('th')!;
      return {
        scrolled: box.scrollTop,
        headingOffset: heading.getBoundingClientRect().top - box.getBoundingClientRect().top,
        oneBox: sideways === box,
      };
    });
    expect(seen, 'the grid has a box bounded in height').not.toBeNull();
    expect(seen!.scrolled, 'the rows really scrolled').toBeGreaterThan(0);
    expect(Math.abs(seen!.headingOffset), 'the heading row stays at the top of the box').toBeLessThanOrEqual(1);
    expect(seen!.oneBox, 'the sideways scrollbar is on the same box, not under the whole table').toBe(true);
  });

  test('the filter narrows the grid to the columns whose name matches', async ({ page }) => {
    await page.goto('/datasets/ds-acm?tab=profile');
    await expect(page.getByTestId('dataset-profile-row-venue')).toBeVisible();
    await page.getByTestId('dataset-profile-filter').fill('ven');
    await expect(page.getByTestId('dataset-profile-row-venue')).toBeVisible();
    await expect(page.getByTestId('dataset-profile-row-title')).toHaveCount(0);
  });
});

test.describe('D6 — a product says what its last build read (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('the Overview lists each source the build read, as a lake copy with its age', async ({ page }) => {
    await page.goto('/products/prod-demo-1');
    const build = page.getByTestId('product-build-account');
    await expect(build).toBeVisible();
    await expect(build.getByRole('heading', { name: 'How its last build read its sources' })).toBeVisible();
    await expect(page.getByTestId('product-build-summary')).toHaveText('Built from lake copies only.');
    await expect(build.locator('[data-testid^="product-build-source-"]')).toHaveCount(3);
    await expect(page.getByTestId('product-build-source-acm_papers.csv')).toContainText(/lake copy taken .+ before the build/);
    // The planner was not cut short on these joins, so there is no budget note.
    await expect(page.getByTestId('product-build-planning')).toHaveCount(0);
  });
});
