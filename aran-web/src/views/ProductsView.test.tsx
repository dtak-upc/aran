import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { ProductsEmptyState, ProductsTable, ProductsView } from './ProductsView'
import { AccessBadge } from '@/components/products/ProductBadges'
import {
  ProductAccess, ProductOverview, ProductPreview, ProductSchema, type Loadable,
} from '@/components/products/ProductSections'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { productDeleteRequest } from '@/lib/productDoors'
import type { DataProduct, Job, ProductSources, QueryRunResult } from '../services/types'
import { connectionDetails } from '../lib/productDoors'
import { withQueryClient } from '@/test/withQueryClient'

/**
 * The access-mode badge and the materialize/refresh affordance (Phase 5): a virtual product
 * must be recognizable at a glance, and must not offer an action the backend rejects outright
 * (it has no materialize step — see DataProductService.materialize). `accessMode` is optional
 * on the wire only for a payload predating Phase 5, so "absent" needs to behave exactly like
 * an explicit MATERIALIZED, never like VIRTUAL and never a crash.
 *
 * No jsdom in this project; `renderToStaticMarkup` is enough for output assertions (see
 * DatasetWrapperTab.test.tsx for the same idiom).
 *
 * These tests are also where the testids `aran-web/e2e/pages/ProductsPage.ts` drives are pinned, so
 * a rename here goes red in vitest instead of only in a Playwright run that needs Docker (the same
 * job `components/workbench/e2eContract.test.tsx` does for the workbench). `product-preview` is the
 * one exception and deliberately not pinned: it lives in `ProductsView`'s detail panel, and that
 * component fetches over the network on mount, which `renderToStaticMarkup` cannot wait on — the
 * reason `SaveAsProductDialog` was extracted in the first place. Only the v37 spec covers it.
 */

function product(overrides: Partial<DataProduct> = {}): DataProduct {
  return {
    id: 'prod-1',
    projectId: 'proj-1',
    name: 'papers',
    description: null,
    oql: 'FIND Paper.title',
    schemaVersionId: 'sv-1',
    accessMode: 'MATERIALIZED',
    status: 'READY',
    snapshotId: 'snap-1',
    rowCount: 42,
    materializedAt: '2026-08-01T10:00:00Z',
    lastError: null,
    createdBy: null,
    createdAt: '2026-07-01T09:00:00Z',
    ...overrides,
  }
}

/** Constructed by hand, not via `product()`, so `accessMode` is genuinely absent from the
 *  object rather than set-then-deleted — the exact shape of a payload or fixture written
 *  before this field existed (types.ts declares it optional for exactly this reason). */
const legacyProduct: DataProduct = {
  id: 'prod-legacy',
  projectId: 'proj-1',
  name: 'legacy_view',
  description: null,
  oql: 'FIND Paper.title',
  schemaVersionId: 'sv-1',
  status: 'READY',
  snapshotId: 'snap-1',
  rowCount: 7,
  materializedAt: '2026-01-01T00:00:00Z',
  lastError: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00Z',
}

const noop = () => {}

function renderRow(p: DataProduct) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <ProductsTable
        items={[{ product: p, versionLabel: 'v1' }]}
        onOpenDetail={noop}
        onUseWithAgents={noop}
        onMaterialize={noop}
        onJobDone={noop}
      />
    </MemoryRouter>,
  )
}

describe('AccessBadge', () => {
  it('renders MATERIALIZED and VIRTUAL distinctly', () => {
    const materialized = renderToStaticMarkup(<AccessBadge mode="MATERIALIZED" />)
    const virtual = renderToStaticMarkup(<AccessBadge mode="VIRTUAL" />)

    expect(materialized).toContain('Materialized')
    expect(virtual).toContain('Virtual')
    expect(materialized).not.toBe(virtual)
  })
})

