import Keycloak from 'keycloak-js'
import { sameOriginPath } from '@/lib/samePath'
import { IDENTITY_CLIENT_ID, IDENTITY_REALM, IDENTITY_URL } from './identityConfig'

/**
 * Keycloak / OIDC integration.
 *
 * Aran treats Keycloak as a standards-compliant OIDC provider on the frontend
 * exactly as the backend does — no custom auth, just the standard library.
 * The flow is authorization-code + PKCE, the current best practice for SPAs:
 * no client secret ships in the bundle, and the code interception attack is
 * mitigated by the PKCE challenge.
 *
 * Token lifecycle: keycloak-js holds the access token in memory (never in
 * localStorage — that would expose it to XSS) and refreshes it silently before
 * expiry via `updateToken`. The api service calls `ensureFreshToken` before
 * every request.
 */

const keycloak = new Keycloak({
  url: IDENTITY_URL,
  realm: IDENTITY_REALM,
  clientId: IDENTITY_CLIENT_ID,
})

export let keycloakInitFailed = false

/** How Keycloak's `kc_action_status` reports an application-initiated action. */
export type ActionOutcome = 'success' | 'cancelled' | 'error'

let passwordOutcome: ActionOutcome | null = null

// Keycloak returns from `changePassword()` with `kc_action_status` on the redirect, and keycloak-js
// hands it here during init — before anything renders. Without it a change, a cancel and a failure
// all came back to the same silent page. Kept until the account menu has said it.
keycloak.onActionUpdate = (status, action) => {
  if (action === undefined || action === 'UPDATE_PASSWORD') passwordOutcome = status
}

/** How the last "Change password" round trip ended, or null when there was none to report. */
export function passwordChangeOutcome(): ActionOutcome | null {
  return passwordOutcome
}

/** The outcome has been shown; do not show it again. */
export function clearPasswordChangeOutcome(): void {
  passwordOutcome = null
}

/** What to tell the person about it — never silence, never a failure that reads as success. */
export function passwordChangeMessage(outcome: ActionOutcome): string {
  switch (outcome) {
    case 'success':
      return 'Password changed. Use the new one next time you sign in.'
    case 'cancelled':
      return 'Password change cancelled — your password is unchanged.'
    case 'error':
      return 'Password change failed — your password is unchanged. Try again from this menu.'
  }
}

let initialized = false

/**
 * How long the start-up session check may take. keycloak-js runs it in a hidden frame that ends
 * on `/silent-check-sso.html` and waits for that frame's message with no limit of its own. A
 * frame the browser refuses (a proxy in front of Aran that sends `X-Frame-Options: DENY` for
 * every page) left a signed-in user who reloaded with a blank page for ever. Past this limit the
 * app starts signed out, and the sign-in page's button does a full redirect, which needs no frame.
 */
export const SESSION_CHECK_TIMEOUT_MS = 15_000

/**
 * Initialise Keycloak once, on app startup. `check-sso` means: if there is an
 * existing session, adopt it silently; otherwise return unauthenticated rather
 * than immediately redirecting — the router guard decides when to force login.
 */
export async function initKeycloak(): Promise<boolean> {
  if (initialized) {
    return keycloak.authenticated ?? false
  }
  try {
    const authenticated = await Promise.race([
      keycloak.init({
        onLoad: 'check-sso',
        pkceMethod: 'S256',
        silentCheckSsoRedirectUri: `${window.location.origin}/silent-check-sso.html`,
      }),
      new Promise<boolean>((resolve) => {
        setTimeout(() => {
          if (!initialized) {
            console.warn(
              `The sign-in check did not answer in ${SESSION_CHECK_TIMEOUT_MS / 1000} s; starting signed out. ` +
                'If this repeats, the page /silent-check-sso.html is probably served with a header that forbids frames.',
            )
          }
          resolve(false)
        }, SESSION_CHECK_TIMEOUT_MS)
      }),
    ])
    initialized = true
    return authenticated
  } catch (err) {
    console.error('Keycloak initialization failed:', err)
    keycloakInitFailed = true
    initialized = true
    return false
  }
}

/**
 * Where Keycloak sends the browser back after sign-in: the page the user was on (J1-F17 — a
 * shared `/oql?q=…` link, or the page a session ended on, used to come back as the dashboard).
 * Only a same-origin path is honoured; anything else is the origin, so the sign-in page can
 * never be used as an open redirect.
 */
export function returnUrl(returnTo?: string): string {
  const path = sameOriginPath(returnTo)
  return path ? window.location.origin + path : window.location.origin
}

