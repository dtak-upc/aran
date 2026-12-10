import type { AuthPolicy } from './types'

/**
 * `GET /api/auth/policy` — read by the sign-in page before there is a token, so it goes around
 * `api.ts` (whose every call begins by refreshing one) with a plain `fetch`.
 *
 * It is a hint, never a gate: `null` means "could not say" (the server is down, slow, or answered
 * something that is not a policy), and the page then shows no first-run card — the one claim it
 * would otherwise be making unprobed. A server that cannot answer this is the Offline page's
 * business, not a reason to block the sign-in button.
 */
export const AUTH_POLICY_PATH = '/api/auth/policy'

/** A policy is a few hundred bytes from the process itself; past this it is not coming. */
export const AUTH_POLICY_DEADLINE_MS = 5_000

export async function fetchAuthPolicy(signal?: AbortSignal): Promise<AuthPolicy | null> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), AUTH_POLICY_DEADLINE_MS)
  const abandon = () => timeout.abort()
  if (signal?.aborted) abandon()
  else signal?.addEventListener('abort', abandon, { once: true })
  try {
    const response = await fetch(AUTH_POLICY_PATH, { signal: timeout.signal, headers: { Accept: 'application/json' } })
    if (!response.ok) return null
    const body: unknown = await response.json()
    return readAuthPolicy(body)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abandon)
  }
}

/**
 * The policy a body spells, or null. `firstRunPending` is read strictly: anything other than the
 * boolean `true` is "not pending", so an older server that predates the flag, or a proxy's HTML
 * page, can never raise the card.
 */
export function readAuthPolicy(body: unknown): AuthPolicy | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>
  if (!Array.isArray(b.methods)) return null
  return {
    methods: b.methods.filter((m): m is string => typeof m === 'string'),
    requireTls: b.requireTls === true,
    firstRunPending: b.firstRunPending === true,
  }
}
