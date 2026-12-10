import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { activityPage } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { deferred, slowBody } from '@/test/async'
import { useAuthStore } from '@/stores/authStore'
import useProjectsStore from '@/stores/projectsStore'
import type { ActivityLine, LicenseSummary, Project, TenantMember, TenantMembership } from '@/services/types'
import { licenseFixture } from '@/test/license'
import { ActivityFeed } from './ActivityFeed'

/**
 * The Activity feed (UI audit J7-F9, J7-F10, J1-F11) driven through the DOM with MSW answering the
 * real `api.ts`: what a line says, who sees which lines, what the filters ask the server, how the log
 * pages back, that a failed read is never an empty list, and the owner's export.
 */

const line = (over: Partial<ActivityLine>): ActivityLine => ({
  id: 'e1', ts: '2026-09-30T14:02:11Z', actorId: 'u-alice', actorName: 'Alice Owner', action: 'project.created',
  targetType: 'project', targetId: 'p1', targetLabel: 'papers', subjectUserId: null, subjectName: null,
  projectId: 'p1', projectName: 'papers', detail: {}, ...over,
})

const added = line({
  id: 'e2', action: 'tenant.member.added', targetType: 'tenant', targetLabel: null, projectId: null, projectName: null,
  subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'MEMBER' },
})
const promoted = line({
  id: 'e3', action: 'schema.promoted', targetType: 'schema_version', targetLabel: 'v3', detail: { version: '3' },
})

const members: TenantMember[] = [
  { userId: 'u-alice', email: 'a@example.org', displayName: 'Alice Owner', role: 'OWNER', joinedAt: '2026-01-01T00:00:00Z' },
  { userId: 'u-bo', email: 'b@example.org', displayName: 'Bo Member', role: 'MEMBER', joinedAt: '2026-01-02T00:00:00Z' },
]
const projects = [{ id: 'p1', name: 'papers', color: '#123456' }, { id: 'p2', name: 'finance', color: '#654321' }] as Project[]

const tenant = (role: 'OWNER' | 'MEMBER') => ({ tenantId: 't1', slug: 't', name: 'T', role, joinedAt: '' }) as TenantMembership

function renderFeed(path = '/activity') {
  return renderAt(path, [['*', <ActivityFeed />]])
}

/** Records every `/api/activity` request's query string and answers from `answer`. */
function activityHandler(answer: (query: URLSearchParams) => Response | Promise<Response>) {
  const queries: URLSearchParams[] = []
  server.use(http.get('/api/activity', ({ request }) => {
    const query = new URL(request.url).searchParams
    queries.push(query)
    return answer(query)
  }))
  return queries
}

const planWith = (features: LicenseSummary['features']) => licenseFixture({ currentProjects: 2, features })

beforeEach(() => {
  useAuthStore.setState({ activeTenant: tenant('OWNER') })
  useProjectsStore.setState({ projects, status: 'ready' } as never)
  server.use(
    http.get('/api/tenant/members', () => HttpResponse.json(members)),
    http.get('/api/tenants/t1/license', () => HttpResponse.json(planWith(['AUDIT_LOG_EXPORT']))),
  )
})

afterEach(() => {
  useAuthStore.setState({ activeTenant: null })
  vi.unstubAllGlobals()
})

