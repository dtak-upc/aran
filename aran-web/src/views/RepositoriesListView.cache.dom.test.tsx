import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { RepositoriesListView } from './RepositoriesListView'
import { server } from '@/test/server'
import { queryEngine } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { createQueryClient } from '@/services/queryClient'
import useProjectsStore from '@/stores/projectsStore'
import type { DataRepository, Dataset, Project } from '@/services/types'

/**
 * The Repositories list over the query cache (UI Tier C7), driven through the DOM with MSW
 * answering the real `api.ts` — what `loadRepositoryList`/`loadRepositoryPage`'s deleted unit
 * tests pinned, now pinned on the hook the page reads (`useRepositoryList`, review of C7).
 */

const PROJECTS: Project[] = [{ id: 'p1', name: 'papers', color: '#123456' } as Project]
const REPOSITORIES = [
  { id: 'r1', projectId: 'p1', tenantId: 't', name: 'uploads', type: 'FILE_SYSTEM', description: '' },
] as DataRepository[]
const dataset = (id: string): Dataset => ({
  id, repositoryId: 'r1', name: `${id}.csv`, description: '', snapshotId: 's', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT',
})

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null })
})

const problem = (detail: string) =>
  HttpResponse.json({ title: 'Internal Server Error', detail }, { status: 500 })

const view = () => <MemoryRouter initialEntries={['/repositories']}><RepositoriesListView /></MemoryRouter>

