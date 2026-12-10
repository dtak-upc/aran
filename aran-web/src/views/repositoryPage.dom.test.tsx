import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { renderAt } from '@/test/routing'
import { stubClipboard } from '@/test/clipboard'
import { RepositoriesListView } from './RepositoriesListView'
import { DEMO_DATASET, DEMO_PROJECT_ID, DEMO_REPO } from '@/services/demo/demoWorld'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import { expectAnatomy } from '@/test/anatomy'
import { resolveDemoRequest } from '@/services/demo/demoInterceptor'
import type { Dataset } from '@/services/types'

/**
 * A repository's own page (UI Tier C1, audit J2-F14: "the repository panel says 'Registered
 * datasets 1' and lists none"): its datasets are links, what they feed is named, its actions sit
 * in its header, and its datasets' jobs are its history.
 */

function openAt(path: string) {
  return renderAt(path, [['/repositories', <RepositoriesListView />], ['/repositories/:repositoryId', <RepositoriesListView />]])
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null })
  useJobsStore.setState({ jobs: {}, loadedAt: Date.now() } as never)
})

describe('the repository sheet', () => {
  it('lists its datasets as links, and opens the repository\'s page (J2-F14)', async () => {
    server.use(demoWorld())
    openAt(`/repositories?repo=${DEMO_REPO.acm}`)
    const sheet = await screen.findByRole('dialog', { name: 'Repository ACM Digital Library' }, { timeout: 5000 })
    const datasets = await within(sheet).findByTestId('repo-detail-datasets', {}, { timeout: 5000 })
    expect(within(datasets).getByRole('link', { name: 'acm_papers.csv' })).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
    expect(within(sheet).getByTestId('repo-detail-open-page')).toHaveAttribute('href', `/repositories/${DEMO_REPO.acm}`)
  })
})

