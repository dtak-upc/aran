import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { useAuthStore } from '@/stores/authStore'
import type { DeploymentSettings, LicenseSummary, SystemStatus, TenantMembership } from '@/services/types'
import { licenseFixture } from '@/test/license'
import { AdminScreen } from './AdminView'

/**
 * Administration › License (UI audit J7-F12) and the Deployment block on System (J7-F15), D7:
 * what the licence permits, where its limits come from, what this deployment turns on — each read
 * on its own, each value beside the setting that decides it, nothing editable.
 */

// Held in a value: a literal `role` attribute reads to jsx-a11y as an ARIA role.
const OWNER = 'OWNER' as const

function license(overrides: Partial<LicenseSummary> = {}): LicenseSummary {
  return licenseFixture({
    mode: 'signed-token', maxUsers: 5, currentUsers: 5, maxProjects: 20, currentProjects: 3,
    maxStorageBytes: 10 * 1024 ** 3, storageBytesEstimate: 2 * 1024 ** 3, expiresAt: '2027-03-31T00:00:00Z',
    ...overrides,
  })
}

const settings = (overrides: Partial<DeploymentSettings> = {}): DeploymentSettings => ({
  licensingMode: { property: 'aran.licensing.mode', env: 'ARAN_LICENSING_MODE', value: 'unlimited' },
  cubes: { property: 'aran.cubes.enabled', env: 'ARAN_CUBES_ENABLED', value: false },
  singerTaps: { property: 'aran.singer.taps', env: null, value: [] },
  placement: { property: 'aran.query.placement.enabled', env: 'ARAN_PLACEMENT_ENABLED', value: true },
  placementLiveLambda: { property: 'aran.query.placement.live-lambda', env: 'ARAN_PLACEMENT_LIVE_LAMBDA', value: 25 },
  placementLocalLambda: { property: 'aran.query.placement.local-lambda', env: 'ARAN_PLACEMENT_LOCAL_LAMBDA', value: 1 },
  placementStaleGraceFactor: { property: 'aran.query.placement.stale-grace-factor', env: 'ARAN_PLACEMENT_STALE_GRACE_FACTOR', value: 2 },
  wrapperCacheMaxBytes: { property: 'aran.query.wrapper-cache.max-bytes', env: 'ARAN_WRAPPER_CACHE_MAX_BYTES', value: 1073741824 },
  ...overrides,
})

const system: SystemStatus = { version: '0.1.0', commit: 'abc1234', status: 'UP', components: [{ name: 'db', status: 'UP', details: {} }] }

function renderSection(section: 'license' | 'system') {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[`/admin/${section}`]}>
      <AdminScreen section={section} role={OWNER} />
    </MemoryRouter>,
  ))
}

beforeEach(() => {
  useAuthStore.setState({ activeTenant: { tenantId: 't1', slug: 't', name: 'T', role: 'OWNER', joinedAt: '' } as TenantMembership })
})

afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
})

