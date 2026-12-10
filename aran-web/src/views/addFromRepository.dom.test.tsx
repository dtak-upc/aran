import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { http, HttpResponse } from 'msw'
import { DEMO_PROJECT_ID, DEMO_REPO, DEMO_REPOSITORIES, DEMO_TENANT_ID } from '@/services/demo/demoWorld'
import type { DataRepository } from '@/services/types'
import { DatasetsListView } from './DatasetsListView'
import { RepositoriesListView } from './RepositoriesListView'

/**
 * J2-F9: datasets are added from the repository they come from — the Repositories row's "Add
 * datasets" opens the sheet with that repository already chosen — and the list says how fresh
 * each dataset is (J2-F17), against the demo scenario served as MSW handlers.
 */

function renderApp(path: string) {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/datasets" element={<DatasetsListView />} />
        <Route path="/datasets/:datasetId" element={<DatasetsListView />} />
        <Route path="/repositories" element={<RepositoriesListView />} />
      </Routes>
    </MemoryRouter>,
  ))
}

describe('adding datasets from a repository', () => {
  it('the Repositories row opens the add sheet on that repository', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    renderApp('/repositories')
    const row = await screen.findByTestId('repos-row-Semantic Scholar', {}, { timeout: 5000 })
    await user.click(within(row).getByTestId('repos-add-datasets-Semantic Scholar'))

    const sheet = await screen.findByTestId('dataset-add-dialog', {}, { timeout: 5000 })
    expect(within(sheet).getByTestId('datasets-add-repository')).toHaveValue(DEMO_REPO.semantic)
    // A file-system repository takes uploads only.
    expect(within(sheet).getByTestId('dataset-mode-upload')).toBeVisible()
    expect(within(sheet).queryByTestId('dataset-mode-live')).toBeNull()
  })

  it('the datasets list has a Freshness column that says an upload is one', async () => {
    server.use(demoWorld())
    renderApp('/datasets')
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    expect(within(row).getByTestId('datasets-freshness-acm_papers.csv')).toHaveTextContent('by new upload')
  })

  it('a link to a repository the list does not hold says so, and offers the sheet anyway (C3 review)', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    renderApp('/datasets?add=repo-deleted-long-ago')
    const notice = await screen.findByTestId('datasets-add-repository-missing', {}, { timeout: 5000 })
    expect(notice).toHaveTextContent('was not found')
    expect(screen.queryByTestId('dataset-add-dialog')).toBeNull()

    await user.click(within(notice).getByRole('button', { name: 'Choose a repository' }))
    expect(await screen.findByTestId('dataset-add-dialog')).toBeVisible()
    expect(screen.queryByTestId('datasets-add-repository-missing')).toBeNull()
  })

  it('marks every repository whose datasets are read live — an Iceberg catalog too, worded for its kind (J2-F17, C3 review)', async () => {
    const iceberg: DataRepository = {
      id: 'repo-lake', projectId: DEMO_PROJECT_ID, tenantId: DEMO_TENANT_ID, name: 'Lakehouse', description: '',
      type: 'ICEBERG_REST', catalogUri: 'https://catalog.example/v1', provider: 'S3',
    }
    const warehouse: DataRepository = {
      id: 'repo-pg', projectId: DEMO_PROJECT_ID, tenantId: DEMO_TENANT_ID, name: 'Warehouse', description: '',
      type: 'RELATIONAL_DB', engine: 'POSTGRESQL', host: 'db', port: 5432, database: 'sales', federated: true,
    }
    const all = [...DEMO_REPOSITORIES, iceberg, warehouse]
    server.use(demoWorld())
    server.use(
      http.get('/api/repositories', () => HttpResponse.json(all)),
      http.get(`/api/projects/${DEMO_PROJECT_ID}/repositories`, () => HttpResponse.json(all)),
    )
    renderApp('/repositories')
    const lake = await screen.findByTestId('repos-row-Lakehouse', {}, { timeout: 5000 })
    expect(within(lake).getByTestId('repos-live-Lakehouse')).toHaveTextContent('reads live')
    expect(within(screen.getByTestId('repos-row-Warehouse')).getByTestId('repos-live-Warehouse')).toHaveTextContent('live')
    expect(within(screen.getByTestId('repos-row-Semantic Scholar')).queryByTestId('repos-live-Semantic Scholar')).toBeNull()
  })
})