describe('the products list row', () => {
  it('a MATERIALIZED product is unchanged: badge and materialize action both present', () => {
    const html = renderRow(product({ accessMode: 'MATERIALIZED' }))

    expect(html).toContain('Materialized')
    expect(html).toContain('materialize-papers')
    expect(html).toContain('use-with-agents-papers')
    expect(html).toContain('product-row-papers')
    expect(html).not.toContain('recomputed on read')
  })

  it('a VIRTUAL product renders the VIRTUAL badge and hides the materialize/refresh affordance', () => {
    const html = renderRow(product({ accessMode: 'VIRTUAL', snapshotId: null, materializedAt: null }))

    expect(html).toContain('Virtual')
    expect(html).not.toContain('materialize-papers')
    // Honest freshness text, not the MATERIALIZED-flavored "never" (F-style bug: a product
    // that can never materialize must not be described as if it merely hasn't yet) — and not
    // "always fresh" either (J6-F2): it is as fresh as the sources the active schema points at.
    expect(html).toContain('recomputed on read')
    expect(html).not.toContain('always fresh')
    expect(html).not.toContain('>never<')
    // Unrelated to materialization — must stay offered.
    expect(html).toContain('use-with-agents-papers')
    // Name-keyed row id: `ProductsPage.row()` scopes the badge and the refresh-button ABSENCE to
    // one product, which is the only way "VIRTUAL has no refresh button and MATERIALIZED does" can
    // be asserted in a single render.
    expect(html).toContain('product-row-papers')
  })

  it('opens from the keyboard: the name is a link to the product’s own page, not only a clickable row (J6-F8, C1)', () => {
    const html = renderRow(product())

    expect(html).toMatch(/<a[^>]*data-testid="product-open-papers"[^>]*>papers<\/a>/)
    expect(html).toMatch(/<a[^>]*href="\/products\/prod-1"[^>]*>papers<\/a>/)
  })

  it('a legacy product with no accessMode in its fixture is treated as MATERIALIZED: no crash, not virtual', () => {
    const html = renderRow(legacyProduct)

    expect(html).toContain('Materialized')
    expect(html).not.toContain('Virtual')
    expect(html).toContain('materialize-legacy_view')
    expect(html).toContain('product-row-legacy_view')
    expect(html).not.toContain('recomputed on read')
  })
})

/**
 * UI audit J6-F7 and register F5 for products: the row's job comes from the jobs store (found by
 * product id, so it survives navigation and covers a cube's star-table jobs), MATERIALIZING is
 * only true while a job is live, and a failure stays on the row until dismissed.
 */
