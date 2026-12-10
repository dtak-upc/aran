import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { ProductsView } from './ProductsView'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { deferred, slowBody } from '@/test/async'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import type { DataProduct, Project, ProductSources, QueryRunResult, SchemaVersion } from '@/services/types'

/**
 * Downloading every row of a data product from its page (UI Tier D5, J8-F21): the file's progress
 * is on the page — against its announced size for a stored snapshot, as "waiting for the server"
 * while a virtual product recomputes — and a person can stop waiting, which is said as what it is
 * (their own act, the work on the server going on) and never as a failure.
 */

const PROJECT = { id: 'pr1', name: 'Research', color: '#123456' } as Project

const product = (over: Partial<DataProduct> = {}): DataProduct => ({
  id: 'p1', projectId: 'pr1', name: 'papers', description: 'Every paper', oql: 'SELECT IPaper.title FROM IPaper',
  schemaVersionId: 'sv-2', accessMode: 'MATERIALIZED', status: 'READY', snapshotId: 'snap-1', rowCount: 3,
  materializedAt: '2026-09-01T00:00:00Z', lastError: null, createdBy: 'u1', createdAt: '2026-08-01T00:00:00Z',
  builtAgainstVersionId: 'sv-2', tableName: 'papers', servedOverIceberg: true,
  columns: [{ name: 'title', typeName: 'VARCHAR', jdbcType: 12 }], createdByName: 'Ada Lovelace', ...over,
})

const versions: SchemaVersion[] = [
  { id: 'sv-2', projectId: 'pr1', versionNumber: 2, status: 'ACTIVE', createdAt: '2026-08-01T00:00:00Z', createdBy: null, promotedAt: '2026-08-01T00:00:00Z', notes: null, canRollBack: false },
]
const sources: ProductSources = { planned: true, reason: null, leaves: [] }
const PREVIEW: QueryRunResult = {
  headers: ['title'], headerNames: ['title'], rows: [['RDF']], rowCount: 1, truncated: false, hasMore: false, elapsedMs: 1,
} as QueryRunResult

function answer(p: DataProduct) {
  server.use(
    http.get('/api/projects/pr1/products', () => HttpResponse.json([p])),
    http.get('/api/schema/versions', () => HttpResponse.json(versions)),
    http.get('/api/projects/pr1/products/:id/sources', () => HttpResponse.json(sources)),
    http.get('/api/projects/pr1/products/:id/preview', () => HttpResponse.json(PREVIEW)),
  )
}

async function openPreviewTab() {
  render(withQueryClient(
    <MemoryRouter initialEntries={['/products/p1?tab=preview']}>
      <Routes><Route path="/products/:productId" element={<ProductsView cubesEnabled={false} />} /></Routes>
    </MemoryRouter>,
  ))
  return screen.findByTestId('product-download', {}, { timeout: 5000 })
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [PROJECT], status: 'ready', activeProjectId: 'pr1', loadError: null, error: null })
  useJobsStore.setState({ jobs: {}, loadedAt: null, loadState: 'idle', loadError: null })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:product')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  HTMLAnchorElement.prototype.click = vi.fn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('downloading a product from its page (D5)', { timeout: 20_000 }, () => {
  it('shows a stored snapshot arriving against its announced size, then clears when the file is whole', async () => {
    answer(product())
    const held = deferred()
    server.use(http.get('/api/iceberg/files/p1/snap-1/data/data.parquet', () => new HttpResponse(slowBody('PAR1', 'xxxx', held.promise), {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '8' },
    })))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    await waitFor(() => expect(screen.getByTestId('product-download-progress-text')).toHaveTextContent('Downloading papers.parquet — 4 B of 8 B (50%)'))
    expect(screen.getByTestId('product-download-all')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stop download' })).toBeInTheDocument()

    held.resolve()

    await waitFor(() => expect(screen.queryByTestId('product-download-progress')).toBeNull())
    expect(screen.getByTestId('product-download-all')).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a stopped download says it was stopped and saved nothing — a note, not an error', async () => {
    answer(product())
    const held = deferred()
    server.use(http.get('/api/iceberg/files/p1/snap-1/data/data.parquet', () => new HttpResponse(slowBody('PAR1', 'xxxx', held.promise), {
      headers: { 'Content-Length': '8' },
    })))
    const user = userEvent.setup()
    await openPreviewTab()
    await user.click(screen.getByTestId('product-download-all'))
    await screen.findByRole('button', { name: 'Stop download' })

    await user.click(screen.getByRole('button', { name: 'Stop download' }))

    const note = await screen.findByTestId('product-download-note')
    expect(note).toHaveTextContent('Download stopped — nothing was saved.')
    expect(note).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    held.resolve()
  })

  it('a virtual product waits for the server first; stopping that wait ends it without cancelling the query', async () => {
    answer(product({ accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null }))
    const busy = deferred()
    server.use(http.post('/api/query/export', async () => {
      await busy.promise
      return new HttpResponse('title\n', { headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv' } })
    }))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    const bar = await screen.findByTestId('product-download-progress')
    expect(bar).toHaveAttribute('data-phase', 'preparing')
    expect(bar).toHaveTextContent('recomputes the product first')

    await user.click(screen.getByRole('button', { name: 'Stop waiting' }))

    const note = await screen.findByTestId('product-download-note')
    expect(note).toHaveTextContent(/Stopped waiting for the export/)
    expect(note).toHaveTextContent(/may still be running on the server/)
    expect(screen.queryByRole('alert')).toBeNull()
    busy.resolve()
  })

  it('a refusal is still an error, announced as one', async () => {
    answer(product())
    server.use(http.get('/api/iceberg/files/p1/snap-1/data/data.parquet', () => HttpResponse.json({ error: { message: 'No such file for a current snapshot of a product you can read.', type: 'NotFoundException', code: 404 } }, { status: 404 })))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer served/)
    expect(screen.queryByTestId('product-download-note')).toBeNull()
  })
})

