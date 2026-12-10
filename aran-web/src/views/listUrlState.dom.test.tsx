import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { DatasetsListView } from './DatasetsListView'
import { RepositoriesListView } from './RepositoriesListView'
import { ProjectListView } from './ProjectListView'
import { typeFast } from '@/test/typeFast'
import { useProjectsStore } from '@/stores/projectsStore'
import { withQueryClient } from '@/test/withQueryClient'
import { Address } from '@/test/Address'
import { renderAt } from '@/test/routing'

/**
 * The lists keep their state in the URL (UI audit J8-P5, C4): a reload or a shared link shows the
 * same search, kind and order, the same open repository, the same dataset tab — and the kind
 * filter calls each kind what the rows' chips call it, with every kind offered (J2-F28: Datasets
 * had no Tap; "Relational" sat beside "RELATIONAL DB").
 */

function at(path: string, element: React.ReactNode, pattern: string) {
  return renderAt(path, [[pattern, element], ['/datasets/:datasetId', <DatasetsListView />]])
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [], status: 'idle', activeProjectId: null } as never)
})

describe('the Datasets list', () => {
  it('reads its search and kind from the address, and writes them back as they change', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    at('/datasets?kind=FILE_SYSTEM&q=json', <DatasetsListView />, '/datasets')
    expect(await screen.findByTestId('datasets-row-semantic_papers.json', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('datasets-row-acm_papers.csv')).toBeNull()
    expect(screen.getByRole('searchbox', { name: 'Search datasets' })).toHaveValue('json')
    const group = screen.getByRole('group', { name: 'Filter datasets by kind' })
    expect(within(group).getByRole('button', { name: 'FILE SYSTEM' })).toHaveAttribute('aria-pressed', 'true')
    // Every kind a row can be is offered, Tap included, in the chips' own words.
    expect(within(group).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['All', 'RELATIONAL DB', 'FILE SYSTEM', 'OBJECT STORAGE', 'ICEBERG REST', 'SINGER TAP'])

    await user.click(within(group).getByRole('button', { name: 'All' }))
    await user.clear(screen.getByRole('searchbox', { name: 'Search datasets' }))
    // The search reaches the address once typing pauses (useUrlText), not on every key.
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/datasets$/))
    expect(await screen.findByTestId('datasets-row-acm_papers.csv')).toBeVisible()

    await user.click(screen.getByRole('button', { name: /dataset identifier/ }))
    expect(screen.getByTestId('address')).toHaveTextContent('/datasets?sort=name%3Aasc')
  })

  it('the name is a link to the dataset, the tab goes in the address, and closing returns to the filtered list', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    at('/datasets?q=acm', <DatasetsListView />, '/datasets')
    const link = await screen.findByRole('link', { name: 'acm_papers.csv' }, { timeout: 5000 })
    await user.click(link)
    expect(await screen.findByTestId('dataset-detail')).toBeVisible()
    await user.click(screen.getByTestId('dataset-tab-profile'))
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/datasets\/[^?]+\?tab=profile$/)
    await user.click(screen.getByTestId('dataset-close'))
    expect(screen.getByTestId('address')).toHaveTextContent('/datasets?q=acm')
  })

  it('a link to a dataset with a tab opens that tab', async () => {
    server.use(demoWorld())
    // Discover the demo dataset's id from the list, then open its link with ?tab=.
    const first = at('/datasets', <DatasetsListView />, '/datasets')
    const href = (await screen.findByRole('link', { name: 'acm_papers.csv' }, { timeout: 5000 })).getAttribute('href')!
    first.unmount()
    at(`${href}?tab=constraints`, <DatasetsListView />, '/datasets')
    expect(await screen.findByTestId('dataset-constraint-class-select', {}, { timeout: 5000 })).toBeVisible()
  })
})

