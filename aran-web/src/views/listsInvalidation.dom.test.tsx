import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { VersionsView } from './VersionsView'
import { DashboardView } from './DashboardView'
import { QueryProvider } from '@/components/QueryProvider'
import { createQueryClient } from '@/services/queryClient'
import { api } from '@/services/api'
import { server } from '@/test/server'
import { summaryFixture } from '@/test/summary'
import { emptyActivity } from '@/test/handlers'
import { formatAsOf } from '@/lib/format'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import type { DashboardSummary, Job, SchemaVersion } from '@/services/types'

/**
 * UI Tier C7's invalidation, seen from the views that list what changed: an open page re-reads
 * when something elsewhere moves it — a promote made from another view, a job that ends — rather
 * than showing the old answer until the next visit.
 */

const version = (n: number, status: string): SchemaVersion => ({
  id: `v${n}`, projectId: 'pr1', versionNumber: n, status, createdAt: '2026-09-30T10:00:00Z', createdBy: null,
  promotedAt: status === 'ACTIVE' ? '2026-09-30T10:05:00Z' : null, notes: null, canRollBack: false,
})

const mounted = (ui: React.ReactNode) => render(
  <QueryProvider client={createQueryClient()} channel={null}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryProvider>,
)

beforeEach(() => {
  useJobsStore.setState({ jobs: {} })
  useProjectsStore.setState({ projects: [], status: 'idle', loadError: null, error: null, activeProjectId: 'p1' })
})

describe('an open view re-reads what changed elsewhere (UI Tier C7)', () => {
  it('Schema versions: a promote made from another view moves the ACTIVE badge without a reload', async () => {
    let versions = [version(2, 'DRAFT'), version(1, 'ACTIVE')]
    server.use(
      http.get('/api/schema/versions', () => HttpResponse.json(versions)),
      http.post('/api/projects/p1/model/runs/run-2/promote', () => {
        versions = [version(2, 'ACTIVE'), version(1, 'HISTORICAL')]
        return HttpResponse.json({ versionId: 'v2', versionNumber: 2 })
      }),
    )
    mounted(<VersionsView />)
    await waitFor(() => expect(screen.getAllByTestId('version-status-badge').map((b) => b.textContent))
      .toEqual(['DRAFT', 'ACTIVE']))

    // What Alignments' promote calls; the page above it is not the one that made it.
    await api.promoteModelRun('p1', 'run-2')

    await waitFor(() => expect(screen.getAllByTestId('version-status-badge').map((b) => b.textContent))
      .toEqual(['ACTIVE', 'HISTORICAL']))
    expect(screen.queryByText('loading…'), 'the re-read keeps the table on screen').not.toBeInTheDocument()
  })

  it('Dashboard: a bootstrap that ends moves the ready count', async () => {
    let summary: DashboardSummary = summaryFixture({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 1 })
    server.use(
      http.get('/api/projects', () => HttpResponse.json([])),
      http.get('/api/dashboard/summary', () => HttpResponse.json(summary)),
      emptyActivity(),
    )
    mounted(<DashboardView />)
    await screen.findByText('1 ready')

    const job = (status: Job['status']) => ({ id: 'j1', jobType: 'dataset:bootstrap', status, parameters: {} }) as unknown as Job
    useJobsStore.getState().upsert(job('RUNNING'))
    summary = { ...summary, readyDatasets: 2 }
    useJobsStore.getState().upsert(job('SUCCEEDED'))

    await screen.findByText('2 ready')
  })

  it('Dashboard: a re-read that fails over counts on screen says they are the last answer, and from when (review of C7)', async () => {
    let fail = false
    server.use(
      http.get('/api/projects', () => HttpResponse.json([])),
      http.get('/api/dashboard/summary', () => (fail
        ? HttpResponse.json({ title: 'Bad Gateway', detail: 'the registry is down' }, { status: 502 })
        : HttpResponse.json(summaryFixture({ projects: 1, repositories: 1, datasets: 2, readyDatasets: 1 })))),
      emptyActivity(),
    )
    const client = createQueryClient()
    render(
      <QueryProvider client={client} channel={null}>
        <MemoryRouter><DashboardView /></MemoryRouter>
      </QueryProvider>,
    )
    await screen.findByText('1 ready')
    const readAt = client.getQueryState(['dashboard-summary'])!.dataUpdatedAt

    fail = true
    await client.invalidateQueries({ queryKey: ['dashboard-summary'] })

    const notice = await screen.findByTestId('dashboard-summary-error')
    expect(notice).toHaveTextContent(/Couldn.t refresh the workspace summary/)
    expect(notice).toHaveTextContent(`Showing what was read at ${formatAsOf(readAt)}.`)
    expect(notice, 'the tiles below still show the last answer').not.toHaveTextContent(/Couldn.t load/)
    expect(screen.getByText('1 ready')).toBeInTheDocument()
  })
})
