import type { Page, Route } from '@playwright/test';

/**
 * A stand-in OpenID provider for the demo-mode browser checks (`playwright.demo.config.ts`), so the
 * SPA signs in with no Keycloak, no Docker and no network.
 *
 * The dev server is started with `VITE_KEYCLOAK_URL=http://keycloak.demo.test` — a host that does
 * not resolve — and every request to it is answered here, inside the browser context:
 *
 * - the third-party-cookie probe says "unsupported", so keycloak-js skips its session iframe and
 *   its silent-SSO iframe and falls back to a top-level `prompt=none` redirect;
 * - `/auth` redirects straight back with a code (the nonce it was sent, carried in the code, so
 *   the token endpoint can hand it back in the ID token as keycloak-js checks);
 * - `/token` returns unsigned tokens for `identity` — keycloak-js decodes, it does not verify.
 *
 * Nothing here is a security boundary: it exists only in a test browser. `identity.username`
 * `demo` makes the SPA answer itself from the demo world (`isDemoUser()`, `VITE_DEMO=true`); any
 * other name sends `/api` through `fetch`, where the spec answers it with `page.route`.
 */

export const FAKE_KEYCLOAK_ORIGIN = 'http://keycloak.demo.test';

export interface FakeIdentity {
  username: string;
  email: string;
  name?: string;
}

function b64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function jwt(claims: Record<string, unknown>): string {
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(claims)}.`;
}

export interface FakeKeycloakOptions {
  /**
   * Start signed out: the silent `prompt=none` check answers `login_required`, so the SPA lands on
   * its own sign-in page, and the first interactive sign-in (the page's button) is what signs
   * `identity` in. Without it the session is already there, as the other demo checks want.
   */
  anonymous?: boolean;
}

export async function installFakeKeycloak(page: Page, identity: FakeIdentity, options: FakeKeycloakOptions = {}): Promise<void> {
  const realm = `${FAKE_KEYCLOAK_ORIGIN}/realms/aran`;
  let signedIn = !options.anonymous;

  await page.route(`${realm}/protocol/openid-connect/3p-cookies/**`, (route: Route) =>
    route.fulfill({
      contentType: 'text/html',
      body: "<!doctype html><script>parent.postMessage('unsupported', '*')</script>",
    }),
  );

  await page.route(`${realm}/protocol/openid-connect/auth**`, (route: Route) => {
    const url = new URL(route.request().url());
    const redirect = url.searchParams.get('redirect_uri') ?? '/';
    const state = url.searchParams.get('state') ?? '';
    const nonce = url.searchParams.get('nonce') ?? '';
    if (!signedIn && url.searchParams.get('prompt') === 'none') {
      const refusal = `${redirect}#error=login_required&state=${encodeURIComponent(state)}`;
      return route.fulfill({ status: 302, headers: { location: refusal } });
    }
    signedIn = true;
    const back = `${redirect}#state=${encodeURIComponent(state)}&session_state=demo-session`
      + `&code=${encodeURIComponent(`code-${nonce}`)}`;
    return route.fulfill({ status: 302, headers: { location: back } });
  });

  await page.route(`${realm}/protocol/openid-connect/token`, (route: Route) => {
    const form = new URLSearchParams(route.request().postData() ?? '');
    const nonce = (form.get('code') ?? '').replace(/^code-/, '');
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: realm, aud: 'aran-web', azp: 'aran-web', typ: 'Bearer', iat: now, exp: now + 3600,
      sub: `sub-${identity.username}`, sid: 'demo-session', session_state: 'demo-session',
      preferred_username: identity.username, email: identity.email, name: identity.name ?? identity.username,
    };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: jwt(claims),
        refresh_token: jwt({ ...claims, typ: 'Refresh' }),
        id_token: jwt({ ...claims, typ: 'ID', nonce }),
        token_type: 'Bearer', expires_in: 3600, refresh_expires_in: 3600, session_state: 'demo-session',
      }),
    });
  });

  await page.route(`${realm}/protocol/openid-connect/logout**`, (route: Route) => {
    if (options.anonymous) signedIn = false;
    const url = new URL(route.request().url());
    return route.fulfill({ status: 302, headers: { location: url.searchParams.get('post_logout_redirect_uri') ?? '/' } });
  });
}