describe('what a line says', () => {
  it('each line is a sentence naming who did what to whom; the action identifier is on hover, not in the text', async () => {
    activityHandler(() => HttpResponse.json(activityPage([promoted, added, line({})])))
    renderFeed()

    const rows = await screen.findAllByTestId('activity-row')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Alice Owner promoted schema version v3 in the project papers')
    expect(rows[0]).not.toHaveTextContent('schema.promoted')
    expect(rows[0].querySelector('[title="schema.promoted"]')).not.toBeNull()
    expect(rows[1]).toHaveTextContent('Alice Owner added Bo Member to the organization as a member')
    expect(rows[2]).toHaveTextContent('Alice Owner created the project papers')
  })

  it('a time is shown in the reader\'s zone, the zone is named, and the hover quotes UTC', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()

    const time = (await screen.findByTestId('activity-row')).querySelector('time')!
    expect(time).toHaveAttribute('datetime', '2026-09-30T14:02:11Z')
    expect(time).toHaveAttribute('title', '2026-09-30 14:02:11 UTC')
    // The test run's zone is UTC, so the sentence does not send the reader to hover for the same zone.
    expect(screen.getByTestId('activity-scope')).toHaveTextContent('Times are in UTC.')
    expect(screen.getByTestId('activity-scope')).not.toHaveTextContent('hover a time')
  })

  it('a search still finds a line by its action identifier', async () => {
    const user = userEvent.setup()
    activityHandler(() => HttpResponse.json(activityPage([promoted, added])))
    renderFeed()
    await screen.findAllByTestId('activity-row')

    await user.type(screen.getByRole('searchbox'), 'schema.promoted')

    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1))
  })

  it('names link to what they are about: the project, the schema version', async () => {
    activityHandler(() => HttpResponse.json(activityPage([promoted])))
    renderFeed()

    const row = await screen.findByTestId('activity-row')
    expect(within(row).getByRole('link', { name: 'v3' })).toHaveAttribute('href', '/versions')
    expect(within(row).getByRole('link', { name: 'papers' })).toHaveAttribute('href', '/projects?project=p1')
  })

  it('a gone person and a gone project are said in words, never as an id', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({
      action: 'project.member.removed', actorName: null, subjectName: null, subjectUserId: 'u-gone', projectName: null,
    })])))
    renderFeed()

    const row = await screen.findByTestId('activity-row')
    expect(row).toHaveTextContent('a former member removed a former member from the project a project that no longer exists')
    expect(row).not.toHaveTextContent('u-gone')
  })

  it('a project deleted since — named by the server from its creation line — is not a link (review of C5)', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({ projectId: 'p-gone', projectName: 'old papers', targetId: 'p-gone', targetLabel: 'old papers' })])))
    renderFeed()

    const row = await screen.findByTestId('activity-row')
    expect(row).toHaveTextContent('created the project old papers')
    expect(within(row).queryByRole('link', { name: 'old papers' })).toBeNull()
  })

  it('the actor is a link that filters to what they did', async () => {
    const user = userEvent.setup()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()

    await user.click(await screen.findByRole('link', { name: 'Alice Owner' }))

    expect(screen.getByTestId('address')).toHaveTextContent('?actor=u-alice')
  })
})

describe('who sees which lines (UI-OD11)', () => {
  it('an owner is told it is the whole organization; a member that it is their projects, and why owners see more', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({})], { scope: 'TENANT' })))
    const owner = renderFeed()
    await waitFor(() => expect(screen.getByTestId('activity-scope')).toHaveTextContent('Everything recorded in this organization'))
    owner.unmount()

    useAuthStore.setState({ activeTenant: tenant('MEMBER') })
    activityHandler(() => HttpResponse.json(activityPage([line({})], { scope: 'PROJECTS' })))
    renderFeed()
    await waitFor(() => expect(screen.getByTestId('activity-scope')).toHaveTextContent('the projects you belong to'))
    expect(screen.getByTestId('activity-scope')).toHaveTextContent('visible to organization owners')
  })

  it('a member with nothing in their projects is told that, not that nothing happened anywhere', async () => {
    useAuthStore.setState({ activeTenant: tenant('MEMBER') })
    activityHandler(() => HttpResponse.json(activityPage([], { scope: 'PROJECTS' })))
    renderFeed()

    expect(await screen.findByTestId('activity-empty')).toHaveTextContent('Nothing has been recorded in your projects yet.')
  })

  it('a member is not offered the kinds only owners can see; an owner is', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({})], { scope: 'TENANT' })))
    const owner = renderFeed()
    await screen.findByTestId('activity-row')
    const ownerKinds = within(screen.getByTestId('activity-filter-kind')).getAllByRole('option').map((o) => o.textContent)
    expect(ownerKinds).toEqual(expect.arrayContaining(['People and roles', 'API tokens']))
    owner.unmount()

    useAuthStore.setState({ activeTenant: tenant('MEMBER') })
    activityHandler(() => HttpResponse.json(activityPage([line({})], { scope: 'PROJECTS' })))
    renderFeed()
    await screen.findByTestId('activity-row')
    const memberKinds = within(screen.getByTestId('activity-filter-kind')).getAllByRole('option').map((o) => o.textContent)
    expect(memberKinds).not.toContain('People and roles')
    expect(memberKinds).not.toContain('API tokens')
    expect(memberKinds).toContain('Projects')
  })

  it('administration links in a sentence are offered to an owner only', async () => {
    activityHandler(() => HttpResponse.json(activityPage([added], { scope: 'TENANT' })))
    const owner = renderFeed()
    expect(await screen.findByRole('link', { name: 'Bo Member' })).toHaveAttribute('href', '/admin/users')
    owner.unmount()

    activityHandler(() => HttpResponse.json(activityPage([added], { scope: 'PROJECTS' })))
    renderFeed()
    await screen.findByTestId('activity-row')
    expect(screen.queryByRole('link', { name: 'Bo Member' })).toBeNull()
  })
})

