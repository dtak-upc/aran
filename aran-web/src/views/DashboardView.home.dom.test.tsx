import { beforeEach, describe, expect, it } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { activityPage } from '@/test/handlers'
import { summaryFixture } from '@/test/summary'
import { renderAt } from '@/test/routing'
import { useJobsStore } from '@/stores/jobsStore'
import useProjectsStore from '@/stores/projectsStore'
import type { ActivityLine, AttentionItem, DashboardSummary, Job, Project } from '@/services/types'
import { DashboardView } from './DashboardView'

/**
 * Home (UI Tier C5; audit J1-F2, J1-F11, J1-P9, J7-F10): what a returning person asks of the first
 * page — did anything break (Needs attention, each row linked to its fix), where am I in setting up
 * (the checklist), and what happened lately (Recent activity as sentences, with dates). Driven
 * through the DOM with MSW answering the real `api.ts`.
 */

const PROJECTS = [{ id: 'p1', name: 'papers', color: '#123456', status: 'ACTIVE', createdAt: '2026-09-01T10:00:00Z' }] as Project[]

const failedDataset: AttentionItem = {
  kind: 'DATASET_FAILED', subjectId: 'd1', subjectName: 'acm.csv', projectId: 'p1', projectName: 'papers',
  repositoryId: 'r1', detail: null, version: null,
}
const staleProduct: AttentionItem = {
  kind: 'PRODUCT_STALE', subjectId: 'x1', subjectName: 'Top venues', projectId: 'p1', projectName: 'papers',
  repositoryId: null, detail: null, version: null,
}
const draft: AttentionItem = {
  kind: 'SCHEMA_DRAFT', subjectId: null, subjectName: 'v3', projectId: 'p1', projectName: 'papers',
  repositoryId: null, detail: null, version: 3,
}

const line = (over: Partial<ActivityLine>): ActivityLine => ({
  id: 'e1', ts: new Date(Date.now() - 3 * 3600_000).toISOString(), actorId: 'u-alice', actorName: 'Alice Owner',
  action: 'schema.promoted', targetType: 'schema_version', targetId: 'v', targetLabel: 'v3', subjectUserId: null,
  subjectName: null, projectId: 'p1', projectName: 'papers', detail: { version: '3' }, ...over,
})

/** p1's schema versions as the summary reports them: each project numbers its own. */
const p1Schema = (active: number | null, draft: number | null) =>
  ({ projectSchemas: [{ projectId: 'p1', activeSchemaVersion: active, draftSchemaVersion: draft }] })

function renderHome() {
  return renderAt('/dashboard', [['*', <DashboardView />]])
}

function serve(summary: DashboardSummary, activity = activityPage([])) {
  server.use(
    http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
    http.get('/api/dashboard/summary', () => HttpResponse.json(summary)),
    http.get('/api/activity', () => HttpResponse.json(activity)),
  )
}

const job = (over: Partial<Job>): Job => ({
  id: 'j1', projectId: 'p1', jobType: 'dataset:refresh', status: 'FAILED', parameters: {}, progressStage: null,
  progressPercent: null, result: null, errorCode: null, errorMessage: 'the host refused the connection',
  createdBy: null, createdAt: new Date(Date.now() - 3600_000).toISOString(), startedAt: null,
  finishedAt: new Date(Date.now() - 3000_000).toISOString(),
  subject: { kind: 'dataset', id: 'd9', name: 'orders', repositoryId: 'r1' }, ...over,
})

beforeEach(() => {
  localStorage.clear()
  useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null, loadError: null, error: null })
  useJobsStore.setState({ jobs: {}, loadState: 'ready', loadError: null, dismissed: {} })
})

