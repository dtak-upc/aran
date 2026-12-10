import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openDemoSession } from './demoSession';

/**
 * A project the person reads and may not change, walked page by page in the demo world: the demo
 * user owns the organization and is a viewer of its second project, Clinical Trials Registry. Every
 * page opens, each change is disabled and points at one visible sentence, and what only reads — a
 * preview, a query — still runs. Each page is held to axe's WCAG A and AA rules as it stands, the
 * sentence included. The demo's rows are fabricated, so this is evidence about the SPA's controls,
 * never about the server's refusals (the server's own matrix covers those).
 */

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const WCAG_A_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const VIEWER_PROJECT = 'proj-demo-2';
// An organization owner who is a viewer manages the project's members, so the sentence is the owner's.
const REASON = 'Add yourself as an editor in Members to change this project.';

async function wcagViolations(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async (values) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const axe = (window as any).axe;
    const result = await axe.run(document, { runOnly: { type: 'tag', values } });
    return result.violations.flatMap((v: { id: string; nodes: Array<{ target: string[] }> }) =>
      v.nodes.map((n) => `${v.id}: ${n.target.join(' ').slice(0, 120)}`));
  }, WCAG_A_AA);
}

/** The control is disabled and names, through aria-describedby, a visible sentence saying why. */
async function expectRefused(page: Page, testId: string) {
  const control = page.getByTestId(testId);
  await expect(control).toBeDisabled({ timeout: 30_000 });
  const noteId = await control.getAttribute('aria-describedby');
  expect(noteId, `${testId} points at its reason`).toBeTruthy();
  const note = page.locator(`[id="${noteId}"]`);
  await expect(note).toBeVisible();
  await expect(note).toContainText(REASON);
}

async function open(page: Page, route: string) {
  await page.goto(route);
  await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
}

test('F3 — a viewer walks every changing page: controls disabled with the reason, reads still run, WCAG AA holds', async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript((id) => {
    try {
      localStorage.setItem('aran.ui.theme', 'light');
      localStorage.setItem('aran.ui.activeProjectId', id);
    } catch { /* storage blocked: the walk below would fail on its first project-scoped page */ }
  }, VIEWER_PROJECT);
  await openDemoSession(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const failing: Record<string, string[]> = {};
  const audit = async (route: string) => {
    const found = await wcagViolations(page);
    if (found.length > 0) failing[route] = found;
  };

  await open(page, '/projects');
  await expect(page.getByTestId('projects-role-Clinical Trials Registry')).toHaveText('Viewer');
  await expect(page.getByTestId('projects-role-Research Publications')).toHaveText('Admin');
  await audit('/projects');

  await open(page, '/repositories');
  await expectRefused(page, 'repos-delete-Trial Registry');
  await expectRefused(page, 'repos-add-datasets-Trial Registry');
  await expect(page.getByTestId('repos-delete-ACM Digital Library')).toBeEnabled();
  await audit('/repositories');

  await open(page, '/datasets');
  await expectRefused(page, 'datasets-edit-trials.csv');
  await expectRefused(page, 'datasets-delete-trials.csv');
  await audit('/datasets');

  // A dataset's preview is a read: it runs for a viewer.
  await open(page, '/datasets/ds-trials?tab=preview');
  await expect(page.getByText('Early mobilisation after hip surgery')).toBeVisible({ timeout: 30_000 });

  await open(page, '/alignments?stage=sources');
  await expectRefused(page, 'align-sources-remove-trials.csv');
  await audit('/alignments');

  await open(page, '/versions');
  const promote = page.getByRole('button', { name: 'Promote v2 (this project)' });
  await expect(promote).toBeDisabled({ timeout: 30_000 });
  await expect(page.locator('[id="versions-read-only"]')).toContainText(REASON);
  await audit('/versions');

  await open(page, '/products');
  await expect(page.locator('[id="products-read-only"]')).toContainText(REASON);
  await audit('/products');

  await open(page, '/oql');
  const editor = page.getByTestId('oql-editor');
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await editor.fill('SELECT IPaper.title FROM IPaper');
  await editor.press('Escape');
  await page.getByTestId('oql-run').click();
  await expect(page.getByTestId('oql-results')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('oql-save-product')).toBeDisabled();
  await expect(page.getByTestId('oql-save-product-reason')).toHaveText(REASON);
  await audit('/oql');

  expect(failing, 'WCAG A and AA violations, by page').toEqual({});
});