describe('the Repositories list (UI Tier C7)', () => {
  it('a failed repository read is the list\'s error, with Retry — never "No repositories yet"', async () => {
    server.use(
      http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
      http.get('/api/repositories', () => problem('the registry is down')),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    render(withQueryClient(view()))

    const failure = await screen.findByTestId('repos-load-error')
    expect(failure).toHaveTextContent('the registry is down')
    expect(within(failure).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText('No repositories yet')).not.toBeInTheDocument()
  })

  it('a failed project list is the list\'s error too: a row with no project to act through is not a list', async () => {
    server.use(
      http.get('/api/projects', () => problem('projects are unreadable')),
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    render(withQueryClient(view()))

    expect(await screen.findByTestId('repos-load-error')).toHaveTextContent('projects are unreadable')
    expect(screen.queryByTestId('repos-row-uploads')).not.toBeInTheDocument()
  })

  it('the list does not wait on the dataset counts: rows and Register are live while that read is out', async () => {
    let release: () => void = () => {}
    server.use(
      http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', async () => {
        await new Promise<void>((r) => { release = r })
        return HttpResponse.json([])
      }),
    )
    render(withQueryClient(view()))

    expect(await screen.findByTestId('repos-row-uploads')).toBeInTheDocument()
    expect(screen.getByTestId('repos-new-button')).toBeEnabled()
    release()
  })

  it('a repository of a project created elsewhere waits for the project list, never listed under "Unknown"', async () => {
    const health = { id: 'p2', name: 'health', color: '#654321' } as Project
    const warehouse = { id: 'r2', projectId: 'p2', tenantId: 't', name: 'warehouse', type: 'FILE_SYSTEM', description: '' } as DataRepository
    let release: () => void = () => {}
    server.use(
      http.get('/api/projects', async () => {
        await new Promise<void>((r) => { release = r })
        return HttpResponse.json([...PROJECTS, health])
      }),
      http.get('/api/repositories', () => HttpResponse.json([...REPOSITORIES, warehouse])),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    useProjectsStore.setState({ projects: PROJECTS, status: 'ready' })
    // Every project's rows: the row under test belongs to another project than the working one.
    render(withQueryClient(<MemoryRouter initialEntries={['/repositories?scope=all']}><RepositoriesListView /></MemoryRouter>))

    await screen.findByTestId('repos-row-uploads')
    expect(screen.queryByTestId('repos-row-warehouse')).not.toBeInTheDocument()
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument()

    await waitFor(() => expect(useProjectsStore.getState().loading).toBe(true))
    release()
    const row = await screen.findByTestId('repos-row-warehouse')
    expect(within(row).getByText('health')).toBeInTheDocument()
  })

  it('the detail sheet keeps the last known dataset count through a re-read, says it is updating, and says when the re-read failed (review 2 of C7)', async () => {
    let release: () => void = () => {}
    let next: 'hold' | 'fail' = 'hold'
    server.use(
      http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', async () => {
        if (next === 'fail') return problem('datasets are down')
        await new Promise<void>((r) => { release = r })
        return HttpResponse.json([dataset('a'), dataset('b'), dataset('c')])
      }),
    )
    const client = createQueryClient()
    client.setQueryData(['repositories'], REPOSITORIES)
    client.setQueryData(['datasets'], [dataset('a'), dataset('b')])
    useProjectsStore.setState({ projects: PROJECTS, status: 'ready' })
    render(withQueryClient(<MemoryRouter initialEntries={['/repositories?repo=r1']}><RepositoriesListView /></MemoryRouter>, client))

    // A background re-read: the count it had stays, said to be updating — no flicker to nothing.
    const count = await screen.findByTestId('repo-detail-dataset-count')
    await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0))
    expect(count).toHaveTextContent('2')
    expect(screen.getByTestId('repo-detail-dataset-count-note')).toHaveTextContent('updating…')
    release()
    await waitFor(() => expect(screen.getByTestId('repo-detail-dataset-count')).toHaveTextContent('3'))
    expect(screen.getByTestId('repo-detail-dataset-count-note')).toBeEmptyDOMElement()

    // A re-read that fails keeps the count with its age, never a silent absence.
    next = 'fail'
    await client.refetchQueries({ queryKey: ['datasets'] })
    await waitFor(() => expect(screen.getByTestId('repo-detail-dataset-count-note')).toHaveTextContent(/^couldn’t re-read — as of .+ UTC$/))
    expect(screen.getByTestId('repo-detail-dataset-count')).toHaveTextContent('3')
  })

  it('the delete confirmation names no count while the dataset list re-reads under a cached answer', async () => {
    let release: () => void = () => {}
    let held = false
    server.use(
      http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', async () => {
        if (held) await new Promise<void>((r) => { release = r })
        return HttpResponse.json([dataset('a'), dataset('b'), dataset('c')])
      }),
      // The confirmation's impact section (C4) reads the project's model, the catalog and the
      // products' references (C1); none is what this test is about, and an unanswered read there
      // reads as "unchecked". Its datasets are the workspace read above (C5), not a request of
      // their own.
      http.get('/api/projects/p1/model', () => problem('no model')),
      queryEngine({ catalog: () => problem('no catalog') }).handler,
      http.get('/api/products/references', () => problem('no references')),
    )
    // The last answer this tab read had two; a third was registered elsewhere since.
    const client = createQueryClient()
    client.setQueryData(['repositories'], REPOSITORIES)
    client.setQueryData(['datasets'], [dataset('a'), dataset('b')])
    useProjectsStore.setState({ projects: PROJECTS, status: 'ready' })
    held = true
    render(withQueryClient(view(), client))

    await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0))
    within(screen.getByTestId('repos-row-uploads')).getByTitle('Delete Connection').click()
    const consequences = await screen.findByTestId('repository-delete-consequences')
    expect(consequences, 'a count from before the re-read could understate the widest delete in the product')
      .not.toHaveTextContent('Its 2 datasets')
    expect(consequences).toHaveTextContent('Every dataset registered in it is deleted with it.')
    screen.getByTestId('repository-delete-cancel').click()

    release()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    within(screen.getByTestId('repos-row-uploads')).getByTitle('Delete Connection').click()
    expect(await screen.findByTestId('repository-delete-consequences')).toHaveTextContent('Its 3 datasets are deleted with it.')
  })

  // Review of UD1, round 2 (J8-F15): D1 pinned every table's actions from 768 px, so on a phone the
  // repositories' Test, Edit and Delete sat at the far end of a sideways-scrolled row, where before
  // they were pinned. Its name is not pinned beside them, so the actions never cover anything.
  it('keeps the row actions pinned on a phone, with no name pinned beside them', async () => {
    server.use(
      http.get('/api/projects', () => HttpResponse.json(PROJECTS)),
      http.get('/api/repositories', () => HttpResponse.json(REPOSITORIES)),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    render(withQueryClient(view()))
    const row = await screen.findByTestId('repos-row-uploads')
    const table = within(screen.getByRole('table'))
    const actions = table.getByRole('columnheader', { name: 'Actions' })
    expect(actions).toHaveClass('sticky', 'right-0')
    expect(actions.className, 'not from md: only').not.toMatch(/md:sticky/)
    expect(row.lastElementChild).toHaveClass('sticky', 'right-0')
    expect(table.getByRole('columnheader', { name: /connection/ }).className).not.toMatch(/sticky/)
  })
})
