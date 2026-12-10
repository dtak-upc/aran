import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

/**
 * The front door is the first claim an evaluator checks, and a false one there makes every true
 * one after it suspect (UI audit J1-F13). Rendered in node with `renderToStaticMarkup`, as the
 * rest of the suite does; the keycloak module is stubbed because constructing keycloak-js needs a
 * browser, and the page's theme read needs a `localStorage`.
 */

vi.mock('@/services/keycloak', () => ({
  pendingReturnTo: () => undefined,
  isAuthenticated: () => false,
  login: () => {},
}))

const { LoginView } = await import('./LoginView')

function render(): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <LoginView />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('LoginView says only what this build does (J1-F13)', () => {
  it('does not promise warehouses, which no engine ships', () => {
    expect(render()).not.toMatch(/warehouse/i)
  })

  it('names APIs only as Singer taps an operator enables', () => {
    const html = render()
    expect(html).not.toContain('files and APIs')
    expect(html).toContain('Singer taps')
  })

  it('scopes enforced constraints to graph-tier queries; discovered ones guard nothing', () => {
    const html = render()
    expect(html).not.toContain('discovered constraints guard every query')
    expect(html).toContain('constraints you enforce')
  })
})

describe('LoginView first install (J1-F20 = J7-F13)', () => {
  // The first-run card is the server's say-so (`firstRunPending`), fetched after the page mounts:
  // a first paint can claim nothing about it. The card itself, with the policy answered, is
  // LoginView.dom.test.tsx's.
  it('says nothing about a first run before the server has answered', () => {
    vi.stubEnv('DEV', false)
    const html = render()
    expect(html).not.toContain('login-first-run')
    expect(html).not.toContain('First time on this server')
  })

  // A login page does not name accounts to anonymous visitors, and the name would not even be
  // reliable: `aran.bootstrap.admin-username` is configurable. AdminBootstrap prints the
  // username in the same server log as the one-time password, so the card points there.
  it('does not name the owner account to an anonymous visitor', () => {
    vi.stubEnv('DEV', false)
    expect(render()).not.toContain('alice')
  })

  it('always offers the way back in for someone locked out, without promising a deployment', () => {
    vi.stubEnv('DEV', false)
    const html = render()
    expect(html).toContain('data-testid="login-help"')
    expect(html).toContain('./aran admin reset-password &lt;username&gt;')
    expect(html).toContain('Check which services are reachable')
  })
})

describe('LoginView demo notice (J1-F5, J1-P7, UI-OD6)', () => {
  it('calls the demo a simulation, not a scenario "queryable end to end"', () => {
    vi.stubEnv('VITE_DEMO', 'true')
    const html = render()
    expect(html).not.toContain('queryable end to end')
    expect(html).toContain('simulation')
    expect(html).toContain('simulated')
  })

  it('says before the click what is simulated, what is read-only and what the tour is no evidence of', () => {
    vi.stubEnv('VITE_DEMO', 'true')
    const html = render()
    expect(html).toContain('data-testid="login-demo"')
    expect(html).toContain('What is simulated')
    expect(html).toContain('What is read-only')
    expect(html).toContain('What it is not')
  })

  it('shows the published demo account on a demo build only, and the lock-out help only off it', () => {
    vi.stubEnv('VITE_DEMO', 'true')
    const demo = render()
    expect(demo).toContain('>demo<')
    expect(demo).not.toContain('login-help')
    vi.stubEnv('VITE_DEMO', 'false')
    const real = render()
    expect(real).not.toContain('login-demo')
    expect(real).toContain('login-help')
  })
})