describe('Needs attention', () => {
  it('lists each waiting object with what is wrong, its project and a link to the fix — failures first', async () => {
    serve(summaryFixture({
      projects: 1, repositories: 1, datasets: 2, readyDatasets: 1, ...p1Schema(2, 3),
      attention: [failedDataset, staleProduct, draft], attentionTotal: 3,
    }))
    renderHome()

    const rows = await screen.findAllByTestId('needs-attention-row')
    expect(rows.map((r) => r.getAttribute('data-tone'))).toEqual(['error', 'warning', 'info'])
    expect(rows[0]).toHaveTextContent('Dataset acm.csv failed')
    expect(rows[0]).toHaveTextContent('papers')
    expect(within(rows[0]).getByRole('link', { name: 'Open the dataset' })).toHaveAttribute('href', '/datasets/d1')
    expect(within(rows[1]).getByRole('link', { name: 'Open the product to refresh it' })).toHaveAttribute('href', '/products?product=x1')
    expect(within(rows[2]).getByRole('link', { name: 'Open Alignments to promote v3' })).toHaveAttribute('href', '/alignments?stage=compile')
    expect(screen.getByTestId('needs-attention-count')).toHaveTextContent('3 items')
  })

  it('following a row makes its project the working one', async () => {
    const user = userEvent.setup()
    serve(summaryFixture({ projects: 1, datasets: 1, attention: [failedDataset], attentionTotal: 1 }))
    renderHome()

    await user.click(await screen.findByRole('link', { name: 'Open the dataset' }))

    expect(useProjectsStore.getState().activeProjectId).toBe('p1')
    expect(screen.getByTestId('address')).toHaveTextContent('/datasets/d1')
  })

  it('a job that failed is a row of its own, from the jobs this tab knows, with the reason', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    useJobsStore.setState({ jobs: { j1: job({}) } })
    renderHome()

    const row = await screen.findByTestId('needs-attention-row')
    expect(row).toHaveTextContent('Refresh failed for orders')
    expect(row).toHaveTextContent('the host refused the connection')
    expect(within(row).getByRole('link', { name: 'Open it' })).toHaveAttribute('href', '/datasets/d9')
  })

  it('a failure a person dismissed on the object\'s card, or a later success, takes the row away', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    useJobsStore.setState({ jobs: { j1: job({}) }, dismissed: { j1: true } })
    renderHome()

    expect(await screen.findByTestId('needs-attention-clear')).toBeInTheDocument()
    expect(screen.queryByTestId('needs-attention-row')).toBeNull()
  })

  it('says all is well only of a workspace whose counts and jobs were both read', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    renderHome()

    expect(await screen.findByTestId('needs-attention-clear')).toHaveTextContent('Nothing needs attention')
  })

  it('does not say it while the jobs list has not loaded — "no failures" would be a guess', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    useJobsStore.setState({ loadState: 'loading' })
    renderHome()

    await screen.findByText('1 ready')
    expect(screen.queryByTestId('needs-attention-clear')).toBeNull()
  })

  it('names a jobs list that could not be read instead of reporting a clear workspace', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    useJobsStore.setState({ loadState: 'error', loadError: 'jobs are down' })
    renderHome()

    const note = await screen.findByTestId('needs-attention-jobs-error')
    expect(note).toHaveTextContent("Couldn't check for failed jobs (jobs are down)")
    expect(screen.queryByTestId('needs-attention-clear')).toBeNull()
  })

  it('a jobs read that fails after Home rendered is said in a status region that was already there (review of C5)', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, readyDatasets: 1, ...p1Schema(2, null) }))
    useJobsStore.setState({ loadState: 'loading' })
    renderHome()
    await screen.findByText('1 ready')
    // Mounted empty, so the sentence that fills it later is announced (WCAG 4.1.3).
    const region = screen.getByTestId('needs-attention-jobs-error')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toBeEmptyDOMElement()

    act(() => useJobsStore.setState({ loadState: 'error', loadError: 'jobs are down' }))
    expect(screen.getByTestId('needs-attention-jobs-error')).toBe(region)
    expect(region).toHaveTextContent("Couldn't check for failed jobs (jobs are down)")
  })

  it('with rows listed, the note under them is a status region mounted before it speaks (review of C5)', async () => {
    serve(summaryFixture({ projects: 1, datasets: 1, attention: [failedDataset], attentionTotal: 1 }))
    renderHome()
    await screen.findByTestId('needs-attention-row')
    const note = screen.getByTestId('needs-attention-note')
    expect(note).toHaveAttribute('role', 'status')
    expect(note).toBeEmptyDOMElement()

    act(() => useJobsStore.setState({ loadState: 'error', loadError: 'jobs are down' }))
    expect(screen.getByTestId('needs-attention-note')).toBe(note)
    expect(note).toHaveTextContent('Failed jobs could not be checked (jobs are down).')
  })

  it('says how many items the server left out when its list was cut', async () => {
    serve(summaryFixture({ projects: 1, datasets: 30, attention: [failedDataset], attentionTotal: 25 }))
    renderHome()

    expect(await screen.findByTestId('needs-attention-count')).toHaveTextContent('25 items')
    expect(screen.getByTestId('needs-attention-note')).toHaveTextContent('24 more not shown')
  })

  it('an empty install has nothing to report and says nothing', async () => {
    serve(summaryFixture({}))
    renderHome()

    await screen.findByTestId('dashboard-getting-started')
    expect(screen.queryByTestId('needs-attention')).toBeNull()
    expect(screen.queryByTestId('needs-attention-clear')).toBeNull()
  })
})

