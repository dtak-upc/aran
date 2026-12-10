import { describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { ProjectDetailPanel } from './ProjectDetailPanel'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { createQueryClient } from '@/services/queryClient'
import { formatAsOf } from '@/lib/format'
import type { DataRepository, Dataset, Project } from '@/services/types'

/**
 * The project panel's counts over the query cache (review of C7). A background re-read that fails
 * leaves the last answer on screen (TanStack keeps it), so the notice must say they are the last
 * answer and when it was read — not that "—" is unknown while no "—" is shown.
 */

const PROJECT = { id: 'p1', name: 'papers', color: '#123456', status: 'ACTIVE' } as Project
const REPOSITORIES = [
  { id: 'r1', projectId: 'p1', tenantId: 't', name: 'uploads', type: 'FILE_SYSTEM', description: '' },
] as DataRepository[]
const dataset = (id: string): Dataset => ({
  id, repositoryId: 'r1', name: `${id}.csv`, description: '', snapshotId: 's', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT',
})

const problem = () => HttpResponse.json({ title: 'Bad Gateway', detail: 'the registry is down' }, { status: 502 })

function answer(datasets: () => Response | Promise<Response>) {
  server.use(
    http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
    http.get('/api/datasets', datasets),
    http.get('/api/projects/p1/members', () => HttpResponse.json([])),
    http.get('/api/tenant/members', () => HttpResponse.json([])),
  )
}

const panel = (client = createQueryClient()) =>
  withQueryClient(<MemoryRouter><ProjectDetailPanel project={PROJECT} onClose={() => {}} /></MemoryRouter>, client)

describe('ProjectDetailPanel counts (UI Tier C7)', () => {
  it('a first read that fails shows "—" and says it is unknown, not zero (J1-F7)', async () => {
    answer(problem)
    render(panel())

    expect(await screen.findByText(/is unknown, not zero/)).toBeInTheDocument()
    expect(screen.getByTestId('project-detail-dataset-count')).toHaveTextContent('—')
  })

  it('a re-read that fails over counts on screen says they are the last answer, and from when', async () => {
    let fail = false
    answer(() => (fail ? problem() : HttpResponse.json([dataset('a'), dataset('b'), dataset('c')])))
    const client = createQueryClient()
    render(panel(client))
    await waitFor(() => expect(screen.getByTestId('project-detail-dataset-count')).toHaveTextContent('3'))
    const readAt = client.getQueryState(['datasets'])!.dataUpdatedAt

    fail = true
    await client.invalidateQueries({ queryKey: ['datasets'] })

    const notice = await screen.findByText(/Couldn.t refresh these counts/)
    expect(notice).toHaveTextContent(`Showing what was read at ${formatAsOf(readAt)}.`)
    expect(screen.getByTestId('project-detail-dataset-count')).toHaveTextContent('3')
    expect(screen.queryByText(/is unknown, not zero/), 'no "—" is on screen for the sentence to explain')
      .not.toBeInTheDocument()
  })
})