describe('the filters ask the server, and live in the address', () => {
  it('kind, person, project and a date range reach the request as the exact filter they mean', async () => {
    const user = userEvent.setup()
    const queries = activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.selectOptions(screen.getByTestId('activity-filter-kind'), 'tokens')
    await waitFor(() => expect(queries.at(-1)?.getAll('action')).toEqual(['token.created', 'token.revoked']))
    await user.selectOptions(screen.getByTestId('activity-filter-person'), 'u-bo')
    await waitFor(() => expect(queries.at(-1)?.get('actorId')).toBe('u-bo'))
    await user.selectOptions(screen.getByTestId('activity-filter-project'), 'p2')
    await waitFor(() => expect(queries.at(-1)?.get('projectId')).toBe('p2'))
    await user.type(screen.getByTestId('activity-filter-from'), '2026-09-01')
    await user.type(screen.getByTestId('activity-filter-to'), '2026-09-30')

    await waitFor(() => {
      const last = queries.at(-1)!
      expect(last.get('from')).toBe(new Date(2026, 8, 1).toISOString())
      // The 30th is included whole: the server's bound is the start of the next day.
      expect(last.get('to')).toBe(new Date(2026, 9, 1).toISOString())
    })
    expect(screen.getByTestId('address')).toHaveTextContent('kind=tokens')
    expect(screen.getByTestId('address')).toHaveTextContent('actor=u-bo')
    expect(screen.getByTestId('address')).toHaveTextContent('project=p2')
  })

  it('opens already filtered from a link, and Clear filters takes them all off', async () => {
    const user = userEvent.setup()
    const queries = activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed('/activity?kind=schema&actor=u-alice')

    await screen.findByTestId('activity-row')
    expect(queries[0].getAll('action')).toEqual(['schema.promoted', 'schema.rolled_back'])
    expect(queries[0].get('actorId')).toBe('u-alice')
    expect(screen.getByTestId('activity-filter-kind')).toHaveValue('schema')

    await user.click(screen.getByTestId('activity-clear'))

    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/activity$/))
    await waitFor(() => expect(queries.at(-1)?.getAll('action')).toEqual([]))
    expect(queries.at(-1)?.get('actorId')).toBeNull()
    // The button went with the filters; focus is on the filter toolbar, never dropped (review of C5).
    expect(screen.queryByTestId('activity-clear')).toBeNull()
    expect(screen.getByTestId('activity-filter-kind')).toHaveFocus()
  })

  it('a person already chosen who has left is still offered, so the filter can be seen and removed', async () => {
    activityHandler(() => HttpResponse.json(activityPage([line({ actorId: 'u-gone', actorName: 'Gone Person' })])))
    renderFeed('/activity?actor=u-gone')

    await screen.findByTestId('activity-row')
    expect(within(screen.getByTestId('activity-filter-person')).getByRole('option', { name: 'Gone Person' })).toBeInTheDocument()
  })

  it('no events under a filter says so and offers to clear it — it does not say nothing was ever recorded', async () => {
    activityHandler(() => HttpResponse.json(activityPage([])))
    renderFeed('/activity?kind=tokens')

    const empty = await screen.findByTestId('activity-empty')
    expect(empty).toHaveTextContent('No events match these filters.')
    expect(within(empty).getByRole('button', { name: 'Clear filters' })).toBeInTheDocument()
  })
})