/**
 * Change your own password (audit J7-F14): Keycloak's application-initiated `UPDATE_PASSWORD`
 * action, through the same-origin `/auth` proxy, returning to the page it was started from.
 *
 * Self-service rather than an owner reset — an owner reset shows the owner the new password,
 * which is the wrong person to see it when the reason is a suspected leak.
 */
export function changePassword(): void {
  void keycloak.login({ action: 'UPDATE_PASSWORD', redirectUri: window.location.href })
}

/**
 * The page a "sign out and sign in again" started from, kept across the sign-out.
 *
 * Keycloak accepts only the realm's registered post-logout URI — the bare origin — so the page
 * cannot ride on the logout redirect the way it rides on the login one; it waits in this tab's
 * sessionStorage instead, and the next sign-in consumes it. Without it a refused session's only
 * way out dropped the shared `/oql?q=…` link the user had opened (J8-F1). Storage can be
 * unavailable (a private window, blocked site data), so every access is guarded and losing the
 * page is the fallback, never an error.
 */
const RETURN_KEY = 'aran.auth.returnTo'

/** The page a sign-out-and-in should come back to, if one is waiting. Read-only. */
export function pendingReturnTo(): string | undefined {
  try {
    return sameOriginPath(window.sessionStorage.getItem(RETURN_KEY)) ?? undefined
  } catch {
    return undefined
  }
}

function forgetReturnTo(): void {
  try {
    window.sessionStorage.removeItem(RETURN_KEY)
  } catch {
    // Nothing was stored, or nothing can be.
  }
}

/**
 * Redirect to the Keycloak login page, coming back to `returnTo` (a path) afterwards.
 *
 * Resolves when the redirect has been started and rejects when it could not be — keycloak-js
 * builds a PKCE challenge first, and that needs the secure-context crypto a plain `http://` page
 * on a LAN address does not have. The sign-in page used to ignore the promise, so its button
 * said "redirecting to sign-in…" for ever (UI audit J1-P2: a failure page gives an action).
 */
export async function login(returnTo?: string): Promise<void> {
  // Whichever sign-in happens next is the one a waiting page was kept for.
  forgetReturnTo()
  await keycloak.login({ redirectUri: returnUrl(returnTo) })
}

/**
 * End the session at Keycloak and return to the app. With `returnTo` (a path), the sign-in that
 * follows comes back to it — for "sign out and sign in again", not for a plain sign-out.
 */
export function logout(returnTo?: string): void {
  const path = sameOriginPath(returnTo)
  if (path) {
    try {
      window.sessionStorage.setItem(RETURN_KEY, path)
    } catch {
      // The page is lost across the sign-out; signing out still works.
    }
  }
  void keycloak.logout({ redirectUri: window.location.origin })
}

/** Raised when the session can no longer be refreshed — the realm's idle or absolute limit passed. */
export class SessionEndedError extends Error {
  constructor() {
    super('Your session has ended — sign in again to continue.')
    this.name = 'SessionEndedError'
  }
}

const sessionEndedListeners = new Set<() => void>()

/** Be told when the session ends, so the page can ask before leaving (see `ensureFreshToken`). */
export function onSessionEnded(listener: () => void): () => void {
  sessionEndedListeners.add(listener)
  return () => {
    sessionEndedListeners.delete(listener)
  }
}

/**
 * Ensure the access token is valid for at least the next 30 seconds,
 * refreshing it if not. Called before every API request.
 *
 * A failed refresh used to call `login()` on the spot: mid-edit, the page navigated away and an
 * unsaved wrapper or alignment was gone (UI audit J7-F6, J8-F5 — the realm's two-hour maximum
 * makes that daily). Now listeners are told and the request fails, so the page can say so and
 * let the user choose when to leave. A token that is still valid is used as it is: a refresh that
 * failed for a moment (Keycloak restarting) has not ended anything yet.
 */
export async function ensureFreshToken(): Promise<string | undefined> {
  try {
    await keycloak.updateToken(30)
  } catch {
    try {
      if (keycloak.token && !keycloak.isTokenExpired()) return keycloak.token
    } catch {
      // isTokenExpired throws when there is no parsed token at all: that session is over too.
    }
    sessionEndedListeners.forEach((listener) => listener())
    throw new SessionEndedError()
  }
  return keycloak.token
}

/** The raw token claims, once authenticated. */
export function tokenParsed() {
  return keycloak.tokenParsed
}

export function isAuthenticated(): boolean {
  return keycloak.authenticated ?? false
}

export default keycloak
