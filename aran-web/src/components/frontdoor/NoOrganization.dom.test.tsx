import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axeViolations } from '@/test/axe'
import { server } from '@/test/server'
import { useAuthStore } from '@/stores/authStore'
import type { Me } from '@/services/types'

/**
 * The page for a signed-in user who belongs to no organization (UI audit J1-F8 = J7-F13): who is
 * signed in, what to hand an owner, and a way to learn it worked without signing out — a user's
 * organization is the membership row, not a token claim, so a membership written any way shows on
 * the next `/api/me`.
 *
 * What it must not do is promise a remedy the backend refuses: an account that has signed in and
 * was never added is a 409 from Administration › Members (`TenantMemberService.reinstate`, pinned by
 * `TenantMemberServiceTest.signedInButNeverAddedIsAConflict`). The owner's one route is
 * `POST /api/tenants/{id}/members` with the account's subject, so that is what the page hands over.
 */

const signOut = vi.fn()

vi.mock('@/services/keycloak', () => ({
  ensureFreshToken: async () => 'test-token',
  isAuthenticated: () => true,
  tokenParsed: () => ({ preferred_username: 'ana', email: 'ana@example.org' }),
  logout: () => signOut(),
}))

const { NoOrganization } = await import('./NoOrganization')

const ANA: Me = {
  userId: 'u1', subject: 'ana', email: 'ana@example.org', displayName: 'Ana Pérez', createdAt: '2026-10-01T09:00:00Z', tenants: [],
}
const MEMBER_OF_ACME: Me = {
  ...ANA,
  tenants: [{ tenantId: 't1', slug: 'acme', name: 'Acme', role: 'MEMBER', joinedAt: '2026-10-01T10:00:00Z' }],
}

beforeEach(() => {
  signOut.mockReset()
  useAuthStore.setState({ me: ANA, tenants: [], activeTenantId: null, activeTenant: null, sessionStatus: 'ready' })
})

function page() {
  return render(<NoOrganization email={ANA.email} displayName={ANA.displayName} subject={ANA.subject} />)
}

describe('No organization yet', () => {
  it('says who is signed in and gives the owner the account ID and the address, copyably', async () => {
    page()
    expect(screen.getByRole('heading', { level: 1, name: 'No organization yet' })).toBeInTheDocument()
    expect(screen.getByTestId('no-organization-email').textContent).toBe('ana@example.org')
    expect(screen.getByTestId('no-organization-copy').textContent).toBe('ana@example.org')
    expect(screen.getByTestId('no-organization-subject').textContent).toBe('ana')
    expect(document.title).toBe('No organization · Aran')
  })

  it('does not send the owner to Administration › Members to add this account — it is refused there (J1-F8)', async () => {
    page()
    const steps = screen.getByRole('region', { name: 'To get in' })
    // The page names that screen only to say it will not do it.
    expect(steps.textContent).toMatch(/Administration › Members\s+cannot do it for an account that has already signed in/)
    expect(steps.textContent).not.toMatch(/They add you from/)
    // What the owner can act on: the one route, and a body to paste with this account's ID.
    expect(screen.getByTestId('no-organization-route').textContent).toMatch(/POST \/api\/tenants\/\{organization id\}\/members/)
    expect(JSON.parse(screen.getByTestId('no-organization-request').textContent ?? '')).toEqual({ subject: 'ana', role: 'MEMBER' })
  })

  it('says where the owner finds the two things the route needs: the organization ID, and a signed-in bearer (C6 round 2)', async () => {
    page()
    const steps = screen.getByRole('region', { name: 'To get in' })
    // Account › Organization is the page that shows the owner their organization ID, copyably.
    expect(steps.textContent).toMatch(/organization ID is on[\s\S]{0,20}Account › Organization/)
    // The bearer: the standalone guide's aran-cli recipe, as a link a person can follow.
    const recipe = within(steps).getByRole('link', { name: /token|bearer|aran-cli/i })
    expect(recipe).toHaveAttribute('href', expect.stringMatching(/\/docs\/run\/standalone#the-auth-same-origin-proxy$/))
    expect(recipe).toHaveAttribute('target', '_blank')
    expect(recipe).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('carries the account ID it is given, not a placeholder', async () => {
    render(<NoOrganization email="b@example.org" displayName="B" subject="9f2c-keycloak-subject" />)
    expect(screen.getByTestId('no-organization-subject').textContent).toBe('9f2c-keycloak-subject')
    expect(JSON.parse(screen.getByTestId('no-organization-request').textContent ?? '').subject).toBe('9f2c-keycloak-subject')
  })

  it('signs out through the identity provider', async () => {
    const user = userEvent.setup()
    page()
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('Check again says when nothing has changed — with the time, as a status, focus kept on the button', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(ANA)))
    const user = userEvent.setup()
    page()
    const check = screen.getByTestId('no-organization-check')
    await user.click(check)
    const status = await screen.findByText(/still not a member of any organization/)
    expect(status).toHaveAttribute('role', 'status')
    expect(status.textContent).toMatch(/^Checked at /)
    // Not disabled while it ran, so the keyboard user is where they were.
    expect(check).toHaveFocus()
    expect(check.textContent).toBe('Check again')
  })

  it('Check again says it could not check, instead of looking like "still none"', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json({ title: 'down', detail: 'The database is unavailable.' }, { status: 500 })))
    const user = userEvent.setup()
    page()
    await user.click(screen.getByTestId('no-organization-check'))
    const status = await screen.findByText(/Could not check at/)
    expect(status.textContent).toContain('The database is unavailable.')
    expect(status.textContent).not.toContain('still not a member')
  })

  it('Check again opens the workspace, without a sign-out, once the account has been added however it was', async () => {
    let answer: Me = ANA
    server.use(http.get('/api/me', () => HttpResponse.json(answer)))
    const user = userEvent.setup()
    page()
    await user.click(screen.getByTestId('no-organization-check'))
    await screen.findByText(/still not a member/)
    // The account is added (by the owner's API call); the same session reads it on the next look.
    answer = MEMBER_OF_ACME
    await user.click(screen.getByTestId('no-organization-check'))
    await waitFor(() => expect(useAuthStore.getState().tenants).toHaveLength(1))
    expect(useAuthStore.getState().activeTenant?.name).toBe('Acme')
    expect(signOut).not.toHaveBeenCalled()
  })

  it('axe finds nothing, and the whole page is reachable by Tab', async () => {
    const user = userEvent.setup()
    const { container } = page()
    expect(await axeViolations(container)).toEqual([])
    const reached: string[] = []
    for (let i = 0; i < 8; i++) {
      await user.tab()
      const focused = document.activeElement
      reached.push(focused?.getAttribute('data-testid') ?? focused?.getAttribute('aria-label') ?? focused?.tagName ?? '')
    }
    for (const stop of ['Copy your account ID', 'Copy your email address', 'Copy the request body', 'no-organization-check', 'no-organization-signout']) {
      expect(reached).toContain(stop)
    }
    expect(within(container).getAllByRole('main')).toHaveLength(1)
  })
})