describe('the products list row and its materialize job', () => {
  function materializeJob(overrides: Partial<Job> = {}): Job {
    return {
      id: 'job-m', projectId: 'proj-1', jobType: 'product:materialize', status: 'RUNNING',
      parameters: { productId: 'prod-1' }, progressStage: null, progressPercent: null, result: null,
      errorCode: null, errorMessage: null, createdBy: null, createdAt: '2026-09-25T11:00:00Z',
      startedAt: '2026-09-25T11:00:01Z', finishedAt: null, subject: null, ...overrides,
    }
  }

  function renderWithJob(p: DataProduct, job: Job | null) {
    return renderToStaticMarkup(
      <MemoryRouter>
        <ProductsTable items={[{ product: p, versionLabel: 'v1', job }]} onOpenDetail={noop}
          onUseWithAgents={noop} onMaterialize={noop} onJobDone={noop} onJobDismiss={noop} />
      </MemoryRouter>,
    )
  }

  const refreshDisabled = (html: string) =>
    /<button[^>]*disabled=""[^>]*data-testid="materialize-papers"/.test(html)

  it('offers "build" for a product never built and "refresh" once it has a snapshot', () => {
    const control = (html: string) => /data-testid="materialize-papers"[^>]*>([^<]*)</.exec(html)?.[1]
    expect(control(renderWithJob(product({ status: 'DRAFT', snapshotId: null, rowCount: null, materializedAt: null }), null))).toBe('⟳ build')
    expect(control(renderWithJob(product(), null))).toBe('⟳ refresh')
  })

  it('"agents" is disabled, with its reason, on a product no agent can read yet', () => {
    const agents = (html: string) => /<button[^>]*data-testid="use-with-agents-papers"[^>]*>/.exec(html)?.[0] ?? ''
    const draft = renderWithJob(product({ status: 'DRAFT', snapshotId: null, rowCount: null, materializedAt: null }), null)
    expect(agents(draft)).toContain('disabled=""')
    const why = /aria-describedby="([^"]+)"/.exec(agents(draft))?.[1]
    expect(draft).toContain(`id="${why}"`)
    expect(draft).toContain('Build it first: an agent reads only built products.')
    expect(agents(renderWithJob(product(), null))).not.toContain('disabled=""')
  })

  it('"agents" gives the reason that fits: a virtual product whose query broke cannot be built', () => {
    const agents = (html: string) => /<button[^>]*data-testid="use-with-agents-papers"[^>]*>/.exec(html)?.[0] ?? ''
    const broken = renderWithJob(product({ accessMode: 'VIRTUAL', status: 'FAILED', snapshotId: null, materializedAt: null }), null)
    expect(agents(broken)).toContain('disabled=""')
    expect(agents(broken)).toContain('Its query no longer resolves against the active schema')
    expect(broken).not.toContain('Build it first')
    const building = renderWithJob(product({ status: 'MATERIALIZING', snapshotId: null, rowCount: null, materializedAt: null }), null)
    expect(agents(building)).toContain('Its first build is running')
  })

  it('a live job shows its card and disables refresh', () => {
    const html = renderWithJob(product({ status: 'MATERIALIZING' }), materializeJob())
    expect(html).toContain('job-card')
    expect(refreshDisabled(html)).toBe(true)
  })

  it('MATERIALIZING with no live job does not keep refresh disabled forever', () => {
    const html = renderWithJob(product({ status: 'MATERIALIZING' }), null)
    expect(refreshDisabled(html)).toBe(false)
  })

  it('a stranded MATERIALIZING row whose job failed reads FAILED and keeps the failed card', () => {
    const html = renderWithJob(product({ status: 'MATERIALIZING' }),
      materializeJob({ status: 'FAILED', errorMessage: 'lake full', finishedAt: '2026-09-25T11:01:00Z' }))
    expect(html).toMatch(/>FAILED</)
    expect(html).not.toMatch(/>MATERIALIZING</)
    expect(html).toContain('job-card')
    expect(refreshDisabled(html)).toBe(false)
  })

  it('a FAILED product with no card still says why, under the row, in the error token', () => {
    const html = renderWithJob(product({ status: 'FAILED', lastError: 'Materialization was interrupted by a restart' }), null)
    expect(html).toContain('product-error-papers')
    expect(html).toContain('Materialization was interrupted by a restart')
    // text-rose-300 on the default light skin's white rows read at ~1.9:1 (WCAG AA wants 4.5:1).
    const errorRow = html.slice(html.indexOf('product-error-papers') - 120)
    expect(errorRow).toContain('text-error')
    expect(errorRow).not.toMatch(/\btext-(rose|red|pink)-(50|100|200|300|400)\b/)
    expect(errorRow).toContain('Last materialization failed: ')
  })

  it('a VIRTUAL product a promote failed says its query no longer resolves, never "materialization" (review of C1, J6-F12)', () => {
    // DataProductService.recheckVirtualProducts stores NO_LONGER_PLANS + version + the engine's reason.
    const reason = "Its query no longer resolves against the active schema v3: Unknown class 'IPaper'"
    const html = renderWithJob(product({
      accessMode: 'VIRTUAL', status: 'FAILED', snapshotId: null, materializedAt: null, lastError: reason,
    }), null)
    const errorRow = html.slice(html.indexOf('product-error-papers'))
    expect(errorRow).toContain('Not readable: ')
    expect(errorRow).toContain(reason.replace(/'/g, '&#x27;'))
    expect(errorRow).not.toMatch(/materiali[sz]ation/i)
  })

  it('refresh stays disabled while the page says the product is busy, and says why', () => {
    // The page passes busy for a MATERIALIZING row whose run it cannot yet see end
    // (materializeBusy) — a cube's star table, or a run started before a reload.
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ProductsTable items={[{ product: product({ status: 'MATERIALIZING' }), versionLabel: 'v1', job: null, busy: true }]}
          onOpenDetail={noop} onUseWithAgents={noop} onMaterialize={noop} />
      </MemoryRouter>,
    )
    expect(refreshDisabled(html)).toBe(true)
    expect(html).toContain('waiting for its job to say it has finished')
  })
})

