import { beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { undo } from '@codemirror/commands'
import { OqlPlanView } from '@/views/OqlPlanView'
import { server } from '@/test/server'
import { http, HttpResponse } from 'msw'
import { operatorFailure, operatorOk, queryEngine } from '@/test/handlers'
import { axeViolations } from '@/test/axe'
import type { QueryCatalog, QueryRunResult } from '@/services/types'
import { buildShareUrl } from '@/lib/workbenchStorage'
import { TEST_OWNER, signIn } from '@/test/owner'
import { MAX_TABS, makeTab, saveWorksheet, worksheetKey } from '@/lib/worksheetTabs'
import { withQueryClient } from '@/test/withQueryClient'
import { checkOqlOk, editorText, editorView, fillEditor, mountWorkbench } from '@/test/workbench'

/**
 * The worksheet's own behaviour (audit §4.3 S1, S2, S5 and rules R1–R3), driven through the DOM
 * over the real `api.ts` with MSW answering. `e2eContract.dom.test.tsx` pins what the e2e page
 * object depends on; this pins what a person does with tabs, the Run menu, the panel and the
 * builder.
 */

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [
    {
      iri: 'http://ex.org/Int_acm', name: 'Int_acm', intView: 'int_Int_acm', rowCount: 40, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds-acm', datasetName: 'acm.csv', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_acm', rowCount: 40,
        sourceTable: 'acm', sourceColumns: ['title'],
        columns: [{ global: 'http://ex.org/title', globalName: 'title', source: 'title', sqlType: 'VARCHAR' }],
      }],
    },
    {
      iri: 'http://ex.org/Int_researchers', name: 'Int_researchers', intView: 'int_Int_researchers', rowCount: 20, enforcedConstraintCount: 0,
      sources: [{
        datasetId: 'ds-res', wrapperSql: 'SELECT * FROM ${SNAPSHOT}', intView: 'int_Int_researchers', rowCount: 20,
        columns: [{ global: 'http://ex.org/full_name', globalName: 'full_name', source: 'full_name' }],
      }],
    },
  ],
  joinProperties: [
    { iri: 'http://ex.org/hasAuthor', name: 'hasAuthor', leftClass: 'Int_acm', rightClass: 'Int_researchers', leftCol: 'http://ex.org/aid', rightCol: 'http://ex.org/rid' },
  ],
  objectProperties: [],
} as unknown as QueryCatalog

const RESULT: QueryRunResult = {
  headers: ['http://ex.org/title'], headerNames: ['title'], rows: [['Federated Query Processing']],
  rowCount: 1, truncated: false, elapsedMs: 4,
}

const catalogOk = () => operatorOk({ catalog: JSON.stringify(CATALOG) })
/** The signed-in owner's own tabs key (history and the tabs are kept per user and tenant). */
const KEPT = worksheetKey(TEST_OWNER)!
// Signed in, as RequireAuth guarantees before the workbench renders; domSetup signs out after each.
beforeEach(() => { signIn() })
const runOk = () => operatorOk({ result: JSON.stringify(RESULT), sql: 'SELECT 1' })

function engine(extra: Parameters<typeof queryEngine>[0] = {}) {
  const e = queryEngine({ catalog: catalogOk, 'run-oql': runOk, 'check-oql': checkOqlOk, ...extra })
  server.use(e.handler)
  return e
}

const runs = (e: ReturnType<typeof engine>) => e.calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)