describe('Administration › License (J7-F12)', () => {
  it('says what the licence permits and where it comes from, nearing limits marked, estimates called estimates', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(license())))
    renderSection('license')

    const panel = await screen.findByTestId('admin-license')
    expect(document.title).toBe('License · Administration · Aran')
    expect(within(panel).getByTestId('admin-license-status')).toHaveTextContent('Active')
    expect(panel).toHaveTextContent('2027-03-31 00:00 UTC')

    const source = within(panel).getByTestId('admin-license-source')
    expect(source).toHaveTextContent('Vendor-signed license token.')
    expect(source).toHaveTextContent('aran.licensing.mode = signed-token')
    expect(within(source).getByRole('link', { name: /License configuration/ }))
      .toHaveAttribute('href', expect.stringMatching(/\/docs\/run\/license-configuration$/))

    // The design system's Table, named by its caption (W4-18).
    expect(screen.getByRole('table', { name: 'What the license permits' })).toBe(screen.getByTestId('admin-license-limits'))
    const members = screen.getByTestId('admin-license-row-members')
    expect(members).toHaveTextContent('Members')
    // 5 of 5 is not "near": the server refuses the sixth (Tier D review).
    expect(members).toHaveTextContent('5 · at the limit: adding a member is refused')
    expect(members).not.toHaveTextContent('near the limit')
    expect(screen.getByTestId('admin-license-row-projects')).not.toHaveTextContent(/the limit/)
    expect(screen.getByTestId('admin-license-row-storage')).toHaveTextContent('≈ 2.0 GB')
    expect(screen.getByTestId('admin-license-row-storage')).toHaveTextContent('An estimate')
    expect(screen.getByTestId('admin-license-row-storage')).toHaveTextContent('10.0 GB')
    expect(screen.getByTestId('admin-license-row-egress')).toHaveTextContent('No ceiling')

    // A feature the plan lacks is listed as not included, not left out.
    expect(screen.getByTestId('admin-license-feature-AUDIT_LOG_EXPORT')).toHaveTextContent('audit log export')
    expect(screen.getByTestId('admin-license-feature-AUDIT_LOG_EXPORT')).toHaveTextContent('Not included')
    // Read-only: nothing on the page edits the licence.
    expect(within(panel).queryByRole('button')).toBeNull()
  })

  // Tier D review: a limit already reached read "near the limit" (near is ≥ 80 %). Each is now said
  // in the server's own terms: members, projects and storage refuse once use reaches the limit;
  // egress only once it is past it.
  it('a limit reached says so, and what is then refused; 80 % is near; egress is over only past it', async () => {
    const GB = 1024 ** 3
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(license({
      currentUsers: 4, maxUsers: 5, currentProjects: 20, maxProjects: 20,
      storageBytesEstimate: 10 * GB, maxStorageBytes: 10 * GB,
      egressBytesInWindow: 51 * GB, maxMonthlyEgressBytes: 50 * GB,
    }))))
    const view = renderSection('license')
    await screen.findByTestId('admin-license')

    expect(screen.getByTestId('admin-license-row-members')).toHaveTextContent('4 · near the limit')
    expect(screen.getByTestId('admin-license-row-members')).toHaveClass('is-near')
    expect(screen.getByTestId('admin-license-row-projects')).toHaveTextContent('20 · at the limit: creating a project is refused')
    expect(screen.getByTestId('admin-license-row-projects')).toHaveClass('is-at')
    expect(screen.getByTestId('admin-license-row-storage')).toHaveTextContent('at the limit: anything that adds data is refused')
    expect(screen.getByTestId('admin-license-row-egress')).toHaveTextContent('over the limit: exports and JDBC reads are refused')
    view.unmount()

    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(license({
      egressBytesInWindow: 50 * GB, maxMonthlyEgressBytes: 50 * GB,
    }))))
    renderSection('license')
    expect(await screen.findByTestId('admin-license-row-egress'))
      .toHaveTextContent('at the limit: the next export or JDBC read is the last one let through')
  })

  it('an expired licence says the organization is read-only, from when', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(
      license({ mutationsAllowed: false, expiresAt: '2026-09-30T00:00:00Z' }))))
    renderSection('license')

    expect(await screen.findByTestId('admin-license-status')).toHaveTextContent('Expired · read-only')
    expect(screen.getByTestId('admin-license-read-only')).toHaveTextContent('license expired on 2026-09-30 00:00 UTC')
  })

  it('a licence read that fails is said as a failure with Retry, never as an empty licence', async () => {
    const user = userEvent.setup()
    // The shell's licence banner reads the same route, so the failure lasts until the test ends it
    // rather than for a count of calls.
    let failing = true
    server.use(http.get('/api/tenants/t1/license', () => (failing
      ? HttpResponse.json({ title: 'Unexpected error', detail: 'boom', status: 500 }, { status: 500 })
      : HttpResponse.json(license({ mode: 'unlimited' })))))
    renderSection('license')

    const error = await screen.findByTestId('admin-section-error')
    expect(error).toHaveTextContent('Could not load the license.')
    failing = false
    await user.click(within(error).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('admin-license-source')).toHaveTextContent('Unlimited (self-hosted).')
  })

  it('the navigation offers License', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(license())))
    renderSection('license')
    const nav = screen.getByRole('navigation', { name: 'Administration' })
    expect(within(nav).getByRole('link', { name: 'License' })).toHaveAttribute('href', '/admin/license')
    await screen.findByTestId('admin-license')
  })
})