describe('Recent projects', () => {
  it('says the day a project was created — the full date, never a bare time of day (D3, J8-F19)', async () => {
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }))
    renderHome()

    expect(await screen.findByText('1 Sep 2026')).toBeInTheDocument()
  })
})

describe('Recent activity', () => {
  it('reads as sentences with who did what and when — not an action id and a truncated target', async () => {
    serve(
      summaryFixture({ projects: 1, ...p1Schema(2, null) }),
      activityPage([line({}), line({ id: 'e2', action: 'project.created', targetType: 'project', targetLabel: 'papers', detail: {} })]),
    )
    renderHome()

    const lines = await screen.findAllByTestId('dashboard-activity-line')
    expect(lines[0]).toHaveTextContent('Alice Owner promoted schema version v3 in the project papers')
    expect(lines[0]).toHaveTextContent('3 h ago')
    expect(lines[1]).toHaveTextContent('Alice Owner created the project papers')
    expect(screen.getByTestId('dashboard-activity-list')).not.toHaveTextContent('project:')
    expect(lines[0].querySelector('time')).toHaveAttribute('datetime')
  })

  it('an age carries its absolute time on hover — the zone stated, UTC quoted (D3, J8-F19)', async () => {
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }), activityPage([line({ ts: '2026-09-30T14:02:11Z' })]))
    renderHome()

    const time = (await screen.findAllByTestId('dashboard-activity-line'))[0].querySelector('time')
    // The test run is pinned to UTC (src/test/globalSetup.ts), so the reader's zone and UTC coincide.
    expect(time).toHaveAttribute('title', '2026-09-30 14:02:11 UTC')
  })

  it('links to the full Activity page', async () => {
    const user = userEvent.setup()
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }), activityPage([line({})]))
    renderHome()

    await user.click(await screen.findByTestId('dashboard-activity-all'))

    expect(screen.getByTestId('address')).toHaveTextContent('/activity')
  })

  it('tells a member it is only their projects', async () => {
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }), activityPage([line({})], { scope: 'PROJECTS' }))
    renderHome()

    await screen.findAllByTestId('dashboard-activity-line')
    expect(screen.getByText('Only the projects you belong to.')).toBeInTheDocument()
  })

  it('says it is loading before the log is read, never "nothing recorded"', async () => {
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }))
    server.use(http.get('/api/activity', async () => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return HttpResponse.json(activityPage([]))
    }))
    renderHome()

    expect(await screen.findByText('loading activity…')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-activity-empty')).toBeNull()
    expect(await screen.findByTestId('dashboard-activity-empty')).toHaveTextContent('Nothing has been recorded yet.')
  })

  it('a log that could not be read is a notice with Retry — its own, apart from the summary\'s', async () => {
    const user = userEvent.setup()
    let fail = true
    serve(summaryFixture({ projects: 1, ...p1Schema(2, null) }))
    server.use(http.get('/api/activity', () => (fail
      ? HttpResponse.json({ title: 'Bad Gateway', detail: 'the log is down' }, { status: 502 })
      : HttpResponse.json(activityPage([line({})])))))
    renderHome()

    const notice = await screen.findByTestId('dashboard-activity-error')
    expect(notice).toHaveTextContent('the log is down')
    expect(screen.queryByTestId('dashboard-activity-empty')).toBeNull()
    expect(screen.queryByText('loading activity…'), 'a failure is not "still loading"').toBeNull()
    // The tiles above it are the summary's and read fine.
    expect(screen.queryByTestId('dashboard-summary-error')).toBeNull()

    fail = false
    await user.click(within(notice).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('dashboard-activity-line')).toBeInTheDocument()
  })
})

