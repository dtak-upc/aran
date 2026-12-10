import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse, delay } from 'msw'
import { DatasetsListView } from './DatasetsListView'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import type { QueryClient } from '@tanstack/react-query'
import { createQueryClient } from '@/services/queryClient'
import useProjectsStore from '@/stores/projectsStore'
import type { DataRepository, Dataset, Project } from '@/services/types'

/**
 * The Datasets list over the query cache (UI Tier C7), driven through the DOM with MSW answering
 * the real `api.ts`. MSW fails any `/api` call a test did not answer, so "no request per project
 * or repository" is enforced by the absence of handlers for those routes, not by a spy.
 */

const PROJECTS: Project[] = [
  { id: 'p1', name: 'papers', color: '#123456' } as Project,
  { id: 'p2', name: 'health', color: '#654321' } as Project,
]
const REPOSITORIES = [
  { id: 'r1', projectId: 'p1', tenantId: 't', name: 'uploads', type: 'FILE_SYSTEM', description: '' },
  { id: 'r2', projectId: 'p2', tenantId: 't', name: 'warehouse', type: 'FILE_SYSTEM', description: '' },
] as DataRepository[]
const DATASETS: Dataset[] = [
  { id: 'd1', repositoryId: 'r1', name: 'acm.csv', description: '', snapshotId: 's1', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
  { id: 'd2', repositoryId: 'r2', name: 'admissions.csv', description: '', snapshotId: 's2', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
]

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null })
})

function answerLists(datasets: () => Dataset[] | Promise<Dataset[]> = () => DATASETS) {
  const calls = { projects: 0, repositories: 0, datasets: 0 }
  server.use(
    http.get('/api/projects', () => {
      calls.projects += 1
      return HttpResponse.json(PROJECTS)
    }),
    http.get('/api/repositories', () => {
      calls.repositories += 1
      return HttpResponse.json(REPOSITORIES)
    }),
    http.get('/api/datasets', async () => {
      calls.datasets += 1
      return HttpResponse.json(await datasets())
    }),
  )
  return calls
}

const view = () => <MemoryRouter initialEntries={['/datasets']}><DatasetsListView /></MemoryRouter>

/**
 * Answers what opening a dataset's detail reads, and counts each read. The detail starts the model
 * and catalog reads after it paints, so a test that ends at the paint leaves them in flight; they
 * then reach the next test, whose handlers do not answer them, and fail it.
 */
function answerDetail(projectId: string, repositoryId: string, datasetId: string) {
  const reads = { model: 0, catalog: 0 }
  server.use(
    http.get(`/api/projects/${projectId}/model`, () => {
      reads.model += 1
      return HttpResponse.json({ model: null, sources: [], mappings: [], constraints: [] })
    }),
    http.post('/api/operators/query-engine/invoke', () => {
      reads.catalog += 1
      return HttpResponse.json({ success: true, data: { catalog: '' } })
    }),
    http.get(`/api/projects/${projectId}/repositories/${repositoryId}/datasets/refresh-policies`, () => HttpResponse.json([])),
    http.get(`/api/projects/${projectId}/repositories/${repositoryId}/datasets/${datasetId}/profiles`, () => HttpResponse.json({ datasetId, groups: [] })),
    http.get(`/api/graph/source/${datasetId}`, () => HttpResponse.json({ datasetId, graphUri: '', tripleCount: 0, empty: true, nodes: [], edges: [] })),
  )
  return reads
}

/** Every read the opened detail starts has been answered, and the model session has settled. */
async function detailReadsSettled(reads: { model: number; catalog: number }, client: QueryClient) {
  await waitFor(() => {
    expect(reads.model).toBeGreaterThan(0)
    expect(reads.catalog).toBeGreaterThan(0)
    expect(client.isFetching()).toBe(0)
  })
}

