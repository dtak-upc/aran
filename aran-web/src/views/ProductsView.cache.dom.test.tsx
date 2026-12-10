import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { ProductsView } from './ProductsView'
import { QueryProvider } from '@/components/QueryProvider'
import { createQueryClient } from '@/services/queryClient'
import { server } from '@/test/server'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import type { DataProduct, Job, Project } from '@/services/types'

/**
 * The Products page over the query cache (UI Tier C7): a project's list is painted from its last
 * answer, and a materialization that ends re-reads it once — the cache's job wiring and the
 * page's own settle listener share one request — without blanking the table to "loading…".
 */

const PROJECT = { id: 'p1', name: 'papers', color: '#123456' } as Project

const product = (status: DataProduct['status'], rowCount: number | null): DataProduct => ({
  id: 'prod-1', projectId: 'p1', name: 'acm_titles', description: null, oql: 'SELECT title FROM Int_acm',
  schemaVersionId: 'sv-1', accessMode: 'MATERIALIZED', status, snapshotId: rowCount === null ? null : 'snap-1',
  rowCount, materializedAt: rowCount === null ? null : '2026-09-30T10:00:00Z', lastError: null, createdBy: null,
  createdAt: '2026-09-01T09:00:00Z',
} as DataProduct)

const job = (status: Job['status']) => ({
  id: 'job-m', projectId: 'p1', jobType: 'product:materialize', status, parameters: { productId: 'prod-1' },
  progressStage: null, progressPercent: null, result: null, errorCode: null, errorMessage: null, createdBy: null,
  createdAt: '2026-09-30T10:00:00Z', startedAt: '2026-09-30T10:00:00Z', finishedAt: null, subject: null,
}) as unknown as Job

let current: DataProduct
let productReads: number

beforeEach(() => {
  useProjectsStore.setState({ projects: [PROJECT], status: 'ready', activeProjectId: 'p1', loadError: null, error: null })
  useJobsStore.setState({ jobs: {} })
  current = product('MATERIALIZING', null)
  productReads = 0
  server.use(
    http.get('/api/projects/p1/products', () => {
      productReads += 1
      return HttpResponse.json([current])
    }),
    http.get('/api/schema/versions', () => HttpResponse.json([])),
  )
})

const view = (client = createQueryClient()) => (
  <QueryProvider client={client} channel={null}>
    <MemoryRouter initialEntries={['/products']}><ProductsView cubesEnabled={false} /></MemoryRouter>
  </QueryProvider>
)

describe('the Products list (UI Tier C7)', () => {
  it('a materialization that ends re-reads the list once, and the row catches up in place', async () => {
    render(view())
    await screen.findByTestId('product-row-acm_titles')
    useJobsStore.getState().upsert(job('RUNNING'))

    current = product('READY', 1234)
    useJobsStore.getState().upsert(job('SUCCEEDED'))

    await waitFor(() => expect(within(screen.getByTestId('product-row-acm_titles')).getByText(/1,?234/)).toBeInTheDocument())
    expect(productReads, 'the cache\'s job wiring and the page\'s settle listener share one re-read').toBe(2)
    expect(screen.queryByText('loading…')).not.toBeInTheDocument()
  })

  it('a return to the page paints the project\'s products from the last answer', async () => {
    const client = createQueryClient()
    const first = render(view(client))
    await screen.findByTestId('product-row-acm_titles')
    first.unmount()

    render(view(client))
    expect(screen.getByTestId('product-row-acm_titles'), 'on screen before the re-read answers').toBeInTheDocument()
    await waitFor(() => expect(productReads).toBe(2))
  })

  it('a failed first read with no rows says so and offers Retry, never an empty body (J8-F2)', async () => {
    let fail = true
    server.use(http.get('/api/projects/p1/products', () => {
      productReads += 1
      return fail
        ? HttpResponse.json({ title: 'Internal Server Error', detail: 'the registry is down' }, { status: 500 })
        : HttpResponse.json([current])
    }))
    render(view())

    const failure = await screen.findByTestId('products-load-error')
    expect(failure).toHaveTextContent('the registry is down')
    expect(screen.queryByText(/No data products yet/)).not.toBeInTheDocument()
    // No count it does not have beside the failure (review 2 of C7: it read "0 products").
    expect(screen.getByTestId('products-count')).toHaveTextContent('— products')

    fail = false
    screen.getByTestId('products-retry').click()
    expect(await screen.findByTestId('product-row-acm_titles')).toBeInTheDocument()
    expect(screen.queryByTestId('products-load-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('products-count')).toHaveTextContent('1 product')
  })

  it('says no count while the first read is out (review 2 of C7)', async () => {
    let release: () => void = () => {}
    server.use(http.get('/api/projects/p1/products', async () => {
      await new Promise<void>((r) => { release = r })
      return HttpResponse.json([current])
    }))
    render(view())

    expect(await screen.findByTestId('products-count')).toHaveTextContent('— products')
    expect(screen.getByTestId('products-count')).not.toHaveTextContent('0 products')
    release()
    await waitFor(() => expect(screen.getByTestId('products-count')).toHaveTextContent('1 product'))
  })
})
