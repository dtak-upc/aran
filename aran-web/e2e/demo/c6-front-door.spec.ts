import { test, expect, type Page } from '@playwright/test';
import { WorkbenchPage } from '../pages/WorkbenchPage';
import { DEMO_IDENTITY, openDemoSession } from './demoSession';

/**
 * UI Tier C6 — the front door in a real browser (what jsdom cannot show: the real redirect through
 * the identity provider, the real tab order, layout). Two sessions on the demo dev server, with a
 * stand-in OpenID provider that starts signed out (`fakeKeycloak`'s `anonymous` mode):
 *
 * - the demo identity: the sign-in page of a demo build says what the tour is before the click, the
 *   click signs in, and the simulation labels itself and refuses what it cannot know;
 * - a non-demo identity with `/api` answered by `page.route`: the "No organization yet" page, its
 *   "Check again", and the hand-over to the workspace once the account has been added.
 *
 * The first-run card is not here: it is raised only by a non-demo build's `GET /api/auth/policy`,
 * and this server is a demo build (the card, with the policy answered, is
 * `src/views/LoginView.dom.test.tsx`'s). The demo rows are fabricated, so this is evidence about
 * the SPA, never about the engine.
 */

const ANA = { username: 'ana', email: 'ana@example.org', name: 'Ana Pérez' };

test.describe('C6 — the sign-in page of a demo build', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page, DEMO_IDENTITY, { anonymous: true });
  });

  test('says what is simulated, what is read-only and what the tour is no evidence of — before the click', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page).toHaveTitle('Sign in · Aran');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Aran.');
    const notice = page.getByTestId('login-demo');
    await expect(notice).toBeVisible();
    for (const heading of ['What is simulated', 'What is read-only', 'What it is not']) {
      await expect(notice.getByText(heading, { exact: true })).toBeVisible();
    }
    // A demo build asks the server nothing about a first run, and shows no card for one.
    await expect(page.getByTestId('login-first-run')).toHaveCount(0);
    // Its account is published on this page; the lock-out help is for real deployments.
    await expect(page.getByTestId('login-help')).toHaveCount(0);
  });

  test('is reachable and operable from the keyboard: Tab to the one way in, Enter signs in', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByTestId('login-submit')).toBeVisible();
    // The theme switch comes first, then the sign-in button.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: /Switch to (dark|light) mode/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('login-submit')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByTestId('demo-simulation-badge').first()).toBeVisible();
  });

  test('the theme switch is a button that names what it will do, and the page follows it', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/login');
    const toggle = page.getByRole('button', { name: 'Switch to dark mode' });
    await toggle.click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
    // The one theme store remembers the choice: the page after a reload is still dark.
    await page.reload();
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/dark/);
  });

  test('once signed in, the simulation refuses a class it does not have, as the planner does, and suggests the real ones', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const wb = new WorkbenchPage(page);
    await wb.goto();
    await wb.run('SELECT IPapr.title FROM IPapr');
    const error = page.getByTestId('oql-error');
    await expect(error).toContainText("Unknown class 'IPapr'");
    await expect(error).toContainText('IPaper');

    // The audit's own example (J1-F5) has no FROM at all, and a class is named before every dot: a
    // misspelling there is refused too, in the lowering's words when FROM names a real class.
    await wb.run('SELECT IPapr.titel');
    await expect(error).toContainText("Unknown class 'IPapr'");
    await wb.run('SELECT IPapr.titel FROM IPaper');
    await expect(error).toContainText("class 'IPapr' referenced in SELECT is not in FROM");

    // A query the scenario can answer still does, and says it is simulated beside the rows.
    await wb.run('SELECT IPaper.title FROM IPaper');
    await expect(page.getByTestId('oql-results')).toBeVisible();
    await expect(page.getByTestId('demo-simulation-badge').first()).toBeVisible();
  });
});