describe('the repository page', () => {
  it('names it in its header, and its sections are a tablist; Datasets lists each as a link', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    openAt(`/repositories/${DEMO_REPO.acm}`)
    const page = await screen.findByTestId('repo-page', {}, { timeout: 5000 })
    expect(within(page).getByRole('heading', { name: 'ACM Digital Library' })).toBeVisible()
    const tabs = within(page).getByRole('tablist', { name: 'Repository sections' })
    expectAnatomy(tabs)
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual(
      ['Overview', 'Datasets', 'Used by', 'History'],
    )
    expect(within(page).getByTestId('repo-page-last-test')).toBeVisible()
    expect(page).toHaveTextContent('uploaded files')

    await user.click(within(tabs).getByRole('tab', { name: /Datasets/ }))
    const table = await screen.findByTestId('repo-page-datasets', {}, { timeout: 5000 })
    expect(within(table).getByRole('link', { name: 'acm_papers.csv' })).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
    expect(within(table).getByTestId('dataset-status')).toHaveTextContent('Ready')
    expect(screen.getByTestId('address')).toHaveTextContent(/\?tab=datasets$/)
  })

  // Its most common action, from its own page: the sheet opens with this repository chosen.
  it('adds datasets from its header, and from its Datasets tab while it has none', async () => {
    server.use(
      http.get('/api/datasets', () => HttpResponse.json(
        (resolveDemoRequest('/datasets', { method: 'GET' }) as Dataset[]).filter((d) => (d as Dataset & { repositoryId: string }).repositoryId !== DEMO_REPO.acm),
      )),
      demoWorld(),
    )
    openAt(`/repositories/${DEMO_REPO.acm}?tab=datasets`)
    const page = await screen.findByTestId('repo-page', {}, { timeout: 5000 })
    expect(within(page).getByTestId('repo-page-add-datasets')).toHaveAttribute('href', `/datasets?add=${DEMO_REPO.acm}`)
    const empty = await within(page).findByTestId('repo-page-no-datasets', {}, { timeout: 5000 })
    expect(within(empty).getByRole('link', { name: 'Add datasets from it' })).toHaveAttribute('href', `/datasets?add=${DEMO_REPO.acm}`)
  })

  it('Used by names what its datasets feed — the class, how much of it, and the products — each a link', async () => {
    server.use(demoWorld())
    openAt(`/repositories/${DEMO_REPO.acm}?tab=used-by`)
    const usedBy = await screen.findByTestId('repository-used-by', {}, { timeout: 5000 })
    const classes = within(usedBy).getByTestId('repository-used-by-classes')
    expect(within(classes).getByRole('link', { name: 'IPaper' })).toHaveAttribute('href', '/classes/IPaper')
    expect(classes).toHaveTextContent('1 of its 2 sources is here')
    expect(within(within(usedBy).getByTestId('repository-used-by-products')).getByRole('link', { name: 'High-impact papers by country' }))
      .toHaveAttribute('href', '/products/prod-demo-1')
  })

  it('History lists its datasets\' jobs, each naming its dataset', async () => {
    server.use(demoWorld())
    useJobsStore.setState({
      loadedAt: Date.now(),
      jobs: {
        j1: {
          id: 'j1', projectId: DEMO_PROJECT_ID, jobType: 'dataset:bootstrap', status: 'SUCCEEDED',
          parameters: { datasetId: DEMO_DATASET.acm }, progressStage: null, progressPercent: null, result: null,
          errorCode: null, errorMessage: null, createdBy: null,
          createdAt: '2026-09-30T10:00:00Z', startedAt: '2026-09-30T10:00:01Z', finishedAt: '2026-09-30T10:00:05Z',
        },
        j2: {
          id: 'j2', projectId: DEMO_PROJECT_ID, jobType: 'dataset:bootstrap', status: 'SUCCEEDED',
          parameters: { datasetId: DEMO_DATASET.semantic }, progressStage: null, progressPercent: null, result: null,
          errorCode: null, errorMessage: null, createdBy: null,
          createdAt: '2026-09-30T11:00:00Z', startedAt: '2026-09-30T11:00:01Z', finishedAt: '2026-09-30T11:00:05Z',
        },
      },
    } as never)
    openAt(`/repositories/${DEMO_REPO.acm}?tab=history`)
    const history = await screen.findByTestId('repository-history', {}, { timeout: 5000 })
    await waitFor(() => expect(within(history).getAllByTestId('repository-history-job')).toHaveLength(1))
    expect(within(history).getByTestId('repository-history-job')).toHaveTextContent('acm_papers.csv')
  })

  it('Delete in the header asks with the typed name and what it reaches, and a confirmed delete returns to the list', async () => {
    let deleted = ''
    server.use(
      http.delete('/api/projects/:p/repositories/:r', ({ params }) => {
        deleted = String(params.r)
        return new HttpResponse(null, { status: 204 })
      }),
      demoWorld(),
    )
    const user = userEvent.setup()
    openAt(`/repositories/${DEMO_REPO.acm}`)
    await user.click(await screen.findByTestId('repo-page-delete', {}, { timeout: 5000 }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete the repository ACM Digital Library?' })
    // The products its datasets feed, from the same reading as Used by.
    expect(await within(dialog).findByText(/^Data products that read it \(2\)$/, {}, { timeout: 5000 })).toBeVisible()
    // What does NOT go away, in one plain sentence: a delete to withdraw data must not read as done.
    expect(within(dialog).getByTestId('repository-delete-consequences')).toHaveTextContent(
      'Queries over its datasets read live fail at once. The rows of the others stay queryable until the next promoted rebuild, and their lake copies are not deleted.')
    await user.type(within(dialog).getByTestId('repository-delete-typed'), 'ACM Digital Library')
    await user.click(within(dialog).getByTestId('repository-delete-confirm'))
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/repositories$/))
    expect(deleted).toBe(DEMO_REPO.acm)
  })

  it('a failed dataset read is said, with Retry, on Used by and History too — never a spinner for ever (review of C1)', async () => {
    let fail = true
    server.use(
      http.get('/api/datasets', () => (fail
        ? HttpResponse.json({ title: 'Internal Server Error', detail: 'the registry is down' }, { status: 500 })
        : undefined)),
      demoWorld(),
    )
    const user = userEvent.setup()
    openAt(`/repositories/${DEMO_REPO.acm}?tab=used-by`)
    const usedByError = await screen.findByTestId('repo-page-datasets-error', {}, { timeout: 5000 })
    expect(usedByError).toHaveTextContent('Couldn’t read its datasets')
    expect(usedByError).toHaveTextContent('the registry is down')
    expect(screen.queryByText(/Reading what uses this repository/)).toBeNull()

    await user.click(screen.getByRole('tab', { name: /History/ }))
    expect(await screen.findByTestId('repo-page-datasets-error')).toBeVisible()
    expect(screen.queryByText(/Reading the workspace’s jobs/)).toBeNull()

    fail = false
    await user.click(within(screen.getByTestId('repo-page-datasets-error')).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('repository-history', {}, { timeout: 5000 })).toBeVisible()
  })

  it('a copy’s outcome belongs to its repository: moving to another one does not carry it over (review 2 of C1)', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    // A copy the browser refused: the row says so for six seconds.
    stubClipboard(() => Promise.reject(new Error('denied')))
    render(withQueryClient(
      <MemoryRouter initialEntries={[`/repositories/${DEMO_REPO.acm}`]}>
        <Routes>
          <Route path="/repositories/:repositoryId" element={<>
            <RepositoriesListView /><Link to={`/repositories/${DEMO_REPO.semantic}`}>to semantic</Link>
          </>} />
        </Routes>
      </MemoryRouter>,
    ))
    const page = await screen.findByTestId('repo-page', {}, { timeout: 5000 })
    const copy = within(page).getAllByRole('button', { name: /^Copy / })[0]
    const label = copy.getAttribute('aria-label') ?? ''
    await user.click(copy)
    expect(await within(page).findByText('couldn’t copy — select it')).toBeVisible()

    await user.click(screen.getByRole('link', { name: 'to semantic' }))
    expect(await screen.findByRole('heading', { name: 'Semantic Scholar' }, { timeout: 5000 })).toBeVisible()
    expect(screen.getByRole('button', { name: label })).toBeVisible()
    expect(screen.queryByText('couldn’t copy — select it')).toBeNull()
  }, 15_000)

  it('Edit in the header opens the repository dialog beside the page, and closing it hands focus back to Edit', async () => {
    // The dialog and the page are siblings here, and the page is keyed by the repository id: a
    // dialog keyed by the same id made React reconcile two children under one key and re-render
    // without end.
    const errors = vi.spyOn(console, 'error')
    try {
      server.use(demoWorld())
      const user = userEvent.setup()
      openAt(`/repositories/${DEMO_REPO.acm}`)
      const edit = await screen.findByTestId('repo-page-edit', {}, { timeout: 5000 })
      await user.click(edit)

      expect(await screen.findByRole('dialog', { name: 'Edit data repository' })).toBeVisible()
      expect(screen.getByTestId('repo-name-input')).toHaveValue('ACM Digital Library')
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Edit data repository' })).toBeNull()
      expect(screen.getByTestId('repo-page-edit')).toHaveFocus()
      expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([])
    } finally {
      errors.mockRestore()
    }
  })

  it('says plainly when there is no such repository', async () => {
    server.use(demoWorld())
    openAt('/repositories/nope')
    expect(await screen.findByText('Repository not found', {}, { timeout: 5000 })).toBeVisible()
    expect(within(screen.getByTestId('repo-page-state')).getByRole('link', { name: /all repositories/ })).toHaveAttribute('href', '/repositories')
  })
})

