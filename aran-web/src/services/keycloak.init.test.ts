import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * keycloak-js checks for an existing session in a hidden frame and waits for its message with no
 * limit. When the browser refuses that frame the check never ends, and the app, which renders
 * after it, stayed blank. Pinned against a stand-in for keycloak-js whose check never answers.
 */

let init: () => Promise<boolean>

vi.mock('keycloak-js', () => ({
  default: class {
    authenticated = false
    init = () => init()
  },
}))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('window', { location: { origin: 'https://aran.example.org' } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('initKeycloak', () => {
  it('starts signed out, with a warning, when the session check never answers', async () => {
    init = () => new Promise<boolean>(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kc = await import('./keycloak')

    const started = kc.initKeycloak()
    await vi.advanceTimersByTimeAsync(kc.SESSION_CHECK_TIMEOUT_MS)

    await expect(started).resolves.toBe(false)
    expect(kc.keycloakInitFailed).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/silent-check-sso.html'))
  })

  it('takes the check\'s own answer when it comes in time, and says nothing later', async () => {
    init = async () => true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kc = await import('./keycloak')

    await expect(kc.initKeycloak()).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(kc.SESSION_CHECK_TIMEOUT_MS)

    expect(warn).not.toHaveBeenCalled()
  })
})