describe('the setup checklist', () => {
  it('counts its steps from the server\'s numbers and opens each on the working project', async () => {
    const user = userEvent.setup()
    serve(summaryFixture({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 2, enrolledDatasets: 2 }))
    renderHome()

    await screen.findByText('step 5 of 8')
    await waitFor(() => expect(useProjectsStore.getState().status).toBe('ready'))

    await user.click(screen.getByRole('button', { name: 'Review alignments' }))

    // The first project is preselected when none was being worked in.
    expect(useProjectsStore.getState().activeProjectId).toBe('p1')
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments')
  })
})

describe('the schema numbers are the working project\'s', () => {
  const TWO = [...PROJECTS, { id: 'p2', name: 'finance', color: '#654321', status: 'ACTIVE', createdAt: '2026-09-02T10:00:00Z' }] as Project[]
  // finance has v7 promoted; papers has nothing promoted and v1 compiled.
  const SUMMARY = summaryFixture({
    projects: 2, repositories: 1, datasets: 2, readyDatasets: 2, enrolledDatasets: 2,
    projectSchemas: [
      { projectId: 'p1', activeSchemaVersion: null, draftSchemaVersion: 1 },
      { projectId: 'p2', activeSchemaVersion: 7, draftSchemaVersion: null },
    ],
  })
  const serveTwo = () => server.use(
    http.get('/api/projects', () => HttpResponse.json(TWO)),
    http.get('/api/dashboard/summary', () => HttpResponse.json(SUMMARY)),
    http.get('/api/activity', () => HttpResponse.json(activityPage([]))),
  )
  const schemaTile = () => screen.getByText('active schema').closest('div')!.parentElement!

  it('working in papers: the tile says none, and the checklist offers papers\' own draft — never finance\'s v7', async () => {
    serveTwo()
    useProjectsStore.setState({ activeProjectId: 'p1' })
    renderHome()

    expect(await screen.findByText('Promote v1')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-getting-started-note')).toBeNull()
    expect(schemaTile()).toHaveTextContent('none')
    expect(schemaTile()).not.toHaveTextContent('v7')
  })

  it('working in finance: the tile says v7, and the checklist is gone', async () => {
    serveTwo()
    useProjectsStore.setState({ activeProjectId: 'p2' })
    renderHome()

    await waitFor(() => expect(schemaTile()).toHaveTextContent('v7'))
    expect(schemaTile()).toHaveTextContent('promoted in finance')
    expect(screen.queryByTestId('dashboard-getting-started')).toBeNull()
  })

  it('with none chosen: the tile asks for a project and the checklist says why it cannot tell', async () => {
    serveTwo()
    renderHome()

    expect(await screen.findByTestId('dashboard-getting-started-note')).toHaveTextContent(
      'No project is chosen: each project has a schema of its own.')
    expect(schemaTile()).toHaveTextContent('choose a project')
    expect(schemaTile()).not.toHaveTextContent('v7')
  })

  it('Needs attention stays workspace-wide: its all-clear does not change with the working project', async () => {
    // Its rows come from every project the person reads, so whether it may say "nothing needs
    // attention" must not flip when someone chooses another project. Only the schema numbers here
    // make it calm: no dataset or repository is counted.
    const schemaOnly = summaryFixture({
      projects: 2,
      projectSchemas: [
        { projectId: 'p1', activeSchemaVersion: null, draftSchemaVersion: null },
        { projectId: 'p2', activeSchemaVersion: 7, draftSchemaVersion: null },
      ],
    })
    server.use(
      http.get('/api/projects', () => HttpResponse.json(TWO)),
      http.get('/api/dashboard/summary', () => HttpResponse.json(schemaOnly)),
      http.get('/api/activity', () => HttpResponse.json(activityPage([]))),
    )
    useProjectsStore.setState({ activeProjectId: 'p1' })
    renderHome()

    expect(await screen.findByTestId('needs-attention-clear')).toHaveTextContent('Nothing needs attention')
  })
})