/**
 * The cube surface is a DEPLOYMENT capability, not a build-time one: the same bundle is served
 * by every deployment, so the server says whether the feature exists (`GET /api/me` →
 * `features.cubes`, from `aran.cubes.enabled`) and this page renders off that answer. With it
 * off, `CubeController` is not even a bean — every cube route is a 404 — so a button and a panel
 * that can only produce 404s must not be on the screen.
 *
 * Two halves, because they fail differently, and `lib/features.test.ts` owns the other one:
 * `cubesEnabledFrom` is how the payload is READ (an absent `features` has to read as off), and
 * this file is what is RENDERED off it. The view is driven by its prop here rather than by the
 * auth store, because a zustand hook returns the store's INITIAL state under
 * `renderToStaticMarkup` — a store write would silently never arrive, and the "on" case would
 * pass for the wrong reason.
 *
 * The request half needs no assertion of its own: it is the same fact as the panel.
 * `api.listCubes` is called only from `CubesSection`'s effect, and `CubesSection` is exactly
 * what is absent below — there is no second guard that could drift from this one.
 */
/**
 * J6-F22: an empty product list offered no way forward, and a list that failed to load looked the
 * same as an empty one (the error banner sat above "No data products yet"). A load failure is not
 * emptiness; an empty list names its next step and links to it.
 */
describe('ProductsEmptyState (J6-F22)', () => {
  function renderEmpty(error: string | null) {
    return renderToStaticMarkup(
      <MemoryRouter>
        <ProductsEmptyState error={error} onRetry={noop} />
      </MemoryRouter>,
    )
  }

  it('a failed load says so, with Retry, and never claims the list is empty', () => {
    const html = renderEmpty('request failed: 500')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Couldn’t load data products')
    expect(html).toContain('request failed: 500')
    expect(html).toContain('products-retry')
    expect(html).not.toContain('No data products yet')
  })

  it('a viewer is told who saves a product, and can still open the workbench to query', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter><ProductsEmptyState error={null} onRetry={noop} readOnly /></MemoryRouter>,
    )
    expect(html).toContain('No data products yet. An editor of this project saves one from the workbench; you can still query the schema there.')
    expect(html).toContain('href="/oql"')
  })

  it('an empty list links to the workbench, where products are made', () => {
    const html = renderEmpty(null)
    expect(html).toContain('No data products yet')
    expect(html).toContain('href="/oql"')
    expect(html).toContain('Open the workbench')
  })
})

describe('the cube surface, behind aran.cubes.enabled', () => {
  it('off: neither the "shape as cube" button nor the Cubes panel is rendered', () => {
    // The view reads `?product=` (the post-save deep link), so it needs a router context.
    const html = renderToStaticMarkup(withQueryClient(<MemoryRouter><ProductsView cubesEnabled={false} /></MemoryRouter>))

    expect(html).not.toContain('shape-as-cube-open')
    expect(html).not.toContain('shape as cube')
    expect(html).not.toContain('list its cubes')
    expect(html).not.toContain('cubes-list')
    // The rest of the page is untouched — this hides one feature, it does not gate the view.
    expect(html).toContain('Data products')
    expect(html).toContain('list its data products')
  })

  it('on: both are back', () => {
    const html = renderToStaticMarkup(withQueryClient(<MemoryRouter><ProductsView cubesEnabled /></MemoryRouter>))

    expect(html).toContain('shape-as-cube-open')
    expect(html).toContain('shape as cube')
    expect(html).toContain('list its cubes')
  })
})

const PREVIEW: QueryRunResult = {
  headers: ['http://x/title'],
  headerNames: ['title'],
  rows: [['RDF Graphs']],
  rowCount: 1,
  truncated: false,
  hasMore: false,
  elapsedMs: 3,
}

interface DetailOverrides {
  preview?: QueryRunResult | null
  connectionIsDevGuess?: boolean
  sources?: Loadable<ProductSources>
  cubesEnabled?: boolean
  projectHandle?: string
}