describe('System › Deployment (J7-F15)', () => {
  it('says what this deployment turns on, each value with its property, variable and docs', async () => {
    server.use(
      http.get('/api/tenant/admin/system', () => HttpResponse.json(system)),
      http.get('/api/tenant/admin/deployment', () => HttpResponse.json(settings())),
      http.get('/api/tenants/t1/license', () => HttpResponse.json(license())),
    )
    renderSection('system')

    await screen.findByTestId('admin-deployment-settings')
    // Headed and introduced in the reader's words: no internal audit id on the page (Tier D review).
    const block = screen.getByTestId('admin-deployment')
    expect(within(block).getByRole('heading', { level: 2, name: 'Deployment' })).toBeInTheDocument()
    expect(block).toHaveTextContent('What this deployment turns on. Each value is configuration fixed when Aran starts')
    expect(block).not.toHaveTextContent(/J7-F15|audit/)
    const cubes = screen.getByTestId('admin-deployment-cubes')
    expect(cubes).toHaveTextContent('Shape as cube')
    expect(cubes).toHaveTextContent('Off')
    expect(cubes).toHaveTextContent('aran.cubes.enabled = false · ARAN_CUBES_ENABLED')
    expect(within(cubes).getByRole('link', { name: 'Docs: Shape as cube (opens in a new tab)' }))
      .toHaveAttribute('href', expect.stringMatching(/configuration-reference#shape-as-cube$/))
    // WCAG 2.5.3 Label in Name: every Docs link's accessible name contains the word it shows.
    const docs = within(screen.getByTestId('admin-deployment-settings')).getAllByRole('link')
    expect(docs).toHaveLength(5)
    for (const link of docs) {
      expect(link).toHaveTextContent('Docs')
      expect(link.getAttribute('aria-label')).toMatch(/^Docs: /)
    }

    // The design system's Table (W4-18): named by its caption, its rows walked by their Docs links.
    expect(screen.getByRole('table', { name: 'What this deployment turns on' })).toBe(screen.getByTestId('admin-deployment-settings'))
    docs[0].focus()
    await userEvent.setup().keyboard('{ArrowDown}')
    expect(docs[1]).toHaveFocus()
    expect(docs[1]).toHaveAccessibleName('Docs: Shape as cube (opens in a new tab)')

    const taps = screen.getByTestId('admin-deployment-singer')
    expect(taps).toHaveTextContent('None configured')
    expect(taps).toHaveTextContent('aran.singer.taps = [] · configuration file only')

    const placement = screen.getByTestId('admin-deployment-placement')
    expect(placement).toHaveTextContent('On')
    expect(placement).toHaveTextContent('25 : 1')
    expect(placement).toHaveTextContent('not yet calibrated')
    expect(placement).toHaveTextContent('aran.query.placement.live-lambda = 25 · ARAN_PLACEMENT_LIVE_LAMBDA')

    expect(screen.getByTestId('admin-deployment-wrapper-cache')).toHaveTextContent('1.0 GB budget')
    expect(screen.getByTestId('admin-deployment-licensing')).toHaveTextContent('Unlimited (self-hosted)')
  })

  it('names the taps a deployment allows, and an off cache as off', async () => {
    server.use(
      http.get('/api/tenant/admin/system', () => HttpResponse.json(system)),
      http.get('/api/tenant/admin/deployment', () => HttpResponse.json(settings({
        cubes: { property: 'aran.cubes.enabled', env: 'ARAN_CUBES_ENABLED', value: true },
        singerTaps: { property: 'aran.singer.taps', env: null, value: [{ id: 'fx', label: 'Exchange Rates API' }] },
        wrapperCacheMaxBytes: { property: 'aran.query.wrapper-cache.max-bytes', env: 'ARAN_WRAPPER_CACHE_MAX_BYTES', value: 0 },
      }))),
      http.get('/api/tenants/t1/license', () => HttpResponse.json(license())),
    )
    renderSection('system')

    const taps = await screen.findByTestId('admin-deployment-singer')
    expect(taps).toHaveTextContent('1 configured')
    expect(taps).toHaveTextContent('Exchange Rates API')
    expect(screen.getByTestId('admin-deployment-cubes')).toHaveTextContent('On')
    expect(screen.getByTestId('admin-deployment-wrapper-cache')).toHaveTextContent('Off')
  })

  it('a failed deployment read is its own card; the health table still renders', async () => {
    server.use(
      http.get('/api/tenant/admin/system', () => HttpResponse.json(system)),
      http.get('/api/tenant/admin/deployment', () => HttpResponse.json(
        { title: 'Unexpected error', detail: 'boom', status: 500 }, { status: 500 })),
      http.get('/api/tenants/t1/license', () => HttpResponse.json(license())),
    )
    renderSection('system')

    const block = await screen.findByTestId('admin-deployment')
    expect(await within(block).findByTestId('admin-section-error')).toHaveTextContent('Could not load the deployment’s settings.')
    expect(screen.getByText('abc1234')).toBeInTheDocument()
  })
})