describe('paging back', () => {
  it('Load older asks for the next page with the cursor, appends it, and says when it has reached the end', async () => {
    const user = userEvent.setup()
    const queries = activityHandler((query) => (query.get('before')
      ? HttpResponse.json(activityPage([line({ id: 'old', ts: '2026-08-01T10:00:00Z' })]))
      : HttpResponse.json(activityPage([promoted], { hasMore: true, next: 'cursor-1' }))))
    renderFeed()

    expect(await screen.findAllByTestId('activity-row')).toHaveLength(1)
    expect(screen.getByTestId('activity-status')).toHaveTextContent('older ones are not loaded yet')

    await user.click(screen.getByTestId('activity-load-older'))

    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2))
    expect(queries.at(-1)?.get('before')).toBe('cursor-1')
    expect(screen.getByTestId('activity-status')).toHaveTextContent('that is every event under these filters')
    expect(screen.queryByTestId('activity-load-older')).toBeNull()
    // The button left with the last page; focus is on the line that says so, never dropped (review of C5).
    await waitFor(() => expect(screen.getByTestId('activity-status')).toHaveFocus())
  })

  it('an older page that fails keeps what was read and says so, with a way to try again', async () => {
    const user = userEvent.setup()
    let fail = true
    activityHandler((query) => (query.get('before')
      ? (fail
        ? HttpResponse.json({ title: 'Bad Gateway', detail: 'the log is down' }, { status: 502 })
        : HttpResponse.json(activityPage([line({ id: 'old' })])))
      : HttpResponse.json(activityPage([promoted], { hasMore: true, next: 'cursor-1' }))))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-load-older'))

    const notice = await screen.findByTestId('activity-older-error')
    expect(notice).toHaveTextContent('Couldn\'t load older events')
    expect(notice).toHaveTextContent('the log is down')
    expect(screen.getAllByTestId('activity-row')).toHaveLength(1)

    fail = false
    await user.click(within(notice).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2))
  })
})

describe('a failed read is never an empty list', () => {
  it('says it could not load the activity, with Retry — and never "Nothing has been recorded"', async () => {
    const user = userEvent.setup()
    let fail = true
    activityHandler(() => (fail
      ? HttpResponse.json({ title: 'Bad Gateway', detail: 'the registry is down' }, { status: 502 })
      : HttpResponse.json(activityPage([line({})]))))
    renderFeed()

    const notice = await screen.findByTestId('activity-error')
    expect(notice).toHaveTextContent('the registry is down')
    expect(screen.queryByText(/Nothing has been recorded/)).toBeNull()
    expect(screen.queryByTestId('activity-empty')).toBeNull()

    fail = false
    await user.click(within(notice).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('activity-row')).toBeInTheDocument()
    expect(screen.queryByTestId('activity-error')).toBeNull()
  })

  it('a refresh that fails keeps the lines on screen and says they are the last read', async () => {
    const user = userEvent.setup()
    let fail = false
    activityHandler(() => (fail
      ? HttpResponse.json({ title: 'Bad Gateway', detail: 'down' }, { status: 502 })
      : HttpResponse.json(activityPage([line({})]))))
    renderFeed()
    await screen.findByTestId('activity-row')

    fail = true
    await user.click(screen.getByTestId('activity-refresh'))

    expect(await screen.findByTestId('activity-refresh-error')).toHaveTextContent('Showing what was last read.')
    expect(screen.getAllByTestId('activity-row')).toHaveLength(1)
  })

  it('a list of people that cannot be read is named; the log itself still shows', async () => {
    server.use(http.get('/api/tenant/members', () => HttpResponse.json({ title: 'x', detail: 'no members' }, { status: 500 })))
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()

    expect(await screen.findByTestId('activity-people-error')).toHaveTextContent('could not be read')
    expect(screen.getByTestId('activity-row')).toBeInTheDocument()
  })
})

