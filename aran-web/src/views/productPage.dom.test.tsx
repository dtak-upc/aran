import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { ProductsView } from './ProductsView'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { renderAt } from '@/test/routing'
import useProjectsStore from '@/stores/projectsStore'
import { useJobsStore } from '@/stores/jobsStore'
import { useAuthStore } from '@/stores/authStore'
import type { DataProduct, Me, Project, ProductSources, ProductUsage, QueryRunResult, SchemaVersion } from '@/services/types'
import { expectAnatomy } from '@/test/anatomy'

/**
 * A data product's own page (UI Tier C1): it opens from its row's link (J6-F8 — the old panel
 * rendered below a long list, out of view and out of a keyboard's reach), says what it reads and
 * how fresh each source is (J6-F2), why it is STALE (J6-F12), who reads it (J6-F9), and runs a
 * VIRTUAL product live only when asked (J6-F19).
 */

const PROJECT = { id: 'pr1', name: 'Research', color: '#123456' } as Project
const MONTH_AGO = new Date(Date.now() - 30 * 86_400_000).toISOString()

const product = (over: Partial<DataProduct> = {}): DataProduct => ({
  id: 'p1', projectId: 'pr1', name: 'papers', description: 'Every paper', oql: 'SELECT IPaper.title FROM IPaper',
  schemaVersionId: 'sv-2', accessMode: 'MATERIALIZED', status: 'READY', snapshotId: 'snap-1', rowCount: 3,
  materializedAt: '2026-09-01T00:00:00Z', lastError: null, createdBy: 'u1', createdAt: '2026-08-01T00:00:00Z',
  builtAgainstVersionId: 'sv-2', tableName: 'papers', servedOverIceberg: true,
  columns: [{ name: 'title', typeName: 'VARCHAR', jdbcType: 12 }], createdByName: 'Ada Lovelace', ...over,
})

const versions: SchemaVersion[] = [
  { id: 'sv-3', projectId: 'pr1', versionNumber: 3, status: 'ACTIVE', createdAt: '2026-09-20T00:00:00Z', createdBy: null, promotedAt: '2026-09-20T09:00:00Z', notes: null, canRollBack: false },
  { id: 'sv-2', projectId: 'pr1', versionNumber: 2, status: 'HISTORICAL', createdAt: '2026-08-01T00:00:00Z', createdBy: null, promotedAt: '2026-08-01T00:00:00Z', notes: null, canRollBack: false },
]

const sources: ProductSources = {
  planned: true, reason: null,
  leaves: [{
    datasetId: 'd1', datasetName: 'acm_papers.csv', repositoryId: 'r1', repositoryName: 'uploads', projectId: 'pr1',
    access: 'SNAPSHOT', copyAt: MONTH_AGO, copyHow: 'ATTACHED', refreshEverySeconds: null,
  }],
}

const PREVIEW: QueryRunResult = {
  headers: ['title'], headerNames: ['title'], rows: [['RDF']], rowCount: 1, truncated: false, hasMore: false, elapsedMs: 1,
} as QueryRunResult

let products: DataProduct[]
let previews: number

function answer(extra: Parameters<typeof server.use> = []) {
  previews = 0
  server.use(
    ...extra,
    http.get('/api/projects/pr1/products', () => HttpResponse.json(products)),
    http.get('/api/schema/versions', () => HttpResponse.json(versions)),
    http.get('/api/projects/pr1/products/:id/sources', () => HttpResponse.json(sources)),
    http.get('/api/projects/pr1/products/:id/preview', () => {
      previews += 1
      return HttpResponse.json(PREVIEW)
    }),
  )
}

function open(path: string) {
  return renderAt(path, [
    ['/products', <ProductsView cubesEnabled={false} />],
    ['/products/:productId', <ProductsView cubesEnabled={false} />],
  ])
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [PROJECT], status: 'ready', activeProjectId: 'pr1', loadError: null, error: null })
  useJobsStore.setState({ jobs: {}, loadedAt: null, loadState: 'idle', loadError: null })
  products = [product()]
})