const IDLE_SOURCES: Loadable<ProductSources> = { data: undefined, error: null, loading: true, retry: noop }

/**
 * The product page's sections (C1) as the old detail panel showed them, in one markup — so each
 * assertion the panel's tests made still reads a render. The page's header (delete, status) and
 * its reads are pinned in `views/productPage.dom.test.tsx`.
 */
function renderDetail(p: DataProduct, overrides: DetailOverrides = {}) {
  // In a router since the overview links back to the workbench (W-B10's "From worksheet X").
  return renderToStaticMarkup(
    <MemoryRouter>
      <ProductOverview
        product={p}
        versions={[]}
        versionNumberById={{ 'sv-1': 2, 'sv-3': 3 }}
        sources={overrides.sources ?? IDLE_SOURCES}
        cubesEnabled={overrides.cubesEnabled ?? true}
      />
      <ProductSchema product={p} />
      <ProductPreview
        product={p}
        preview={overrides.preview ?? null}
        previewLoading={false}
        previewError={null}
        onRunPreview={noop}
        downloading={false}
        downloadError={null}
        onDownloadAll={noop}
      />
      <ProductAccess
        product={p}
        connection={connectionDetails('https://aran.example')}
        connectionIsDevGuess={overrides.connectionIsDevGuess ?? false}
        projectHandle={overrides.projectHandle}
        onManageTokens={noop}
        onUseWithAgents={noop}
      />
    </MemoryRouter>,
  )
}

describe('the product page — which project a client names', () => {
  it('shows the project handle, copyable, as the JDBC catalog, the Iceberg warehouse and the SDK project', () => {
    const html = renderDetail(product(), { projectHandle: 'papers_lab' })
    expect(html).toContain('data-testid="product-connect-handle"')
    expect(html).toContain('papers_lab')
    expect(html).toContain('the JDBC catalog, the Iceberg warehouse and the Python SDK’s project_id')
    expect(html).not.toContain('product-connect-handle-unknown')
  })

  it('names the catalog in the JDBC statement and the handle as the Iceberg warehouse', () => {
    const html = renderDetail(product(), { projectHandle: 'papers_lab' })
    expect(html).toContain('SELECT * FROM papers_lab.products.')
    expect(html).toContain('data-testid="product-connect-iceberg-warehouse"')
    expect(html).not.toContain('product-connect-iceberg-warehouse-unknown')
  })

  it('says the handle is not known rather than guessing one from the project name', () => {
    const html = renderDetail(product())
    expect(html).toContain('data-testid="product-connect-handle-unknown"')
    expect(html).toContain('the server did not send this project’s handle')
    expect(html).toContain('data-testid="product-connect-iceberg-warehouse-unknown"')
    expect(html).not.toContain('SELECT * FROM papers_lab.')
  })
})

describe('the product page — where it came from, and the way back to its text (W-B10, §4.3 S10)', () => {
  it('names the worksheet and tab it was created from, linking to that tab of that worksheet', () => {
    const html = renderDetail(product({
      originWorksheetId: 'w1', originTabId: 't1', originWorksheetTitle: 'Monthly papers', originTabTitle: 'Papers',
    }))
    expect(html).toContain('data-testid="product-origin"')
    expect(html).toContain('From worksheet')
    expect(html).toContain('“Monthly papers”</a>, tab “Papers”')
    expect(html).toContain(`href="/oql?worksheet=w1&amp;project=${product().projectId}&amp;tab=t1"`)
  })

  it('says a deleted worksheet was deleted, rather than nothing', () => {
    const html = renderDetail(product({ originWorksheetId: null, originTabId: 't1', originWorksheetTitle: null }))
    expect(html).toContain('From a worksheet since deleted')
    expect(html).not.toContain('product-origin-link')
  })

  it('says nothing about an origin it never recorded', () => {
    expect(renderDetail(product())).not.toContain('data-testid="product-origin"')
  })

  it('opens its definition in a new workbench tab named after it, stamped with its schema version', () => {
    const html = renderDetail(product())
    const href = /data-testid="product-open-workbench"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*data-testid="product-open-workbench"/.exec(html)
    const url = new URL((href?.[1] ?? href?.[2] ?? '').replace(/&amp;/g, '&'), 'http://x')
    expect(url.pathname).toBe('/oql')
    expect(url.searchParams.get('t')).toBe(product().name)
    expect(url.searchParams.get('v')).toBe('2')
    expect(url.searchParams.get('q')).toBeTruthy()
  })
})

