import { test, expect, type Locator, type Page } from '@playwright/test';
import { openDemoSession } from './demoSession';

/**
 * UI Tier D1 — the responsive shell and its declared minimum width (audit J8-F15, J7-F22, J6-F23,
 * J3-F22 = J4-F28), in a real browser over the demo world: layout is what jsdom cannot show. The
 * demo's rows are fabricated, so this is evidence about the SPA's layout, never about the engine.
 *
 * The contract (`src/lib/layout.ts`): the labelled rail from 1280 px, an icon rail from 768 px, a
 * drawer below it, and a declared minimum width of 320 px down to which no page scrolls sideways
 * as a whole — a table scrolls inside its own box.
 */

const ROUTES = ['/dashboard', '/projects', '/repositories', '/datasets', '/alignments', '/versions', '/classes', '/products', '/oql', '/activity'];

async function shellReady(page: Page) {
  await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
}

async function railWidth(page: Page): Promise<number> {
  const box = await page.getByTestId('nav-rail').boundingBox();
  return box?.width ?? 0;
}

test.describe('D1 — the shell fits the window (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('1440 px is the labelled 224 px rail; 1280 px, the suite\'s own viewport, still is', async ({ page }) => {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/dashboard');
      await shellReady(page);
      await expect(page.getByTestId('nav-rail')).toHaveAttribute('data-rail', 'full');
      expect(await railWidth(page)).toBeCloseTo(224, 0);
      await expect(page.getByRole('navigation', { name: 'Workspace' }).getByText('Datasets', { exact: true })).toBeVisible();
    }
  });

  test('1100 px is a 56 px icon rail whose links keep their names, and the main column gets the width back', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto('/dashboard');
    await shellReady(page);
    await expect(page.getByTestId('nav-rail')).toHaveAttribute('data-rail', 'icons');
    expect(await railWidth(page)).toBeCloseTo(56, 0);
    const link = page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Datasets' });
    const box = await link.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(56);
    // The glyph's name is shown on hover and on keyboard focus — a `title` shows on neither focus nor touch.
    const tip = page.getByTestId('fixed-tip');
    await link.hover();
    await expect(tip).toHaveText('Datasets');
    const tipBox = await tip.boundingBox();
    expect(tipBox!.x).toBeGreaterThanOrEqual(box!.x + box!.width);
    await page.mouse.move(700, 500);
    await expect(tip).toHaveCount(0);
    await page.keyboard.press('Tab');
    await link.focus();
    await expect(tip).toHaveText('Datasets');
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL(/\/datasets$/);
    // No clipped label painted over the page: the visible words are gone.
    await expect(page.getByRole('navigation', { name: 'Workspace' }).getByText('Connect', { exact: true })).toHaveCount(0);
  });

  // WCAG 1.4.13 "hoverable" (Tier D review): the tip sat 8 px off the link with the pointer passing
  // through it, so moving onto it to read it — under magnification, say — closed it.
  test('1100 px: the pointer can move from an icon onto its name without the name closing', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto('/dashboard');
    await shellReady(page);
    const link = page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Datasets' });
    const tip = page.getByTestId('fixed-tip');
    await link.hover();
    await expect(tip).toHaveText('Datasets');
    const from = (await link.boundingBox())!;
    const words = (await tip.getByText('Datasets').boundingBox())!;
    // Straight across, in small steps, the way a hand moves: through the link's edge and the gap.
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.move(words.x + words.width / 2, from.y + from.height / 2, { steps: 12 });
    await expect(tip).toHaveText('Datasets');
    // Off it, onto the page: gone.
    await page.mouse.move(700, 500, { steps: 4 });
    await expect(tip).toHaveCount(0);
  });

  test('390 px has no rail: a menu button opens the navigation as a dialog, Escape returns focus, a link goes there', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    await shellReady(page);
    await expect(page.getByTestId('nav-rail')).toHaveCount(0);
    const toggle = page.getByTestId('topbar-nav-toggle');
    await expect(toggle).toBeVisible();
    await toggle.click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();
    const box = await drawer.boundingBox();
    expect(box!.x).toBe(0);
    expect(box!.width).toBeLessThan(390);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(toggle).toBeFocused();

    await toggle.click();
    await drawer.getByRole('link', { name: 'Datasets' }).click();
    await expect(page).toHaveURL(/\/datasets$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Datasets' })).toBeFocused();
  });

  test('390 px: the sheet has its own Close control, and the browser\'s Back (the Android gesture) closes it instead of leaving it over the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    await shellReady(page);
    const toggle = page.getByTestId('topbar-nav-toggle');
    const drawer = page.getByRole('dialog', { name: 'Navigation' });

    await toggle.click();
    await drawer.getByRole('button', { name: 'Close navigation' }).click();
    await expect(drawer).toBeHidden();
    await expect(toggle).toBeFocused();

    // Go somewhere, open the sheet, press Back: it is the old page, with no sheet over it.
    await toggle.click();
    await drawer.getByRole('link', { name: 'Datasets' }).click();
    await expect(page).toHaveURL(/\/datasets$/);
    // The address changes before the page does (the route's code may still be loading), and a Back
    // pressed before the new page has rendered returns to a page that never left — wait for it.
    await expect(page.getByRole('heading', { level: 1, name: 'Datasets' })).toBeFocused();
    await toggle.click();
    await expect(drawer).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeFocused();
  });

  test('the top bar at 390 px fits its controls on one line: the badge says one word, nothing is cut off or overprinted', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    await shellReady(page);
    const badge = page.getByTestId('demo-simulation-badge');
    // The whole label is still the badge's text (a screen reader, a copy of the page); the eye gets one word.
    await expect(badge).toHaveText('Simulated results — demo data');
    expect((await badge.boundingBox())!.width).toBeLessThan(130);
    const ids = ['topbar-nav-toggle', 'topbar-crumbs', 'demo-simulation-badge', 'topbar-command-button', 'topbar-jobs-button', 'topbar-status'];
    const boxes = [];
    for (const id of ids) boxes.push({ id, box: (await page.getByTestId(id).boundingBox())! });
    for (const { id, box } of boxes) expect(box.x + box.width, `${id} fits the screen`).toBeLessThanOrEqual(390);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].box, b = boxes[j].box;
      const overlap = a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlap, `${boxes[i].id} overlaps ${boxes[j].id}`).toBe(false);
    }
  });

  test('rotating a phone into a tablet swaps the sheet for the rail without a refresh', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 });
    await page.goto('/dashboard');
    await shellReady(page);
    await page.getByTestId('topbar-nav-toggle').click();
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 700 });
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
    await expect(page.getByTestId('nav-rail')).toHaveAttribute('data-rail', 'icons');
  });

  for (const width of [320, 768, 1100]) {
    test(`at ${width} px no page's main column scrolls sideways — a table scrolls inside its own box`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: 844 });
      const wide: string[] = [];
      for (const route of ROUTES) {
        await page.goto(route);
        await shellReady(page);
        await page.waitForTimeout(500);
        const { scrollWidth, clientWidth } = await page.evaluate(() => {
          const main = document.querySelector('main#main')!;
          return { scrollWidth: main.scrollWidth, clientWidth: main.clientWidth };
        });
        if (scrollWidth > clientWidth + 1) wide.push(`${route} (${scrollWidth} > ${clientWidth})`);
      }
      expect(wide, 'pages whose main column scrolls sideways').toEqual([]);
    });
  }

  test('the datasets list keeps the dataset\'s name and its actions on screen when the table scrolls (J8-F15)', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto('/datasets');
    await shellReady(page);
    const row = page.getByTestId('datasets-row-acm_papers.csv');
    await expect(row).toBeVisible();
    // Scroll the table's own box all the way right, then to the far left again.
    const scroller = page.getByRole('table', { name: 'Datasets' }).locator('xpath=..');
    expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    const open = page.getByTestId('datasets-open-acm_papers.csv');
    const del = page.getByTestId('datasets-delete-acm_papers.csv');
    for (const control of [open, del]) {
      const box = await control.boundingBox();
      expect(box, 'a pinned control is on screen').not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(56);
      expect(box!.x + box!.width).toBeLessThanOrEqual(1100);
    }
    await del.click({ trial: true });
  });

  test('a phone checking last night\'s refresh sees each product\'s age under its name, with no sideways scroll (J6-F23)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/products');
    await shellReady(page);
    await page.getByLabel('Project').selectOption({ label: 'Research Publications' });
    const row = page.locator('[data-testid^="product-row-"]').first();
    await expect(row).toBeVisible();
    const age = row.getByText(/data as of|snapshot|never refreshed|live/i).first();
    await expect(age).toBeVisible();
    const box = await age.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    // Wide screens have the column instead, and not the repeated line.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(row.locator('span.md\\:hidden')).toBeHidden();
  });

  test('the alignment creator\'s label, kind and actions do not overlap at 1440 px (J3-F22 = J4-F28)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/alignments');
    await shellReady(page);
    const label = page.getByTestId('align-label-input');
    await label.scrollIntoViewIfNeeded();
    const boxes = {
      label: await label.boundingBox(),
      kind: await page.getByTestId('align-kind-select').boundingBox(),
      add: await page.getByTestId('align-add').boundingBox(),
      suggest: await page.getByTestId('align-suggest').boundingBox(),
      discover: await page.getByTestId('align-discovery-open').boundingBox(),
    };
    const overlaps = (a: NonNullable<typeof boxes.label>, b: NonNullable<typeof boxes.label>) =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const names = Object.keys(boxes) as Array<keyof typeof boxes>;
    for (const a of names) for (const b of names) {
      if (a < b) expect(overlaps(boxes[a]!, boxes[b]!), `${a} overlaps ${b}`).toBe(false);
    }
    // The label being edited is wide enough to read, not cut off to a sliver.
    expect(boxes.label!.width).toBeGreaterThanOrEqual(200);
  });

  test('what a person copies into a query is selectable: names, counts and the page\'s own text (J4-F27)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');
    await shellReady(page);
    const userSelect = (testIdOrSelector: string) => page.locator(testIdOrSelector).first().evaluate((el) => getComputedStyle(el).userSelect);
    // The page's root, the stat tiles' numbers and a project's name are all copyable.
    expect(await userSelect('#tour-dashboard-stats span.text-3xl')).not.toBe('none');
    expect(await userSelect('[data-row-primary]')).not.toBe('none');
    await page.goto('/projects');
    await shellReady(page);
    expect(await userSelect('[data-row-primary]')).not.toBe('none');
    // Chrome stays unselectable: a double-click on the rail must not select a label.
    expect(await page.getByTestId('nav-rail').evaluate((el) => getComputedStyle(el).userSelect)).toBe('none');
  });
});