describe('the product page', () => {
  it('opens from its row’s link onto its own page: a named article whose sections are tabs (J6-F8)', async () => {
    answer()
    const user = userEvent.setup()
    open('/products')
    await user.click(await screen.findByTestId('product-open-papers', {}, { timeout: 5000 }))

    expect(screen.getByTestId('address')).toHaveTextContent('/products/p1')
    const page = await screen.findByRole('article', { name: /papers/ })
    expect(page).toBe(screen.getByTestId('product-detail'))
    expect(within(page).getByTestId('product-detail-name')).toHaveTextContent('papers')
    expect(within(page).getAllByRole('tab').map((t) => t.textContent))
      .toEqual(['Overview', 'Schema', 'Preview', 'Used by', 'Access', 'History'])
    expectAnatomy(within(page).getByRole('tablist', { name: 'Data product sections' }))
    // Created by a person, named (J6-F9).
    expect(within(page).getByTestId('product-created')).toHaveTextContent('by Ada Lovelace')

    // Back to the list, and focus returns to the row it came from.
    await user.click(screen.getByRole('link', { name: '← Data products' }))
    await waitFor(() => expect(screen.getByTestId('product-open-papers')).toHaveFocus())
  })

  it('lists what it reads with each copy’s age; a VIRTUAL product over a month-old upload says so (J6-F2)', async () => {
    products = [product({ accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    answer()
    open('/products/p1')
    const sourcesSection = await screen.findByTestId('product-sources', {}, { timeout: 5000 })
    expect(await within(sourcesSection).findByTestId('product-source-acm_papers.csv')).toHaveTextContent(/Lake copy taken 30 days ago/)
    expect(within(sourcesSection).getByRole('link', { name: 'acm_papers.csv' })).toHaveAttribute('href', '/datasets/d1')
    expect(within(sourcesSection).getByTestId('product-freshness-summary')).toHaveTextContent('from lake copies, not live sources')
    expect(screen.getByTestId('product-sources')).not.toHaveTextContent(/always fresh/i)
  })

  it('a source served from the copy pinned at the last promote names the pin, not the row\'s newer copy (C1 review 3)', async () => {
    products = [product({ accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    const sixHoursAgo = new Date(Date.now() - 6 * 3_600_000).toISOString()
    answer([http.get('/api/projects/pr1/products/:id/sources', () => HttpResponse.json({
      planned: true, reason: null, schemaVersion: 3, promotedAt: MONTH_AGO,
      leaves: [{
        datasetId: 'd1', datasetName: 'acm_papers.csv', repositoryId: 'r1', repositoryName: 'uploads', projectId: 'pr1',
        access: 'SNAPSHOT', copyAt: null, copyHow: null, refreshEverySeconds: 86_400, copyServes: 'PINNED', newerCopyAt: sixHoursAgo,
      }],
    } satisfies ProductSources))])
    open('/products/p1')
    const leaf = await screen.findByTestId('product-source-acm_papers.csv', {}, { timeout: 5000 })
    expect(leaf).toHaveTextContent(/Serves the copy pinned at v3 \(promoted .+\), at least 30 days old — a newer copy exists from .+ \(6 h ago\); no read serves it until the next promote\./)
    expect(leaf).not.toHaveTextContent(/before Aran recorded|fresh/i)
    const summary = screen.getByTestId('product-freshness-summary')
    expect(summary).toHaveTextContent('A copy pinned at v3 is read: it is at least 30 days old')
    expect(summary).not.toHaveTextContent('6 h')
  })

  it('a VIRTUAL product runs live only when asked; a stored snapshot loads when Preview opens (J6-F19)', async () => {
    products = [product({ id: 'v1', name: 'live', accessMode: 'VIRTUAL', snapshotId: null }), product()]
    answer()
    const user = userEvent.setup()
    const first = open('/products/v1?tab=preview')
    const run = await screen.findByTestId('product-preview-run', {}, { timeout: 5000 })
    expect(previews).toBe(0)
    await user.click(run)
    expect(await screen.findByTestId('product-preview')).toBeVisible()
    expect(previews).toBe(1)
    first.unmount()

    answer()
    open('/products/p1?tab=preview')
    expect(await screen.findByTestId('product-preview', {}, { timeout: 5000 })).toBeVisible()
    expect(previews).toBe(1)
    expect(screen.queryByTestId('product-preview-run')).toBeNull()
  })

  it('a STALE product says which version went active and what its copy was built against (J6-F12)', async () => {
    products = [product({ status: 'STALE' })]
    answer()
    open('/products/p1')
    expect(await screen.findByTestId('product-stale-reason', {}, { timeout: 5000 }))
      .toHaveTextContent(/Schema v3 went active on .+; its copy was built against v2/)
  })

  it('a VIRTUAL product a promote failed says it is not readable and how out — never "materialization" or "refresh" (review of C1)', async () => {
    products = [product({
      accessMode: 'VIRTUAL', status: 'FAILED', snapshotId: null, rowCount: null, materializedAt: null,
      builtAgainstVersionId: null,
      lastError: "Its query no longer resolves against the active schema v3: Unknown class 'IPaper'",
    })]
    answer()
    open('/products/p1')
    const alert = await screen.findByTestId('product-last-error', {}, { timeout: 5000 })
    expect(alert).toHaveTextContent("Not readable: Its query no longer resolves against the active schema v3: Unknown class 'IPaper'")
    expect(alert).toHaveTextContent('promote a schema it resolves against')
    expect(alert).not.toHaveTextContent(/materiali[sz]ation|refresh/i)
  })

  it('a product never built offers "Build", one with a snapshot "Refresh" — the same control', async () => {
    products = [product({ status: 'DRAFT', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    answer()
    const first = open('/products/p1')
    expect(await screen.findByTestId('product-header-refresh', {}, { timeout: 5000 })).toHaveTextContent(/^Build$/)
    first.unmount()

    products = [product()]
    open('/products/p1')
    expect(await screen.findByTestId('product-header-refresh', {}, { timeout: 5000 })).toHaveTextContent(/^Refresh$/)
  })

  it('a product whose first build failed is still one to build, and says so', async () => {
    products = [product({ status: 'FAILED', lastError: 'lake full', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    answer()
    open('/products/p1')
    expect(await screen.findByTestId('product-header-refresh', {}, { timeout: 5000 })).toHaveTextContent(/^Build$/)
    expect(screen.getByTestId('product-last-error')).toHaveTextContent('It has no snapshot yet; build it to make its first.')
  })

  it('a MATERIALIZED product whose build failed says it still serves its snapshot (review of C1)', async () => {
    products = [product({ status: 'FAILED', lastError: 'lake full' })]
    answer()
    open('/products/p1')
    const alert = await screen.findByTestId('product-last-error', {}, { timeout: 5000 })
    expect(alert).toHaveTextContent('Last materialization failed: lake full')
    expect(alert).toHaveTextContent('JDBC and Iceberg keep serving its last snapshot')
  })

  it('a product whose query no longer plans says so on its Overview, never listing stale sources (J6-F12)', async () => {
    answer([http.get('/api/projects/pr1/products/:id/sources', () =>
      HttpResponse.json({ planned: false, reason: "Unknown class 'IPaper'", leaves: [] }))])
    open('/products/p1')
    // A built MATERIALIZED product still serves its snapshot: only a refresh would fail (review of C1).
    const unplanned = await screen.findByTestId('product-sources-unplanned', {}, { timeout: 5000 })
    expect(unplanned).toHaveTextContent(
      "Its query no longer plans against the active schema, so a refresh would fail; it keeps serving its last snapshot: Unknown class 'IPaper'")
    expect(unplanned).toHaveAttribute('role', 'status')
    expect(unplanned).not.toHaveTextContent('reads nothing')
  })

  it('a VIRTUAL product whose query no longer plans says every read fails (review of C1)', async () => {
    products = [product({ accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    answer([http.get('/api/projects/pr1/products/:id/sources', () =>
      HttpResponse.json({ planned: false, reason: "Unknown class 'IPaper'", leaves: [] }))])
    open('/products/p1')
    const unplanned = await screen.findByTestId('product-sources-unplanned', {}, { timeout: 5000 })
    expect(unplanned).toHaveTextContent("so every read of it fails: Unknown class 'IPaper'")
    expect(unplanned).toHaveAttribute('role', 'alert')
  })

  it('a MATERIALIZED product lists what a refresh would read, apart from the age of its own rows (review of C1)', async () => {
    answer()
    open('/products/p1')
    const section = await screen.findByTestId('product-sources', {}, { timeout: 5000 })
    expect(within(section).getByRole('heading', { name: 'A refresh would read from' })).toBeVisible()
    expect(await within(section).findByTestId('product-freshness-summary'))
      .toHaveTextContent('Its rows are as of its last build')
  })

  it('says what its last build read — a live source and a placement-chosen copy side by side — as that build’s facts (UI Tier D6, J6-F16)', async () => {
    products = [product({
      materializedAt: '2026-09-30T08:30:00Z',
      build: {
        planning: { degraded: false, degradation: 'NONE', tripped: null, productions: 7, budget: 5000 },
        leaves: [
          { datasetId: 'd1', datasetName: 'people', repositoryName: 'warehouse', read: 'COPY', snapshotId: 'row-snap-2',
            copyAt: '2026-09-30T06:30:00Z', reason: 'snapshot wins on cost: 20 <= 10' },
          { datasetId: 'd2', datasetName: 'orders', repositoryName: 'warehouse', read: 'LIVE', snapshotId: null, copyAt: null, reason: null },
        ],
      },
    })]
    answer()
    open('/products/p1')

    const build = await screen.findByTestId('product-build-account', {}, { timeout: 5000 })
    expect(within(build).getByRole('heading', { name: 'How its last build read its sources' })).toBeVisible()
    expect(within(build).getByTestId('product-build-summary')).toHaveTextContent('Built from 1 live source and 1 lake copy.')
    expect(within(build).getByTestId('product-build-source-people')).toHaveTextContent(/A lake copy taken .+, 2 h before the build\./)
    expect(within(build).getByTestId('product-build-source-people')).toHaveTextContent('Chosen by the planner: snapshot wins on cost: 20 <= 10')
    expect(within(build).getByRole('link', { name: 'people' })).toHaveAttribute('href', '/datasets/d1')
    expect(within(build).getByTestId('product-build-source-orders')).toHaveTextContent('Read live from the source.')
    // Nothing to warn about for a fully costed plan, and the old claim is gone.
    expect(screen.queryByTestId('product-build-planning')).toBeNull()
    expect(screen.getByTestId('product-detail')).not.toHaveTextContent(/materialize from the live source/i)
  })

  it('flags a build whose plan the optimizer had to cut short — correct rows, possibly slower (UI Tier D6, J6-F16)', async () => {
    products = [product({
      build: {
        planning: { degraded: true, degradation: 'BEST_SO_FAR', tripped: 'PRODUCTION_BUDGET', productions: 120_000, budget: 100_000 },
        leaves: [{ datasetId: 'd1', datasetName: 'people', repositoryName: 'warehouse', read: 'LIVE', snapshotId: null, copyAt: null, reason: null }],
      },
    })]
    answer()
    open('/products/p1')

    const note = await screen.findByTestId('product-build-planning', {}, { timeout: 5000 })
    expect(note).toHaveTextContent(/best plan found so far/)
    expect(note).toHaveTextContent(/same rows/)
    expect(note).toHaveAttribute('role', 'status')
  })

  it('a built product with no recorded account says so, rather than implying it was all live (UI Tier D6)', async () => {
    products = [product({ build: null })]
    answer()
    open('/products/p1')

    const note = await screen.findByTestId('product-build-unrecorded', {}, { timeout: 5000 })
    expect(note).toHaveTextContent('How its last build read its sources was not recorded — it was built before builds kept that.')
    expect(screen.queryByTestId('product-build-account')).toBeNull()
  })

  // Tier D review: a build after V52 whose record could not be written or read is not one "built
  // before builds kept that" — the server says which (`buildProvenanceUnavailable`), the page too.
  it('a later build whose record is missing says this build did not record it, not that it predates the record (UI Tier D6)', async () => {
    products = [product({ build: null, buildProvenanceUnavailable: true })]
    answer()
    open('/products/p1')

    const note = await screen.findByTestId('product-build-unrecorded', {}, { timeout: 5000 })
    expect(note).toHaveTextContent('this build did not record how it read its sources')
    expect(note).not.toHaveTextContent('before builds kept that')
    expect(note).not.toHaveTextContent(/live/i)
    expect(screen.queryByTestId('product-build-account')).toBeNull()
  })

  it('a VIRTUAL product has no build to describe: every read recomputes (UI Tier D6)', async () => {
    products = [product({ accessMode: 'VIRTUAL', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null, build: null })]
    answer()
    open('/products/p1')
    await screen.findByTestId('product-sources', {}, { timeout: 5000 })
    expect(screen.queryByTestId('product-build-account')).toBeNull()
    expect(screen.queryByTestId('product-build-unrecorded')).toBeNull()
  })

  it('Used by says who reads it and how, and what the count leaves out (J6-F9)', async () => {
    const usage: ProductUsage = {
      days: 30,
      byKind: [
        { kind: 'JDBC', events: 4, rows: 120, bytes: 2048, lastAt: '2026-09-30T08:00:00Z' },
        { kind: 'MATERIALIZE', events: 1, rows: 3, bytes: 99, lastAt: '2026-09-01T00:00:00Z' },
      ],
      readers: [
        { userId: 'u1', name: 'Ada Lovelace', events: 4, lastAt: '2026-09-30T08:00:00Z' },
        { userId: null, name: null, events: 1, lastAt: '2026-09-02T00:00:00Z' },
      ],
    }
    answer([http.get('/api/projects/pr1/products/:id/usage', () => HttpResponse.json(usage))])
    open('/products/p1?tab=used-by')
    const kinds = await screen.findByTestId('product-usage-kinds', {}, { timeout: 5000 })
    expect(kinds).toHaveTextContent('JDBC statements')
    // Builds are history, not reads.
    expect(kinds).not.toHaveTextContent('builds')
    const readers = screen.getByTestId('product-readers')
    expect(readers).toHaveTextContent('Ada Lovelace')
    // The server leaves builds out of the readers (review of C1); a read with no person says so.
    expect(readers).toHaveTextContent('Not attributed to a person')
    expect(screen.getByTestId('product-used-by')).toHaveTextContent('counted for none of them')
  })

  it('Delete is disabled with its reason for a cube member; a confirmed delete returns to the list (J6-F17)', async () => {
    products = [product({ memberOfCube: 'sales' })]
    answer()
    useAuthStore.setState({ me: { userId: 'u1', features: { cubes: true } } as Me })
    const first = open('/products/p1')
    const del = await screen.findByTestId('product-delete', {}, { timeout: 5000 })
    expect(del).toBeDisabled()
    expect(del).toHaveAttribute('title', expect.stringContaining('it is deleted with its cube, not on its own'))
    first.unmount()

    // With cubes turned off the cube cannot be reached here: the reason says who can turn them on.
    useAuthStore.setState({ me: { userId: 'u1', features: { cubes: false } } as Me })
    const off = open('/products/p1')
    const offDel = await screen.findByTestId('product-delete', {}, { timeout: 5000 })
    expect(offDel).toBeDisabled()
    expect(offDel).toHaveAttribute('title', expect.stringContaining('must turn them on (ARAN_CUBES_ENABLED)'))
    off.unmount()

    products = [product({ status: 'DRAFT', snapshotId: null, materializedAt: null })]
    let deleted = false
    answer([http.delete('/api/projects/pr1/products/p1', () => {
      deleted = true
      products = []
      return new HttpResponse(null, { status: 204 })
    })])
    const user = userEvent.setup()
    open('/products/p1')
    await user.click(await screen.findByTestId('product-delete', {}, { timeout: 5000 }))
    await user.click(within(screen.getByRole('alertdialog')).getByTestId('product-delete-dialog-confirm'))
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/products$/))
    expect(deleted).toBe(true)
    // A delete that worked says so: the list alone looked as if nothing had happened.
    expect(await screen.findByTestId('products-toast')).toHaveTextContent('Deleted papers.')
  })

  it('the delete notice is shown once: the history entry no longer carries it, so a reload or Back does not repeat it', async () => {
    answer()
    const HistoryState = () => <output data-testid="history-state">{JSON.stringify(useLocation().state)}</output>
    render(withQueryClient(
      <MemoryRouter initialEntries={[{ pathname: '/products', state: { focusProductAfterDelete: 'p0', deletedProductName: 'papers' } }]}>
        <Routes>
          <Route path="/products" element={<><ProductsView cubesEnabled={false} /><HistoryState /></>} />
        </Routes>
      </MemoryRouter>,
    ))
    expect(await screen.findByTestId('products-toast', {}, { timeout: 5000 })).toHaveTextContent('Deleted papers.')
    await waitFor(() => expect(screen.getByTestId('history-state')).not.toHaveTextContent('deletedProductName'))
    expect(screen.getByTestId('products-toast')).toHaveTextContent('Deleted papers.')
  })

  it('a product never built says the table it will be served as, under its project’s handle once built', async () => {
    useProjectsStore.setState({ projects: [{ ...PROJECT, handle: 'research' }] })
    products = [product({ status: 'DRAFT', snapshotId: null, rowCount: null, materializedAt: null, builtAgainstVersionId: null })]
    answer()
    const first = open('/products/p1')
    expect(await screen.findByTestId('product-served-as', {}, { timeout: 5000 }))
      .toHaveTextContent(/^will be served as research\.products\.papers once built$/)
    first.unmount()

    products = [product()]
    open('/products/p1')
    expect(await screen.findByTestId('product-served-as', {}, { timeout: 5000 }))
      .toHaveTextContent(/^served as research\.products\.papers$/)
    expect(screen.getByText('Schema version')).toBeInTheDocument()
  })

  it('a product in no visible project says it was not found, with the way back', async () => {
    answer()
    open('/products/nope')
    expect(await screen.findByText('Data product not found', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.getByRole('link', { name: '← back to data products' })).toHaveAttribute('href', '/products')
  })

  it('an old ?product= link lands on the product’s page', async () => {
    answer()
    open('/products?product=p1')
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/products/p1'))
  })

  it('a deep link whose project list fails says so, with Retry — never "looking…" forever (review of C1)', async () => {
    useProjectsStore.setState({ projects: [], status: 'idle', loadError: null, error: null })
    let fail = true
    answer([http.get('/api/projects', () => (fail
      ? HttpResponse.json({ title: 'Internal Server Error', detail: 'the registry is down' }, { status: 500 })
      : HttpResponse.json([PROJECT])))])
    const user = userEvent.setup()
    open('/products/p1')
    const state = await screen.findByText('Couldn’t look for this data product', {}, { timeout: 5000 })
    expect(screen.getByTestId('product-page-state')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId('product-page-state')).toHaveTextContent('Your projects could not be read')
    expect(state).toBeVisible()

    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('product-detail', {}, { timeout: 5000 })).toBeVisible()
  })

  it('reads the active project’s products first, and no other project’s when the product is there (review of C1, C7)', async () => {
    const OTHER = { id: 'pr2', name: 'Teaching', color: '#654321' } as Project
    useProjectsStore.setState({ projects: [OTHER, PROJECT], status: 'ready', activeProjectId: 'pr1' })
    let otherReads = 0
    answer([http.get('/api/projects/pr2/products', () => {
      otherReads += 1
      return HttpResponse.json([])
    })])
    open('/products/p1')
    expect(await screen.findByTestId('product-detail', {}, { timeout: 5000 })).toBeVisible()
    await new Promise((r) => setTimeout(r, 50))
    expect(otherReads).toBe(0)
  })

  it('finds a product of another project once the active project’s list does not hold it', async () => {
    const OTHER = { id: 'pr2', name: 'Teaching', color: '#654321' } as Project
    useProjectsStore.setState({ projects: [PROJECT, OTHER], status: 'ready', activeProjectId: 'pr1' })
    answer([
      http.get('/api/projects/pr2/products', () => HttpResponse.json([product({ id: 'q9', projectId: 'pr2', name: 'courses' })])),
      http.get('/api/projects/pr2/products/:id/sources', () => HttpResponse.json(sources)),
    ])
    open('/products/q9')
    expect(await screen.findByTestId('product-detail-name', {}, { timeout: 5000 })).toHaveTextContent('courses')
  })

  it('History says a failed jobs read, with Retry — never "Reading…" for ever (review 2 of C1)', async () => {
    answer([http.get('/api/jobs', () => HttpResponse.json([]))])
    useJobsStore.setState({ loadState: 'error', loadError: 'Internal Server Error', loadedAt: null })
    const user = userEvent.setup()
    open('/products/p1?tab=history')
    const banner = await screen.findByTestId('product-history-jobs-error', {}, { timeout: 5000 })
    expect(banner).toHaveTextContent('Couldn’t read the workspace’s jobs')
    expect(screen.getByTestId('product-history')).not.toHaveTextContent('Reading the workspace’s jobs')

    await user.click(within(banner).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/Builds listed are the ones among the workspace’s most recent jobs/, {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('product-history-jobs-error')).toBeNull()
  }, 15_000)

  it('a preview belongs to its product: moving to another product does not carry it over (review 2 of C1)', async () => {
    // /products/A → /products/B (a palette pick, back/forward) reused the page, so a VIRTUAL B —
    // which does not preview by itself — showed A's rows, and "this page · CSV" saved them as B's.
    products = [
      product({ id: 'p1', name: 'papers', accessMode: 'VIRTUAL', snapshotId: null }),
      product({ id: 'p2', name: 'people', tableName: 'people', accessMode: 'VIRTUAL', snapshotId: null }),
    ]
    answer([http.get('/api/projects/pr1/products/:id/preview', ({ params }) =>
      HttpResponse.json({ ...PREVIEW, rows: [[`rows-of-${String(params.id)}`]] }))])
    const user = userEvent.setup()
    const go = <Link to="/products/p2?tab=preview">to people</Link>
    render(withQueryClient(
      <MemoryRouter initialEntries={['/products/p1?tab=preview']}>
        <Routes>
          <Route path="/products/:productId" element={<><ProductsView cubesEnabled={false} />{go}</>} />
        </Routes>
      </MemoryRouter>,
    ))
    await user.click(await screen.findByTestId('product-preview-run', {}, { timeout: 5000 }))
    expect(await screen.findByTestId('product-preview', {}, { timeout: 5000 })).toHaveTextContent('rows-of-p1')

    await user.click(screen.getByRole('link', { name: 'to people' }))
    await waitFor(() => expect(screen.getByTestId('product-detail-name')).toHaveTextContent('people'))
    expect(await screen.findByTestId('product-preview-run', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('product-preview')).toBeNull()
    expect(screen.queryByText('rows-of-p1')).toBeNull()
  }, 15_000)

  it('does not re-plan the product on every return to its Overview (review of C1 — rewrite-oql is a full optimizer pass)', async () => {
    let plans = 0
    answer([http.get('/api/projects/pr1/products/:id/sources', () => {
      plans += 1
      return HttpResponse.json(sources)
    })])
    const user = userEvent.setup()
    open('/products/p1')
    await screen.findByTestId('product-source-acm_papers.csv', {}, { timeout: 5000 })
    expect(plans).toBe(1)
    await user.click(screen.getByRole('tab', { name: 'Schema' }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(await screen.findByTestId('product-source-acm_papers.csv')).toBeVisible()
    await new Promise((r) => setTimeout(r, 50))
    expect(plans).toBe(1)
  })
})