describe('the search box looks at what is loaded, and says so', () => {
  it('filters the loaded lines and counts them against what is loaded', async () => {
    const user = userEvent.setup()
    activityHandler(() => HttpResponse.json(activityPage([promoted, added], { hasMore: true, next: 'c' })))
    renderFeed()
    await screen.findAllByTestId('activity-row')

    await user.type(screen.getByTestId('activity-search'), 'bo member')

    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1))
    expect(screen.getByTestId('activity-status')).toHaveTextContent('1 of the 2 loaded events matches the search')
  })

  it('a search with no match says none of the loaded events do, and that older ones can be loaded to search further', async () => {
    const user = userEvent.setup()
    activityHandler(() => HttpResponse.json(activityPage([promoted], { hasMore: true, next: 'c' })))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.type(screen.getByTestId('activity-search'), 'zzzz')

    expect(await screen.findByTestId('activity-empty')).toHaveTextContent('None of the 1 loaded events match the search. Load older events to search further.')
  })
})

describe('the owner\'s export', () => {
  /** jsdom has no object URLs and does not navigate; the download is the anchor click. */
  function stubDownload() {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }))
    return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  }

  it('a member has no Export; an owner does', async () => {
    useAuthStore.setState({ activeTenant: tenant('MEMBER') })
    activityHandler(() => HttpResponse.json(activityPage([line({})], { scope: 'PROJECTS' })))
    const member = renderFeed()
    await screen.findByTestId('activity-row')
    expect(screen.queryByTestId('activity-export')).toBeNull()
    member.unmount()

    useAuthStore.setState({ activeTenant: tenant('OWNER') })
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()
    expect(await screen.findByTestId('activity-export')).toBeInTheDocument()
  })

  it('downloads the log under the current filters and says how many events the file holds', async () => {
    const user = userEvent.setup()
    const click = stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    let exported: URLSearchParams | null = null
    server.use(http.get('/api/activity/export', ({ request }) => {
      exported = new URL(request.url).searchParams
      return new HttpResponse('time_utc,action\r\n', {
        headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="aran-activity-2026-10-01.csv"', 'X-Aran-Row-Count': '12', 'X-Aran-Export-Truncated': 'false' },
      })
    }))
    renderFeed('/activity?kind=tokens&actor=u-bo')
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    expect(await screen.findByTestId('activity-export-done')).toHaveTextContent('Downloaded 12 events under these filters.')
    expect(click).toHaveBeenCalled()
    expect(exported!.getAll('action')).toEqual(['token.created', 'token.revoked'])
    expect(exported!.get('actorId')).toBe('u-bo')
  })

  // Tier D review: the activity export read `response.blob()` behind a spinner while every other
  // download showed the transfer bar — "one bar for every upload and download" was not true of it.
  it('shows the export\'s bytes as they arrive against the file\'s size, then the count (UI Tier D5)', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    const held = deferred()
    server.use(http.get('/api/activity/export', () => new HttpResponse(slowBody('ti', 'me\r\n', held.promise), {
      headers: { 'Content-Type': 'text/csv', 'Content-Length': '6', 'X-Aran-Row-Count': '0', 'X-Aran-Export-Truncated': 'false' },
    })))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    await waitFor(() => expect(screen.getByTestId('activity-export-progress-text')).toHaveTextContent('2 B of 6 B (33%)'))
    expect(screen.getByRole('progressbar', { name: 'Exporting the activity as CSV' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop download' })).toBeInTheDocument()
    held.resolve()
    expect(await screen.findByTestId('activity-export-done')).toHaveTextContent('Downloaded 0 events under these filters.')
    expect(screen.queryByTestId('activity-export-progress')).toBeNull()
  })

  it('Stop ends the wait: a note, not a failure, and focus back on Export (UI Tier D5)', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    server.use(http.get('/api/activity/export', async () => {
      await held
      return new HttpResponse('x', { headers: { 'Content-Type': 'text/csv' } })
    }))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))
    expect(await screen.findByTestId('activity-export-progress')).toHaveAttribute('data-phase', 'preparing')
    screen.getByRole('button', { name: 'Stop waiting' }).focus()
    await user.keyboard('{Enter}')

    const note = await screen.findByTestId('activity-export-stopped')
    expect(note).toHaveTextContent('Stopped waiting for the export — nothing was downloaded.')
    expect(note).toHaveAttribute('role', 'status')
    expect(screen.queryByTestId('activity-export-error')).toBeNull()
    expect(screen.queryByTestId('activity-export-progress')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('activity-export')).toHaveFocus())
    release()
  })

  it('with a search typed, says the file holds the filtered events and the search box does not apply to it (review of C5)', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({}), promoted])))
    server.use(http.get('/api/activity/export', () => new HttpResponse('time_utc,action\r\n', {
      headers: { 'Content-Type': 'text/csv', 'X-Aran-Row-Count': '2', 'X-Aran-Export-Truncated': 'false' },
    })))
    renderFeed('/activity?q=promoted')
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    expect(await screen.findByTestId('activity-export-done'))
      .toHaveTextContent('Downloaded 2 events under the filters above; the search box does not apply to the file.')
  })

  it('says when the file was cut at the cap, so it is never mistaken for the whole log', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    server.use(http.get('/api/activity/export', () => new HttpResponse('x', {
      headers: { 'Content-Type': 'text/csv', 'X-Aran-Row-Count': '10000', 'X-Aran-Export-Truncated': 'true' },
    })))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    expect(await screen.findByTestId('activity-export-done')).toHaveTextContent('Older ones were left out — narrow the dates to export them.')
  })

  it('a plan without the feature has the button disabled with the reason beside it, not a button that fails', async () => {
    server.use(http.get('/api/tenants/t1/license', () => HttpResponse.json(planWith([]))))
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    renderFeed()
    await screen.findByTestId('activity-row')

    await waitFor(() => expect(screen.getByTestId('activity-export')).toBeDisabled())
    // One sentence for this refusal, licenceRefusal's, wherever it is said (Tier D review).
    expect(screen.getByTestId('activity-export')).toHaveAccessibleDescription('Your organization’s license does not include audit log export.')
  })

  it('a refusal at the server (402) is said as the plan, with no Retry, and Export is then blocked (review of C5)', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    server.use(http.get('/api/activity/export', () => HttpResponse.json(
      { title: 'Payment Required', detail: "license limit 'feature.audit_log_export' exceeded: 0 / 0" }, { status: 402 })))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    const refusal = await screen.findByTestId('activity-export-error')
    expect(refusal).toHaveTextContent('Your organization’s license does not include audit log export.')
    expect(refusal).not.toHaveTextContent('Your plan')
    // Retrying a licence refusal cannot succeed.
    expect(within(refusal).queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByTestId('activity-export')).toBeDisabled()
    expect(screen.getByTestId('activity-export')).toHaveAccessibleDescription('Your organization’s license does not include audit log export.')
  })

  it('a refusal with the server\'s fields reads as the same licence sentence, on the error and on the button (Tier D review)', async () => {
    const user = userEvent.setup()
    stubDownload()
    activityHandler(() => HttpResponse.json(activityPage([line({})])))
    server.use(http.get('/api/activity/export', () => HttpResponse.json(
      { title: 'License limit exceeded', status: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED', limit: 'feature.audit_log_export', currentUsage: 0, maxAllowed: 0,
        detail: "license limit 'feature.audit_log_export' exceeded: 0 / 0" },
      { status: 402 })))
    renderFeed()
    await screen.findByTestId('activity-row')

    await user.click(screen.getByTestId('activity-export'))

    const refusal = await screen.findByTestId('activity-export-error')
    expect(refusal).toHaveTextContent('Your organization’s license does not include audit log export.')
    expect(within(refusal).queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByTestId('activity-export')).toHaveAccessibleDescription('Your organization’s license does not include audit log export.')
  })
})