/** An active licence with nothing near its end, for the sessions whose `/api` the spec answers. */
const ACTIVE_LICENSE = { tenantId: 't1', mode: 'database', plan: 'PRO', status: 'ACTIVE', mutationsAllowed: true, maxUsers: 10, currentUsers: 1, maxProjects: 10, currentProjects: 1, maxStorageBytes: null, storageBytesEstimate: null, maxMonthlyEgressBytes: null, egressBytesInWindow: null, egressWindowDays: 30, features: [], expiresAt: null };

test.describe('D1 — administration on a phone (J7-F22), a non-demo owner with /api answered by the spec', () => {
  async function adminSession(page: Page) {
    await openDemoSession(page, { username: 'ana', email: 'ana@example.org', name: 'Ana Pérez' });
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/me') {
        return route.fulfill({
          json: {
            userId: 'u-ana', subject: 'sub-ana', email: 'ana@example.org', displayName: 'Ana Pérez', createdAt: '2026-10-01T09:00:00Z',
            tenants: [{ tenantId: 't1', slug: 'acme-research-group', name: 'Acme Research Group', role: 'OWNER', joinedAt: '2026-10-01T10:00:00Z' }],
          },
        });
      }
      // The shell's licence banner (D7, J7-F12) reads the organization's licence: an active one, no
      // banner. Answered `[]` like the rest, it would read as no licence and put Aran in read-only.
      if (url.pathname === '/api/tenants/t1/license') return route.fulfill({ json: ACTIVE_LICENSE });
      return route.fulfill({ json: [] });
    });
  }

  test('at 390 px the navigation is a row of tabs, the top bar wraps instead of overprinting, the page does not scroll sideways', async ({ page }) => {
    await adminSession(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/users');
    await expect(page.getByTestId('admin-shell')).toBeVisible({ timeout: 30_000 });

    const nav = page.getByRole('navigation', { name: 'Administration' });
    await expect(nav).toBeVisible();
    const links = nav.getByRole('link');
    // Members, Usage, Storage, Credentials, Activity, License (D7) and System.
    expect(await links.count()).toBe(7);
    // A row, not a column: every tab shares the first one's vertical position.
    const ys = await links.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
    expect(new Set(ys).size).toBe(1);
    // The sidebar no longer takes 240 px of a 390 px screen.
    const sidebar = await page.locator('.admin-sidebar').boundingBox();
    expect(sidebar!.width).toBeGreaterThan(360);

    // The top bar's pieces do not overprint one another.
    const pieces = await page.locator('.admin-topbar > *').evaluateAll((els) => els.map((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    }));
    for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i], b = pieces[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap, `top bar pieces ${i} and ${j} overlap`).toBe(false);
    }

    const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(sideways).toBe(false);
  });

  test('at 1440 px it is still the 240 px sidebar', async ({ page }) => {
    await adminSession(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/admin/users');
    await expect(page.getByTestId('admin-shell')).toBeVisible({ timeout: 30_000 });
    const sidebar = await page.locator('.admin-sidebar').boundingBox();
    expect(sidebar!.width).toBeCloseTo(240, 0);
    const ys = await page.getByRole('navigation', { name: 'Administration' }).getByRole('link').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
    expect(new Set(ys).size).toBe(7);
  });
});

