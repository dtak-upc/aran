import { test, expect } from '../fixtures';
import { LoginPage } from '../pages/LoginPage';
import { SPEC_PASSWORD, storageStatePath, usernameFor } from '../stack/specUsers';

// The one spec that starts from a clean context and drives the real form.
test.use({ storageState: { cookies: [], origins: [] } });

test('login through Keycloak lands on the app as the right user, then logs out', async ({ page }) => {
  const login = new LoginPage(page);
  await test.step('Sign in to Aran', async () => {
    await login.login(usernameFor('auth'), SPEC_PASSWORD);
  });

  await test.step('Land in the workspace, signed in as yourself', async () => {
    await expect(page.getByTestId('app-shell')).toBeVisible();

    // Prove the session belongs to THIS spec's own Keycloak user, not merely
    // that "some" authenticated shell rendered. One user per spec exists
    // precisely so specs cannot see or clobber each other's tenant-scoped
    // schema graph — an assertion that stops at "authenticated" would still
    // pass even if every spec shared one tenant, which is the failure this
    // whole design exists to prevent.
    await expect(login.signedInEmail()).resolves.toBe(`${usernameFor('auth')}@example.com`);
  });

  await test.step('Sign out and return to the login screen', async () => {
    await login.logout();
    await expect(page.getByTestId('login-submit')).toBeVisible();
  });
});

test('a session saved by authenticateAll() starts already authenticated as its own user', async ({ browser }) => {
  // storageStatePath('auth') is exactly the file globalSetup's authenticateAll()
  // wrote for this spec's user — the same mechanism every other spec relies on
  // to skip the interactive Keycloak round-trip. Load it directly rather than
  // going through the `specUser()` fixture (which this spec opts out of above)
  // to prove the artifact itself, not just the wiring, restores a session.
  const context = await browser.newContext({ storageState: storageStatePath('auth') });
  const page = await context.newPage();
  await page.goto('/');

  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(new LoginPage(page).signedInEmail()).resolves.toBe(`${usernameFor('auth')}@example.com`);

  await context.close();
});

test('without a saved session, the app shows the login screen, not the shell', async ({ browser }) => {
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();
  await page.goto('/');
  // No saved state → the app must not show the authenticated shell.
  await expect(page.getByTestId('login-submit')).toBeVisible();
  await context.close();
});

test('once a member of an organization has signed in, the install no longer awaits its first sign-in: the policy says so, as a bare flag, and the page shows no first-run card (J1-F20)', async ({ browser }) => {
  // globalSetup's authenticateAll() has already signed every spec user in, so this stack's flag has
  // cleared — the real database's `last_seen_at`, not a stub. The card itself, raised by the flag,
  // is src/views/LoginView.dom.test.tsx's, and AuthPolicyFirstRunIT proves the flag's other edge.
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();
  const login = new LoginPage(page);
  await login.expectSignInPage();

  const policy = await login.authPolicy();
  expect(policy.firstRunPending).toBe(false);
  // Nothing about a tenant, a user or a count rides on it.
  expect(Object.keys(policy).sort()).toEqual(['firstRunPending', 'methods', 'requireTls']);

  await expect(login.firstRunCard()).toHaveCount(0);
  // The way back in for someone locked out is always one click away.
  await expect(login.help()).toBeVisible();
  await context.close();
});
