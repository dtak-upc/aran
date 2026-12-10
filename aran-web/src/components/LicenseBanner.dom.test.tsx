import { afterEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { useAuthStore } from '@/stores/authStore'
import type { LicenseSummary, TenantMembership } from '@/services/types'
import { licenseFixture } from '@/test/license'
import { LicenseBanner } from './LicenseBanner'

/**
 * UI audit J7-F12: "an expired licence fails writes one by one with no banner." The organization's
 * read-only state is said once, up front, to everyone whose writes it refuses; an expiry coming up
 * is said to the owners who can act on it.
 */

const DAY = 86_400_000

function signedIn(role: 'OWNER' | 'MEMBER') {
  useAuthStore.setState({ activeTenant: { tenantId: 't1', slug: 't', name: 'T', role, joinedAt: '' } as TenantMembership })
}

let served = 0

function renderBanner(answer: LicenseSummary | 'fail') {
  served = 0
  server.use(http.get('/api/tenants/t1/license', () => {
    served += 1
    return answer === 'fail'
      ? HttpResponse.json({ title: 'Unexpected error', detail: 'boom', status: 500 }, { status: 500 })
      : HttpResponse.json(answer)
  }))
  return render(withQueryClient(<MemoryRouter><LicenseBanner /></MemoryRouter>))
}

/** The read has been answered and the answer rendered — so an absence is a real one. */
async function answered() {
  await waitFor(() => expect(served).toBeGreaterThan(0))
  await new Promise((r) => setTimeout(r, 0))
}

afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
})

describe('the licence banner', () => {
  it('an expired licence: everyone is told the organization is read-only, and what still works', async () => {
    signedIn('MEMBER')
    renderBanner(licenseFixture({ mutationsAllowed: false, expiresAt: '2026-09-30T00:00:00Z' }))

    const banner = await screen.findByTestId('license-read-only-banner')
    expect(banner).toHaveAttribute('role', 'status')
    expect(banner).toHaveTextContent('Your organization’s license expired on 2026-09-30 00:00 UTC.')
    expect(banner).toHaveTextContent('reading, querying and exporting still work; creating, editing and deleting do not.')
    // A member's door is the Organization page; Administration is an owner's.
    expect(screen.getByRole('link', { name: 'See the license' })).toHaveAttribute('href', '/tenants')
  })

  it('a suspended licence says suspended, and an owner is sent to Administration › License', async () => {
    signedIn('OWNER')
    renderBanner(licenseFixture({ status: 'SUSPENDED', mutationsAllowed: false }))

    expect(await screen.findByTestId('license-read-only-banner')).toHaveTextContent('Your organization’s license is suspended.')
    expect(screen.getByRole('link', { name: 'See the license' })).toHaveAttribute('href', '/admin/license')
  })

  it('an expiry a week away warns the owner, and only the owner', async () => {
    const soon = new Date(Date.now() + 7 * DAY).toISOString()
    signedIn('OWNER')
    const owner = renderBanner(licenseFixture({ expiresAt: soon }))
    expect(await screen.findByTestId('license-expiring-banner')).toHaveTextContent('(in 7 days). After that Aran is read-only')
    owner.unmount()

    signedIn('MEMBER')
    renderBanner(licenseFixture({ expiresAt: soon }))
    await answered()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('an active licence, and a licence read that failed, say nothing', async () => {
    signedIn('OWNER')
    const active = renderBanner(licenseFixture())
    await answered()
    expect(screen.queryByRole('status')).toBeNull()
    active.unmount()

    renderBanner('fail')
    await answered()
    expect(screen.queryByRole('status')).toBeNull()
  })

  // Tier D review: with no licence on file the summary read is itself refused with 402
  // LICENSE_REQUIRED, so the banner — which only spoke of what it read — said nothing while every
  // write was refused: J7-F12's symptom through the third 402 kind.
  it('no licence on file: the summary read\'s own 402 is said to everyone, in the refusal\'s words', async () => {
    for (const role of ['MEMBER', 'OWNER'] as const) {
      signedIn(role)
      server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(
        { title: 'License required', status: 402, detail: 'no license for tenant t1', errorCode: 'LICENSE_REQUIRED' },
        { status: 402, headers: { 'Content-Type': 'application/problem+json' } })))
      const view = render(withQueryClient(<MemoryRouter><LicenseBanner /></MemoryRouter>))
      const banner = await screen.findByTestId('license-required-banner')
      expect(banner).toHaveAttribute('role', 'status')
      expect(banner).toHaveTextContent('Your organization has no license on file, so Aran cannot make changes. Whoever runs this deployment has to install one.')
      view.unmount()
    }
  })

  it('another 402 on the summary read is not mistaken for "no licence"', async () => {
    signedIn('OWNER')
    served = 0
    server.use(http.get('/api/tenants/t1/license', () => {
      served += 1
      return HttpResponse.json({ title: 'License limit exceeded', status: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED', limit: 'maxUsers', currentUsage: 5, maxAllowed: 5 }, { status: 402 })
    }))
    render(withQueryClient(<MemoryRouter><LicenseBanner /></MemoryRouter>))
    await answered()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('with no organization signed in it asks nothing at all', () => {
    // No handler is registered: a request would fail the test.
    render(<MemoryRouter><LicenseBanner /></MemoryRouter>)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
