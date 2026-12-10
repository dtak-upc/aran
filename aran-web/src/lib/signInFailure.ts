/**
 * What to tell someone whose "Continue with single sign-on" did not leave the page (UI audit
 * J1-P2: a front-door failure gives an action, and hides the infrastructure behind "details").
 *
 * The one cause this page can know for certain is the insecure context: keycloak-js signs in with
 * PKCE, which needs `crypto.subtle`, which browsers expose only to `https://` pages and to
 * `localhost`. A standalone install opened by its LAN address over plain http fails exactly there,
 * and the page used to sit on "redirecting to sign-in…" with nothing happening. Anything else is
 * said honestly as "could not start", with the browser's own words kept for whoever runs the
 * server.
 */
export interface SignInFailure {
  title: string
  body: string
  /** The raw error text, for the operator's "Details". Empty when there was none. */
  detail: string
  /** The insecure-context cause, which has a definite fix. */
  insecureContext: boolean
}

export function signInFailure(error: unknown, secureContext: boolean): SignInFailure {
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (!secureContext) {
    return {
      title: 'Sign-in cannot start on this address',
      body:
        'Browsers switch off the cryptography sign-in needs on a plain http:// page that is not localhost. '
        + 'Open Aran over https://, or from the machine it runs on as http://localhost.',
      detail,
      insecureContext: true,
    }
  }
  return {
    title: 'Sign-in could not start',
    body: 'Aran could not hand you over to the sign-in service. Try again; if it keeps happening, a service it depends on may be down.',
    detail,
    insecureContext: false,
  }
}