describe('the worksheet (audit §4.3)', () => {
  it('axe finds nothing on the worksheet with a result, or with an error, on screen', async () => {
    let fail = false
    engine({ 'run-oql': () => (fail ? operatorFailure('INVALID_OQL', 'Unknown class: Paper') : runOk()) })
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('wb-tab-new'))
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    expect(await axeViolations()).toEqual([])

    fail = true
    fillEditor('SELECT Paper.title FROM Paper')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-error')
    expect(await axeViolations()).toEqual([])
  })

  it('each tab keeps its own text and result: a new tab opens blank, and the first comes back as it was', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')

    await user.click(screen.getByTestId('wb-tab-new'))
    await waitFor(() => expect(editorText()).toBe(''))
    expect(screen.queryByTestId('oql-results')).toBeNull()
    expect(screen.getByTestId('wb-start')).toBeVisible()

    await user.click(screen.getByRole('tab', { name: /Query 1/ }))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm'))
    expect(await screen.findByTestId('oql-results')).toBeVisible()
  })

  it('while the catalog loads the blank tab shows a skeleton; the Start-from card once it is known (B9)', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    engine({ catalog: async () => { await held; return catalogOk() } })
    render(withQueryClient(<MemoryRouter><OqlPlanView /></MemoryRouter>))
    await screen.findByTestId('oql-editor', {}, { timeout: 10_000 })
    expect(screen.getByTestId('wb-start-loading')).toHaveTextContent('Loading the schema…')
    expect(screen.queryByTestId('wb-start')).toBeNull()
    expect(screen.getByTestId('oql-run')).toBeEnabled()
    release()
    expect(await screen.findByTestId('wb-start')).toBeVisible()
    expect(screen.getAllByTestId('wb-example').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('wb-start-loading')).toBeNull()
  })

  it('closing a tab offers Undo, which brings it back with its text — no confirmation in the way', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTitle('Close Query 1 (Delete)'))
    await waitFor(() => expect(editorText()).toBe(''))
    await user.click(within(screen.getByTestId('wb-undo')).getByTestId('wb-undo-button'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm'))
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(1)
  })

  it('Undo into a full worksheet says it is full and brings nothing back — no tab is dropped (A5)', async () => {
    engine()
    const full = Array.from({ length: MAX_TABS }, (_, i) => makeTab(`Query ${i + 1}`, 'oql', `SELECT Int_acm.title FROM Int_acm -- ${i + 1}`))
    saveWorksheet({ tabs: full, activeId: full[0].id }, TEST_OWNER)
    const user = await mountWorkbench()
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)
    await user.click(screen.getByTitle('Close Query 1 (Delete)'))
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS - 1)
    await user.click(screen.getByTestId('wb-tab-new'))
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)

    await user.click(within(screen.getByTestId('wb-undo')).getByTestId('wb-undo-button'))
    expect(screen.getByTestId('wb-undo')).toHaveTextContent(`The worksheet is full — it holds at most ${MAX_TABS} tabs`)
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)
    expect(screen.queryByRole('tab', { name: /^OQL Query 1 / })).toBeNull()

    // With a place free again, the same Undo brings the tab back: the new, empty tab is closed
    // (an empty tab offers no Undo of its own, so the pill is still Query 1's).
    await user.click(screen.getByTitle(`Close Query ${MAX_TABS + 1} (Delete)`))
    await user.click(within(screen.getByTestId('wb-undo')).getByTestId('wb-undo-button'))
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)
    expect(screen.getByTitle('Close Query 1 (Delete)')).toBeInTheDocument()
  })

  it('Run statement at cursor sends only the statement the caret is in, and that result is not "stale"', async () => {
    const e = engine()
    const user = await mountWorkbench()
    const second = 'SELECT Int_researchers.full_name FROM Int_researchers'
    fillEditor(`SELECT Int_acm.title FROM Int_acm;\n\n${second};`)
    editorView().dispatch({ selection: { anchor: editorView().state.doc.length - 3 } })
    await user.click(screen.getByTestId('oql-run-menu'))
    await user.click(screen.getByTestId('oql-run-statement'))
    await screen.findByTestId('oql-results')
    expect(runs(e)).toEqual([second])
    expect(screen.queryByTestId('oql-stale')).toBeNull()
  })

  it('Ctrl+Alt+Enter runs the selection when there is one', async () => {
    const e = engine()
    await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm WHERE Int_acm.title = 1')
    editorView().dispatch({ selection: { anchor: 0, head: 'SELECT Int_acm.title FROM Int_acm'.length } })
    // Keys are separate events in a browser; here, let the worksheet take the text in first.
    await waitFor(() => expect(screen.getByTestId('wb-share')).toBeEnabled())
    fireEvent.keyDown(screen.getByTestId('oql-editor'), { key: 'Enter', keyCode: 13, ctrlKey: true, altKey: true })
    await screen.findByTestId('oql-results')
    expect(runs(e)).toEqual(['SELECT Int_acm.title FROM Int_acm'])
  })

  it('a blank Run is answered on the page and sends nothing (S2)', async () => {
    const e = engine()
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('oql-run'))
    expect(await screen.findByTestId('wb-blank-run')).toHaveTextContent('Write or pick a query first')
    expect(runs(e)).toEqual([])
    expect(screen.queryByTestId('oql-error')).toBeNull()
  })

  it('a blank Run with an earlier result still on screen is answered too, not silently ignored', async () => {
    const e = engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('')
    await user.click(screen.getByTestId('oql-run'))
    expect(await screen.findByTestId('wb-blank-run')).toHaveTextContent('Write or pick a query first')
    expect(runs(e)).toEqual(['SELECT Int_acm.title FROM Int_acm'])
    // The notice goes with the blank text: typing again is the answer to it.
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await waitFor(() => expect(screen.queryByTestId('wb-blank-run')).toBeNull())
  })

  it('a start example is written into the blank tab only when picked, as one undoable edit', async () => {
    engine()
    const user = await mountWorkbench()
    expect(editorText()).toBe('')
    const examples = await screen.findAllByTestId('wb-example')
    await user.click(examples[0])
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.* FROM Int_acm'))
    undo(editorView())
    expect(editorText()).toBe('')
  })

  it("the SQL tier's Explain shows the view definitions its statements read (J5-F6)", async () => {
    const e = engine({ explain: () => operatorOk({ ddl: JSON.stringify(['CREATE VIEW int_Int_acm AS SELECT 1']) }) })
    const user = await mountWorkbench()
    await user.click(screen.getByTestId('wb-lang-sql'))
    await screen.findByRole('textbox', { name: 'SQL query' })
    fillEditor('SELECT * FROM acm')
    await user.click(screen.getByTestId('oql-explain-button'))
    expect(await screen.findByTestId('oql-explain')).toHaveTextContent('CREATE VIEW int_Int_acm AS SELECT 1')
    expect(e.calls.some((c) => c.operation === 'explain')).toBe(true)
  })

  it('the Schema panel lists the source tables in the SQL tier only — the names a statement types', async () => {
    // sourcesTier.test.tsx pins SchemaList's own markup; this pins that the worksheet feeds it
    // per tier, so OQL is unchanged and SQL shows `catalog-source-*`.
    engine()
    const user = await mountWorkbench()
    expect(screen.queryByTestId('catalog-source-acm')).toBeNull()
    await user.click(screen.getByTestId('wb-lang-sql'))
    expect(await screen.findByTestId('catalog-source-acm')).toHaveTextContent('title')
    expect(screen.getByTestId('wb-lang-sql')).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByTestId('wb-lang-oql'))
    await waitFor(() => expect(screen.queryByTestId('catalog-source-acm')).toBeNull())
  })

  it('a history entry opens in a new tab and replaces nothing (R2)', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    fillEditor('SELECT Int_acm.title FROM Int_acm WHERE')

    await user.click(screen.getByTestId('wb-side-tab-history'))
    await user.click(within(screen.getByTestId('wb-history')).getByTitle('SELECT Int_acm.title FROM Int_acm'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm'))
    // Scoped: the side panel and the result pane are tablists of their own (S1, S4).
    expect(within(screen.getByRole('tablist', { name: 'Worksheet tabs' })).getByRole('tab', { selected: true }))
      .toHaveTextContent('From history')
    await user.click(screen.getByRole('tab', { name: /Query 1/ }))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title FROM Int_acm WHERE'))
  })

  it('the visual builder opens from beside Run and from Start from; a SQL tab says what it reads', async () => {
    engine()
    const user = await mountWorkbench()
    expect(screen.getByText('schema-aware OQL')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'build visually' }))
    expect(await screen.findByTestId('wb-builder-from')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('wb-builder-from')).toBeNull())
    await user.click(within(await screen.findByTestId('wb-start')).getByRole('button', { name: 'Build a query visually' }))
    expect(await screen.findByTestId('wb-builder-from')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('wb-builder-from')).toBeNull())

    await user.click(screen.getByTestId('wb-lang-sql'))
    expect(screen.getByText('read-only SQL')).toBeInTheDocument()
    expect(screen.getByTestId('wb-start')).toHaveTextContent('SQL here reads source tables and int_ views, not data products.')
    expect(screen.getByTestId('wb-start')).not.toHaveTextContent('New to OQL?')
  })

  it('the builder opens its query in a tab of its own, and may update it only until a keystroke there (R2)', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT Int_researchers.full_name FROM Int_researchers')
    await user.click(screen.getByTestId('wb-head-more'))
    await user.click(screen.getByTestId('wb-open-builder'))
    await user.selectOptions(await screen.findByTestId('wb-builder-from'), 'Int_acm')
    expect(screen.getByTestId('wb-builder-preview')).toHaveTextContent('SELECT Int_acm.*')
    await user.click(screen.getByTestId('wb-builder-insert'))
    // No LIMIT is written (§4.3 S8): the server pages the result.
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.*\nFROM Int_acm'))
    expect(screen.getAllByTestId('wb-tab')).toHaveLength(2)

    // Still the builder's: it may update the tab — "Update tab 2" — and §6.3's pill offers the way
    // back for ten seconds, from outside the editor; the pill's undo leaves the tab the builder's.
    await user.click(screen.getByTestId('wb-head-more'))
    await user.click(screen.getByTestId('wb-open-builder'))
    await user.click(await screen.findByTestId('wb-builder-field-Int_acm.title'))
    expect(screen.getByTestId('wb-builder-update')).toHaveTextContent('Update tab 2')
    await user.click(screen.getByTestId('wb-builder-update'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title\nFROM Int_acm'))
    expect(screen.getByTestId('wb-undo')).toHaveTextContent('The builder updated tab 2.')
    await user.click(screen.getByTestId('wb-undo-button'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.*\nFROM Int_acm'))

    // An update is also one undoable edit in the editor — and Ctrl+Z there is the user's own edit,
    // so the tab is theirs from then on: Update is no longer offered, and the sheet says why.
    await user.click(screen.getByTestId('wb-head-more'))
    await user.click(screen.getByTestId('wb-open-builder'))
    await user.click(await screen.findByTestId('wb-builder-update'))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_acm.title\nFROM Int_acm'))
    undo(editorView())
    expect(editorText()).toBe('SELECT Int_acm.*\nFROM Int_acm')
    await user.click(screen.getByTestId('wb-head-more'))
    await user.click(screen.getByTestId('wb-open-builder'))
    await screen.findByTestId('wb-builder-insert')
    expect(screen.queryByTestId('wb-builder-update')).toBeNull()
    expect(screen.getByTestId('wb-builder-detached')).toHaveTextContent('Tab 2 (“Builder query”) was typed into, so it is yours now')
    // The first tab was never touched.
    await user.click(screen.getByRole('button', { name: 'Close the builder' }))
    await user.click(screen.getByRole('tab', { name: /Query 1/ }))
    await waitFor(() => expect(editorText()).toBe('SELECT Int_researchers.full_name FROM Int_researchers'))
  })

  it('Ctrl+B hides and shows the side panel; the schema list stays mounted for the e2e scan', async () => {
    engine()
    await mountWorkbench()
    // jsdom is 1024 px wide: the panel starts as a rail there (§4.3 S1, 1024–1279 px).
    expect(screen.getByTestId('wb-side')).not.toBeVisible()
    expect(screen.getByTestId('wb-rail-schema')).toBeVisible()
    expect(document.querySelectorAll('[data-testid^="catalog-class-"]')).toHaveLength(2)
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    await waitFor(() => expect(screen.getByTestId('wb-side')).toBeVisible())
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    await waitFor(() => expect(screen.getByTestId('wb-side')).not.toBeVisible())
    expect(document.querySelectorAll('[data-testid^="catalog-class-"]')).toHaveLength(2)
  })

  it('a paste over 64 KB stays whole in the editor and is what Run sends; the tab says it is not kept (R1, R2)', async () => {
    const e = engine()
    const user = await mountWorkbench()
    const big = `SELECT Int_acm.title FROM Int_acm WHERE Int_acm.title = '${'x'.repeat(70_000)}'`
    editorView().dispatch({ changes: { from: 0, insert: big }, userEvent: 'input.paste' })
    expect(await screen.findByTestId('wb-too-large')).toHaveTextContent('more than 64 KB')
    // A render later the document is still every character: nothing handed a cut value back.
    await new Promise((r) => setTimeout(r, 20))
    expect(editorText()).toHaveLength(big.length)

    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    expect(runs(e)).toEqual([big])
    expect(editorText()).toBe(big)
    // Kept as it last fitted (a blank tab), never as a cut copy.
    await waitFor(() => expect(localStorage.getItem(KEPT)).not.toBeNull())
    expect(localStorage.getItem(KEPT)).not.toContain('xxxx')
  })

  it('below 1024 px the panel is a modal drawer: focus moves in, Tab stays in, closing returns focus', async () => {
    const wide = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 })
    try {
      engine()
      const user = await mountWorkbench()
      const rail = screen.getByTestId('wb-rail-history')
      await user.click(rail)
      const drawer = screen.getByRole('dialog', { name: 'Schema, worksheets and history' })
      expect(drawer).toHaveAttribute('aria-modal', 'true')
      await waitFor(() => expect(screen.getByTestId('wb-side-tab-history')).toHaveFocus())

      // Shift+Tab from the first stop wraps to the last one inside, and Tab from there back.
      await user.tab({ shift: true })
      expect(drawer).toContainElement(document.activeElement as HTMLElement)
      expect(document.activeElement).not.toBe(screen.getByTestId('wb-side-tab-history'))
      await user.tab()
      expect(screen.getByTestId('wb-side-tab-history')).toHaveFocus()

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.getByTestId('wb-side')).not.toBeVisible())
      expect(rail).toHaveFocus()

      // The backdrop closes it too, and focus comes back the same way.
      await user.click(rail)
      await waitFor(() => expect(screen.getByTestId('wb-side-tab-history')).toHaveFocus())
      await user.click(document.querySelector('.wb-drawer-backdrop') as HTMLElement)
      await waitFor(() => expect(screen.getByTestId('wb-side')).not.toBeVisible())
      expect(rail).toHaveFocus()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide })
    }
  })

  it('a shared link opens a tab and leaves the address; with the worksheet full it stays and the page says why', async () => {
    engine()
    const shared = 'SELECT Int_researchers.full_name FROM Int_researchers'
    try {
      window.history.replaceState(null, '', buildShareUrl(shared))
      await mountWorkbench()
      await waitFor(() => expect(editorText()).toBe(shared))
      expect(window.location.search).toBe('')
      cleanup()

      const full = Array.from({ length: MAX_TABS }, (_, i) => makeTab(`Query ${i + 1}`, 'oql', `SELECT Int_acm.title FROM Int_acm LIMIT ${i + 1}`))
      saveWorksheet({ tabs: full, activeId: full[0].id }, TEST_OWNER)
      window.history.replaceState(null, '', buildShareUrl(shared))
      await mountWorkbench()
      expect(await screen.findByTestId('wb-toast')).toHaveTextContent(`at most ${MAX_TABS} tabs`)
      expect(screen.getAllByTestId('wb-tab')).toHaveLength(MAX_TABS)
      expect(screen.queryByRole('tab', { name: /Shared query/ })).toBeNull()
      // Not consumed: closing a tab and reloading opens it.
      expect(new URLSearchParams(window.location.search).get('q')).not.toBeNull()
      expect(localStorage.getItem(KEPT)).not.toContain('Int_researchers')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('Ctrl+B is not taken from a dialog over the worksheet or a form field outside the editor', async () => {
    engine()
    server.use(http.get('/api/projects', () => HttpResponse.json([])))
    const user = await mountWorkbench()
    fillEditor('SELECT Int_acm.title FROM Int_acm')
    await user.click(screen.getByTestId('oql-run'))
    await screen.findByTestId('oql-results')
    expect(screen.getByTestId('wb-side')).not.toBeVisible()

    await user.click(screen.getByTestId('oql-save-product'))
    const name = await screen.findByLabelText('NAME')
    name.focus()
    fireEvent.keyDown(name, { key: 'b', ctrlKey: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByTestId('wb-side')).not.toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByLabelText('NAME')).toBeNull())

    // In the editor it is the workbench's again.
    fireEvent.keyDown(screen.getByTestId('oql-editor'), { key: 'b', ctrlKey: true })
    await waitFor(() => expect(screen.getByTestId('wb-side')).toBeVisible())
    // A form field outside the editor (the schema filter) keeps it.
    const filter = screen.getByRole('textbox', { name: 'Filter classes, properties and relations' })
    fireEvent.keyDown(filter, { key: 'b', ctrlKey: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByTestId('wb-side')).toBeVisible()
  })

  it('a double-click on a class writes its name at the caret as one undoable edit (R2)', async () => {
    engine()
    const user = await mountWorkbench()
    fillEditor('SELECT * FROM ')
    editorView().dispatch({ selection: { anchor: editorView().state.doc.length } })
    await user.dblClick(screen.getByTestId('catalog-class-Int_researchers'))
    await waitFor(() => expect(editorText()).toBe('SELECT * FROM Int_researchers'))
    undo(editorView())
    expect(editorText()).toBe('SELECT * FROM ')
  })
})