// The page being a named article that its link opens (J6-F8), and a VIRTUAL preview waiting for
// its button while a stored snapshot loads when the tab opens (J6-F19), are rendered assertions in
// views/productPage.dom.test.tsx — they replace the source pin this file kept on the old panel.
describe('the product page sections', () => {
  it('does not run a VIRTUAL product live on open — it offers an explicit live preview (J6-F19)', () => {
    const html = renderDetail(product({ accessMode: 'VIRTUAL', snapshotId: null, materializedAt: null }))
    expect(html).toContain('data-testid="product-preview-run"')
    expect(html).toMatch(/queries its sources/)
    expect(html).not.toContain('data-testid="product-preview"')
  })

  it('shows a loaded preview, says how much of it is shown, and offers this page as CSV', () => {
    const html = renderDetail(product(), { preview: PREVIEW })
    expect(html).toContain('data-testid="product-preview"')
    expect(html).toContain('data-testid="product-preview-scope"')
    expect(html).toMatch(/1 row shown/)
    expect(html).not.toMatch(/<button[^>]*data-testid="product-download-page"[^>]*disabled=""/)
  })

  it('says when the preview is only the first page', () => {
    const html = renderDetail(product(), { preview: { ...PREVIEW, hasMore: true } })
    expect(html).toMatch(/the first 100/)
  })

  it('offers every row of a built MATERIALIZED product as its parquet snapshot, and none of an unbuilt one (J6-F4)', () => {
    expect(renderDetail(product())).toContain('all rows · parquet')
    const unbuilt = renderDetail(product({ status: 'DRAFT', snapshotId: null, materializedAt: null }))
    expect(unbuilt).toMatch(/<button[^>]*data-testid="product-download-all"[^>]*disabled=""/)
  })

  it('tells a person to build a product that has never been built, never to refresh it', () => {
    const unbuilt = renderDetail(product({ status: 'DRAFT', snapshotId: null, rowCount: null, materializedAt: null }))
    expect(unbuilt).toContain('Not built yet — build it to create the first snapshot.')
    expect(unbuilt).toContain('not a table yet — build it to create its first snapshot')
    // What a refresh does is still explained; nothing asks for one.
    expect(unbuilt).not.toMatch(/refresh (it\b|to )/i)
  })

  it('names the table JDBC and Iceberg serve it as (J6-F4)', () => {
    const html = renderDetail(product({ tableName: 'papers_1a2b3c4d' }))
    expect(html).toContain('data-testid="product-connect"')
    expect(html).toContain('SELECT * FROM products.papers_1a2b3c4d')
  })

  it('gives everything a client needs to connect, each copyable, with the guide and the token (J6-F4)', () => {
    const html = renderDetail(product({ tableName: 'papers_1a2b3c4d' }))
    // JDBC: the URL on this deployment, the driver and its version, and the guide.
    expect(html).toContain('jdbc:avatica:remote:url=https://aran.example/api/jdbc;serialization=json')
    expect(html).toContain('org.apache.calcite.avatica.remote.Driver')
    expect(html).toContain('avatica 1.27.0')
    expect(html).toMatch(/href="[^"]*\/docs\/tools\/jdbc"[^>]*target="_blank"/)
    // Iceberg: the catalog URI the table name resolves against, its namespace, and the guide.
    expect(html).toContain('>https://aran.example/api/iceberg<')
    expect(html).toContain('data-testid="product-connect-iceberg-table"')
    expect(html).toMatch(/href="[^"]*\/docs\/tools\/iceberg"/)
    // The token every door takes, and one gesture to make one.
    expect(html).toContain('data-testid="product-connect-tokens"')
    for (const label of ['the SQL statement', 'the JDBC URL', 'the Iceberg table', 'the Iceberg catalog URI']) {
      expect(html).toContain(`aria-label="Copy ${label}"`)
    }
    expect(html).not.toContain('product-connect-dev-note')
  })

  it('says why Iceberg does not serve a VIRTUAL product, and offers no catalog URI for it', () => {
    const html = renderDetail(product({ accessMode: 'VIRTUAL', snapshotId: null, materializedAt: null }))
    expect(html).toContain('data-testid="product-connect-iceberg-unserved"')
    expect(html).not.toContain('product-connect-iceberg-uri')
    // JDBC still serves it.
    expect(html).toContain('data-testid="product-connect-jdbc-url"')
  })

  it('does not name an Iceberg table or offer the parquet the server does not serve (built before V29)', () => {
    const html = renderDetail(product({ servedOverIceberg: false }))
    expect(html).toContain('data-testid="product-connect-iceberg-unserved"')
    expect(html).not.toContain('product-connect-iceberg-table')
    expect(html).toMatch(/<button[^>]*data-testid="product-download-all"[^>]*disabled=""[^>]*title="Built before builds recorded their columns/)
  })

  it('warns when the URLs were guessed for a page on the Vite dev server', () => {
    expect(renderDetail(product(), { connectionIsDevGuess: true })).toContain('data-testid="product-connect-dev-note"')
  })

  it('shows what its rows mean — the version its last build ran under (UI-OD12)', () => {
    const html = renderDetail(product({ schemaVersionId: 'sv-1', builtAgainstVersionId: 'sv-3' }))
    expect(html).toContain('data-testid="product-built-against"')
    expect(html).toContain('built against v3 · defined against v2')
  })

  it('says a cube member goes with its cube (its disabled Delete is pinned on the page, J6-F17)', () => {
    const html = renderDetail(product({ memberOfCube: 'sales' }))
    expect(html).toContain('data-testid="product-cube-member"')
    expect(html).toContain('sales')
    expect(html).toContain('it is deleted with its cube, not on its own.')
    expect(html).not.toContain('ARAN_CUBES_ENABLED')
  })

  it('with cubes turned off, says the cube cannot be reached here and who can turn cubes on', () => {
    const html = renderDetail(product({ memberOfCube: 'sales' }), { cubesEnabled: false })
    expect(html).toContain('data-testid="product-cube-member"')
    expect(html).toContain('cubes are turned off on this installation')
    expect(html).toContain('Whoever runs Aran must turn them on (ARAN_CUBES_ENABLED) before it can be deleted.')
    expect(html).not.toContain('not on its own.')
  })

  it('renders a failed build as an alert on readable tokens, not light rose on pink (J6-F13 in passing)', () => {
    const html = renderDetail(product({ status: 'FAILED', lastError: 'boom' }))
    // The reason inside the alert, led by what failed (worded by mode since the review of C1).
    expect(html).toMatch(/role="alert"[^>]*><div><span class="font-semibold">Last materialization failed: <\/span>boom/)
    expect(html).not.toContain('text-rose-300')
  })
})

describe('the product delete, on the one ConfirmDialog (J6-F17; A12 folded in by C4)', () => {
  const dialog = (p: ReturnType<typeof product>) => renderToStaticMarkup(
    <ConfirmDialog open {...productDeleteRequest(p)} onCancel={noop} onConfirm={noop} />,
  )

  it('names what stops resolving and asks for the name of a readable product', () => {
    const html = dialog(product({ tableName: 'papers' }))
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('data-testid="product-delete-dialog-consequences"')
    expect(html).toContain('SELECT * FROM products.papers')
    expect(html).toContain('data-testid="product-delete-dialog-typed"')
    expect(html).toMatch(/<button[^>]*data-testid="product-delete-dialog-confirm"[^>]*disabled=""/)
  })

  it('does not ask a DRAFT nobody can read to be typed back', () => {
    const html = dialog(product({ status: 'DRAFT', snapshotId: null, materializedAt: null }))
    expect(html).not.toContain('product-delete-dialog-typed')
    expect(html).not.toMatch(/<button[^>]*data-testid="product-delete-dialog-confirm"[^>]*disabled=""/)
  })
})
