import { beforeEach, describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld, operatorOk, queryEngineOverride } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { ClassesView } from './ClassesView'
import { DEMO_DATASET, DEMO_PROJECT, DEMO_PROJECT_ID } from '@/services/demo/demoWorld'
import { useProjectsStore } from '@/stores/projectsStore'
import { expectAnatomy } from '@/test/anatomy'

/**
 * An integrated class's own page (UI Tier C1, audit J4-F19: "before merging IPaper with a new
 * source, nowhere shows what feeds it and what depends on it"). Its sources, its joins and the
 * products that read it are links; its rows are read only when Preview is asked.
 */

let recorder: ReturnType<typeof queryEngineOverride>
/** The query-engine operations the page asked for, in order — the demo answers them. */
const operations = () => recorder.calls.map((c) => c.operation)

beforeEach(() => {
  // Integrated classes are a project's: the page reads the active project's schema.
  useProjectsStore.setState({ activeProjectId: DEMO_PROJECT_ID })
  recorder = queryEngineOverride({})
  server.use(recorder.handler, demoWorld())
})

function openAt(path: string) {
  return renderAt(path, [['/classes', <ClassesView />], ['/classes/:name', <ClassesView />]])
}

describe('the integrated classes', () => {
  it('are listed from the active schema, each a link to its page', async () => {
    openAt('/classes')
    const list = await screen.findByTestId('classes-list', {}, { timeout: 5000 })
    expect(within(list).getByRole('link', { name: 'IPaper' })).toHaveAttribute('href', '/classes/IPaper')
    expect(within(list).getByRole('link', { name: 'Int_researchers' })).toHaveAttribute('href', '/classes/Int_researchers')
    expect(within(screen.getByTestId('classes-row-IPaper')).getAllByRole('cell')[1]).toHaveTextContent('2')
  })
})

describe('the integrated classes header', () => {
  it('names the project whose schema it lists, and counts in the singular for one', async () => {
    useProjectsStore.setState({ projects: [DEMO_PROJECT], status: 'ready' })
    server.use(queryEngineOverride({
      catalog: () => operatorOk({ catalog: JSON.stringify({
        empty: false, schemaVersionId: 'v3', versionNumber: 3, joinProperties: [], objectProperties: [],
        classes: [{ iri: 'urn:x:One', name: 'One', intView: 'int_One', rowCount: 0, enforcedConstraintCount: 0, sources: [] }],
      }) }),
    }).handler)
    openAt('/classes')
    await screen.findByTestId('classes-list', {}, { timeout: 5000 })
    expect(screen.getByTestId('classes-header-scope')).toHaveTextContent('Research Publications · schema v3 · 1 class')
  })
})

describe('the integrated classes, when a read does not answer as hoped (review of C1)', () => {
  it('a failed read of which products use each class says so, never "—"', async () => {
    server.use(http.get('/api/products/references', () =>
      HttpResponse.json({ title: 'Internal Server Error', status: 500, detail: 'boom' }, { status: 500 })))
    openAt('/classes')
    const banner = await screen.findByTestId('classes-refs-error', {}, { timeout: 8000 })
    expect(banner).toHaveTextContent('Couldn’t read which products use each class')
    expect(within(banner).getByRole('button', { name: 'Retry' })).toBeVisible()
    const cells = within(screen.getByTestId('classes-row-IPaper')).getAllByRole('cell')
    expect(cells[3]).toHaveTextContent('not read')
    expect(cells[3]).not.toHaveTextContent('—')
  })

  it('a promoted schema with no class does not say nothing is promoted', async () => {
    server.use(queryEngineOverride({
      catalog: () => operatorOk({ catalog: JSON.stringify({
        empty: false, schemaVersionId: 'v3', versionNumber: 3, classes: [], joinProperties: [], objectProperties: [],
      }) }),
    }).handler)
    openAt('/classes')
    const empty = await screen.findByTestId('classes-empty', {}, { timeout: 5000 })
    expect(empty).toHaveTextContent('Schema v3 is promoted, but it has no integrated class')
    expect(empty).not.toHaveTextContent('No schema is promoted')
  })
})

