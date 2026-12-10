import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { licenseFixture } from '@/test/license'
import { useAuthStore } from '@/stores/authStore'
import type {
  AdminTokenSummary, MemberUsage, StorageReport, SystemStatus, TenantMembership, TenantOverview,
} from '@/services/types'
import { AdminScreen } from './AdminView'

/**
 * Administration's Usage, Storage, Credentials and System lists on the design system's Table
 * (W4-18): each keeps its order, its sort and its row states, and the Table adds the arrow keys.
 * The order stays useAdminTable's (J7-F17): a date or a figure sorts newest or largest first on its
 * first press, a name collates by locale, and the unattributed usage row stays last.
 */

// Held in a value: a literal `role` attribute reads to jsx-a11y as an ARIA role.
const OWNER = 'OWNER' as const

const member = (over: Partial<MemberUsage>): MemberUsage => ({
  userId: 'u', displayName: 'x', email: 'x@upc.edu', role: 'MEMBER', lastSeenAt: null,
  events: 0, rows: 0, bytesIn: 0, bytesOut: 0, p95DurationMs: null, ...over,
})

const OVERVIEW: TenantOverview = {
  tenantSlug: 't', tenantName: 'T', since: '2026-09-09T00:00:00Z', memberCount: 4, activeTokenCount: 2,
  totalEvents: 0, totalRows: 0, totalBytesIn: 0, totalBytesOut: 0, totalBytesStored: 0,
  members: [
    // The unattributed row, first on the wire and the busiest: still listed last.
    member({ userId: null, displayName: 'Unattributed', email: '', role: null, events: 900 }),
    member({ userId: 'u-bru', displayName: 'Bru', events: 10, lastSeenAt: '2026-10-01T09:00:00Z' }),
    member({ userId: 'u-angels', displayName: 'Àngels', events: 30, lastSeenAt: null }),
    member({ userId: 'u-carla', displayName: 'Carla', role: 'OWNER', events: 20, lastSeenAt: '2026-10-08T09:00:00Z' }),
  ],
}

const token = (over: Partial<AdminTokenSummary>): AdminTokenSummary => ({
  id: 'tok', userId: 'u-bru', ownerName: 'Bru', name: 'token', prefix: 'aran_pat_0000', scope: 'READ',
  lastUsedAt: null, expiresAt: null, revoked: false, createdAt: '2026-09-01T00:00:00Z', status: 'active', ...over,
})

const TOKENS: AdminTokenSummary[] = [
  token({ id: 't1', name: 'nightly', lastUsedAt: '2026-10-08T00:00:00Z' }),
  token({ id: 't2', name: 'old notebook', lastUsedAt: '2026-10-07T00:00:00Z', status: 'revoked', revoked: true }),
  token({ id: 't3', name: 'dashboard', ownerName: 'Carla', userId: 'u-carla', lastUsedAt: '2026-10-06T00:00:00Z', scope: 'FULL' }),
]

const STORAGE: StorageReport = {
  snapshotCount: 3, logicalBytes: 600, physicalBytes: 500, oldestSnapshotAt: null, newestSnapshotAt: null,
  datasets: [
    { datasetId: 'd-alpha', snapshotCount: 3, logicalBytes: 100 },
    { datasetId: 'd-zulu', snapshotCount: 1, logicalBytes: 400 },
    { datasetId: 'd-mid', snapshotCount: 2, logicalBytes: 200 },
  ],
  baselinePhysicalBytes: null, baselineMeasuredAt: null, datasetsTruncated: false,
  unreferenced: { known: true, complete: true, snapshots: 0, bytes: 0, scanned: 3 },
}

const SYSTEM: SystemStatus = {
  version: '0.1.0', commit: 'abc1234', status: 'DOWN',
  components: [
    { name: 'lake', status: 'DOWN', details: { error: 'ConnectException' } },
    { name: 'db', status: 'UP', details: {} },
  ],
}

