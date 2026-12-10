import { afterEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { topBarProbes } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { useAuthStore } from '@/stores/authStore'
import type { Me, TenantMembership } from '@/services/types'
import { licenseFixture } from '@/test/license'
import { AppLayout } from './AppLayout'
import { AdminLayout } from './AdminLayout'

/**
 * Both shells write, so both say the organization's licence standing before a write is refused
 * (UI audit J7-F12, D7). LicenseBanner's own tests render it alone; these render each shell, so a
 * shell that stops mounting it fails here (Tier D review: nothing checked that either did).
 */

const EXPIRED = licenseFixture({ mutationsAllowed: false, expiresAt: '2026-09-30T00:00:00Z' })

function signedIn() {
  useAuthStore.setState({
    me: { userId: 'u', displayName: 'Ada Lovelace', email: 'ada@example.com' } as Me,
    activeTenant: { tenantId: 't1', slug: 'acme', name: 'Acme', role: 'OWNER', joinedAt: '' } as TenantMembership,
  })
}

afterEach(() => {
  useAuthStore.setState({ me: null, activeTenant: null })
})

describe('the licence banner in each shell', () => {
  it('the workspace shell mounts it, above the page', async () => {
    signedIn()
    server.use(
      ...topBarProbes(),
      http.get('/api/tenants/t1/license', () => HttpResponse.json(EXPIRED)),
    )
    render(withQueryClient(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes><Route path="/dashboard" element={<AppLayout><p>home body</p></AppLayout>} /></Routes>
      </MemoryRouter>,
    ))

    const banner = await screen.findByTestId('license-read-only-banner')
    expect(screen.getByTestId('app-shell')).toContainElement(banner)
    expect(banner).toHaveTextContent('Your organization’s license expired on 2026-09-30 00:00 UTC.')
    // Outside the page's own content, so every route carries it.
    expect(screen.getByRole('main')).not.toContainElement(banner)
    // The top bar's probes have answered too, so no request outlives the test.
    await screen.findByRole('button', { name: 'System status: online' })
  })

  it('the administration shell mounts it, above the section', async () => {
    signedIn()
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(EXPIRED)))
    render(withQueryClient(
      <MemoryRouter initialEntries={['/admin/users']}>
        <AdminLayout><p>users section</p></AdminLayout>
      </MemoryRouter>,
    ))

    const banner = await screen.findByTestId('license-read-only-banner')
    const shell = screen.getByTestId('admin-shell')
    expect(shell).toContainElement(banner)
    expect(banner).toHaveTextContent('Aran is read-only until it is renewed')
    // An owner's way on is Administration › License.
    expect(within(banner).getByRole('link', { name: 'See the license' })).toHaveAttribute('href', '/admin/license')
    // The sidebar calls the tenant what every other screen does, and its people Members.
    const nav = screen.getByRole('navigation', { name: 'Administration' })
    expect(within(nav).getByText('Organization')).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Members' })).toHaveAttribute('href', '/admin/users')
  })
})
