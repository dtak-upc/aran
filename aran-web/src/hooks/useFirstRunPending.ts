import { useEffect, useState } from 'react'
import { fetchAuthPolicy } from '@/services/authPolicy'

/**
 * Whether the server says no member of an organization has signed in to this deployment yet (`firstRunPending` on
 * `GET /api/auth/policy`) — the condition for the sign-in page's first-run card (UI audit
 * J1-F20 = J7-F13).
 *
 * `unknown` is a first-class answer, not a polite `false`: while the request is in flight, and
 * when it could not be answered, the page must not claim either way. A demo build never asks —
 * it signs in as demo/demo against an in-browser scenario, and no first-run card applies to it.
 */
export type FirstRun = 'unknown' | 'pending' | 'done'

export function useFirstRunPending(enabled: boolean = import.meta.env.VITE_DEMO !== 'true'): FirstRun {
  const [state, setState] = useState<FirstRun>('unknown')

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void fetchAuthPolicy(controller.signal).then((policy) => {
      if (controller.signal.aborted || policy === null) return
      setState(policy.firstRunPending ? 'pending' : 'done')
    })
    return () => controller.abort()
  }, [enabled])

  return state
}