describe('a class page', () => {
  it('names the class, and its Overview says what feeds it and what it joins, as links (J4-F19)', async () => {
    openAt('/classes/IPaper')
    const page = await screen.findByTestId('class-page', {}, { timeout: 5000 })
    expect(within(page).getByRole('heading', { name: 'IPaper' })).toBeVisible()
    const tabs = within(page).getByRole('tablist', { name: 'Integrated class sections' })
    expectAnatomy(tabs)
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual(
      ['Overview', 'Schema', 'Preview', 'Used by'],
    )
    const sources = within(page).getByTestId('class-sources')
    expect(within(sources).getByRole('link', { name: 'acm_papers.csv' })).toHaveAttribute('href', `/datasets/${DEMO_DATASET.acm}`)
    expect(within(sources).getByRole('link', { name: 'semantic_papers.json' })).toHaveAttribute('href', `/datasets/${DEMO_DATASET.semantic}`)
    const joins = within(page).getByTestId('class-joins')
    expect(joins).toHaveTextContent('hasAuthor')
    expect(within(joins).getByRole('link', { name: 'Int_researchers' })).toHaveAttribute('href', '/classes/Int_researchers')
    expect(page).toHaveTextContent('2 enforced denial constraints filter its rows')
  })

  it('says "1 enforced denial constraint filters its rows" for one', async () => {
    openAt('/classes/Int_researchers')
    const page = await screen.findByTestId('class-page', {}, { timeout: 5000 })
    expect(page).toHaveTextContent('1 enforced denial constraint filters its rows')
  })

  it('Used by names the products whose query reads it, each a link with its status', async () => {
    const user = userEvent.setup()
    openAt('/classes/Int_researchers')
    await user.click(await screen.findByTestId('class-tab-used-by', {}, { timeout: 5000 }))
    const products = await screen.findByTestId('class-used-by-products', {}, { timeout: 5000 })
    expect(within(products).getByRole('link', { name: 'High-impact papers by country' }))
      .toHaveAttribute('href', '/products/prod-demo-1')
    expect(within(products).getAllByRole('link')).toHaveLength(2)
    expect(screen.getByTestId('address')).toHaveTextContent(/\?tab=used-by$/)
  })

  it('Schema lists each property with its type and the source columns that feed it', async () => {
    openAt('/classes/IPaper?tab=schema')
    const columns = await screen.findByTestId('class-columns', {}, { timeout: 5000 })
    const title = within(columns).getByRole('cell', { name: 'title' }).closest('tr') as HTMLElement
    expect(title).toHaveTextContent('VARCHAR')
    expect(title).toHaveTextContent('acm_papers.csv.title, semantic_papers.json.title')
  })

  it('reads its rows only when Preview is asked, never on open', async () => {
    const user = userEvent.setup()
    openAt('/classes/IPaper?tab=preview')
    const run = await screen.findByTestId('class-preview-run', {}, { timeout: 5000 })
    expect(operations()).not.toContain('run-oql')
    await user.click(run)
    expect(await screen.findByTestId('class-preview', {}, { timeout: 5000 })).toBeVisible()
    expect(operations().filter((o) => o === 'run-oql')).toHaveLength(1)
  })

  it('a preview that reaches its LIMIT says it is the first rows, not the class\'s size (R5, review of C1)', async () => {
    // LIMIT 100 is in the OQL, so the engine reports exactly 100 rows and no more.
    const rows = Array.from({ length: 100 }, (_, i) => [`paper ${i}`])
    server.use(queryEngineOverride({
      'run-oql': () => operatorOk({ sql: 'SELECT 1', result: JSON.stringify({
        headers: ['title'], headerNames: ['title'], rows, rowCount: 100, truncated: false, hasMore: false,
      }) }),
    }).handler)
    const user = userEvent.setup()
    openAt('/classes/IPaper?tab=preview')
    await user.click(await screen.findByTestId('class-preview-run', {}, { timeout: 5000 }))
    const scope = await screen.findByTestId('class-preview-scope', {}, { timeout: 5000 })
    expect(scope).toHaveTextContent('100 rows shown — the first 100; the class may have more')
  })

  it('a preview under its LIMIT says it holds all of the class\'s rows', async () => {
    server.use(queryEngineOverride({
      'run-oql': () => operatorOk({ sql: 'SELECT 1', result: JSON.stringify({
        headers: ['title'], headerNames: ['title'], rows: [['RDF'], ['OWL']], rowCount: 2, truncated: false, hasMore: false,
      }) }),
    }).handler)
    const user = userEvent.setup()
    openAt('/classes/IPaper?tab=preview')
    await user.click(await screen.findByTestId('class-preview-run', {}, { timeout: 5000 }))
    expect(await screen.findByTestId('class-preview-scope', {}, { timeout: 5000 }))
      .toHaveTextContent('2 rows shown — all of its rows')
  })

  it('a preview belongs to its class: following a join to another class does not carry it over (review 2 of C1)', async () => {
    // The route component is reused across /classes/A → /classes/B; without a key the preview
    // state survived, and class B's Preview showed class A's rows as "all of its rows".
    const user = userEvent.setup()
    openAt('/classes/IPaper?tab=preview')
    await user.click(await screen.findByTestId('class-preview-run', {}, { timeout: 5000 }))
    expect(await screen.findByTestId('class-preview', {}, { timeout: 5000 })).toBeVisible()
    await user.click(screen.getByTestId('class-tab-overview'))
    await user.click(within(await screen.findByTestId('class-joins')).getByRole('link', { name: 'Int_researchers' }))
    expect(await screen.findByRole('heading', { name: 'Int_researchers' }, { timeout: 5000 })).toBeVisible()
    await user.click(screen.getByTestId('class-tab-preview'))
    expect(await screen.findByTestId('class-preview-run', {}, { timeout: 5000 })).toBeVisible()
    expect(screen.queryByTestId('class-preview')).toBeNull()
    expect(screen.queryByTestId('class-preview-scope')).toBeNull()
  }, 15_000)

  it('opens its rows in the workbench as a new tab on the active version, without running them', async () => {
    openAt('/classes/IPaper')
    const link = await screen.findByTestId('class-open-workbench', {}, { timeout: 5000 })
    const url = new URL(link.getAttribute('href') ?? '', 'http://x')
    expect(url.pathname).toBe('/oql')
    expect(url.searchParams.get('t')).toBe('Rows of IPaper')
    expect(url.searchParams.get('v')).toBe('2')
    expect(operations()).not.toContain('run-oql')
  })

  it('says plainly when the active schema has no class by that name', async () => {
    openAt('/classes/IAuthor')
    expect(await screen.findByText('No class “IAuthor” in the active schema', {}, { timeout: 5000 })).toBeVisible()
    const state = screen.getByTestId('class-page-state')
    expect(state).toHaveTextContent('Schema v2 has no class by that name')
    expect(within(state).getByRole('link', { name: /all integrated classes/ })).toHaveAttribute('href', '/classes')
  })
})