/**
 * A failed download is said in the page's error block, not a bare alert span (Tier D merge review:
 * `downloadFailureMessage` flattened the ApiError to a string, so the correlation id it now
 * carries never reached the page): what failed, the sentence, the reference where one is worth
 * quoting (a server fault or a timeout — `errorReference`, J8-F4), and Retry only where it can
 * succeed.
 */
describe('a failed product download (D5 with D7)', { timeout: 20_000 }, () => {
  const FILE = '/api/iceberg/files/p1/snap-1/data/data.parquet'

  it('a snapshot no longer served (404) says what to do, and offers no Retry that would ask for the same snapshot', async () => {
    answer(product())
    server.use(http.get(FILE, () => HttpResponse.json({ error: { message: 'No such file for a current snapshot of a product you can read.', type: 'NotFoundException', code: 404 } }, { status: 404, headers: { 'X-Correlation-ID': 'corr-404' } })))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    const block = await screen.findByTestId('product-download-error')
    expect(block).toHaveAttribute('role', 'alert')
    expect(block).toHaveTextContent("Couldn't download every row")
    expect(block).toHaveTextContent('This snapshot is no longer served — reload the list to pick up the current one, or refresh the product to rebuild it.')
    expect(within(block).queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('a server fault shows the correlation id the server echoed, copyable for support, and Retry downloads again', async () => {
    answer(product())
    let calls = 0
    server.use(http.get(FILE, () => {
      calls += 1
      return calls === 1
        ? HttpResponse.json({ error: { message: 'the lake did not answer', type: 'InternalServerError', code: 500 } }, { status: 500, headers: { 'X-Correlation-ID': 'corr-500' } })
        : new HttpResponse('PAR1xxxx', { headers: { 'Content-Length': '8', 'Content-Type': 'application/octet-stream' } })
    }))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    const block = await screen.findByTestId('product-download-error')
    expect(block).toHaveTextContent('the lake did not answer')
    expect(within(block).getByTestId('error-reference')).toHaveTextContent('corr-500')
    expect(within(block).getByRole('button', { name: 'Copy the reference' })).toBeInTheDocument()

    await user.click(within(block).getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.queryByTestId('product-download-error')).toBeNull())
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled())
    expect(calls).toBe(2)
  })

  it('a licence refusal (402) reads as the licence sentence, with no Retry', async () => {
    answer(product())
    server.use(http.get(FILE, () => HttpResponse.json({
      title: 'License limit exceeded', status: 402, errorCode: 'LICENSE_LIMIT_EXCEEDED',
      detail: "license limit 'maxMonthlyEgressBytes' exceeded: 54760833024 / 53687091200",
      limit: 'maxMonthlyEgressBytes', currentUsage: 51 * 1024 ** 3, maxAllowed: 50 * 1024 ** 3,
    }, { status: 402 })))
    const user = userEvent.setup()
    await openPreviewTab()

    await user.click(screen.getByTestId('product-download-all'))

    const block = await screen.findByTestId('product-download-error')
    expect(block).toHaveTextContent(/Your organization has sent .+ to clients in the last 30 days/)
    expect(block).not.toHaveTextContent('license limit')
    expect(within(block).queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})
