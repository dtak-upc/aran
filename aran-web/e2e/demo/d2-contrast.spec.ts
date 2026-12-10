import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openDemoSession } from './demoSession';

/**
 * UI Tier D2 — WCAG AA colour contrast on the rendered pages, in both skins (audit J8-F11, J6-F13),
 * and every other WCAG A and AA rule axe checks, over the same pages and a dataset's tabs.
 *
 * `src/lib/tokenContrast.test.ts` holds the tokens; this holds what they are painted onto: axe's
 * `color-contrast` rule over the real DOM, which sees the opacities, the tinted fills and the
 * hard-coded colours a token table cannot. Before the tier the light skin failed on every page it
 * was run over (5 to 15 nodes each; the datasets list 15) — READY and FAILED chips at 1.6–2.7:1,
 * a rail group's name at 3:1, the workbench's catalog counts at 1.8:1. The demo's rows are
 * fabricated, so this is evidence about the SPA's colours, never about the engine.
 *
 * The WCAG check runs once, in the light skin: contrast is the one rule a skin changes, and the
 * contrast tests above run in both. It measures each page as it first opens; dialogs, sheets and
 * keyboard order are not covered.
 */

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const ROUTES = ['/dashboard', '/projects', '/repositories', '/datasets', '/alignments', '/versions', '/classes', '/products', '/oql', '/activity'];

interface Failure { target: string; ratio: number; fg: string; bg: string; size: string }

async function contrastFailures(page: Page): Promise<Failure[]> {
  await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const axe = (window as any).axe;
    const result = await axe.run(document, { runOnly: ['color-contrast'] });
    return result.violations.flatMap((v: { nodes: Array<{ target: string[]; any: Array<{ data: { contrastRatio: number; fgColor: string; bgColor: string; fontSize: string } }> }> }) =>
      v.nodes.map((n) => {
        const d = n.any[0]?.data;
        return { target: n.target.join(' ').slice(0, 120), ratio: d?.contrastRatio ?? 0, fg: d?.fgColor ?? '', bg: d?.bgColor ?? '', size: d?.fontSize ?? '' };
      }));
  });
}

for (const skin of ['light', 'dark'] as const) {
  test(`D2 — every workspace page reads at WCAG AA in the ${skin} skin (axe color-contrast)`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.addInitScript((s) => {
      try { localStorage.setItem('aran.ui.theme', s); } catch { /* storage blocked: the default skin applies */ }
    }, skin);
    await openDemoSession(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const failing: Record<string, Failure[]> = {};
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${skin}\\b`));
      // A page's own data has to be on screen, or axe judges a loading spinner.
      await page.waitForTimeout(1500);
      const found = await contrastFailures(page);
      if (found.length > 0) failing[route] = found;
    }
    expect(failing, 'nodes below 4.5:1 (3:1 for large text), by page').toEqual({});
  });
}

/** A dataset's tabs, each kept in the address as `?tab=`; `metadata` is the Overview. */
const DATASET_TABS = ['metadata', 'profile', 'wrapper', 'constraints'] as const;

const WCAG_A_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Best-practice rules kept on the pages that pass them. */
const BEST_PRACTICE: Record<string, string[]> = {
  '/alignments': ['heading-order'],
  '/oql': ['heading-order'],
  '/datasets/ds-acm?tab=profile': ['heading-order'],
  '/versions': ['empty-table-header'],
};

interface Violation { rule: string; impact: string; targets: string[] }

/** axe's violations for a set of rule tags, or of rule ids when `byRule`. */
async function axeViolations(page: Page, values: string[], byRule = false): Promise<Violation[]> {
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE_SOURCE });
  return page.evaluate(async ({ values, byRule }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const axe = (window as any).axe;
    const result = await axe.run(document, { runOnly: { type: byRule ? 'rule' : 'tag', values } });
    return result.violations.map((v: { id: string; impact: string | null; nodes: Array<{ target: string[] }> }) => ({
      rule: v.id, impact: v.impact ?? '', targets: v.nodes.map((n) => n.target.join(' ').slice(0, 120)),
    }));
  }, { values, byRule });
}

test('every workspace page and a dataset\'s tabs pass axe\'s WCAG A and AA rules, and no /api request leaves the simulation', async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    try { localStorage.setItem('aran.ui.theme', 'light'); } catch { /* storage blocked: the default skin applies */ }
  });
  // The demo answers its /api in the browser; a read it does not model falls through to the
  // network and fails there. `/api/health` is the one this session answers on purpose: the top
  // bar sends it outside the API client.
  const leaked: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && path !== '/api/health') leaked.push(`${request.method()} ${path}`);
  });
  await openDemoSession(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  const pages = [
    ...ROUTES.map((route) => ({ route, tabTestId: null as string | null })),
    ...DATASET_TABS.map((tab) => ({
      route: `/datasets/ds-acm?tab=${tab}`,
      tabTestId: `dataset-tab-${tab === 'metadata' ? 'overview' : tab}`,
    })),
  ];
  const failing: Record<string, Violation[]> = {};
  for (const { route, tabTestId } of pages) {
    await page.goto(route);
    await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
    if (tabTestId) await expect(page.getByTestId(tabTestId)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    // A page's own data has to be on screen, or axe judges a loading spinner.
    await page.waitForTimeout(1500);
    const found = [
      ...await axeViolations(page, WCAG_A_AA),
      ...(BEST_PRACTICE[route] ? await axeViolations(page, BEST_PRACTICE[route], true) : []),
    ];
    if (found.length > 0) failing[route] = found;
  }
  expect.soft(failing, 'WCAG A and AA violations, and the best-practice rules kept, by page').toEqual({});
  expect([...new Set(leaked)], '/api requests the demo did not answer').toEqual([]);
});
