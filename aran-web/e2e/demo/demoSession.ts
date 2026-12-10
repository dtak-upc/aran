import type { Page } from '@playwright/test';
import { installFakeKeycloak, type FakeIdentity, type FakeKeycloakOptions } from './fakeKeycloak';

/** The published demo identity: with `VITE_DEMO=true` the SPA answers its `/api` in-browser. */
export const DEMO_IDENTITY: FakeIdentity = { username: 'demo', email: 'demo@example.com', name: 'Demo User' };

/**
 * Every guided tour (`src/components/tours/tourRegistry.ts`). The demo identity starts a page's
 * tour on its first visit, and its overlay takes every click; a check that is not about the tour
 * marks them seen. A tour added to the registry and not here shows up as an intercepted click.
 */
const TOUR_IDS = ['dashboard', 'projects', 'activity', 'repositories', 'datasets', 'alignments', 'versions', 'classes', 'oql', 'products', 'tenants'];

/**
 * Sign `page` in as `identity` for a demo-mode check, with the guided tours marked seen, and
 * answer the two status probes the top bar sends outside `api.ts` (`/api/health`, Keycloak's
 * discovery document) so they report healthy instead of reaching the dead proxy targets.
 */
export async function openDemoSession(
  page: Page,
  identity: FakeIdentity = DEMO_IDENTITY,
  options: FakeKeycloakOptions = {},
): Promise<void> {
  // 'Desktop Chrome' claims Windows in its user agent only: `navigator.platform` still names the
  // host. CodeMirror picks its key bindings from `navigator.platform` (Mod is Ctrl or ⌘, redo is
  // Ctrl+Y or ⌘⇧Z), so on a Mac host the editor bound ⌘ and every Ctrl shortcut a check pressed
  // did nothing. Pinned to the platform the device claims, a check presses the same keys anywhere.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32', configurable: true });
  });
  await page.addInitScript((ids) => {
    try {
      localStorage.setItem('aran.tutorial.seen', JSON.stringify(Object.fromEntries(ids.map((id) => [id, true]))));
    } catch {
      // Another origin's frame (the stand-in Keycloak) or blocked storage: nothing to mark.
    }
  }, TOUR_IDS);
  await installFakeKeycloak(page, identity, options);
  await page.route('**/api/health', (route) =>
    route.fulfill({ json: { status: 'UP', components: { db: { status: 'UP' } } } }),
  );
  // The sign-in probe asks the stand-in Keycloak's own address, another origin than the page.
  await page.route('**/realms/aran/.well-known/openid-configuration', (route) =>
    route.fulfill({ json: { issuer: 'demo' }, headers: { 'access-control-allow-origin': '*' } }),
  );
}