function renderSection(section: 'usage' | 'storage' | 'credentials' | 'system') {
  server.use(
    http.get('/api/tenants/t1/license', () => HttpResponse.json(licenseFixture())),
    http.get('/api/tenant/admin/overview', () => HttpResponse.json(OVERVIEW)),
    http.get('/api/tenant/admin/storage', () => HttpResponse.json(STORAGE)),
    http.get('/api/tenant/admin/tokens', () => HttpResponse.json(TOKENS)),
    http.get('/api/tenant/admin/system', () => HttpResponse.json(SYSTEM)),
    http.get('/api/tenant/admin/deployment', () => HttpResponse.json(
      { title: 'Unexpected error', detail: 'not under test', status: 500 }, { status: 500 })),
  )
  return render(withQueryClient(
    <MemoryRouter initialEntries={[`/admin/${section}`]}>
      <AdminScreen section={section} role={OWNER} />
    </MemoryRouter>,
  ))
}

/** The first cell's lines of each body row, in the order shown. */
const firstCells = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)

beforeEach(() => {
  useAuthStore.setState({ activeTenant: { tenantId: 't1', slug: 't', name: 'T', role: 'OWNER', joinedAt: '' } as TenantMembership })
})

afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
})

describe('Usage on the shared Table', () => {
  it('lists the busiest first, the unattributed row last, and says so on the Operations heading', async () => {
    renderSection('usage')
    const table = await screen.findByRole('table', { name: 'What each member has consumed' })
    expect(firstCells(table)).toEqual(['Àngelsx@upc.eduTokens', 'Carlax@upc.eduTokens', 'Brux@upc.eduTokens', 'Unattributed'])
    expect(within(table).getByRole('columnheader', { name: /Operations/ })).toHaveAttribute('aria-sort', 'descending')
    expect(within(table).getAllByRole('row').at(-1)).toHaveClass('is-system')
  })

  it('sorts a date newest first on its first press, never-seen last both ways, and the unattributed row stays last', async () => {
    const user = userEvent.setup()
    renderSection('usage')
    const table = await screen.findByRole('table', { name: 'What each member has consumed' })
    const lastSeen = within(table).getByRole('columnheader', { name: /Last seen/ })

    await user.click(within(lastSeen).getByRole('button'))
    expect(lastSeen).toHaveAttribute('aria-sort', 'descending')
    expect(firstCells(table)).toEqual(['Carlax@upc.eduTokens', 'Brux@upc.eduTokens', 'Àngelsx@upc.eduTokens', 'Unattributed'])

    await user.click(within(lastSeen).getByRole('button'))
    expect(lastSeen).toHaveAttribute('aria-sort', 'ascending')
    expect(firstCells(table)).toEqual(['Brux@upc.eduTokens', 'Carlax@upc.eduTokens', 'Àngelsx@upc.eduTokens', 'Unattributed'])
  })

  it('collates names by locale: an accented name sorts among its letter, not after z', async () => {
    const user = userEvent.setup()
    renderSection('usage')
    const table = await screen.findByRole('table', { name: 'What each member has consumed' })
    await user.click(within(table).getByRole('button', { name: /Member/ }))
    expect(within(table).getByRole('columnheader', { name: /Member/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(firstCells(table)).toEqual(['Àngelsx@upc.eduTokens', 'Brux@upc.eduTokens', 'Carlax@upc.eduTokens', 'Unattributed'])
  })

  it('wraps a member\'s name and email inside the Member cell instead of widening the table, as before the Table', async () => {
    renderSection('usage')
    const table = await screen.findByRole('table', { name: 'What each member has consumed' })
    const name = within(table).getByRole('link', { name: 'Carla' }).closest('td')!
    expect(name).toHaveClass('whitespace-normal')
    // A figure stays on one line: it is the name that gives way.
    expect(within(name.closest('tr')!).getAllByRole('cell')[3]).toHaveClass('whitespace-nowrap')
  })

  it('walks the members\' links with the arrow keys, passing the unattributed row, which has none', async () => {
    const user = userEvent.setup()
    renderSection('usage')
    const table = await screen.findByRole('table', { name: 'What each member has consumed' })
    const link = (name: string) => within(table).getByRole('link', { name })
    link('Àngels').focus()
    await user.keyboard('{ArrowDown}')
    expect(link('Carla')).toHaveFocus()
    await user.keyboard('{End}')
    expect(link('Bru')).toHaveFocus()
    // A name opens what the person did; their credentials are a link of their own, named as such.
    expect(link('Bru')).toHaveAttribute('href', '/admin/activity?actor=u-bru')
    expect(link('Tokens of Bru')).toHaveAttribute('href', '/admin/credentials?user=u-bru')
  })
})

describe('Storage on the shared Table', () => {
  it('lists the largest first, and sorts a name A to Z and a count largest first on a first press', async () => {
    const user = userEvent.setup()
    renderSection('storage')
    const table = await screen.findByRole('table', { name: 'What each dataset holds' })
    expect(firstCells(table)).toEqual(['d-zulu', 'd-mid', 'd-alpha'])
    expect(within(table).getByRole('columnheader', { name: /Size/ })).toHaveAttribute('aria-sort', 'descending')
    await user.click(within(table).getByRole('button', { name: /Dataset/ }))
    expect(within(table).getByRole('columnheader', { name: /Dataset/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(firstCells(table)).toEqual(['d-alpha', 'd-mid', 'd-zulu'])
    await user.click(within(table).getByRole('button', { name: /Snapshots/ }))
    expect(within(table).getByRole('columnheader', { name: /Snapshots/ })).toHaveAttribute('aria-sort', 'descending')
    expect(firstCells(table)).toEqual(['d-alpha', 'd-mid', 'd-zulu'])
  })

  it('says why it is empty when a search matches nothing', async () => {
    const user = userEvent.setup()
    renderSection('storage')
    const table = await screen.findByRole('table', { name: 'What each dataset holds' })
    await user.type(screen.getByRole('searchbox', { name: 'Search dataset id' }), 'nothing-like-it')
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(table).toHaveTextContent('No datasets match.')
  })
})

describe('Credentials on the shared Table', () => {
  it('keeps each token\'s testid and a dead token\'s dimmed row, last used first', async () => {
    renderSection('credentials')
    const table = await screen.findByRole('table', { name: 'Every API token in this organization' })
    expect(within(table).getAllByTestId(/^admin-token-/).map((r) => r.dataset.testid))
      .toEqual(['admin-token-t1', 'admin-token-t2', 'admin-token-t3'])
    expect(screen.getByTestId('admin-token-t2')).toHaveClass('is-revoked')
    expect(screen.getByTestId('admin-token-t1')).not.toHaveClass('is-revoked')
    expect(within(table).getByRole('columnheader', { name: /Last used/ })).toHaveAttribute('aria-sort', 'descending')
    // The scope as the token dialog's choice names it, not the wire's READ and FULL.
    expect(screen.getByTestId('admin-token-t1')).toHaveTextContent('Read only')
    expect(screen.getByTestId('admin-token-t3')).toHaveTextContent('Full access')
  })

  it('walks the Revoke buttons with the arrow keys, passing a revoked token, which has none', async () => {
    const user = userEvent.setup()
    renderSection('credentials')
    await screen.findByRole('table', { name: 'Every API token in this organization' })
    const revoke = (name: string, owner: string) => screen.getByRole('button', { name: `Revoke token ${name} held by ${owner}` })
    revoke('nightly', 'Bru').focus()
    await user.keyboard('{ArrowDown}')
    expect(revoke('dashboard', 'Carla')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(revoke('nightly', 'Bru')).toHaveFocus()
  })

  it('opens the revoke confirmation from a row\'s Revoke', async () => {
    const user = userEvent.setup()
    renderSection('credentials')
    await screen.findByRole('table', { name: 'Every API token in this organization' })
    await user.click(screen.getByRole('button', { name: 'Revoke token dashboard held by Carla' }))
    expect(await screen.findByTestId('admin-token-revoke')).toHaveTextContent('Revoke “dashboard”?')
  })
})

describe('System on the shared Table', () => {
  it('keeps the server\'s order, not-UP first, and tints a component that is down', async () => {
    renderSection('system')
    const table = await screen.findByRole('table', { name: 'The services this deployment depends on' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell')[1].textContent)).toEqual(['DOWN', 'UP'])
    expect(rows[0]).toHaveClass('is-degraded')
    expect(rows[1]).not.toHaveClass('is-degraded')
    // Nothing here sorts: the order is the point.
    expect(within(table).queryByRole('button')).toBeNull()
  })

  it('wraps a component\'s detail inside its cell instead of widening the table, as before the Table', async () => {
    renderSection('system')
    const table = await screen.findByRole('table', { name: 'The services this deployment depends on' })
    const detail = within(table).getByText('error=ConnectException').closest('td')!
    expect(detail).toHaveClass('whitespace-normal')
    expect(within(table).getByText('lake').closest('td')).toHaveClass('whitespace-nowrap')
  })
})
