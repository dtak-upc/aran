import { afterEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { createQueryClient } from '@/services/queryClient'
import { queryKeys } from '@/services/queryKeys'
import { useAuthStore } from '@/stores/authStore'
import type { TenantMembership } from '@/services/types'
import { licenseFixture } from '@/test/license'
import { TenantSelectView } from './TenantSelectView'

/**
 * The Organization page reads the licence through the shell's cached `useLicense`, and keeps the
 * three states its own effect used to render: the loading card while the first read is pending,
 * the licence whenever there is one — even beside a failed re-read — and the failure in the
 * refusal's own words.
 */

const TENANT: TenantMembership = { tenantId: 't1', slug: 't', name: 'UPC', role: 'OWNER', joinedAt: '' }

const LICENSE = licenseFixture()

function renderPage(client = createQueryClient()) {
  useAuthStore.setState({ tenants: [TENANT], activeTenantId: TENANT.tenantId })
  return render(withQueryClient(<MemoryRouter><TenantSelectView /></MemoryRouter>, client))
}

afterEach(() => {
  useAuthStore.setState({ tenants: [] })
})

describe('the Organization page\'s licence read', () => {
  it('says it is loading while the first read is pending', async () => {
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    server.use(http.get('/api/tenants/t1/license', async () => { await held; return HttpResponse.json(LICENSE) }))
    renderPage()

    expect(await screen.findByRole('status')).toHaveTextContent('Loading the license…')
    expect(screen.queryByText('License')).toBeNull()

    release()
    expect(await screen.findByText('License')).toBeInTheDocument()
    expect(screen.queryByText('Loading the license…')).toBeNull()
  })

  it('renders the licence it read', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(LICENSE)))
    renderPage()

    expect(await screen.findByText('License')).toBeInTheDocument()
    expect(screen.getByText('PRO')).toBeInTheDocument()
    expect(screen.getByText('Users')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a refused read is said in the refusal\'s own sentence', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(
      { title: 'License required', status: 402, detail: 'no license for tenant t1', errorCode: 'LICENSE_REQUIRED' },
      { status: 402, headers: { 'Content-Type': 'application/problem+json' } })))
    renderPage()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load license details: Your organization has no license on file, so Aran cannot make changes.')
    expect(screen.queryByText('License')).toBeNull()
  })

  it('a re-read that fails keeps the licence already read, with no failure beside it', async () => {
    let served = 0
    server.use(http.get('/api/tenants/t1/license', () => {
      served += 1
      return HttpResponse.json({ title: 'Unexpected error', detail: 'boom', status: 500 }, { status: 500 })
    }))
    const client = createQueryClient()
    client.setQueryData(queryKeys.license(TENANT.tenantId), LICENSE)
    renderPage(client)

    await waitFor(() => expect(served).toBe(1))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.getByText('License')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
