import { useCallback, useEffect, useRef, useState } from 'react'
import { login } from '@/services/keycloak'
import { signInFailure, type SignInFailure } from '@/lib/signInFailure'

/**
 * Starting a sign-in, and what to say when it cannot start (UI audit J1-P2, C6 review).
 *
 * `login()` rejects when keycloak-js cannot build its PKCE challenge (a plain-http LAN page) or the
 * identity service does not answer. Three places start one — the sign-in page and the two
 * session-ended surfaces — and each used to handle the promise differently or not at all: the page
 * showed a failure, the dialog and the banner dropped the rejection and the button did nothing.
 * One hook means one answer.
 *
 * `busy` is for `aria-disabled`, never `disabled`: a button that disables itself while the
 * redirect starts drops a keyboard user's focus to the page, and a failure then lands somewhere
 * they are not. Once busy, a second press is ignored here, not by the DOM.
 */
export function useSignIn(returnTo?: string): { busy: boolean; failure: SignInFailure | null; signIn: () => void } {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<SignInFailure | null>(null)
  const inFlight = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The redirect never settles in this page, and the page can come back: Back from the identity
  // provider restores the SPA from the back/forward cache with this state exactly as the click left
  // it — "redirecting…", every later press ignored — until a reload. `persisted` is the browser
  // saying it was such a restore; the first show of a page is not one and is left alone.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      inFlight.current = false
      setBusy(false)
    }
    window.addEventListener('pageshow', restored)
    return () => window.removeEventListener('pageshow', restored)
  }, [])

  const signIn = useCallback(() => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setFailure(null)
    // The redirect leaves the page, so success needs no handling; a rejection is the only outcome
    // that comes back, and it must not leave a button saying "redirecting…" for ever.
    Promise.resolve(login(returnTo)).catch((error: unknown) => {
      inFlight.current = false
      if (!mounted.current) return
      setBusy(false)
      setFailure(signInFailure(error, window.isSecureContext))
    })
  }, [returnTo])

  return { busy, failure, signIn }
}