describe('the Datasets list (UI Tier C7)', () => {
  it('lists every project\'s datasets from the two workspace-wide reads, not a request per project or repository (J8-F2)', async () => {
    const calls = answerLists()
    render(withQueryClient(view()))

    // The file's first render pays its cold start (the view's first render, MSW's first answer),
    // which on a loaded machine outlasts findBy's default second and failed the run.
    const acm = await screen.findByTestId('datasets-row-acm.csv', {}, { timeout: 5000 })
    expect(within(acm).getByText('papers')).toBeInTheDocument()
    expect(within(acm).getByText('uploads')).toBeInTheDocument()
    const admissions = screen.getByTestId('datasets-row-admissions.csv')
    expect(within(admissions).getByText('health')).toBeInTheDocument()
    expect(calls).toEqual({ projects: 1, repositories: 1, datasets: 1 })
    expect(screen.getByTestId('datasets-register-button')).toBeEnabled()
  })

  it('paints a return visit from the last answer while it re-reads underneath (J8-F18)', async () => {
    let release: () => void = () => {}
    let held = false
    const calls = answerLists(async () => {
      if (held) await new Promise<void>((r) => { release = r })
      return DATASETS
    })
    const client = createQueryClient()
    const first = render(withQueryClient(view(), client))
    await screen.findByTestId('datasets-row-acm.csv')
    first.unmount()

    // The second visit's re-read does not answer until released.
    held = true
    render(withQueryClient(view(), client))
    expect(screen.getByTestId('datasets-row-acm.csv'), 'the rows are on screen before the re-read answers').toBeInTheDocument()
    expect(screen.getByTestId('datasets-register-button')).toBeEnabled()
    await waitFor(() => expect(calls.datasets).toBe(2))
    release()
  })

  it('a deep link to a dataset newer than the cached list makes no claim until the re-read answers', async () => {
    const newer: Dataset = { id: 'd3', repositoryId: 'r1', name: 'dblp.csv', description: '', snapshotId: 's3', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' }
    let release: () => void = () => {}
    const held = new Promise<void>((r) => { release = r })
    answerLists(async () => { await held; return [...DATASETS, newer] })
    // What opening the detail reads; this test is about the claim before it opens.
    const detailReads = answerDetail('p1', 'r1', 'd3')
    // A cached answer from before dblp.csv was registered (another tab, a minute ago).
    const client = createQueryClient()
    client.setQueryData(['repositories'], REPOSITORIES)
    client.setQueryData(['datasets'], DATASETS)
    useProjectsStore.setState({ projects: PROJECTS, status: 'ready' })

    render(withQueryClient(
      <MemoryRouter initialEntries={['/datasets/d3']}>
        <Routes><Route path="/datasets/:datasetId" element={<DatasetsListView />} /></Routes>
      </MemoryRouter>,
      client,
    ))

    await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0))
    expect(screen.queryByText('Dataset not found')).not.toBeInTheDocument()
    expect(screen.queryByTestId('dataset-detail-load-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('dataset-detail-seeking'), 'the page says what it is doing, not a blank body (review of C7)')
      .toHaveTextContent('Looking for this dataset…')
    expect(screen.getByTestId('dataset-detail-seeking')).toHaveAttribute('role', 'status')

    release()
    expect(await screen.findByTestId('dataset-detail-name')).toHaveTextContent('dblp.csv')
    expect(screen.queryByText('Dataset not found')).not.toBeInTheDocument()
    expect(screen.queryByTestId('dataset-detail-seeking')).not.toBeInTheDocument()
    await detailReadsSettled(detailReads, client)
  })

  it('a deep link on a cold cache says it is looking while the first read is out, not a blank page', async () => {
    let release: () => void = () => {}
    answerLists(async () => {
      await new Promise<void>((r) => { release = r })
      return [] as Dataset[]
    })
    render(withQueryClient(
      <MemoryRouter initialEntries={['/datasets/d9']}>
        <Routes><Route path="/datasets/:datasetId" element={<DatasetsListView />} /></Routes>
      </MemoryRouter>,
    ))

    expect(await screen.findByTestId('dataset-detail-seeking')).toHaveTextContent('Looking for this dataset…')
    expect(screen.queryByText('Dataset not found')).not.toBeInTheDocument()

    release()
    expect(await screen.findByText('Dataset not found')).toBeInTheDocument()
    expect(screen.queryByTestId('dataset-detail-seeking')).not.toBeInTheDocument()
  })

  it('renders a failed read as an error with Retry, never as "No datasets found" (J2-F22)', async () => {
    answerLists()
    server.use(http.get('/api/datasets', async () => {
      await delay(1)
      return HttpResponse.json({ title: 'Internal Server Error', detail: 'the registry is down' }, { status: 500 })
    }))
    render(withQueryClient(view()))

    const failure = await screen.findByTestId('datasets-load-error')
    expect(failure).toHaveTextContent('the registry is down')
    expect(screen.queryByText(/No datasets found/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('datasets-row-acm.csv')).not.toBeInTheDocument()
    expect(screen.getByTestId('datasets-register-button')).toBeDisabled()
  })

  it('Retry re-reads, and the failure steps aside while it does', async () => {
    let fail = true
    let release: () => void = () => {}
    answerLists()
    server.use(http.get('/api/datasets', async () => {
      if (fail) return HttpResponse.json({ title: 'Bad Gateway', detail: 'the registry is down' }, { status: 502 })
      await new Promise<void>((r) => { release = r })
      return HttpResponse.json(DATASETS)
    }))
    render(withQueryClient(view()))
    const failure = await screen.findByTestId('datasets-load-error')

    fail = false
    within(failure).getByRole('button', { name: 'Retry' }).click()
    await waitFor(() => expect(screen.queryByTestId('datasets-load-error')).not.toBeInTheDocument())
    expect(screen.getByTestId('datasets-register-button')).toBeDisabled()

    release()
    expect(await screen.findByTestId('datasets-row-acm.csv')).toBeInTheDocument()
    expect(screen.getByTestId('datasets-register-button')).toBeEnabled()
  })

  it('a re-read that fails over rows on screen is the error state, and its Retry shows the rows it has meanwhile', async () => {
    let fail = false
    let hold: Promise<void> | null = null
    answerLists()
    server.use(http.get('/api/datasets', async () => {
      if (hold) await hold
      if (fail) return HttpResponse.json({ title: 'Bad Gateway', detail: 'the registry is down' }, { status: 502 })
      return HttpResponse.json(DATASETS)
    }))
    const client = createQueryClient()
    render(withQueryClient(view(), client))
    await screen.findByTestId('datasets-row-acm.csv')

    // A write elsewhere invalidates the list, and its re-read fails.
    fail = true
    await client.invalidateQueries({ queryKey: ['datasets'] })
    const failure = await screen.findByTestId('datasets-load-error')
    expect(screen.queryByTestId('datasets-row-acm.csv'), 'rows a failed re-read cannot vouch for are not shown as the list').not.toBeInTheDocument()

    let release: () => void = () => {}
    hold = new Promise<void>((r) => { release = r })
    fail = false
    within(failure).getByRole('button', { name: 'Retry' }).click()
    await waitFor(() => expect(screen.queryByTestId('datasets-load-error')).not.toBeInTheDocument())
    expect(screen.getByTestId('datasets-row-acm.csv'), 'the retry is seen to happen over the rows it has').toBeInTheDocument()

    release()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.queryByTestId('datasets-load-error')).not.toBeInTheDocument()
  })

  it('a repository of a project created elsewhere re-reads the project list, and its rows are never placed under "Unknown"', async () => {
    let release: () => void = () => {}
    let projectReads = 0
    answerLists()
    server.use(http.get('/api/projects', async () => {
      projectReads += 1
      await new Promise<void>((r) => { release = r })
      return HttpResponse.json(PROJECTS)
    }))
    // This tab read its projects before 'health' was created in another tab.
    useProjectsStore.setState({ projects: [PROJECTS[0]], status: 'ready' })
    render(withQueryClient(view()))

    await screen.findByTestId('datasets-row-acm.csv')
    await waitFor(() => expect(projectReads, 'a project the lists name and the store lacks is asked for').toBe(1))
    expect(screen.queryByTestId('datasets-row-admissions.csv'), 'no project to place it under yet').not.toBeInTheDocument()
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument()

    release()
    const admissions = await screen.findByTestId('datasets-row-admissions.csv')
    expect(within(admissions).getByText('health')).toBeInTheDocument()
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument()
    expect(projectReads, 'asked once, not on every render').toBe(1)
  })

  it('a deep link to a dataset of a project the store does not hold yet looks for it while the project list is re-read — never "not found" (review 2 of C7)', async () => {
    let release: () => void = () => {}
    let projectReads = 0
    answerLists()
    server.use(
      http.get('/api/projects', async () => {
        projectReads += 1
        await new Promise<void>((r) => { release = r })
        return HttpResponse.json(PROJECTS)
      }),
    )
    // What opening the detail reads, once the project is known.
    const detailReads = answerDetail('p2', 'r2', 'd2')
    // This tab read its projects before a membership in 'health' was granted.
    useProjectsStore.setState({ projects: [PROJECTS[0]], status: 'ready' })
    const client = createQueryClient()
    render(withQueryClient(
      <MemoryRouter initialEntries={['/datasets/d2']}>
        <Routes><Route path="/datasets/:datasetId" element={<DatasetsListView />} /></Routes>
      </MemoryRouter>,
      client,
    ))

    await waitFor(() => expect(projectReads, 'the store\'s re-read is out').toBe(1))
    expect(screen.queryByText('Dataset not found')).not.toBeInTheDocument()
    expect(screen.getByTestId('dataset-detail-seeking')).toHaveTextContent('Looking for this dataset…')

    release()
    expect(await screen.findByTestId('dataset-detail-name')).toHaveTextContent('admissions.csv')
    expect(screen.queryByText('Dataset not found')).not.toBeInTheDocument()
    await detailReadsSettled(detailReads, client)
  })

  it('a project the re-read still does not return is asked for once, and its rows stay out', async () => {
    let projectReads = 0
    answerLists()
    server.use(http.get('/api/projects', () => {
      projectReads += 1
      return HttpResponse.json([PROJECTS[0]])
    }))
    useProjectsStore.setState({ projects: [PROJECTS[0]], status: 'ready' })
    render(withQueryClient(view()))

    await screen.findByTestId('datasets-row-acm.csv')
    await waitFor(() => expect(projectReads).toBe(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(projectReads).toBe(1)
    expect(screen.queryByTestId('datasets-row-admissions.csv')).not.toBeInTheDocument()
  })

  it('a failed project list is the list\'s error: rows with no project to act through are not a list', async () => {
    answerLists()
    server.use(http.get('/api/projects', () =>
      HttpResponse.json({ title: 'Internal Server Error', detail: 'projects are unreadable' }, { status: 500 })))
    render(withQueryClient(view()))

    expect(await screen.findByTestId('datasets-load-error')).toHaveTextContent('projects are unreadable')
    expect(screen.queryByTestId('datasets-row-acm.csv')).not.toBeInTheDocument()
    expect(screen.queryByText(/No datasets found/)).not.toBeInTheDocument()
  })
})