describe('a labelled dataset on the repository sheet and page (C3 composed with C1, UI-OD8)', () => {
  // C3 made the label what people read and the identifier what queries and URLs use; C1's two new
  // dataset lists follow that rule: the label, with the identifier beside it.
  const labelled = () => http.get('/api/datasets', () => HttpResponse.json(
    (resolveDemoRequest('/datasets', { method: 'GET' }) as Dataset[]).map((d) =>
      d.id === DEMO_DATASET.acm ? { ...d, displayLabel: 'ACM papers (quarterly export)' } : d),
  ))

  it('the sheet lists it by its label, its identifier beside it', async () => {
    server.use(labelled(), demoWorld())
    openAt(`/repositories?repo=${DEMO_REPO.acm}`)
    const sheet = await screen.findByRole('dialog', { name: 'Repository ACM Digital Library' }, { timeout: 5000 })
    const datasets = await within(sheet).findByTestId('repo-detail-datasets', {}, { timeout: 5000 })
    const link = within(datasets).getByRole('link', { name: /ACM papers \(quarterly export\)/ })
    expect(link).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
    expect(link).toHaveTextContent('acm_papers.csv')
  })

  it('the page\'s Datasets tab lists it by its label, its identifier beside it; the row keeps its test id', async () => {
    server.use(labelled(), demoWorld())
    openAt(`/repositories/${DEMO_REPO.acm}?tab=datasets`)
    const table = await screen.findByTestId('repo-page-datasets', {}, { timeout: 5000 })
    const row = within(table).getByTestId('repo-page-dataset-acm_papers.csv')
    const link = within(row).getByRole('link', { name: /ACM papers \(quarterly export\)/ })
    expect(link).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
    expect(link).toHaveTextContent('acm_papers.csv')
  })
})

