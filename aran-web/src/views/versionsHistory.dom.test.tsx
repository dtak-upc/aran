import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { VersionsView } from './VersionsView'
import { useProjectsStore } from '@/stores/projectsStore'
import { DEMO_PROJECT_ID } from '@/services/demo/demoWorld'
import { useAuthStore } from '@/stores/authStore'
import { OWNER_OUTSIDE_REASON } from '@/lib/projectAccess'
import type { TenantMembership } from '@/services/types'

// The versions listed are one project's: the page reads the active project's.
beforeEach(() => {
  useProjectsStore.setState({ activeProjectId: DEMO_PROJECT_ID, status: 'idle', projects: [] })
  useAuthStore.setState({ activeTenant: null })
})
import type { SchemaVersion } from '@/services/types'

/**
 * The version history is the design system's Table: the server's order until a heading is
 * pressed, the arrow keys walking the checkboxes that pick a pair to compare, a picked row tinted to
 * its end, and the actions pinned at the right edge.
 */

const version = (n: number, status: string, createdAt: string, promotedAt: string | null): SchemaVersion => ({
  id: `v${n}`, projectId: 'pr1', versionNumber: n, status, createdAt, createdBy: 'u1', createdByName: 'Demo User', promotedAt, notes: null,
  canRollBack: status === 'HISTORICAL',
})

// Newest first, as the server lists them; v2 promoted after v3 was drafted, so promotion order differs.
const VERSIONS = [
  version(4, 'DRAFT', '2026-09-04T10:00:00Z', null),
  version(3, 'HISTORICAL', '2026-09-03T10:00:00Z', '2026-09-03T11:00:00Z'),
  version(2, 'ACTIVE', '2026-09-02T10:00:00Z', '2026-09-05T10:00:00Z'),
  version(1, 'HISTORICAL', '2026-09-01T10:00:00Z', '2026-09-01T11:00:00Z'),
]

function openHistory(path = '/versions') {
  server.use(http.get('/api/schema/versions', () => HttpResponse.json(VERSIONS)), demoWorld())
  renderAt(path, [['/versions', <VersionsView />]])
  return screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
}

const order = (table: HTMLElement) =>
  within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent)

