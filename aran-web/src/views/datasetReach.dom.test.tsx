import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { Address } from '@/test/Address'
import { renderAt } from '@/test/routing'
import { DatasetsListView } from './DatasetsListView'
import { RepositoriesListView } from './RepositoriesListView'
import { DEMO_DATASET, DEMO_DATASETS, DEMO_PROJECT_ID, DEMO_REPO } from '@/services/demo/demoWorld'
import type { Dataset, DatasetReach } from '@/services/types'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'

/**
 * Whether queries read a dataset yet, said where the dataset is shown: the first line of its
 * Overview (the whole sentence, with the step that changes it), and a short line under the status
 * badge on the Datasets list and on its repository's page. The links make the dataset's project the
 * working one first, since the Alignments page and the workbench read it.
 */

const policiesPath = `/api/projects/${DEMO_PROJECT_ID}/repositories/${DEMO_REPO.acm}/datasets/refresh-policies`

function withAcm(over: Partial<Dataset>) {
  return http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) =>
    d.id === DEMO_DATASET.acm ? { ...d, ...over } : d)))
}

const reach = (r: Partial<DatasetReach> & Pick<DatasetReach, 'state'>): DatasetReach =>
  ({ versionNumber: null, draftVersionNumber: null, classes: [], ...r })

function openPage(path: string) {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/datasets" element={<><DatasetsListView /><Address /></>} />
        <Route path="/datasets/:datasetId" element={<><DatasetsListView /><Address /></>} />
        <Route path="/alignments" element={<Address />} />
        <Route path="/classes/:name" element={<Address />} />
      </Routes>
    </MemoryRouter>,
  ))
}

beforeEach(() => {
  useJobsStore.setState({ jobs: {}, loadedAt: Date.now(), loadState: 'idle', loadError: null } as never)
  useProjectsStore.setState({ activeProjectId: null } as never)
})

describe('the dataset page says whether queries read it, first on its Overview', () => {
  it('live: the version, each class it feeds as a link, and a way to query it', async () => {
    server.use(demoWorld(), http.get(policiesPath, () => HttpResponse.json([])))
    openPage(`/datasets/${DEMO_DATASET.acm}`)
    const line = await screen.findByTestId('dataset-reach', {}, { timeout: 5000 })
    expect(line).toHaveAttribute('role', 'status')
    expect(line).toHaveTextContent('Queries read this in v2 as IPaper. Query it')
    expect(within(line).getByRole('link', { name: 'IPaper' })).toHaveAttribute('href', '/classes/IPaper')
    expect(within(line).getByRole('link', { name: 'Query it' })).toHaveAttribute('href', '/oql')
    // It comes before everything else the Overview shows.
    const overview = screen.getByTestId('dataset-overview-identifier').closest('.grid')!
    expect(overview.firstElementChild).toBe(line)
  })

  it('an earlier copy: says so, and its link makes the project the working one before it opens the compile stage', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])),
      withAcm({ reach: reach({ state: 'LIVE_OLDER_COPY', versionNumber: 2, classes: ['IPaper'] }) }), demoWorld())
    const user = userEvent.setup()
    openPage(`/datasets/${DEMO_DATASET.acm}`)
    const line = await screen.findByTestId('dataset-reach', {}, { timeout: 5000 })
    expect(line).toHaveTextContent(
      'Queries read an earlier copy of this. They read the newest copy once the schema is rebuilt and promoted.')
    await user.click(within(line).getByRole('link', { name: 'Rebuild the schema' }))
    expect(useProjectsStore.getState().activeProjectId).toBe(DEMO_PROJECT_ID)
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments?stage=compile')
  })

  it('a class link makes the dataset\'s project the working one before it opens the class, whose page reads that project', async () => {
    server.use(demoWorld(), http.get(policiesPath, () => HttpResponse.json([])))
    const user = userEvent.setup()
    openPage(`/datasets/${DEMO_DATASET.acm}`)
    const line = await screen.findByTestId('dataset-reach', {}, { timeout: 5000 })
    await user.click(within(line).getByRole('link', { name: 'IPaper' }))
    expect(useProjectsStore.getState().activeProjectId).toBe(DEMO_PROJECT_ID)
    expect(screen.getByTestId('address')).toHaveTextContent('/classes/IPaper')
  })

  it('a version held for review is said beside it, with a way to review it', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), withAcm({
      bootstrapStatus: 'DRIFTED',
      pendingVersion: { filename: 'acm_v2.csv', uploadedAt: '2026-10-01T09:00:00Z', uploadedBy: null },
    }), demoWorld())
    openPage(`/datasets/${DEMO_DATASET.acm}`)
    const pending = await screen.findByTestId('dataset-reach-pending', {}, { timeout: 5000 })
    expect(pending).toHaveTextContent('A new version waits for your review; queries read the current copy. Review it')
    expect(within(pending).getByRole('link', { name: 'Review it' })).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
  })

  it('says nothing when the server did not say: an older server, or a fixture without it', async () => {
    server.use(http.get(policiesPath, () => HttpResponse.json([])), withAcm({ reach: undefined }), demoWorld())
    openPage(`/datasets/${DEMO_DATASET.acm}`)
    await screen.findByTestId('dataset-overview-identifier', {}, { timeout: 5000 })
    expect(screen.queryByTestId('dataset-reach')).toBeNull()
  })
})