describe('the repository page’s datasets on the shared Table', () => {
  // All three demo datasets in one repository, one labelled, so the name a row shows first and its
  // identifier order differently.
  const oneRepository = () => http.get('/api/datasets', () => HttpResponse.json(
    // The first project's three; the second project's source stays in its own repository.
    (resolveDemoRequest('/datasets', { method: 'GET' }) as Dataset[]).filter((d) => d.id !== DEMO_DATASET.trials).map((d) => ({
      ...d, repositoryId: DEMO_REPO.acm, ...(d.id === DEMO_DATASET.semantic ? { displayLabel: 'Citation graph' } : {}),
    })),
  ))
  const order = (table: HTMLElement) =>
    within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

  it('lists them by identifier until the heading is pressed, then by the name each row shows first', async () => {
    server.use(oneRepository(), demoWorld())
    const user = userEvent.setup()
    openAt(`/repositories/${DEMO_REPO.acm}?tab=datasets`)
    const table = await screen.findByRole('table', { name: 'The repository’s datasets' }, { timeout: 5000 })
    expect(screen.getByTestId('repo-page-datasets')).toBe(table)
    expect(order(table)).toEqual(['repo-page-dataset-acm_papers.csv', 'repo-page-dataset-researchers.json', 'repo-page-dataset-semantic_papers.json'])
    await user.click(within(table).getByRole('button', { name: /dataset/ }))
    await user.click(within(table).getByRole('button', { name: /dataset/ }))
    expect(within(table).getByRole('columnheader', { name: /dataset/ })).toHaveAttribute('aria-sort', 'descending')
    expect(order(table)).toEqual(['repo-page-dataset-researchers.json', 'repo-page-dataset-semantic_papers.json', 'repo-page-dataset-acm_papers.csv'])
  })

  it('walks the dataset links with the arrow keys, Home and End', async () => {
    server.use(oneRepository(), demoWorld())
    const user = userEvent.setup()
    openAt(`/repositories/${DEMO_REPO.acm}?tab=datasets`)
    const table = await screen.findByRole('table', { name: 'The repository’s datasets' }, { timeout: 5000 })
    const link = (name: RegExp) => within(table).getByRole('link', { name })
    link(/acm_papers/).focus()
    await user.keyboard('{ArrowDown}')
    expect(link(/researchers/)).toHaveFocus()
    await user.keyboard('{End}')
    expect(link(/Citation graph/)).toHaveFocus()
    await user.keyboard('{Home}')
    expect(link(/acm_papers/)).toHaveFocus()
  })
})