describe('the Repositories list', () => {
  it('opens the repository the address names, and closing it clears the address', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    const first = at('/repositories', <RepositoriesListView />, '/repositories')
    const link = await screen.findByRole('link', { name: 'ACM Digital Library' }, { timeout: 5000 })
    const search = link.getAttribute('href')!
    expect(search).toMatch(/^\/repositories\?repo=/)
    first.unmount()

    at(search, <RepositoriesListView />, '/repositories')
    const sheet = await screen.findByRole('dialog', { name: 'Repository ACM Digital Library' }, { timeout: 5000 })
    expect(sheet).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/repositories$/)
  })
})

/**
 * A search box is typed into at the browser's pace, not React's (C4 review). Driven by the address
 * alone, each key reset the field to the text before the router's transition rendered, so the next
 * key landed on stale text — "abcdefghijklmnop" became "p", "semantic" became "enic". `typeFast`
 * delivers the keys the way a busy browser does (user-event's `act()` would hide the loss).
 */
describe('the list search boxes keep every keystroke', () => {
  it('Datasets: the whole word is in the box, filters the rows, and reaches the address', async () => {
    server.use(demoWorld())
    at('/datasets', <DatasetsListView />, '/datasets')
    expect(await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })).toBeVisible()
    const box = screen.getByRole('searchbox', { name: 'Search datasets' }) as HTMLInputElement
    await typeFast(box, 'semantic')
    expect(box).toHaveValue('semantic')
    expect(screen.queryByTestId('datasets-row-acm_papers.csv')).toBeNull()
    expect(screen.getByTestId('datasets-row-semantic_papers.json')).toBeVisible()
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/datasets\?q=semantic$/))
    expect(box).toHaveValue('semantic')
  })

  it('Repositories: a cleared box takes the new word whole, with the other parameters kept', async () => {
    server.use(demoWorld())
    at('/repositories?kind=FILE_SYSTEM&q=old', <RepositoriesListView />, '/repositories')
    const box = await screen.findByRole('searchbox', { name: 'Search repositories' }) as HTMLInputElement
    expect(box).toHaveValue('old')
    await typeFast(box, 'acm_papers', { clearFirst: true })
    expect(box).toHaveValue('acm_papers')
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/repositories\?kind=FILE_SYSTEM&q=acm_papers$/))
  })

  it('Projects: the whole word is in the box and reaches the address', async () => {
    server.use(demoWorld())
    at('/projects', <ProjectListView />, '/projects')
    const box = await screen.findByRole('searchbox', { name: 'Search projects' }) as HTMLInputElement
    await typeFast(box, 'abcdefghijklmnop', { clearFirst: true })
    expect(box).toHaveValue('abcdefghijklmnop')
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/projects\?q=abcdefghijklmnop$/))
  })

  it('Projects: an empty list calls a project neither a workspace nor read by the whole organization', async () => {
    // A project's schema is read by its members and the owners only; "every member of the
    // organization" was untrue once each project had a schema of its own.
    server.use(http.get('/api/projects', () => HttpResponse.json([])), demoWorld())
    at('/projects', <ProjectListView />, '/projects')
    expect(await screen.findByText('A project holds the repositories, datasets, alignments and constraints of one integration model, and a schema of its own. Its members and the organization’s owners query that schema.', {}, { timeout: 5000 }))
      .toBeInTheDocument()
    expect(screen.queryByText(/workspace/)).toBeNull()
    expect(screen.queryByText(/Every member of the organization/)).toBeNull()
  })

  it('a search the address gets from elsewhere (Back, a link) replaces the text in the box', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    render(withQueryClient(
      <MemoryRouter initialEntries={['/projects?q=first']}>
        <Routes>
          <Route path="/projects" element={<><ProjectListView /><Address /><Link to="/projects?q=second">elsewhere</Link></>} />
        </Routes>
      </MemoryRouter>,
    ))
    const box = await screen.findByRole('searchbox', { name: 'Search projects' })
    expect(box).toHaveValue('first')
    await user.click(screen.getByRole('link', { name: 'elsewhere' }))
    expect(box).toHaveValue('second')
  })
})
