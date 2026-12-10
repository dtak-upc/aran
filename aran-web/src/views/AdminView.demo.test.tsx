import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

/**
 * Administration in the demo (UI Tier C6, UI-OD6). The simulation models the workspace, not the
 * organization behind it: the admin sections have no demo scenario, and their reads used to go
 * through to a backend the demo identity cannot reach — a red "Could not load the organization's
 * members" for every visitor who opened Administration as the demo tenant's owner. It now says
 * what it is: not part of the simulation.
 */

vi.mock('../services/keycloak', () => ({
  tokenParsed: () => ({ preferred_username: 'demo', email: 'demo@example.com' }),
  ensureFreshToken: async () => 'demo-token',
}))

const { AdminScreen } = await import('./AdminView')

beforeEach(() => {
  vi.stubEnv('VITE_DEMO', 'true')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// Held in a value: a literal `role="OWNER"` prop is read by jsx-a11y as an ARIA role.
const OWNER = 'OWNER' as const

function renderAdmin(section: Parameters<typeof AdminScreen>[0]['section']) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/admin/${section}`]}>
      <AdminScreen section={section} role={OWNER} />
    </MemoryRouter>,
  )
}

describe('Administration as the demo identity', () => {
  it.each(['users', 'usage', 'storage', 'credentials', 'activity', 'system'] as const)(
    '%s says it is not part of the simulation, with no live section and no navigation to one', (section) => {
      const html = renderAdmin(section)
      expect(html).toContain('data-testid="admin-not-simulated"')
      expect(html).toContain('Administration is not part of the simulation')
      expect(html).toContain('Back to workspace')
      expect(html).not.toContain('aria-label="Administration"')
      expect(html).not.toContain('Add someone')
    },
  )

  it('carries the demo badge in its own chrome — worded so it does not contradict the page', () => {
    const html = renderAdmin('users')
    expect(html).toContain('data-testid="demo-simulation-badge"')
    expect(html).toContain('Demo mode — not simulated here')
    expect(html).not.toContain('Simulated results')
  })

  it('is the demo only: a real owner on a demo-less build still gets the section', () => {
    vi.stubEnv('VITE_DEMO', 'false')
    const html = renderAdmin('users')
    expect(html).not.toContain('admin-not-simulated')
    expect(html).toContain('Add someone')
  })
})