test.describe('Administration\'s lists and Your API tokens on the shared Table (W4-18), a non-demo owner with /api answered by the spec', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  // A name no one shortened for a screen, beside the names a person would type.
  const LONG_TOKEN = 'warehouse sync to BigQuery for the quarterly finance dashboard';
  const OWN_TOKENS = [
    { id: 'tok-1', name: 'nightly export', prefix: 'aran_pat_3f2a9c1', scope: 'READ', status: 'active', expiresAt: '2026-12-30T00:00:00Z', lastUsedAt: ago(3), revokedAt: null, createdAt: '2026-08-01T00:00:00Z' },
    { id: 'tok-2', name: LONG_TOKEN, prefix: 'aran_pat_Qx7mB2e', scope: 'FULL', status: 'active', expiresAt: '2026-12-30T00:00:00Z', lastUsedAt: ago(1), revokedAt: null, createdAt: '2026-08-01T00:00:00Z' },
    { id: 'tok-3', name: 'old notebook', prefix: 'aran_pat_k9Lw0Zt', scope: 'READ', status: 'expired', expiresAt: '2026-09-01T00:00:00Z', lastUsedAt: null, revokedAt: null, createdAt: '2026-06-01T00:00:00Z' },
  ];
  const TENANT_TOKENS = [
    { id: 'at-1', userId: 'u-marta', ownerName: 'Marta Puig-Serra', name: LONG_TOKEN, prefix: 'aran_pat_3f2a9c1', scope: 'FULL', lastUsedAt: ago(3), expiresAt: '2026-12-30T00:00:00Z', revoked: false, createdAt: '2026-08-01T00:00:00Z', status: 'active' },
    { id: 'at-2', userId: 'u-jordi', ownerName: 'Jordi Vilanova i Mas', name: 'nightly export', prefix: 'aran_pat_Qx7mB2e', scope: 'READ', lastUsedAt: ago(2), expiresAt: '2026-12-30T00:00:00Z', revoked: false, createdAt: '2026-08-01T00:00:00Z', status: 'owner_removed' },
    { id: 'at-3', userId: 'u-ana', ownerName: 'Ana Pérez', name: 'notebook', prefix: 'aran_pat_k9Lw0Zt', scope: 'READ', lastUsedAt: null, expiresAt: null, revoked: false, createdAt: '2026-08-01T00:00:00Z', status: 'active' },
  ];
  const MEMBERS = [
    { userId: 'u-ana', email: 'ana@example.org', displayName: 'Ana Pérez', role: 'OWNER', joinedAt: '2026-10-01T10:00:00Z', lastSeenAt: ago(0) },
    { userId: 'u-marta', email: 'marta.puig@acme-research.org', displayName: 'Marta Puig-Serra', role: 'MEMBER', joinedAt: '2026-08-12T10:00:00Z', lastSeenAt: ago(3) },
    { userId: 'u-jordi', email: 'jordi.vilanova@acme-research.org', displayName: 'Jordi Vilanova i Mas', role: 'MEMBER', joinedAt: '2026-07-30T10:00:00Z', lastSeenAt: null },
    // A full name and an address as an institution issues them: the email has no space to wrap at.
    { userId: 'u-maria', email: 'maria.delcarme.vilanova@acme-research-group.org', displayName: 'Maria del Carme Vilanova i Puig-Serra de la Torre', role: 'MEMBER', joinedAt: '2026-07-02T10:00:00Z', lastSeenAt: ago(5) },
  ];
  const SYSTEM = {
    version: '0.1.0', commit: 'abc1234', status: 'DOWN',
    components: [
      { name: 'lake', status: 'DOWN', details: { error: 'ConnectException' } },
      { name: 'db', status: 'UP', details: {} },
    ],
  };

  async function ownerSession(page: Page) {
    await openDemoSession(page, { username: 'ana', email: 'ana@example.org', name: 'Ana Pérez' });
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      const answers: Record<string, unknown> = {
        '/api/me': {
          userId: 'u-ana', subject: 'sub-ana', email: 'ana@example.org', displayName: 'Ana Pérez', createdAt: '2026-10-01T09:00:00Z',
          tenants: [{ tenantId: 't1', slug: 'acme-research-group', name: 'Acme Research Group', role: 'OWNER', joinedAt: '2026-10-01T10:00:00Z' }],
        },
        '/api/tenants/t1/license': ACTIVE_LICENSE,
        '/api/tokens': OWN_TOKENS,
        '/api/tenant/admin/tokens': TENANT_TOKENS,
        '/api/tenant/members': MEMBERS,
        '/api/tenant/admin/system': SYSTEM,
      };
      // Not under test, and an empty list is not a deployment's settings.
      if (pathname === '/api/tenant/admin/deployment') return route.fulfill({ status: 500, json: { title: 'Unexpected error', status: 500 } });
      return route.fulfill({ json: answers[pathname] ?? [] });
    });
  }

  /** How far `table`'s own scroll box overflows sideways, and which of `controls` end past its right edge. */
  async function overflow(table: Locator, controls: Locator) {
    const box = table.locator('xpath=..');
    const { scrollWidth, clientWidth, right } = await box.evaluate((el) => (
      { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, right: el.getBoundingClientRect().right }
    ));
    const ends = await controls.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
    return { sideways: scrollWidth - clientWidth, clipped: ends.filter((end) => end > right + 0.5) };
  }

  test('at 1280 px Your API tokens fits its dialog, and so does a revoke\'s confirmation', async ({ page }) => {
    await ownerSession(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/projects');
    await shellReady(page);
    await page.getByRole('button', { name: 'Account — Ana Pérez' }).click();
    await page.getByTestId('nav-api-tokens').click();
    const table = page.getByRole('table', { name: 'Your API tokens' });
    await expect(table.getByRole('row')).toHaveCount(4);

    expect(await overflow(table, table.getByRole('button', { name: /^Revoke token / }))).toEqual({ sideways: 0, clipped: [] });

    await page.getByTestId('api-token-revoke-tok-2').click();
    const confirmation = page.getByTestId('api-token-revoke-confirm-panel-tok-2');
    await expect(confirmation).toBeVisible();
    expect(await overflow(table, confirmation.getByRole('button'))).toEqual({ sideways: 0, clipped: [] });
  });

  test('at 1024 px Administration\'s Credentials and Users lists fit their box, each row\'s actions in view', async ({ page }) => {
    await ownerSession(page);
    await page.setViewportSize({ width: 1024, height: 800 });

    await page.goto('/admin/credentials');
    const tokens = page.getByRole('table', { name: 'Every API token in this organization' });
    await expect(tokens.getByRole('row')).toHaveCount(4);
    expect(await overflow(tokens, tokens.getByRole('button', { name: /^Revoke token / }))).toEqual({ sideways: 0, clipped: [] });

    await page.goto('/admin/users');
    const members = page.getByRole('table', { name: 'The organization’s members' });
    await expect(members.getByRole('row')).toHaveCount(5);
    expect(await overflow(members, members.getByRole('button', { name: /^(Remove|Reset password for) / }))).toEqual({ sideways: 0, clipped: [] });
  });

  // A row state's tint fills each cell, translucent, so the Table's hover colours the row under it
  // and shows through; an opaque tint would hide it on exactly the rows a reader stops at.
  test('a degraded component\'s row keeps its tint and still answers the pointer', async ({ page }) => {
    await ownerSession(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/admin/system');
    const table = page.getByRole('table', { name: 'The services this deployment depends on' });
    await expect(table.getByRole('row')).toHaveCount(3);
    // The empty right padding of a row's Status cell: what the row's own background shows through.
    const padding = async (row: Locator) => {
      const cell = (await row.getByRole('cell').nth(1).boundingBox())!;
      return page.screenshot({ animations: 'disabled', clip: { x: cell.x + cell.width - 12, y: cell.y + 2, width: 8, height: cell.height - 4 } });
    };
    const degraded = table.locator('tbody tr.is-degraded');
    const up = table.locator('tbody tr:not(.is-degraded)');

    await page.mouse.move(0, 0);
    const resting = await padding(degraded);
    expect(resting.equals(await padding(up)), 'a DOWN row is tinted').toBe(false);
    await degraded.getByRole('cell').first().hover();
    expect((await padding(degraded)).equals(resting), 'the hover shows on a tinted row').toBe(false);
  });
});