/** A class over `sources` sources whose properties are `props` (name → SQL type), estimated at `rows`. */
function catalogClass(name: string, rows: number, sources: number, props: Record<string, string | null> = {}) {
  return {
    iri: `http://int/${name}`, name, intView: `int_${name}`, rowCount: rows, enforcedConstraintCount: 0,
    sources: Array.from({ length: sources }, (_, i) => ({
      datasetId: `d${i}`, datasetName: `src${i}.csv`, wrapperSql: 'SELECT 1', intView: `int_${name}`, rowCount: rows,
      columns: Object.entries(props).map(([p, sqlType]) => ({ global: `http://int/${name}/${p}`, globalName: p, source: `http://s/${p}`, sqlType })),
    })),
  }
}

describe('the classes tables on the shared Table', () => {
  beforeEach(() => {
    server.use(queryEngineOverride({
      catalog: () => operatorOk({ catalog: JSON.stringify({
        empty: false, schemaVersionId: 'v3', versionNumber: 3, joinProperties: [], objectProperties: [],
        classes: [
          catalogClass('Venue', 0, 1),
          catalogClass('Paper', 900, 2, { title: 'VARCHAR', year: 'BIGINT', doi: null }),
          catalogClass('Author', 40, 3),
        ],
      }) }),
    }).handler)
  })

  const order = (table: HTMLElement) =>
    within(table).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-testid'))

  it('lists the classes in the catalog’s order until a heading is pressed; "rows (est.)" says it is an estimate', async () => {
    const user = userEvent.setup()
    openAt('/classes')
    const table = await screen.findByRole('table', { name: 'The active schema’s integrated classes' }, { timeout: 5000 })
    expect(screen.getByTestId('classes-list')).toBe(table)
    expect(order(table)).toEqual(['classes-row-Venue', 'classes-row-Paper', 'classes-row-Author'])
    expect(within(table).getByRole('columnheader', { name: /rows \(est\.\)/ }))
      .toHaveAttribute('title', 'Estimated from column profiles — not a count')
    await user.click(within(table).getByRole('button', { name: /class/ }))
    expect(within(table).getByRole('columnheader', { name: /class/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(order(table)).toEqual(['classes-row-Author', 'classes-row-Paper', 'classes-row-Venue'])
    await user.click(within(table).getByRole('button', { name: /sources/ }))
    await user.click(within(table).getByRole('button', { name: /sources/ }))
    expect(order(table)).toEqual(['classes-row-Author', 'classes-row-Paper', 'classes-row-Venue'])
    // A class with no estimate ("—") sorts last, whichever way.
    await user.click(within(table).getByRole('button', { name: /rows/ }))
    expect(order(table)).toEqual(['classes-row-Author', 'classes-row-Paper', 'classes-row-Venue'])
    await user.click(within(table).getByRole('button', { name: /rows/ }))
    expect(order(table)).toEqual(['classes-row-Paper', 'classes-row-Author', 'classes-row-Venue'])
  })

  it('walks the class links with the arrow keys, Home and End', async () => {
    const user = userEvent.setup()
    openAt('/classes')
    const table = await screen.findByRole('table', { name: 'The active schema’s integrated classes' }, { timeout: 5000 })
    within(table).getByRole('link', { name: 'Venue' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(within(table).getByRole('link', { name: 'Paper' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(within(table).getByRole('link', { name: 'Author' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(within(table).getByRole('link', { name: 'Venue' })).toHaveFocus()
  })

  it('lists a class’s properties as its sources name them, sorts them by name or type, and puts each IRI on its name', async () => {
    const user = userEvent.setup()
    openAt('/classes/Paper?tab=schema')
    const table = await screen.findByRole('table', { name: 'The class’s properties' }, { timeout: 5000 })
    expect(screen.getByTestId('class-columns')).toBe(table)
    const names = () => within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    expect(names()).toEqual(['title', 'year', 'doi'])
    expect(within(table).getByText('title')).toHaveAttribute('title', 'http://int/Paper/title')
    expect(within(table).getAllByRole('row')[1]).not.toHaveAttribute('title')
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('src0.csv.title, src1.csv.title')
    await user.click(within(table).getByRole('button', { name: /property/ }))
    expect(names()).toEqual(['doi', 'title', 'year'])
    // A property with no type ("—") sorts last.
    await user.click(within(table).getByRole('button', { name: /type/ }))
    expect(names()).toEqual(['year', 'title', 'doi'])
  })
})
