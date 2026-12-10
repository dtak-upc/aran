import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ResultPanel } from './ResultPane'
import * as keycloak from '@/services/keycloak'
import { server } from '@/test/server'
import { operatorFailure, operatorOk, queryEngine } from '@/test/handlers'
import { http, HttpResponse } from 'msw'
import { axeViolations } from '@/test/axe'
import type { QueryCatalog, QueryRunResult } from '@/services/types'
import { checkOqlOk, editorView, fillEditor, mountWorkbench } from '@/test/workbench'
import { stubClipboard } from '@/test/clipboard'
import { TEST_OWNER, signIn } from '@/test/owner'
import { MAX_TABS, makeTab, saveWorksheet } from '@/lib/worksheetTabs'

/**
 * The result pane in the worksheet (audit §4.3 S4, S6), driven through the DOM over the real
 * `api.ts` with MSW answering: which tab a new answer lands on, the tablist's keyboard, copy as
 * TSV that says "copied" only once the clipboard did, and "Open in a SQL tab" opening a tab of its
 * own (R2).
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [{
    iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40, enforcedConstraintCount: 0,
    sources: [{
      datasetId: 'ds-acm', datasetName: 'acm.csv', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_acm', rowCount: 40,
      access: 'MATERIALIZED', columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' }],
    }],
  }],
  joinProperties: [],
  objectProperties: [],
} as unknown as QueryCatalog

const RESULT: QueryRunResult = {
  headers: ['http://ex.org/title', 'http://ex.org/year'], headerNames: ['title', 'year'],
  rows: [['Federated Query Processing', 2024], ['Data\tLakes', null]] as QueryRunResult['rows'],
  rowCount: 2, truncated: false, elapsedMs: 4,
  logicalPlan: 'LogicalProject', optimizedPlan: 'EnumerableProject',
  planShape: { kind: 'PROJECT', detail: 'title', inputs: [{ kind: 'SCAN', detail: 'u_ds_acm_Int_acm, access=MATERIALIZED', inputs: [] }] },
  scans: [{ view: 'u_ds_acm_Int_acm', classIri: 'http://ex.org/Int_acm', datasetId: 'ds-acm', access: 'MATERIALIZED' }],
  planning: { productions: 7, budget: 5000, elapsedMillis: 3, degradation: 'NONE', tripped: null, productionsByRule: {} },
}

function engine() {
  const e = queryEngine({
    catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
    'run-oql': () => operatorOk({ result: JSON.stringify(RESULT), sql: 'SELECT "title" FROM u_ds_acm_Int_acm' }),
    'check-oql': () => operatorOk({ status: 'ok', columns: '[]', classes: JSON.stringify([{ iri: 'http://ex.org/Int_acm', name: 'Int_acm' }]), datasetIds: '["ds-acm"]' }),
  })
  server.use(e.handler)
  return e
}

async function runQuery(user: ReturnType<typeof userEvent.setup>, text: string) {
  fillEditor(text)
  await user.click(screen.getByTestId('oql-run'))
  await screen.findByTestId('oql-results')
}

// Each test mounts the whole workbench and runs axe over it; under a loaded parallel suite the axe
// cases ran past the default 5 s (C2's gate), so the describe gets the palette-over-workbench headroom.
describe('the result pane in the worksheet (S4, S6)', { timeout: 20_000 }, () => {
  it('axe finds nothing on each result tab, on the schema list opened, or on the map', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    for (const tab of ['oql-tab-results', 'oql-tab-chart', 'oql-profiler', 'oql-tab-sources']) {
      await user.click(screen.getByTestId(tab))
      expect(await axeViolations(), tab).toEqual([])
    }
    await user.click(screen.getByTestId('catalog-class-Int_acm'))
    expect(await axeViolations(), 'schema list').toEqual([])
    await user.click(screen.getByTestId('schema-view-map'))
    await screen.findByTestId('canvas-node-Int_acm')
    expect(await axeViolations(), 'schema map').toEqual([])
  })

  it('axe finds nothing on each result tab with the demo badge showing — it sits beside the tablist, not in it (B2)', async () => {
    // Demo mode as the VITE_DEMO build signs in (`isDemoUser`): the badge renders on the pane.
    vi.stubEnv('VITE_DEMO', 'true')
    const token = vi.spyOn(keycloak, 'tokenParsed').mockReturnValue({ preferred_username: 'demo' })
    try {
      const user = userEvent.setup()
      render(<ResultPanel result={RESULT} catalog={CATALOG} />)
      expect(screen.getByTestId('demo-simulation-badge')).toBeVisible()
      expect(screen.getByRole('tablist', { name: 'Result' })).not.toContainElement(screen.getByTestId('demo-simulation-badge'))
      for (const tab of ['oql-tab-results', 'oql-tab-chart', 'oql-profiler', 'oql-tab-sources']) {
        await user.click(screen.getByTestId(tab))
        expect(await axeViolations(), tab).toEqual([])
      }
    } finally {
      token.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('"editor changed" is said on every tab of the stale run — Chart, Plan and Sources read too (B4, R3)', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    fillEditor('SELECT Int_acm.title FROM Int_acm WHERE')
    for (const tab of ['oql-tab-chart', 'oql-profiler', 'oql-tab-sources', 'oql-tab-results']) {
      await user.click(screen.getByTestId(tab))
      expect(await screen.findByTestId('oql-stale'), tab).toBeVisible()
    }
  })

  it('the export menu says the run\'s own LIMIT caps "every row", under oql-export-limit (B6, J5-F14)', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm LIMIT 5')
    await user.click(screen.getByTestId('oql-export'))
    expect(screen.getByTestId('oql-export-limit')).toHaveTextContent('at most 5 — your LIMIT; downloads when complete')
    expect(screen.getByTestId('oql-export-all')).toContainElement(screen.getByTestId('oql-export-limit'))
  })

  it('a copy notice belongs to the result it was about — a new run clears it', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    stubClipboard(() => Promise.resolve())
    await user.click(screen.getByTestId('oql-copy-tsv'))
    expect(await screen.findByTestId('oql-copy-notice')).toBeVisible()
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    expect(screen.queryByTestId('oql-copy-notice')).toBeNull()
  })

  it('an export notice belongs to the result it exported — a run that starts, even one that fails, clears it', async () => {
    server.use(
      queryEngine({
        catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
        'check-oql': checkOqlOk,
        'run-oql': (p) => p.oql.includes('Nope')
          ? operatorFailure('INVALID_OQL', 'Unknown class: Nope')
          : operatorOk({ result: JSON.stringify(RESULT), sql: 'SELECT 1' }),
      }).handler,
      http.post('/api/query/export', () =>
        new HttpResponse('title\n', { headers: { 'X-Aran-Row-Count': '1', 'Content-Type': 'text/csv' } })),
    )
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export'), revokeObjectURL: vi.fn() })
    HTMLAnchorElement.prototype.click = vi.fn()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-export'))
    await user.click(screen.getByTestId('oql-export-all'))
    expect(await screen.findByTestId('oql-export-notice')).toHaveTextContent('Downloaded 1 row as CSV.')

    fillEditor('SELECT Nope.x FROM Nope')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-error')
    expect(screen.queryByTestId('oql-export-notice')).toBeNull()
  })

  it('a run started while the Plan tab is open lands on Results — what WorkbenchPage.run settles on', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')

    await user.click(screen.getByTestId('oql-profiler'))
    expect(await screen.findByTestId('oql-plan-tree')).toBeVisible()
    expect(screen.queryByTestId('oql-results')).toBeNull()

    await user.click(screen.getByTestId('oql-run'))
    expect(await screen.findByTestId('oql-results')).toBeVisible()
    expect(screen.getByTestId('oql-tab-results')).toHaveAttribute('aria-selected', 'true')
  })

  it('the result tabs are one tab stop; arrows move and select, Home and End go to the ends', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    const list = screen.getByRole('tablist', { name: 'Result' })
    const tabs = within(list).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Results', 'Chart', 'Plan', 'Sources read'])
    expect(tabs.filter((t) => t.tabIndex === 0)).toEqual([tabs[0]])

    tabs[0].focus()
    await user.keyboard('{ArrowRight}')
    expect(within(list).getByRole('tab', { name: 'Chart' })).toHaveFocus()
    expect(within(list).getByRole('tab', { name: 'Chart' })).toHaveAttribute('aria-selected', 'true')
    // The strip is the one TabList (review of C1): its panel is labelled by the selected tab.
    expect(screen.getByRole('tabpanel', { name: 'Chart' })).toBe(document.getElementById('wb-result-panel'))
    await user.keyboard('{End}')
    expect(within(list).getByRole('tab', { name: 'Sources read' })).toHaveFocus()
    expect(await screen.findByTestId('oql-sources')).toBeVisible()
    await user.keyboard('{Home}')
    expect(within(list).getByRole('tab', { name: 'Results' })).toHaveFocus()
    expect(screen.getByTestId('oql-results')).toBeVisible()
  })

  it('Sources read names the dataset and how it was read, and the class check-oql named', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-tab-sources'))
    const row = await screen.findByTestId('oql-source-row')
    expect(row).toHaveAttribute('data-dataset', 'acm.csv')
    expect(within(row).getByTestId('oql-source-access')).toHaveTextContent('Snapshot')
    expect(screen.queryByTestId('oql-source-eliminated')).toBeNull()
  })

  it('copy as TSV says "copied" only once the clipboard resolved, and says how to copy by hand otherwise', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')

    const writeText = vi.fn(() => Promise.resolve())
    stubClipboard(writeText)
    await user.click(screen.getByTestId('oql-copy-tsv'))
    expect(await screen.findByTestId('oql-copy-notice')).toHaveTextContent('Copied 2 rows of this page as TSV.')
    // A tab inside a cell would split it on paste; a NULL is an empty field.
    expect(writeText).toHaveBeenCalledWith('title\tyear\nFederated Query Processing\t2024\nData Lakes\t')

    stubClipboard(() => Promise.reject(new Error('denied')))
    await user.click(screen.getByTestId('oql-copy-tsv'))
    await waitFor(() => expect(screen.getByTestId('oql-copy-notice')).toHaveTextContent('Couldn’t reach the clipboard'))
  })

  it('a selection across cells copies as TSV rows and columns, NULL as an empty field', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    const table = screen.getByTestId('oql-results')
    const tds = table.querySelectorAll('tbody td')
    const range = document.createRange()
    range.setStartBefore(tds[0])
    range.setEndAfter(tds[3])
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    const setData = vi.fn()
    fireEvent.copy(table, { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'Federated Query Processing\t2024\nData Lakes\t')
  })

  it('Ctrl/⌘+C on the focused grid with nothing selected copies the whole page as TSV', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    const region = screen.getByRole('region', { name: /Result rows/ })
    window.getSelection()!.removeAllRanges()
    region.focus()
    expect(region).toHaveFocus()
    const setData = vi.fn()
    // The browser fires copy at the focused element even with an empty selection.
    fireEvent.copy(region, { clipboardData: { setData } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'title\tyear\nFederated Query Processing\t2024\nData Lakes\t')
    expect(await screen.findByTestId('oql-copy-notice')).toHaveTextContent('Copied 2 rows of this page as TSV.')
  })

  it('"Open in a SQL tab" opens the generated SQL in a new SQL tab; the OQL tab keeps its text (R2)', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-profiler'))
    await user.click(await screen.findByTestId('oql-open-sql'))

    const strip = screen.getByRole('tablist', { name: 'Worksheet tabs' })
    expect(within(strip).getByRole('tab', { selected: true })).toHaveTextContent('Generated SQL')
    expect(screen.getByTestId('wb-lang-sql')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('SELECT "title" FROM u_ds_acm_Int_acm'))
    await user.click(within(strip).getByRole('tab', { name: /Query 1/ }))
    await waitFor(() => expect(editorView().state.doc.toString()).toBe('SELECT Int_acm.title FROM Int_acm'))
  })

  it('the meta line carries the round trip the user waited, measured here', async () => {
    engine()
    const user = await mountWorkbench()
    await runQuery(user, 'SELECT Int_acm.title FROM Int_acm')
    expect(screen.getByTestId('oql-meta')).toHaveTextContent(/planned 3 ms · ran 4 ms · \d+ ms round trip/)
  })

  describe('a refused SQL habit on the error card', () => {
    const SAID = "Expected a comparison operator at position 48, got 'LIKE'"
    const LIKE_HINT = 'OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.'

    function refuse(errorMessage: string, data: Record<string, string>) {
      server.use(queryEngine({
        catalog: () => operatorOk({ catalog: JSON.stringify(CATALOG) }),
        'check-oql': () => operatorOk({ status: 'ok', columns: '[]', classes: '[]', datasetIds: '[]' }),
        'run-oql': () => HttpResponse.json({ success: false, errorCode: 'INVALID_OQL', errorMessage, data }, { status: 422 }),
      }).handler)
    }

    async function runRefused(user: ReturnType<typeof userEvent.setup>) {
      fillEditor("SELECT Int_acm.title FROM Int_acm WHERE Int_acm.title LIKE '%a%'")
      await user.click(screen.getByTestId('oql-run'))
      return screen.findByTestId('oql-error')
    }

    it('shows the server\'s words, the hint on a line of its own, and opens a SQL tab when the hint points there', async () => {
      refuse(`${SAID}. ${LIKE_HINT}`, { stage: 'parse', position: '48', line: '1', column: '49', hint: LIKE_HINT, sqlMode: 'true' })
      const user = await mountWorkbench()
      const card = await runRefused(user)

      // The card states the place once, as the line and column; the parser's offset is dropped.
      expect(within(card).getByTestId('oql-error-message')).toHaveTextContent(/^Expected a comparison operator, got 'LIKE'\.$/)
      expect(within(card).getByTestId('oql-error-hint')).toHaveTextContent(LIKE_HINT)
      expect(await axeViolations()).toEqual([])

      await user.click(within(card).getByRole('button', { name: 'Open a SQL tab' }))
      const strip = screen.getByRole('tablist', { name: 'Worksheet tabs' })
      expect(within(strip).getAllByRole('tab')).toHaveLength(2)
      expect(screen.getByTestId('wb-lang-sql')).toHaveAttribute('aria-pressed', 'true')
      // A new tab, empty: the SQL tier names its tables differently, so the query is not copied.
      await waitFor(() => expect(editorView().state.doc.toString()).toBe(''))
    })

    it('in a full worksheet the SQL tab button is disabled and says why', async () => {
      signIn()
      const full = Array.from({ length: MAX_TABS }, (_, i) => makeTab(`Query ${i + 1}`, 'oql', ''))
      saveWorksheet({ tabs: full, activeId: full[0].id }, TEST_OWNER)
      refuse(`${SAID}. ${LIKE_HINT}`, { stage: 'parse', hint: LIKE_HINT, sqlMode: 'true' })
      const user = await mountWorkbench()
      const card = await runRefused(user)

      const button = within(card).getByRole('button', { name: 'Open a SQL tab' })
      expect(button).toBeDisabled()
      expect(button).toHaveAccessibleDescription(`A worksheet holds at most ${MAX_TABS} tabs. Close one to open another.`)
      expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)
    })

    it('a hint that keeps to the query language offers no SQL tab', async () => {
      const hint = 'OQL has no table aliases: write the class name Int_acm where the query writes a.'
      refuse(`Expected the end of the query at position 30, got 'a'. ${hint}`, { stage: 'parse', hint, sqlMode: 'false' })
      const user = await mountWorkbench()
      const card = await runRefused(user)

      expect(within(card).getByTestId('oql-error-hint')).toHaveTextContent(hint)
      expect(within(card).queryByRole('button', { name: 'Open a SQL tab' })).toBeNull()
    })

    it('a message without a hint is shown as sent, with no hint line', async () => {
      refuse('Expected literal at position 38, got the end of the query', { stage: 'parse' })
      const user = await mountWorkbench()
      const card = await runRefused(user)

      expect(within(card).getByTestId('oql-error-message')).toHaveTextContent('Expected literal at position 38, got the end of the query')
      expect(within(card).queryByTestId('oql-error-hint')).toBeNull()
    })

    it('a message that does not end with its hint keeps every word the server sent', async () => {
      refuse('Expected something else entirely', { stage: 'parse', hint: LIKE_HINT, sqlMode: 'true' })
      const user = await mountWorkbench()
      const card = await runRefused(user)

      expect(within(card).getByTestId('oql-error-message')).toHaveTextContent(/^Expected something else entirely$/)
      expect(within(card).getByTestId('oql-error-hint')).toHaveTextContent(LIKE_HINT)
    })
  })
})