describe('the Datasets list says it under the status badge, in a short form', () => {
  it('a line of its own in the name cell, apart from the badge, whose text stays as it was', async () => {
    server.use(withAcm({ reach: reach({ state: 'NOT_ENROLLED' }) }), demoWorld())
    const user = userEvent.setup()
    openPage('/datasets')
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    const line = within(row).getByTestId('datasets-reach-acm_papers.csv')
    const badge = within(row).getByTestId('datasets-status-acm_papers.csv')
    expect(badge).toHaveTextContent(/^Ready$/)
    expect(line).not.toContainElement(badge)
    expect(badge.closest('td')).toContainElement(line)
    expect(line).toHaveTextContent('Queries do not read this yet Enroll it in the model')
    // A live dataset: one glance, no link.
    expect(within(screen.getByTestId('datasets-row-researchers.json')).getByTestId('datasets-reach-researchers.json'))
      .toHaveTextContent(/^Queries read this · v2$/)

    await user.click(within(line).getByRole('link', { name: 'Enroll it in the model' }))
    expect(useProjectsStore.getState().activeProjectId).toBe(DEMO_PROJECT_ID)
    expect(screen.getByTestId('address')).toHaveTextContent('/alignments?stage=sources')
  })

  it('nothing where the badge already speaks: a failed bootstrap, or a reach that could not be checked', async () => {
    server.use(
      http.get('/api/datasets', () => HttpResponse.json(Object.values(DEMO_DATASETS).map((d) =>
        d.id === DEMO_DATASET.acm ? { ...d, bootstrapStatus: 'FAILED', reach: reach({ state: 'NOT_BOOTSTRAPPED' }) }
          : d.id === DEMO_DATASET.researchers ? { ...d, reach: reach({ state: 'UNKNOWN' }) } : d))), demoWorld())
    openPage('/datasets')
    const row = await screen.findByTestId('datasets-row-acm_papers.csv', {}, { timeout: 5000 })
    expect(within(row).queryByTestId('datasets-reach-acm_papers.csv')).toBeNull()
    expect(screen.queryByTestId('datasets-reach-researchers.json')).toBeNull()
  })
})

describe('the repository page\'s Datasets tab says it under each status', () => {
  it('a short line under the status chip', async () => {
    useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null } as never)
    server.use(withAcm({ reach: reach({ state: 'IN_DRAFT', draftVersionNumber: 3 }) }), demoWorld())
    renderAt(`/repositories/${DEMO_REPO.acm}?tab=datasets`,
      [['/repositories/:repositoryId', <RepositoriesListView />]])
    const table = await screen.findByTestId('repo-page-datasets', {}, { timeout: 5000 })
    const line = within(table).getByTestId('repo-page-reach-acm_papers.csv')
    expect(line).toHaveTextContent('Queries do not read this yet Promote v3')
    expect(within(line).getByRole('link', { name: 'Promote v3' })).toHaveAttribute('href', '/alignments?stage=compile')
  })
})