test.describe('C6 — the organization the simulation shows (demo session)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test("the project panel lists the organization's members instead of failing to read them", async ({ page }) => {
    await page.goto('/projects');
    await page.getByTestId('projects-row-Research Publications').click();
    const members = page.getByTestId('project-members');
    await expect(members).toBeVisible();
    await expect(members.getByTestId('project-member-demo')).toBeVisible();
    await expect(members.getByText(/Could not load the organization/)).toHaveCount(0);
  });

  test('Administration says it is not part of the simulation, with the badge, instead of a red "Could not load"', async ({ page }) => {
    await page.goto('/admin/users');
    const notice = page.getByTestId('admin-not-simulated');
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('heading', { level: 1 })).toHaveText('Administration is not part of the simulation');
    const badge = page.getByTestId('admin-shell').getByTestId('demo-simulation-badge');
    await expect(badge).toBeVisible();
    // The chrome must not say "Simulated results" over a page that says nothing here is simulated.
    await expect(badge).toHaveText('Demo mode — not simulated here');
    await expect(page.getByText(/Could not load/)).toHaveCount(0);
    await notice.getByRole('link', { name: 'Back to workspace' }).click();
    await expect(page.getByTestId('app-shell')).toBeVisible();
  });
});

test.describe('C6 — signed in with no organization (a non-demo identity, /api answered by the spec)', () => {
  /** The organization the stubbed server says the account belongs to; none until `join()`. */
  async function stubServer(page: Page): Promise<{ join: () => void; meCalls: () => number }> {
    let member = false;
    let meCalls = 0;
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/me') {
        meCalls += 1;
        return route.fulfill({
          json: {
            userId: 'u-ana', subject: 'sub-ana', email: ANA.email, displayName: ANA.name, createdAt: '2026-10-01T09:00:00Z',
            tenants: member ? [{ tenantId: 't1', slug: 'acme', name: 'Acme', role: 'MEMBER', joinedAt: '2026-10-01T10:00:00Z' }] : [],
          },
        });
      }
      // Whatever else the workspace asks after the hand-over is not what this check is about.
      return route.fulfill({ status: 500, json: { title: 'Unanswered', status: 500, detail: `c6 does not answer ${url.pathname}` } });
    });
    return { join: () => { member = true; }, meCalls: () => meCalls };
  }

  test('names who is signed in, hands the owner the account ID, and says what a check found — then opens the workspace once the account is added', async ({ page }) => {
    await openDemoSession(page, ANA);
    const server = await stubServer(page);
    await page.goto('/dashboard');

    const noOrg = page.getByTestId('no-organization');
    await expect(noOrg).toBeVisible();
    await expect(page).toHaveTitle('No organization · Aran');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('No organization yet');
    await expect(page.getByTestId('no-organization-email')).toHaveText(ANA.email);
    // What an owner can act on: the account ID, and the one route that adds a signed-in account —
    // Administration › Members refuses it (TenantMemberService), so the page does not send them there.
    await expect(page.getByTestId('no-organization-subject')).toHaveText('sub-ana');
    await expect(page.getByTestId('no-organization-route')).toContainText('POST /api/tenants/{organization id}/members');
    expect(JSON.parse((await page.getByTestId('no-organization-request').textContent()) ?? '')).toEqual({ subject: 'sub-ana', role: 'MEMBER' });
    await expect(page.getByTestId('no-organization')).toContainText('cannot do it for an account that has already signed in');
    await expect(page.getByTestId('app-shell')).toHaveCount(0);

    // "Check again" while still unattached: said in words, with the time; the keyboard user stays put.
    const check = page.getByTestId('no-organization-check');
    await check.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('no-organization-status')).toContainText('still not a member of any organization');
    await expect(check).toBeFocused();

    // The account is added (the owner's API call, stubbed here); the same session finds out without a sign-out.
    server.join();
    await check.click();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByTestId('no-organization')).toHaveCount(0);
  });

  test('a failed check says it could not check, rather than "still none"', async ({ page }) => {
    await openDemoSession(page, ANA);
    await stubServer(page);
    await page.goto('/dashboard');
    await expect(page.getByTestId('no-organization')).toBeVisible();
    // The server stops answering /api/me from now on.
    await page.route('**/api/me', (route) => route.fulfill({ status: 500, json: { title: 'down', status: 500, detail: 'The database is unavailable.' } }));
    await page.getByTestId('no-organization-check').click();
    await expect(page.getByTestId('no-organization-status')).toContainText('Could not check');
    await expect(page.getByTestId('no-organization-status')).not.toContainText('still not a member');
  });

  test('Sign out leaves through the identity provider, and the sign-in page is what is there', async ({ page }) => {
    await openDemoSession(page, ANA, { anonymous: true });
    await stubServer(page);
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('no-organization')).toBeVisible();
    await page.getByTestId('no-organization-signout').click();
    await expect(page.getByTestId('login-submit')).toBeVisible();
  });
});