test.describe('D1 — the datasets list on a phone (J8-F15), a non-demo owner with the lists answered by the spec', () => {
  // The demo world has no failed or drifted dataset, and its answers cannot be intercepted (they
  // never reach `fetch`), so this identity's `/api` is the spec's: one project, one repository, a
  // failed upload with its failed job, a drifted one waiting on review, and a ready one.
  const PROJECT = { id: 'p1', tenantId: 't1', name: 'Research Publications', description: '', createdBy: 'u-ana', createdAt: '2026-10-01T09:00:00Z', color: '#8b5cf6', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0 };
  const REPOSITORY = { id: 'r1', projectId: 'p1', tenantId: 't1', name: 'uploads', type: 'FILE_SYSTEM', description: '' };
  const LONG_NAME = `${'a_very_long_dataset_identifier_'.repeat(4)}.csv`;
  const DATASETS = [
    { id: 'd-failed', repositoryId: 'r1', name: 'two_arrays.json', description: 'a document with two arrays of primitives', snapshotId: 's1', bootstrapStatus: 'FAILED', accessMode: 'SNAPSHOT' },
    { id: 'd-drift', repositoryId: 'r1', name: 'acm_papers.csv', description: 'twenty papers', snapshotId: 's2', bootstrapStatus: 'DRIFTED', accessMode: 'SNAPSHOT',
      pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null } },
    { id: 'd-ready', repositoryId: 'r1', name: 'researchers.json', description: 'researchers', snapshotId: 's3', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
  ];
  // An identifier no one chose for a screen: the pinned name cell must stay bounded however long it is.
  const LONG_DATASET = { id: 'd-long', repositoryId: 'r1', name: LONG_NAME, description: 'a long name', snapshotId: 's4', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' };
  // A label long enough to fill the bounded cell on its own (UI-OD8): the identifier beside it must
  // stay in view, or two datasets labelled alike read the same.
  const LONG_LABEL = 'Quarterly publication records from every partner institution, deduplicated and reconciled';
  const LABELLED_DATASET = { id: 'd-label', repositoryId: 'r1', name: 'acm_q3.csv', displayLabel: LONG_LABEL, description: 'a long label', snapshotId: 's5', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' };
  const FAILED_JOB = {
    id: 'job-fail', tenantId: 't1', projectId: 'p1', jobType: 'dataset:bootstrap', status: 'FAILED',
    parameters: { datasetId: 'd-failed' }, progressStage: null, progressPercent: null, result: null,
    errorCode: 'BOOTSTRAP_FAILED', errorMessage: 'two arrays of primitives: tags, ids — a second UNNEST would multiply every count',
    createdBy: null, createdAt: '2026-10-01T09:00:00Z', startedAt: '2026-10-01T09:00:01Z', finishedAt: '2026-10-01T09:00:05Z',
  };

  async function listSession(page: Page, withLongName = false) {
    await openDemoSession(page, { username: 'ana', email: 'ana@example.org', name: 'Ana Pérez' });
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      const answers: Record<string, unknown> = {
        '/api/me': {
          userId: 'u-ana', subject: 'sub-ana', email: 'ana@example.org', displayName: 'Ana Pérez', createdAt: '2026-10-01T09:00:00Z',
          tenants: [{ tenantId: 't1', slug: 'acme-research-group', name: 'Acme Research Group', role: 'OWNER', joinedAt: '2026-10-01T10:00:00Z' }],
        },
        '/api/projects': [PROJECT],
        '/api/repositories': [REPOSITORY],
        '/api/datasets': withLongName ? [...DATASETS, LONG_DATASET, LABELLED_DATASET] : DATASETS,
        '/api/jobs': [FAILED_JOB],
        '/api/tenants/t1/license': ACTIVE_LICENSE,
      };
      return route.fulfill({ json: answers[pathname] ?? [] });
    });
  }

  /**
   * The horizontal scrolls of the table's box at which the element is the topmost thing under its
   * own centre — what "reachable" means to a finger: nothing pinned over it, nothing off screen.
   * `selector` is a CSS selector for one element; a test id is `[data-testid="…"]`.
   */
  async function reachableAtSelector(page: Page, selector: string): Promise<number[]> {
    const scroller = page.getByRole('table', { name: 'Datasets' }).locator('xpath=..');
    const max = await scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
    const hits: number[] = [];
    for (let left = 0; left <= max; left += 20) {
      const hit = await scroller.evaluate((el, [sel, x]) => {
        el.scrollLeft = x as number;
        const target = document.querySelector(sel as string) as HTMLElement;
        const r = target.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        if (cx < box.left || cx > box.right || cy < box.top || cy > box.bottom || cx > window.innerWidth) return false;
        const top = document.elementFromPoint(cx, cy);
        return !!top && (top === target || target.contains(top));
      }, [selector, left] as const);
      if (hit) hits.push(left);
    }
    return hits;
  }
  const reachableAt = (page: Page, testId: string) => reachableAtSelector(page, `[data-testid="${testId}"]`);

  for (const width of [320, 390]) {
    test(`at ${width} px a failed row's status, reason and Retry, and a drifted row's status and Review changes, are under a finger without scrolling the table`, async ({ page }) => {
      test.setTimeout(120_000);
      await listSession(page);
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/datasets');
      await shellReady(page);
      await expect(page.getByTestId('datasets-row-two_arrays.json')).toBeVisible();
      await expect(page.getByTestId('datasets-retry-two_arrays.json')).toBeVisible();

      // At the first scroll position, the one a person lands on.
      for (const id of [
        'datasets-open-two_arrays.json', 'datasets-status-two_arrays.json', 'datasets-failure-two_arrays.json', 'datasets-retry-two_arrays.json',
        'datasets-status-acm_papers.csv', 'datasets-review-drift-acm_papers.csv', 'datasets-status-researchers.json',
      ]) {
        const hits = await reachableAt(page, id);
        expect(hits, `${id} is under a finger at scrollLeft 0`).toContain(0);
      }
      // The page itself did not scroll sideways to make room.
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    });
  }

  const COLUMN_NAMES = ['description', 'repository', 'kind', 'read from', 'updates', 'project'];

  async function openList(page: Page, width: number, withLongName = false) {
    await listSession(page, withLongName);
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/datasets');
    await shellReady(page);
    await expect(page.getByTestId('datasets-row-two_arrays.json')).toBeVisible();
  }

  const position = (page: Page, header: string) =>
    page.getByRole('table', { name: 'Datasets' }).getByRole('columnheader', { name: header }).evaluate((el) => getComputedStyle(el).position);

  // J8-F15 round 2: the first fix pinned the name from 768 px and the name cell of a failed row
  // grew to ~650 px, wider than the ~660 px box less the actions' 178 px — so the actions covered
  // the row's Retry and every unpinned column at every scroll position. A pin has to leave the
  // rest of the row a window to scroll in.
  for (const width of [768, 820, 1024, 1280]) {
    test(`at ${width} px a failed row's Retry and every column of the table can be scrolled into view`, async ({ page }) => {
      test.setTimeout(180_000);
      await openList(page, width);
      expect(await reachableAt(page, 'datasets-retry-two_arrays.json'), 'Retry is under a finger at some scroll').not.toEqual([]);
      expect(await reachableAt(page, 'datasets-review-drift-acm_papers.csv'), 'Review changes is under a finger at some scroll').not.toEqual([]);
      for (const [i, column] of COLUMN_NAMES.entries()) {
        // td 1 is the row number and td 2 the name: the middle columns start at 3.
        const hits = await reachableAtSelector(page, `[data-testid="datasets-row-researchers.json"] td:nth-child(${i + 3})`);
        expect(hits, `the ${column} cell is under a finger at some scroll`).not.toEqual([]);
      }
      // The actions are pinned right from 768 px, so they are under a finger at every scroll.
      const scrolls = await reachableAt(page, 'datasets-edit-researchers.json');
      expect(scrolls.length, 'the pinned actions are reachable wherever the table is scrolled').toBeGreaterThan(1);
    });

    test(`at ${width} px the pinned columns leave most of the box for the rest of the row, whatever a name's length`, async ({ page }) => {
      await openList(page, width, true);
      const table = page.getByRole('table', { name: 'Datasets' });
      const widths = await table.evaluate((t) => {
        const box = t.parentElement!.getBoundingClientRect();
        const pinned = Array.from(t.querySelectorAll('thead th')).filter((th) => getComputedStyle(th).position === 'sticky');
        // Each row's own pinned cells: the widest name cell is the one that sets the pin's width.
        const cells = Array.from(t.querySelectorAll('tbody tr')).map((tr) =>
          Array.from(tr.children).filter((td) => getComputedStyle(td).position === 'sticky').reduce((sum, td) => sum + td.getBoundingClientRect().width, 0));
        return { box: box.width, pinned: pinned.length, widest: Math.max(...cells) };
      });
      expect(widths.pinned, 'something is pinned').toBeGreaterThan(0);
      expect(widths.widest, `the pins are ${widths.widest} px of a ${widths.box} px box`).toBeLessThanOrEqual(widths.box * 0.65);
    });
  }

  test('the actions are pinned from 768 px and the name only from 1024 px, where the box can hold both', async ({ page }) => {
    for (const [width, nameSticky] of [[768, false], [820, false], [1024, true], [1280, true]] as const) {
      await openList(page, width);
      expect(await position(page, 'actions'), `the actions at ${width}`).toBe('sticky');
      expect(await position(page, 'dataset identifier') === 'sticky', `the name at ${width}`).toBe(nameSticky);
    }
  });

  for (const width of [1024, 1280]) {
    test(`at ${width} px a long display label is cut and the identifier beside it stays whole and in view`, async ({ page }) => {
      await openList(page, width, true);
      const link = page.getByTestId('datasets-open-acm_q3.csv');
      await expect(link).toHaveAttribute('title', `${LONG_LABEL} (acm_q3.csv)`);
      const shown = await link.evaluate((el, label) => {
        const spans = Array.from(el.querySelectorAll('span'));
        const labelSpan = spans.find((s) => s.textContent === label)!;
        const idSpan = spans.find((s) => s.textContent === 'acm_q3.csv')!;
        const box = el.getBoundingClientRect();
        const id = idSpan.getBoundingClientRect();
        const cell = el.closest('td')!.getBoundingClientRect();
        return {
          labelCut: labelSpan.scrollWidth > labelSpan.clientWidth,
          idWhole: idSpan.scrollWidth <= idSpan.clientWidth,
          idInLink: id.left >= box.left - 0.5 && id.right <= box.right + 0.5 && id.width > 0,
          cellWidth: cell.width,
        };
      }, LONG_LABEL);
      expect(shown.labelCut, 'the label is what gives way').toBe(true);
      expect(shown.idWhole, 'the identifier is not cut').toBe(true);
      expect(shown.idInLink, 'the identifier is inside the visible link').toBe(true);
      // 22 rem of content plus the cell's 2 rem of padding: the label did not widen the pin.
      expect(shown.cellWidth).toBeLessThanOrEqual(24 * 16 + 1);
    });
  }

  test('from 1024 px a row that fits keeps its status on the name\'s own line, and one that does not wraps it below', async ({ page }) => {
    await openList(page, 1280, true);
    const link = await page.getByTestId('datasets-open-researchers.json').boundingBox();
    const status = await page.getByTestId('datasets-status-researchers.json').boundingBox();
    // One line: the badge sits beside the name, level with it.
    expect(Math.abs((status!.y + status!.height / 2) - (link!.y + link!.height / 2))).toBeLessThan(8);
    expect(status!.x).toBeGreaterThan(link!.x);
    // A name that fills the cell's bound puts the status under it instead of widening the pinned column.
    const longLink = await page.getByTestId(`datasets-open-${LONG_NAME}`).boundingBox();
    const longStatus = await page.getByTestId(`datasets-status-${LONG_NAME}`).boundingBox();
    expect(longStatus!.y).toBeGreaterThan(longLink!.y + longLink!.height - 2);
  });
});
