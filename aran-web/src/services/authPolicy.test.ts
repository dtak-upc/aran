import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTH_POLICY_DEADLINE_MS, AUTH_POLICY_PATH, fetchAuthPolicy, readAuthPolicy } from './authPolicy'

/**
 * The sign-in page's one anonymous read (J1-F20 = J7-F13). What matters is the direction it
 * fails in: every way of not knowing is `null`, and the flag is true only for the boolean `true`
 * — a first-run card is a claim about the server, and an unprobed claim is the one the audit's
 * truthfulness rule forbids.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('readAuthPolicy', () => {
  it('reads the three fields the server sends', () => {
    expect(readAuthPolicy({ methods: ['oidc', 'api-token-bearer'], requireTls: true, firstRunPending: true }))
      .toEqual({ methods: ['oidc', 'api-token-bearer'], requireTls: true, firstRunPending: true })
  })

  it('treats a server that predates the flag as not pending', () => {
    expect(readAuthPolicy({ methods: ['oidc'], requireTls: false })?.firstRunPending).toBe(false)
  })

  it.each([['"true"', 'true'], ['1', 1], ['an object', {}]])(
    'raises the flag for the boolean true only, not for %s', (_name, value) => {
      expect(readAuthPolicy({ methods: [], requireTls: false, firstRunPending: value })?.firstRunPending).toBe(false)
    },
  )

  it.each([['null', null], ['a string', '<html>login</html>'], ['an array', []], ['no methods', { firstRunPending: true }]])(
    'is not a policy: %s', (_name, body) => {
      expect(readAuthPolicy(body)).toBeNull()
    },
  )
})

describe('fetchAuthPolicy', () => {
  it('asks the anonymous policy endpoint, with no credential', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ methods: ['oidc'], requireTls: false, firstRunPending: true })))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchAuthPolicy()).resolves.toMatchObject({ firstRunPending: true })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(AUTH_POLICY_PATH)
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i)
  })

  it('says "could not say" for a refusal, an unreachable server and a body that is not a policy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })))
    await expect(fetchAuthPolicy()).resolves.toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(fetchAuthPolicy()).resolves.toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>proxy</html>')))
    await expect(fetchAuthPolicy()).resolves.toBeNull()
  })

  it('stops waiting after its deadline instead of leaving the page unsure for ever', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })))
    const pending = fetchAuthPolicy()
    await vi.advanceTimersByTimeAsync(AUTH_POLICY_DEADLINE_MS + 1)
    await expect(pending).resolves.toBeNull()
  })

  it('is abandoned when the page leaves', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })))
    const pending = fetchAuthPolicy(controller.signal)
    controller.abort()
    await expect(pending).resolves.toBeNull()
  })
})
