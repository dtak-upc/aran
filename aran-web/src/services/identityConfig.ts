/**
 * Where the sign-in service is and which realm signs this app in: read by the sign-in client and
 * by the health probe, so the probe asks the realm people actually sign in to. A probe with its
 * own fixed realm answered 404 on every deployment whose realm differed, and the top bar showed
 * the whole application offline while it worked.
 *
 * No side effects: the health probe imports this without starting a sign-in client.
 */

// Production default is the SAME ORIGIN under /auth: the only production build that ships without
// an explicit VITE_KEYCLOAK_URL is the standalone image, where Aran reverse-proxies Keycloak at its
// own address and the browser must never see another origin. Dev keeps the direct dev-compose
// Keycloak; e2e sets the var explicitly.
export const IDENTITY_URL: string = (
  import.meta.env.VITE_KEYCLOAK_URL ??
  (import.meta.env.PROD ? `${window.location.origin}/auth` : 'http://localhost:8080')
).replace(/\/+$/, '');

export const IDENTITY_REALM: string = import.meta.env.VITE_KEYCLOAK_REALM ?? 'aran';

export const IDENTITY_CLIENT_ID: string = import.meta.env.VITE_KEYCLOAK_CLIENT_ID ?? 'aran-web';

/**
 * The realm's OpenID discovery document. Keycloak serves it to any origin (it answers with an
 * Access-Control-Allow-Origin for the caller), so a sign-in service on another address than the
 * page is still readable from the browser.
 */
export const IDENTITY_DISCOVERY_URL = `${IDENTITY_URL}/realms/${encodeURIComponent(IDENTITY_REALM)}/.well-known/openid-configuration`;