describe('the version history on the shared Table', () => {
  it('keeps the server’s order until a heading is pressed, then sorts by version, creation or promotion', async () => {
    const user = userEvent.setup()
    const table = await openHistory()
    expect(order(table)).toEqual(['v4', 'v3', 'v2', 'v1'])
    await user.click(within(table).getByRole('button', { name: /version/ }))
    expect(within(table).getByRole('columnheader', { name: /version/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['v1', 'v2', 'v3', 'v4'])
    await user.click(within(table).getByRole('button', { name: /created/ }))
    await user.click(within(table).getByRole('button', { name: /created/ }))
    expect(order(table)).toEqual(['v4', 'v3', 'v2', 'v1'])
    // A draft, never promoted, sorts last whichever way.
    await user.click(within(table).getByRole('button', { name: /promoted/ }))
    await user.click(within(table).getByRole('button', { name: /promoted/ }))
    expect(order(table)).toEqual(['v2', 'v3', 'v1', 'v4'])
  })

  it('walks the compare checkboxes with the arrow keys, Home and End, from any control in a row', async () => {
    const user = userEvent.setup()
    const table = await openHistory()
    const pick = (n: number) => within(table).getByRole('checkbox', { name: `Select v${n} to compare` })
    // Marked, so a control added earlier in the row cannot move where the walk lands.
    expect(pick(4)).toHaveAttribute('data-row-primary')
    pick(4).focus()
    await user.keyboard('{ArrowDown}')
    expect(pick(3)).toHaveFocus()
    within(table).getByRole('button', { name: 'Restore v3' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(pick(2)).toHaveFocus()
    await user.keyboard('{End}')
    expect(pick(1)).toHaveFocus()
    await user.keyboard('{Home}')
    expect(pick(4)).toHaveFocus()
    // Space still ticks it: a pair picked is the comparison in the address, its rows marked older and newer.
    await user.keyboard(' ')
    // One pick has nothing to be older or newer than.
    expect(order(table)).toEqual(['v4 (selected)', 'v3', 'v2', 'v1'])
    pick(1).focus()
    await user.keyboard(' ')
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/compare=1\.\.4|compare=4\.\.1/))
    expect(order(table)).toEqual(['v4 (newer)', 'v3', 'v2', 'v1 (older)'])
  })

  it('tints a picked row to its end, under the pinned actions too', async () => {
    const table = await openHistory('/versions?compare=1..2')
    const rows = within(table).getAllByRole('row')
    expect(rows[3]).toHaveClass('bg-primary/5', '[&>td:last-child]:from-primary/5')
    expect(rows[1]).not.toHaveClass('bg-primary/5')
    expect(within(table).getByRole('columnheader', { name: 'actions' })).toHaveClass('sticky', 'right-0')
    expect(within(table).getByTestId('version-author-3')).toHaveTextContent('Demo User')
  })

  it('offers a rollback only where the server says it would accept one', async () => {
    server.use(http.get('/api/schema/versions', () => HttpResponse.json(
      VERSIONS.map((v) => (v.versionNumber === 1 ? { ...v, canRollBack: false } : v)))), demoWorld())
    renderAt('/versions', [['/versions', <VersionsView />]])
    const table = await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    expect(within(table).getByRole('button', { name: 'Restore v3' })).toBeInTheDocument()
    expect(within(table).queryByRole('button', { name: 'Roll back to v1' })).not.toBeInTheDocument()
  })

  it('disables the promote of a draft the server would refuse, and says why once per reason', async () => {
    const superseded = 'This draft was superseded by a newer compile of the same integration model, which returned its alignments to pending. Promote the newest draft, or rebuild.'
    const promotedAlready = 'This compile run cannot be promoted: it was already promoted.'
    server.use(http.get('/api/schema/versions', () => HttpResponse.json([
      { ...version(8, 'DRAFT', '2026-09-08T10:00:00Z', null), canPromote: true, promoteRefusal: null },
      { ...version(7, 'DRAFT', '2026-09-07T10:00:00Z', null), canPromote: false, promoteRefusal: superseded },
      { ...version(6, 'DRAFT', '2026-09-06T10:00:00Z', null), canPromote: false, promoteRefusal: superseded },
      { ...version(5, 'DRAFT', '2026-09-05T10:00:00Z', null), canPromote: false, promoteRefusal: promotedAlready },
      { ...VERSIONS[0], canPromote: false, promoteRefusal: superseded },
      ...VERSIONS.slice(1),
    ])), demoWorld())
    renderAt('/versions', [['/versions', <VersionsView />]])
    const table = await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    expect(within(table).getByRole('button', { name: 'Promote v8 (this project)' })).toBeEnabled()
    // Every rebuild leaves its replaced draft behind for good: the reason is said once, naming them all.
    const notes = screen.getAllByTestId('version-promote-refusal')
    expect(notes.map((n) => n.textContent)).toEqual([`v7, v6 and v4: ${superseded}`, `v5: ${promotedAlready}`])
    for (const n of [7, 6, 4]) {
      const refused = within(table).getByRole('button', { name: `Promote v${n} (this project)` })
      expect(refused).toBeDisabled()
      expect(refused).toHaveAccessibleDescription(`v7, v6 and v4: ${superseded}`)
    }
    expect(within(table).getByRole('button', { name: 'Promote v5 (this project)' })).toHaveAccessibleDescription(`v5: ${promotedAlready}`)
  })

  it('after a promote stays on the history and says the version is live, with where to query it', async () => {
    const user = userEvent.setup()
    let promoted = false
    server.use(
      http.get('/api/schema/versions', () => HttpResponse.json(promoted
        ? VERSIONS.map((v) => ({ ...v, status: v.versionNumber === 4 ? 'ACTIVE' : v.status === 'ACTIVE' ? 'HISTORICAL' : v.status }))
        : VERSIONS)),
      http.get('/api/schema/versions/v4/promote-impact', () => HttpResponse.json({
        versionId: 'v4', versionNumber: 4, activeVersionNumber: 2, canPromote: true, promoteRefusal: null, products: [], rules: [],
      })),
      http.post('/api/graph/promote/v4', () => {
        promoted = true
        return HttpResponse.json({ id: 'v4', versionNumber: 4, status: 'ACTIVE', notes: null })
      }),
      demoWorld(),
    )
    renderAt('/versions', [['/versions', <VersionsView />]])
    const table = await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    await user.click(within(table).getByRole('button', { name: 'Promote v4 (this project)' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Promote v4 (this project)' })
    const confirm = within(dialog).getByTestId('promote-confirm-confirm')
    await waitFor(() => expect(confirm).toBeEnabled())
    await user.click(confirm)
    expect(await screen.findByTestId('versions-action-status', {}, { timeout: 5000 }))
      .toHaveTextContent('v4 is live now. Every query in this project reads it.')
    expect(screen.getByRole('link', { name: 'Query it in the workbench' })).toHaveAttribute('href', '/oql')
    expect(screen.getByTestId('address')).toHaveTextContent('/versions')
  })

  it('says a promote or a rollback reaches this project only', async () => {
    const user = userEvent.setup()
    const table = await openHistory()
    expect(within(table).getByRole('button', { name: 'Promote v4 (this project)' })).toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: 'Roll back to v1' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Roll back to v1 (this project)?' })
    expect(dialog).toHaveTextContent('other projects are not affected')
  })

  it('calls going back to an older version a rollback, and going to a newer one a restore', async () => {
    const user = userEvent.setup()
    const table = await openHistory()
    // v2 is active: v1 is older, v3 newer (a rollback to v2 left it historical).
    expect(within(table).getByRole('button', { name: 'Roll back to v1' })).toHaveTextContent('Rollback')
    expect(within(table).getByRole('button', { name: 'Restore v3' })).toHaveTextContent('Restore')
    await user.click(within(table).getByRole('button', { name: 'Restore v3' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Restore v3 (this project)?' })
    expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeInTheDocument()
    expect(dialog.textContent).not.toMatch(/roll(ed)? ?back/i)
  })

  it('names the project in its read-only note, and sends an owner outside it to its members', async () => {
    server.use(http.get('/api/schema/versions', () => HttpResponse.json(VERSIONS)), demoWorld())
    useProjectsStore.setState({
      activeProjectId: DEMO_PROJECT_ID, status: 'ready',
      projects: [{ id: DEMO_PROJECT_ID, name: 'Bibliography', handle: 'bibliography', myRole: 'OWNER_NOT_MEMBER' }] as never,
    })
    useAuthStore.setState({ activeTenant: { tenantId: 't', slug: 'o', name: 'O', role: 'OWNER', joinedAt: '' } as TenantMembership })
    renderAt('/versions', [['/versions', <VersionsView />]])
    await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    const note = document.getElementById('versions-read-only')!
    expect(note).toHaveTextContent(`Bibliography: ${OWNER_OUTSIDE_REASON}`)
    expect(within(note).getByRole('link', { name: /^Open its members/ })).toHaveAttribute('href', `/projects?project=${DEMO_PROJECT_ID}`)
  })

  it('lists the active project\'s versions, and asks for no list without a project', async () => {
    const asked: Array<string | null> = []
    server.use(http.get('/api/schema/versions', ({ request }) => {
      asked.push(new URL(request.url).searchParams.get('projectId'))
      return HttpResponse.json(VERSIONS)
    }), demoWorld())
    renderAt('/versions', [['/versions', <VersionsView />]])
    await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    expect(asked).toEqual([DEMO_PROJECT_ID])
  })

  it('with no project chosen, reads the projects and lists the only one\'s versions', async () => {
    useProjectsStore.setState({ activeProjectId: null, status: 'idle', projects: [] })
    const asked: Array<string | null> = []
    server.use(
      http.get('/api/projects', () => HttpResponse.json([{ id: DEMO_PROJECT_ID, name: 'Demo' }])),
      http.get('/api/schema/versions', ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('projectId'))
        return HttpResponse.json(VERSIONS)
      }),
      demoWorld(),
    )
    renderAt('/versions', [['/versions', <VersionsView />]])
    await screen.findByRole('table', { name: 'This project’s schema versions' }, { timeout: 5000 })
    expect(asked).toEqual([DEMO_PROJECT_ID])
  })

  it('without a project, says each project has a schema of its own instead of listing one', async () => {
    // Two projects and neither chosen: nothing to pick for the caller.
    useProjectsStore.setState({ activeProjectId: null, status: 'ready', projects: [{ id: 'a' }, { id: 'b' }] as never })
    renderAt('/versions', [['/versions', <VersionsView />]])
    expect(await screen.findByTestId('versions-no-project')).toHaveTextContent('Choose a project: each project has a schema of its own.')
    expect(screen.queryByRole('table')).toBeNull()
  })
})
